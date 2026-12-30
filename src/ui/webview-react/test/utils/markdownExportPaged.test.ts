import { getMessageAttemptKey } from "@utils/outputRows";
/**
 * Markdown export over a paged run view (dev/backlog/
 * RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Consumers that assume the whole run is
 * loaded"): the paged export of a history built with the real
 * `buildPagedRunHistory` equals the unpaged export of the same history, loads
 * its pages in order within the request cap, and writes nothing when a load
 * fails.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type {
  OrderedCliHistoryEntry,
  WorkflowOutputHistory,
} from "@root/types/OutputHistoryTypes";
import {
  buildPagedRunHistory,
  expandPagedAggregateEvents,
  type PagedRunHistory,
} from "@root/utils/RunViewPagedHistory";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_HISTORY_KINDS,
} from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { useOutputExport } from "@hooks/useOutputExport";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { generateMarkdownExport } from "@utils/markdownExport";
import {
  chunkItemsByPageBytes,
  generatePagedMarkdownExport,
  type PagedExportDeps,
} from "@utils/markdownExportPaged";
import { mapOrderedHistoryEntriesToMessages } from "@utils/outputProjection";
import { collectBodyPageIds, loadBodiesFor } from "@utils/runViewBodies";
import { loadRunViewPages } from "@utils/runViewPageLoader";
import { buildStepCopyMenuItems } from "@utils/stepContextMenuItems";
import { resetSharedRunViewPageFetcherForTests } from "@utils/runViewPageLoader";
import { STEP_TYPES } from "@root/types/DashboardConstants";
import { generateSingleStepMarkdownExport } from "@utils/markdownExport";
import { RunViewPageLoadError } from "@utils/runViewPageFetcher";

vi.mock("@utils/runViewPageLoader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@utils/runViewPageLoader")>()),
  loadRunViewPages: vi.fn(),
  reportRunViewBodiesFailure: vi.fn(),
}));

const STEPS = 5;
const metadata = {
  fileName: "wf",
  executionState: "completed",
  currentStep: STEPS,
  totalSteps: STEPS,
};
const stripExported = (text: string) =>
  text.replace(/\*\*Exported:\*\*.*\n/, "");

function output(step: number): string {
  return Array.from({ length: 40 }, (_, i) => `step ${step} line ${i}`).join(
    "\n"
  );
}

function events(step: number): CliEvent[] {
  return [
    {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      timestamp: 1_000 + step,
      data: {
        id: `t${step}`,
        name: "Task",
        parameters: { prompt: `prompt ${step} ${"p".repeat(300)}` },
        result: { success: true, output: output(step) },
      },
    } as CliEvent,
    {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      timestamp: 1_100 + step,
      data: {
        command: `echo ${step}`,
        status: OPERATION_STATUS.COMPLETED,
        output: output(step + 100),
        exitCode: 0,
        toolCallId: `b${step}`,
      },
    } as CliEvent,
    {
      type: CLI_EVENT_TYPES.TEXT,
      timestamp: 1_200 + step,
      data: { text: `answer ${step}` },
    } as CliEvent,
  ];
}

function entry(step: number): OrderedCliHistoryEntry {
  return {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: step },
    runIndex: 0,
    attemptIndex: 0,
    prompt: `prompt ${step}`,
    cliOutput: {
      structured: { events: events(step), metadata: {} },
      elapsed: 1,
      isStreaming: false,
      timestampMs: 1_000 + step,
    },
    timestampMs: 1_000 + step,
    sequence: step + 1,
  };
}

function makeHistory(): WorkflowOutputHistory {
  return {
    workflowId: "export",
    runId: 1,
    startedAt: 1_000,
    executionState: "COMPLETED" as WorkflowOutputHistory["executionState"],
    promptOutputs: {},
    orderedEntries: Array.from({ length: STEPS }, (_, step) => entry(step)),
  };
}

function toItems(history: WorkflowOutputHistory) {
  return mapOrderedHistoryEntriesToMessages(history.orderedEntries).map(
    (msg) => ({
      type: msg.type,
      target: msg.target,
      timestamp: msg.timestamp,
      sequence: msg.sequence,
      data: msg.data,
      prompt: msg.prompt,
      attemptIndex: msg.attemptIndex,
      runIndex: msg.runIndex,
    })
  );
}

function setup(pageBudgetBytes = 3_000) {
  const full = makeHistory();
  const paged = buildPagedRunHistory(full, {
    pageBudgetBytes,
    nextSequence: 1,
  });
  const stubbed = expandPagedAggregateEvents(paged.history);
  const requests: string[][] = [];
  const bytesOf = (id: string) =>
    paged.pageTable.find((page) => page.id === id)?.bytes ?? 0;
  const deps: PagedExportDeps = {
    loadBodies: async (outputs) => {
      const pageIds = collectBodyPageIds(outputs);
      requests.push(pageIds);
      return {
        pageIds,
        pages: Object.fromEntries(pageIds.map((id) => [id, paged.pages[id]])),
      };
    },
    pageBytes: bytesOf,
  };
  return { full, paged, stubbed, requests, deps, bytesOf };
}

describe("generatePagedMarkdownExport", () => {
  it("equals the unpaged export of the same history", async () => {
    const { full, stubbed, deps, requests } = setup();
    const exportOptions = { includeCommand: true };
    const expected = generateMarkdownExport(toItems(full), metadata, {
      preordered: true,
      exportOptions,
    });
    const actual = await generatePagedMarkdownExport(
      toItems(stubbed),
      metadata,
      { preordered: true, exportOptions },
      deps
    );
    expect(stripExported(actual)).toBe(stripExported(expected));
    expect(actual).toContain("step 103 line 7");
    expect(requests.length).toBeGreaterThan(0);
  });

  it("honours the step range and metadata options", async () => {
    const { full, stubbed, deps } = setup();
    const options = {
      preordered: true,
      exportOptions: { stepRange: [2, 4], includeMetadata: false },
    };
    const expected = generateMarkdownExport(toItems(full), metadata, options);
    const actual = await generatePagedMarkdownExport(
      toItems(stubbed),
      metadata,
      options,
      deps
    );
    expect(actual).toBe(expected);
    expect(actual).not.toContain("step 0 line");
  });

  it("requests pages in order, each chunk within the byte cap", async () => {
    const { stubbed, deps, requests, bytesOf, paged } = setup();
    const maxChunkBytes = Math.max(...paged.pageTable.map((p) => p.bytes)) * 2;
    await generatePagedMarkdownExport(
      toItems(stubbed),
      metadata,
      { preordered: true },
      { ...deps, maxChunkBytes }
    );
    expect(requests.length).toBeGreaterThan(1);
    const chunks = chunkItemsByPageBytes(
      toItems(stubbed),
      bytesOf,
      maxChunkBytes
    );
    expect(chunks.length).toBe(requests.length);
    for (const chunk of chunks) {
      const ids = collectBodyPageIds(chunk.map((item) => item.data as never));
      const bytes = ids.reduce((sum, id) => sum + bytesOf(id), 0);
      // A chunk may exceed the cap only when it is a single item.
      expect(bytes <= maxChunkBytes || chunk.length === 1).toBe(true);
    }
    const flat = requests.flat();
    const firstUse = [...new Set(flat)];
    const order = paged.pageTable.map((p) => p.id);
    expect(firstUse.map((id) => order.indexOf(id))).toEqual(
      [...firstUse.map((id) => order.indexOf(id))].sort((a, b) => a - b)
    );
  });

  it("reports progress up to every page", async () => {
    const { stubbed, deps } = setup();
    const progress: Array<[number, number]> = [];
    await generatePagedMarkdownExport(
      toItems(stubbed),
      metadata,
      { preordered: true },
      {
        ...deps,
        onProgress: (p) => progress.push([p.pagesDone, p.pagesTotal]),
      }
    );
    const last = progress[progress.length - 1];
    expect(last[0]).toBe(last[1]);
    expect(last[1]).toBeGreaterThan(0);
  });

  it("rejects without a result when a load fails", async () => {
    const { stubbed, deps } = setup();
    let calls = 0;
    const failing: PagedExportDeps = {
      ...deps,
      maxChunkBytes: 1,
      loadBodies: async (outputs) => {
        calls += 1;
        if (calls === 2) throw new RunViewPageLoadError("gave up");
        return deps.loadBodies(outputs);
      },
    };
    await expect(
      generatePagedMarkdownExport(
        toItems(stubbed),
        metadata,
        { preordered: true },
        failing
      )
    ).rejects.toBeInstanceOf(RunViewPageLoadError);
  });

  it("never touches the page loader for an unpaged history", async () => {
    const full = makeHistory();
    const text = await generatePagedMarkdownExport(
      toItems(full),
      metadata,
      { preordered: true },
      { loadBodies: (outputs) => loadBodiesFor(outputs), pageBytes: () => 0 }
    );
    expect(text).toContain("step 2 line 3");
    expect(loadRunViewPages).not.toHaveBeenCalled();
  });
});

describe("chunkItemsByPageBytes", () => {
  it("always takes at least one item per chunk", () => {
    const { stubbed, bytesOf } = setup(100_000);
    const items = toItems(stubbed);
    const chunks = chunkItemsByPageBytes(items, bytesOf, 1);
    expect(chunks.flat()).toEqual(items);
    expect(chunks.every((chunk) => chunk.length >= 1)).toBe(true);
  });
});

describe("useOutputExport on a paged run view", () => {
  const ADDRESS: WorkflowViewAddress = {
    workflowKey: "wf" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: "run-2026-12-01T10-00-00-000Z" as never,
  };
  const postMessage = getVsCodeApi().postMessage as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    postMessage.mockClear();
    vi.mocked(loadRunViewPages).mockReset();
    useRunViewPagesStore.getState().clear();
    resetSharedRunViewPageFetcherForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useRunViewPagesStore.getState().clear();
    resetSharedRunViewPageFetcherForTests();
  });

  function renderPaged(paged: PagedRunHistory, stubbed: WorkflowOutputHistory) {
    useRunViewPagesStore.getState().applyRunView({
      address: ADDRESS,
      pagedHistory: true,
      nextSequence: 1,
      pageTable: paged.pageTable,
      initialPages: {},
    });
    return renderHook(() =>
      useOutputExport({
        allMessages: [],
        currentStep: STEPS,
        executionState: "completed",
        fileName: "wf",
        finalStep: null,
        liveOrderedEntries: stubbed.orderedEntries,
        hiddenTargetKeys: [],
        hiddenAttemptKeys: [],
        attemptKeyOf: getMessageAttemptKey,
        isViewingHistory: false,
        steps: [],
        totalSteps: STEPS,
      })
    );
  }

  it("leaves a hidden attempt out without loading its pages", async () => {
    const { paged, stubbed } = setup();
    vi.mocked(loadRunViewPages).mockImplementation(async (ids) =>
      Object.fromEntries(ids.map((id) => [id, paged.pages[id]]))
    );
    useRunViewPagesStore.getState().applyRunView({
      address: ADDRESS,
      pagedHistory: true,
      nextSequence: 1,
      pageTable: paged.pageTable,
      initialPages: {},
    });
    const { result } = renderHook(() =>
      useOutputExport({
        allMessages: [],
        currentStep: STEPS,
        executionState: "completed",
        fileName: "wf",
        finalStep: null,
        liveOrderedEntries: stubbed.orderedEntries,
        hiddenTargetKeys: [],
        hiddenAttemptKeys: ["queue:0:run0:attempt0"],
        attemptKeyOf: getMessageAttemptKey,
        isViewingHistory: false,
        steps: [],
        totalSteps: STEPS,
      })
    );

    act(() => result.current.confirmExport());

    const exported = () =>
      postMessage.mock.calls
        .map(([message]) => (message as { content?: string }).content)
        .find((value) => value !== undefined);
    await vi.waitFor(() => expect(exported()).toBeDefined());
    const content = exported();
    expect(content).not.toMatch(/^## Step 1 /m);
    expect(content).toMatch(/^## Step 2/m);
    expect(content).not.toContain("step 0 line");
  });

  class FakeClipboardItem {
    constructor(public readonly items: Record<string, Promise<Blob>>) {}
  }

  function deferredPages(paged: PagedRunHistory) {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(loadRunViewPages).mockImplementation(async (ids) => {
      await pending;
      return Object.fromEntries(ids.map((id) => [id, paged.pages[id]]));
    });
    return release;
  }

  it.each(["ClipboardItem", "writeText fallback"])(
    "copies filled markdown using %s",
    async (mode) => {
      const { full, paged, stubbed } = setup();
      const release = deferredPages(paged);
      const write = vi.fn();
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal(
        "ClipboardItem",
        mode === "ClipboardItem" ? FakeClipboardItem : undefined
      );
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { write, writeText },
      });
      const { result } = renderPaged(paged, stubbed);
      act(() => {
        result.current.copyExport();
      });
      expect(loadRunViewPages).toHaveBeenCalled();
      expect(write).toHaveBeenCalledTimes(mode === "ClipboardItem" ? 1 : 0);
      expect(writeText).not.toHaveBeenCalled();
      release();
      const expected = generateMarkdownExport(toItems(full), metadata, {
        preordered: true,
        exportOptions: { includeCommand: true, includeMetadata: true },
      });
      if (mode === "ClipboardItem") {
        const item = write.mock.calls[0][0][0] as FakeClipboardItem;
        const blob = await item.items["text/plain"];
        expect(stripExported(await blob.text())).toBe(stripExported(expected));
      } else {
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
        expect(stripExported(writeText.mock.calls[0][0])).toBe(
          stripExported(expected)
        );
      }
    }
  );

  it.each(["Copy Output", "Copy Transcript"])(
    "loads step bodies for %s before copying",
    async (label) => {
      const { full, paged, stubbed } = setup();
      const release = deferredPages(paged);
      const write = vi.fn();
      vi.stubGlobal("ClipboardItem", FakeClipboardItem);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { write, writeText: vi.fn() },
      });
      renderPaged(paged, stubbed);
      const stubEntry = stubbed.orderedEntries[0];
      const fullEntry = full.orderedEntries[0];
      if (
        stubEntry.kind !== OUTPUT_HISTORY_KINDS.CLI ||
        fullEntry.kind !== OUTPUT_HISTORY_KINDS.CLI
      )
        throw new Error("expected CLI entry");
      const stubOutput = {
        ...stubEntry.cliOutput,
        scriptOutput: {
          command: "echo output",
          stdout: "script output",
          stderr: "",
        },
      };
      const fullOutput = {
        ...fullEntry.cliOutput,
        scriptOutput: stubOutput.scriptOutput,
      };
      const items = buildStepCopyMenuItems({
        step: { type: STEP_TYPES.SCRIPT } as never,
        latestOutput: stubOutput,
        latestPrompt: "prompt 0",
        slotNumber: 1,
      });
      const item = items.find((candidate) => candidate.label === label);
      expect(item?.disabled).toBe(false);
      act(() => {
        item?.onClick?.();
      });
      expect(loadRunViewPages).toHaveBeenCalled();
      expect(write).toHaveBeenCalledTimes(1);
      release();
      const clipboardItem = write.mock.calls[0][0][0] as FakeClipboardItem;
      const text = await (await clipboardItem.items["text/plain"]).text();
      const expected =
        label === "Copy Output"
          ? "script output"
          : generateSingleStepMarkdownExport(
              fullOutput,
              { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
              "prompt 0"
            );
      expect(text).toBe(expected);
      if (label === "Copy Transcript")
        expect(text).toContain("step 100 line 7");
    }
  );

  it("exports the loaded bodies", async () => {
    const { paged, stubbed } = setup();
    vi.mocked(loadRunViewPages).mockImplementation(async (ids) =>
      Object.fromEntries(ids.map((id) => [id, paged.pages[id]]))
    );
    const { result } = renderPaged(paged, stubbed);
    await act(async () => {
      result.current.confirmExport();
    });
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalled());
    const message = postMessage.mock.calls[
      postMessage.mock.calls.length - 1
    ]?.[0] as { content: string };
    expect(message.content).toContain("step 104 line 9");
  });

  it("writes nothing when a page load fails", async () => {
    const { paged, stubbed } = setup();
    vi.mocked(loadRunViewPages).mockRejectedValue(
      new RunViewPageLoadError("gave up")
    );
    const { result } = renderPaged(paged, stubbed);
    await act(async () => {
      result.current.confirmExport();
    });
    await vi.waitFor(() => expect(loadRunViewPages).toHaveBeenCalled());
    await act(async () => {});
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.anything() })
    );
  });
});
