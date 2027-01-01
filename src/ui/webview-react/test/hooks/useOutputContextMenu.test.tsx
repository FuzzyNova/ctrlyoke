import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { useResolvedOutputBookmarks } from "@hooks/useOutputBookmarks";
import { useOutputContextMenu } from "@hooks/useOutputContextMenu";
import type { OutputMessage } from "@utils/outputProjection";
import { FINAL_STEP_PHASES } from "@/types/messages";
import {
  CLI_EVENT_TYPES,
  OUTPUT_MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
  SCRIPT_OUTPUT_SOURCES,
} from "@root/types/DashboardConstants";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { WorkflowStep } from "@store/workflowStore";
import {
  getMessageAttemptKey,
  type OutputRenderRow,
  type StructuredEventRow,
} from "@utils/outputRows";
import { formatTimestamp } from "@utils/time";
import type { OutputContentFilters } from "@utils/outputMessageFilter";
import { getStepAssistantTextForCopy } from "@utils/outputUtils";
import {
  HISTORY_EVENT_KINDS,
  OUTPUT_SUBAGENT_SCOPES,
} from "@root/types/DashboardConstants";
import type { CliOutput } from "@/types/cliEvents";
import { extractPagedEventBody, stubPagedEvent } from "@root/utils/RunViewStub";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { RUN_VIEW_PAGE_KINDS } from "@root/utils/RunViewPagedHistory";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

import { useWorkflowStore } from "@store/workflowStore";
import { useOutputBookmarkRenameStore } from "@store/outputBookmarkRenameStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import type { RunAddress } from "@root/types/SubWorkflowTypes";

function makeCliMessage(
  index: number,
  response: string,
  timestamp: number,
  extra: { prompt?: string; cliCommand?: string } = {}
): OutputMessage {
  return {
    type: OUTPUT_MESSAGE_TYPES.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index },
    timestamp,
    prompt: extra.prompt,
    data: {
      structured: {
        events: [{ type: "text", data: { text: response } }],
        metadata: {},
      },
      elapsed: 1,
      isStreaming: false,
      cliCommand: extra.cliCommand,
    },
  };
}

const messages = [
  makeCliMessage(0, "visible output one", 1),
  makeCliMessage(1, "hidden output two", 2),
  makeCliMessage(2, "visible output three", 3),
];

const timedRow: StructuredEventRow = {
  key: "timed-row",
  rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
  target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
  estimateSize: 10,
  event: {
    type: CLI_EVENT_TYPES.BASH_COMMAND,
    data: {},
    timestamp: 1_000,
    completedTimestamp: 1_250,
  } as CliEvent,
  eventIndex: 0,
  rawTextOutput: false,
  hideDiff: false,
};

const eventActions = {
  hideEvent: vi.fn(),
  toggleStub: vi.fn(),
  toggleEventKind: vi.fn(),
};

function TestHarness({
  allMessages = messages,
  hiddenTargetKeys = ["queue:1"],
  steps = [],
  rows = [timedRow],
  filters,
  hiddenAttemptKeys = [],
}: {
  allMessages?: OutputMessage[];
  hiddenTargetKeys?: string[];
  hiddenAttemptKeys?: string[];
  steps?: WorkflowStep[];
  rows?: OutputRenderRow[];
  filters?: OutputContentFilters;
}) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lastCliIndexPerStep = new Map(
    allMessages.map((message, index) => [
      `${message.target.kind}:${message.target.index}`,
      index,
    ])
  );
  const { openContextMenu, outputContextMenuPortal } = useOutputContextMenu({
    allMessages,
    hiddenTargetKeys,
    hiddenAttemptKeys,
    attemptKeyOf: getMessageAttemptKey,
    // Reversed, so a step with several messages starts at its first.
    stepScrollFractions: new Map(
      allMessages
        .map((message, index): [string, number] => [
          `${message.target.kind}:${message.target.index}`,
          index / Math.max(1, allMessages.length),
        ])
        .reverse()
    ),
    lastCliIndexPerStep,
    rows,
    bookmarks: useResolvedOutputBookmarks(rows),
    steps,
    finalStep: null,
    filters,
    hiddenEventKinds: [],
    eventActions,
    onOpenFind: vi.fn(),
  });

  return (
    <>
      <div ref={scrollContainerRef}>
        <button
          onClick={() => openContextMenu(20, 20, scrollContainerRef.current!)}
        >
          Open menu
        </button>
        <div data-row-key={timedRow.key}>
          <button
            onClick={(event) =>
              openContextMenu(20, 20, scrollContainerRef.current!, event.target)
            }
          >
            Open menu on row
          </button>
        </div>
      </div>
      {outputContextMenuPortal}
    </>
  );
}

describe("useOutputContextMenu", () => {
  const writeText = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("labels filtered Copy All Responses with the hidden step count and copies visible output only", () => {
    render(<TestHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    const copyAll = screen.getByRole("menuitem", {
      name: "Copy All Responses (1 step hidden)",
    });
    expect(copyAll).toBeInTheDocument();

    fireEvent.click(copyAll);

    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("visible output one")
    );
    const copiedText = writeText.mock.calls[0][0] as string;
    expect(copiedText).toContain("visible output three");
    expect(copiedText).not.toContain("hidden output two");
    expect(copiedText).toContain("=== Step 3 ===");
  });

  describe("under an output filter", () => {
    const filterOf = (
      overrides: Partial<OutputContentFilters> = {}
    ): OutputContentFilters => ({
      hiddenEventKinds: new Set(),
      subagentScope: OUTPUT_SUBAGENT_SCOPES.ALL,
      hiddenSubagentKeys: new Set(),
      hiddenChildOutputKeys: new Set(),
      ...overrides,
    });
    const text = (value: string, subagent?: boolean): CliEvent =>
      ({
        type: CLI_EVENT_TYPES.TEXT,
        data: { text: value },
        ...(subagent ? { subagent: { parentToolCallId: "spawn-1" } } : {}),
      }) as CliEvent;
    const spawnCard = {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      data: {
        id: "spawn-1",
        name: "Agent",
        parameters: {},
        subagentSpawn: { description: "helper" },
      },
    } as CliEvent;
    const bash = {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: { command: "ls", status: "completed", output: "x", exitCode: 0 },
    } as CliEvent;
    const mixed = (): OutputMessage[] => [
      {
        ...makeCliMessage(0, "", 1, { prompt: "the prompt" }),
        data: {
          structured: {
            events: [
              text("main words"),
              spawnCard,
              bash,
              text("child words", true),
            ],
            metadata: {},
          },
          elapsed: 1,
          isStreaming: false,
        } as CliOutput,
      },
    ];
    const copyAll = (
      allMessages: OutputMessage[],
      filters?: OutputContentFilters,
      rows?: OutputRenderRow[],
      label = "Copy All (filtered)"
    ) => {
      render(
        <TestHarness
          allMessages={allMessages}
          hiddenTargetKeys={[]}
          filters={filters}
          rows={rows}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      fireEvent.click(screen.getByRole("menuitem", { name: label }));
      return writeText.mock.calls[0][0] as string;
    };

    it("leaves out a hidden kind and says Copy All (filtered)", () => {
      const copied = copyAll(
        mixed(),
        filterOf({ hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.RESPONSE]) })
      );
      expect(copied).not.toContain("main words");
      expect(copied).not.toContain("child words");
    });

    it("keeps the main agent's text under the Main agent scope", () => {
      const copied = copyAll(
        mixed(),
        filterOf({ subagentScope: OUTPUT_SUBAGENT_SCOPES.MAIN })
      );
      expect(copied).toContain("main words");
      expect(copied).not.toContain("child words");
    });

    it("leaves out a hidden subagent's text", () => {
      const copied = copyAll(
        mixed(),
        filterOf({
          hiddenSubagentKeys: new Set([JSON.stringify(["spawn-1", null])]),
        })
      );
      expect(copied).toContain("main words");
      expect(copied).not.toContain("child words");
    });

    it("copies the text of a run the user expanded", () => {
      const messagesWithText = mixed();
      const events = (messagesWithText[0].data as CliOutput).structured!
        .events as CliEvent[];
      const expandedRow: StructuredEventRow = {
        ...timedRow,
        key: "expanded-text",
        event: events[0],
      };
      const copied = copyAll(
        messagesWithText,
        filterOf({ hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.RESPONSE]) }),
        [expandedRow]
      );
      expect(copied).toContain("main words");
      expect(copied).not.toContain("child words");
    });

    it("leaves out a prompt and a reply that were hidden one at a time", () => {
      const allMessages = mixed();
      const { target } = allMessages[0];
      const events = (allMessages[0].data as CliOutput).structured!
        .events as CliEvent[];
      const copied = copyAll(
        allMessages,
        filterOf({
          hiddenEventRows: [
            {
              key: "prompt",
              rowKind: OUTPUT_ROW_KINDS.PROMPT,
              target,
              estimateSize: 1,
              text: "the prompt",
            },
            { ...timedRow, target, event: events[0] },
          ],
        })
      );
      expect(copied).not.toContain("the prompt");
      expect(copied).not.toContain("main words");
      expect(copied).toContain("child words");
    });

    it("never serves the cached unfiltered text for a filtered copy", () => {
      const allMessages = mixed();
      // Warm the per-output cache with the unfiltered text first.
      expect(
        getStepAssistantTextForCopy(allMessages[0].data as CliOutput)
      ).toContain("main words");
      const copied = copyAll(
        allMessages,
        filterOf({ hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.RESPONSE]) })
      );
      expect(copied).not.toContain("main words");
    });

    it("keeps the plain label when only a step is hidden", () => {
      render(<TestHarness filters={undefined} />);
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      expect(
        screen.queryByRole("menuitem", { name: "Copy All (filtered)" })
      ).toBeNull();
    });
  });

  describe("with a hidden attempt", () => {
    const attemptMessage = (attemptIndex: number, response: string) => ({
      ...makeCliMessage(0, response, attemptIndex + 1),
      attemptIndex,
    });
    const attempts = [
      attemptMessage(0, "first try"),
      attemptMessage(1, "second try"),
    ];
    const openMenu = () => {
      render(
        <TestHarness
          allMessages={attempts}
          hiddenTargetKeys={[]}
          hiddenAttemptKeys={["queue:0:run0:attempt1"]}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    };

    it.each(["Copy All (filtered)", "Copy Step Response"])(
      "%s takes the last visible attempt",
      (label) => {
        openMenu();
        fireEvent.click(screen.getByRole("menuitem", { name: label }));
        const copied = writeText.mock.calls[0][0] as string;
        expect(copied).toContain("first try");
        expect(copied).not.toContain("second try");
      }
    );

    it("copies the last visible attempt's transcript", () => {
      openMenu();
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Copy Step Transcript" })
      );
      expect(writeText.mock.calls[0][0]).toContain("first try");
      expect(writeText.mock.calls[0][0]).not.toContain("second try");
    });
  });

  it("copies assistant text and the full single-step export from the hovered step", () => {
    render(<TestHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy Step Response" })
    );
    expect(writeText).toHaveBeenLastCalledWith("visible output one");

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy Step Transcript" })
    );
    expect(writeText).toHaveBeenLastCalledWith(
      expect.stringContaining("visible output one")
    );
  });

  it("keeps the original step number when a middle step has no CLI output", () => {
    render(
      <TestHarness
        allMessages={[
          makeCliMessage(0, "output one", 1),
          makeCliMessage(2, "output three", 2),
        ]}
        hiddenTargetKeys={[]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy All Responses" })
    );

    const copiedText = writeText.mock.calls[0][0] as string;
    expect(copiedText).toContain("=== Step 1 ===");
    expect(copiedText).toContain("=== Step 3 ===");
    expect(copiedText).not.toContain("=== Step 2 ===");
  });

  it("copies each step's sent prompt, not the harness command line", () => {
    render(
      <TestHarness
        allMessages={[
          makeCliMessage(0, "output one", 1, {
            prompt: "Fix the parser",
            cliCommand: "claude -p --model opus",
          }),
        ]}
        hiddenTargetKeys={[]}
        steps={[
          { prompt: "Fix the parser", name: "Parser fix" } as WorkflowStep,
        ]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy All Responses" })
    );

    const copiedText = writeText.mock.calls[0][0] as string;
    expect(copiedText).toContain("=== Step 1: Parser fix ===");
    expect(copiedText).toContain("Prompt:\nFix the parser");
    expect(copiedText).toContain("Response:\noutput one");
    expect(copiedText).not.toContain("claude -p");
  });

  it("explains what each copy item includes in its tooltip", () => {
    render(<TestHarness hiddenTargetKeys={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    expect(
      screen.getByRole("menuitem", { name: "Copy All Responses" })
    ).toHaveAttribute("title", expect.stringContaining("prompt"));
    expect(
      screen.getByRole("menuitem", { name: "Copy Step Transcript" })
    ).toHaveAttribute("title", expect.stringContaining("tool calls"));
  });

  it("names a script step's copy commands after its output", () => {
    const scriptMessage: OutputMessage = {
      type: OUTPUT_MESSAGE_TYPES.CLI,
      target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      timestamp: 1,
      data: {
        elapsed: 1,
        isStreaming: false,
        source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
        cliCommand: "npm test",
        scriptOutput: { command: "npm test", stdout: "all passed", stderr: "" },
      },
    };
    render(<TestHarness allMessages={[scriptMessage]} hiddenTargetKeys={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    expect(
      screen.queryByRole("menuitem", { name: "Copy Step Response" })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Step Output" }));
    expect(writeText).toHaveBeenLastCalledWith("all passed");

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy All Responses" })
    );
    const copiedText = writeText.mock.lastCall![0] as string;
    expect(copiedText).toContain("Command:\nnpm test");
    expect(copiedText).toContain("Output:\nall passed");
  });

  it("lists the row's start, duration and step under Details and copies them", () => {
    render(<TestHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu on row" }));

    fireEvent.click(screen.getByRole("menuitem", { name: "Details" }));
    expect(
      screen.getByRole("menuitem", {
        name: `Started: ${formatTimestamp(1_000)}`,
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Step 2" })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Took: 250ms" }));
    expect(writeText).toHaveBeenLastCalledWith("Took: 250ms");

    fireEvent.click(screen.getByRole("button", { name: "Open menu on row" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Details" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Details" }));
    expect(writeText).toHaveBeenLastCalledWith(
      [`Started: ${formatTimestamp(1_000)}`, "Took: 250ms", "Step 2"].join("\n")
    );
  });

  it("disables Details when the pointer is not over a row with timing", () => {
    render(<TestHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    const details = screen.getByRole("menuitem", { name: "Details" });
    expect(details).toBeDisabled();
    expect(details).toHaveAttribute("title", "No details for this line");
  });

  it("keeps real step numbers when output arrives out of order", () => {
    render(
      <TestHarness
        allMessages={[
          makeCliMessage(2, "output three", 1),
          makeCliMessage(1, "output two", 2),
        ]}
        hiddenTargetKeys={[]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy All Responses" })
    );

    const copiedText = writeText.mock.calls[0][0] as string;
    expect(copiedText).toMatch(
      /=== Step 3 ===[\s\S]*output three[\s\S]*=== Step 2 ===[\s\S]*output two/
    );
  });

  describe("paged run view", () => {
    const ADDRESS = {
      workflowKey: "wf" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-2026-12-01T10-00-00-000Z" as never,
    };
    const FULL_OUTPUT = "FULL-COMMAND-OUTPUT ".repeat(40);

    function pagedMessage(): OutputMessage {
      const bash = {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        timestamp: 1,
        data: { command: "ls -la", output: FULL_OUTPUT, exitCode: 0 },
      } as unknown as CliEvent;
      const stub = stubPagedEvent(bash, {
        pageId: "e0-0@1",
        bodyId: "b0",
        bytes: 100,
      });
      expect(JSON.stringify(stub)).not.toContain("FULL-COMMAND-OUTPUT");
      const message = makeCliMessage(0, "the response", 1);
      (message.data as { structured: { events: CliEvent[] } }).structured = {
        events: [
          { type: "text", data: { text: "the response" } } as never,
          stub,
        ],
        metadata: {},
      } as never;
      return message;
    }

    function seedPage(resident: boolean) {
      const bash = {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        timestamp: 1,
        data: { command: "ls -la", output: FULL_OUTPUT, exitCode: 0 },
      } as unknown as CliEvent;
      useRunViewPagesStore.getState().applyRunView({
        address: ADDRESS,
        pagedHistory: true,
        nextSequence: 1,
        pageTable: [
          {
            id: "e0-0@1",
            kind: RUN_VIEW_PAGE_KINDS.EVENTS,
            firstOrdinal: 0,
            lastOrdinal: 0,
            bodyCount: 1,
            bytes: 100,
          },
        ],
        initialPages: resident
          ? { "e0-0@1": { b0: extractPagedEventBody(bash)! } }
          : undefined,
      });
    }

    afterEach(() => useRunViewPagesStore.getState().clear());

    it("copies the filled transcript of a step whose bodies are stubbed", async () => {
      seedPage(true);
      render(
        <TestHarness allMessages={[pagedMessage()]} hiddenTargetKeys={[]} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Copy Step Transcript" })
      );
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain("FULL-COMMAND-OUTPUT");
    });

    it("copies the filled output of a single event whose body is stubbed", async () => {
      seedPage(true);
      const events = (pagedMessage().data as CliOutput).structured!
        .events as CliEvent[];
      const event = events.find(({ body }) => body)!;
      render(<TestHarness rows={[{ ...timedRow, event }]} />);
      fireEvent.click(screen.getByRole("button", { name: "Open menu on row" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Copy Event" }));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain("FULL-COMMAND-OUTPUT");
    });

    it("starts the clipboard write inside the click, before bodies resolve", async () => {
      class FakeClipboardItem {
        constructor(public readonly items: Record<string, Promise<Blob>>) {}
      }
      vi.stubGlobal("ClipboardItem", FakeClipboardItem);
      let received = "";
      const write = vi.fn(async (items: FakeClipboardItem[]) => {
        received = await (await items[0].items["text/plain"]).text();
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText, write },
      });
      seedPage(true);
      render(
        <TestHarness allMessages={[pagedMessage()]} hiddenTargetKeys={[]} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Copy Step Transcript" })
      );
      // Synchronous with the click, before the bodies have been resolved.
      expect(write).toHaveBeenCalledTimes(1);
      expect(received).toBe("");
      await waitFor(() => expect(received).toContain("FULL-COMMAND-OUTPUT"));
      expect(writeText).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it("does not copy stub placeholders when the page cannot load", async () => {
      // The page table does not know the stub's page: the load is rejected.
      useRunViewPagesStore.getState().applyRunView({
        address: ADDRESS,
        pagedHistory: true,
        nextSequence: 1,
        pageTable: [],
        initialPages: undefined,
      });
      render(
        <TestHarness allMessages={[pagedMessage()]} hiddenTargetKeys={[]} />
      );
      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Copy Step Transcript" })
      );
      await waitFor(() =>
        expect(
          vi
            .mocked(window.vscodeApi!.postMessage)
            .mock.calls.some(([message]) =>
              JSON.stringify(message).includes("full output")
            )
        ).toBe(true)
      );
      expect(writeText).not.toHaveBeenCalled();
    });
  });
});

describe("useOutputContextMenu Bookmark entry", () => {
  const run = { workflowKey: "bookmarks", runRef: "run-1" } as RunAddress;
  const textRow: StructuredEventRow = {
    ...timedRow,
    key: "text-row",
    sequence: 7,
    eventIndex: 0,
    event: {
      type: CLI_EVENT_TYPES.TEXT,
      data: { text: "Run these as sudo\nthen restart" },
    } as CliEvent,
  };
  const anchor = {
    sequence: 7,
    eventIndex: 0,
    eventType: CLI_EVENT_TYPES.TEXT,
    snippet: "Run these as sudo then restart",
  };
  const bookmark: OutputBookmark = {
    id: "bookmark-1",
    anchor,
    name: "Sudo list",
    color: "purple",
    createdAt: 1,
  };
  const post = () => vi.mocked(getVsCodeApi().postMessage);

  const openMenu = (row: OutputRenderRow = textRow) => {
    render(<TestHarness rows={[row]} />);
    // The harness's row element carries `timedRow`'s key.
    fireEvent.click(screen.getByRole("button", { name: "Open menu on row" }));
  };
  const onRow = (row: Partial<OutputRenderRow>) =>
    ({ ...textRow, ...row, key: timedRow.key }) as OutputRenderRow;
  const item = (name: string) => screen.getByRole("menuitem", { name });

  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useOutputBookmarkRenameStore.getState().close();
    useWorkflowStore.getState().setOutputBookmarks(run, []);
    post().mockClear();
  });

  afterEach(() => cleanup());

  it("adds a bookmark at once with the row's anchor and default name", () => {
    openMenu(onRow({}));
    fireEvent.click(item("Bookmark Event"));
    expect(post()).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run,
      anchor,
      name: "Run these as sudo",
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  describe("on a bookmarked row", () => {
    const openBookmark = () => {
      useWorkflowStore.getState().setOutputBookmarks(run, [bookmark]);
      openMenu(onRow({}));
      fireEvent.click(item("Bookmark Event"));
    };

    it("shows Rename, Color, and Remove", () => {
      openBookmark();
      for (const name of ["Rename", "Color", "Remove"]) {
        expect(item(name)).toBeEnabled();
      }
    });

    it("asks for the rename dialog", () => {
      openBookmark();
      fireEvent.click(item("Rename"));
      expect(useOutputBookmarkRenameStore.getState().bookmarkId).toBe(
        bookmark.id
      );
      expect(post()).not.toHaveBeenCalled();
    });

    it("lists the five colors with the current one checked, and recolors", () => {
      openBookmark();
      fireEvent.click(item("Color"));
      const colors = screen.getAllByRole("menuitemradio");
      expect(colors.map((color) => color.textContent)).toEqual([
        "Orange",
        "Purple",
        "Red",
        "Cyan",
        "Magenta",
      ]);
      expect(
        colors.filter((color) => color.getAttribute("aria-checked") === "true")
      ).toEqual([colors[1]]);
      expect(colors[3].querySelector("i")?.getAttribute("style")).toContain(
        "--vscode-terminal-ansiCyan"
      );
      fireEvent.click(colors[3]);
      expect(post()).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
        run,
        id: bookmark.id,
        color: "cyan",
      });
    });

    it("removes it", () => {
      openBookmark();
      fireEvent.click(item("Remove"));
      expect(post()).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
        run,
        id: bookmark.id,
      });
    });
  });

  const expectDisabled = (title: string) => {
    expect(item("Bookmark Event")).toBeDisabled();
    expect(item("Bookmark Event").getAttribute("title")).toBe(title);
  };

  it.each([
    [
      "a live status message",
      {
        rowKind: OUTPUT_ROW_KINDS.STATUS,
        localSequence: true,
        status: { message: "Working", severity: "info" },
      } as Partial<OutputRenderRow>,
      "Live status messages can't be bookmarked",
    ],
    [
      "text not yet in the history",
      { sequence: undefined },
      "Not in the run's history yet. Try again later, or open the run again.",
    ],
    [
      "a child run's row",
      { isChildLatestEvent: true },
      "Open the child run to bookmark this",
    ],
    [
      "a running child's window",
      { rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW },
      "Open the child run to bookmark this",
    ],
    [
      "any other row",
      { rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR },
      "This kind of line can't be bookmarked",
    ],
  ])("says why %s cannot be bookmarked", (_name, row, title) => {
    openMenu(onRow(row as Partial<OutputRenderRow>));
    expectDisabled(title);
  });

  it("is disabled with no row under the pointer", () => {
    render(<TestHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    expectDisabled("No event under the pointer");
  });

  it("is disabled with no run on screen", () => {
    useWorkflowStore.getState().clearOutputBookmarks();
    openMenu(onRow({}));
    expectDisabled("There is no run on screen");
  });

  it("is disabled for a list a newer ctrlyoke wrote", () => {
    useWorkflowStore.getState().setOutputBookmarks(run, [], true);
    openMenu(onRow({}));
    expectDisabled(
      "A newer ctrlyoke saved these bookmarks. Update ctrlyoke to change them."
    );
  });
});
