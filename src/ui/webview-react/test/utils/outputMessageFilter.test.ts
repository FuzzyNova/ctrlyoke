import { describe, expect, it } from "vitest";
import {
  CLI_EVENT_TYPES,
  HISTORY_EVENT_KINDS,
  OPERATION_STATUS,
  OUTPUT_MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
  OUTPUT_SUBAGENT_SCOPES,
} from "@root/types/DashboardConstants";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { CliOutput } from "@/types/cliEvents";
import { FINAL_STEP_PHASES } from "@/types/messages";
import type { OutputMessage } from "@utils/outputProjection";
import type { StructuredEventRow } from "@utils/outputRows";
import {
  createOutputMessageFilter,
  hasActiveContentFilters,
  isOutputPartHidden,
  type OutputContentFilters,
} from "@utils/outputMessageFilter";
import { generateMarkdownExport } from "@utils/markdownExport";
import { generatePagedMarkdownExport } from "@utils/markdownExportPaged";
import type { LoadedBodies } from "@utils/runViewBodies";

const none = (): OutputContentFilters => ({
  hiddenEventKinds: new Set(),
  subagentScope: OUTPUT_SUBAGENT_SCOPES.ALL,
  hiddenSubagentKeys: new Set(),
  hiddenChildOutputKeys: new Set(),
});

const text = (value: string, subagent = false): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.TEXT,
    data: { text: value },
    ...(subagent ? { subagent: { parentToolCallId: "spawn-1" } } : {}),
  }) as CliEvent;
const bash = {
  type: CLI_EVENT_TYPES.BASH_COMMAND,
  data: {
    command: "echo bash-ran",
    status: OPERATION_STATUS.COMPLETED,
    output: "bash-ran",
    exitCode: 0,
  },
} as CliEvent;
const spawnCard = {
  type: CLI_EVENT_TYPES.TOOL_CALL,
  data: {
    id: "spawn-1",
    name: "Agent",
    parameters: {},
    subagentSpawn: { description: "helper" },
  },
} as CliEvent;
const waitingQuestion = {
  type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
  data: {
    status: OPERATION_STATUS.INITIATED,
    questions: [{ question: "Proceed?" }],
  },
} as unknown as CliEvent;

function message(events: CliEvent[]): OutputMessage {
  return {
    type: OUTPUT_MESSAGE_TYPES.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    timestamp: 1,
    data: {
      structured: { events, metadata: {} },
      elapsed: 1,
      isStreaming: false,
    } as CliOutput,
  };
}

const eventsOf = (output: CliOutput) =>
  (output.structured?.events ?? []) as CliEvent[];

describe("outputMessageFilter", () => {
  const hideBash: OutputContentFilters = {
    ...none(),
    hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]),
  };

  it("reports whether any content filter is active", () => {
    expect(hasActiveContentFilters(undefined)).toBe(false);
    expect(hasActiveContentFilters(none())).toBe(false);
    expect(hasActiveContentFilters(hideBash)).toBe(true);
    expect(
      hasActiveContentFilters({
        ...none(),
        hiddenChildOutputKeys: new Set(["child"]),
      })
    ).toBe(true);
  });

  it("drops a hidden kind but keeps spawn cards and waiting questions", () => {
    const msg = message([text("hi"), spawnCard, bash, waitingQuestion]);
    const filter = createOutputMessageFilter([msg], hideBash);
    const kept = eventsOf(filter(msg.data as CliOutput));
    expect(kept.map((event) => event.type)).toEqual([
      CLI_EVENT_TYPES.TEXT,
      CLI_EVENT_TYPES.TOOL_CALL,
      CLI_EVENT_TYPES.ASK_USER_QUESTION,
    ]);
  });

  it("returns the same output when nothing is hidden, a copy otherwise", () => {
    const quiet = message([text("hi")]);
    const busy = message([text("hi"), bash]);
    expect(
      createOutputMessageFilter([quiet], hideBash)(quiet.data as CliOutput)
    ).toBe(quiet.data);
    expect(
      createOutputMessageFilter([busy], hideBash)(busy.data as CliOutput)
    ).not.toBe(busy.data);
    expect(
      createOutputMessageFilter([busy], none())(busy.data as CliOutput)
    ).toBe(busy.data);
  });

  it("applies scope and subagent hides through the ancestor chain", () => {
    const msg = message([text("main"), spawnCard, text("child", true)]);
    const main = createOutputMessageFilter([msg], {
      ...none(),
      subagentScope: OUTPUT_SUBAGENT_SCOPES.MAIN,
    })(msg.data as CliOutput);
    expect(eventsOf(main).map((event) => event.type)).toEqual([
      CLI_EVENT_TYPES.TEXT,
      CLI_EVENT_TYPES.TOOL_CALL,
    ]);
    const hidden = createOutputMessageFilter([msg], {
      ...none(),
      hiddenSubagentKeys: new Set([JSON.stringify(["spawn-1", null])]),
    })(msg.data as CliOutput);
    expect(eventsOf(hidden)).toHaveLength(2);
  });

  it("keeps a hidden event the pane shows in an expanded run", () => {
    const msg = message([text("hi"), bash]);
    const events = eventsOf(msg.data as CliOutput);
    const row = {
      key: "bash-row",
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      target: msg.target,
      estimateSize: 1,
      event: events[1],
      eventIndex: 1,
      rawTextOutput: false,
      hideDiff: false,
    } as StructuredEventRow;
    const kept = createOutputMessageFilter([msg], hideBash, [row])(
      msg.data as CliOutput
    );
    expect(eventsOf(kept)).toHaveLength(2);
  });

  it("drops an event hidden by itself once, and only in its own attempt", () => {
    const msg = message([text("Done."), bash, text("Done.")]);
    const retry = { ...message([text("Done.")]), attemptIndex: 1 };
    const row = {
      key: "text-row",
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      target: msg.target,
      estimateSize: 1,
      // A copy, as an attempt's aggregate holds of its slices' events.
      event: text("Done."),
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
    } as StructuredEventRow;
    const filters = { ...none(), hiddenEventRows: [row] };
    expect(hasActiveContentFilters(filters)).toBe(true);
    const filter = createOutputMessageFilter([msg, retry], filters);
    expect(
      eventsOf(filter(msg.data as CliOutput, msg)).map((event) => event.type)
    ).toEqual([CLI_EVENT_TYPES.BASH_COMMAND, CLI_EVENT_TYPES.TEXT]);
    expect(filter(retry.data as CliOutput, retry)).toBe(retry.data);
  });

  it("decides prompts and plain text by kind and scope", () => {
    expect(isOutputPartHidden(HISTORY_EVENT_KINDS.PROMPT, undefined)).toBe(
      false
    );
    expect(
      isOutputPartHidden(HISTORY_EVENT_KINDS.PROMPT, {
        ...none(),
        hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.PROMPT]),
      })
    ).toBe(true);
    expect(
      isOutputPartHidden(HISTORY_EVENT_KINDS.RESPONSE, {
        ...none(),
        subagentScope: OUTPUT_SUBAGENT_SCOPES.SUBAGENTS,
      })
    ).toBe(true);
  });

  describe("export", () => {
    const msg = message([text("kept words"), bash]);
    const metadata = {
      fileName: "wf",
      executionState: "done",
      currentStep: 1,
      totalSteps: 1,
    };
    const item = (output: CliOutput) => ({
      type: msg.type,
      target: msg.target,
      timestamp: 1,
      data: output,
    });

    it("omits filtered events in the unpaged exporter, and keeps them unfiltered", () => {
      const filtered = generateMarkdownExport(
        [
          item(
            createOutputMessageFilter([msg], hideBash)(msg.data as CliOutput)
          ),
        ],
        metadata
      );
      expect(filtered).toContain("kept words");
      expect(filtered).not.toContain("bash-ran");
      expect(
        generateMarkdownExport([item(msg.data as CliOutput)], metadata)
      ).toContain("bash-ran");
    });

    it("omits filtered events in the paged exporter", async () => {
      const paged = await generatePagedMarkdownExport(
        [
          item(
            createOutputMessageFilter([msg], hideBash)(msg.data as CliOutput)
          ),
        ],
        metadata,
        { preordered: true },
        {
          loadBodies: async () =>
            ({ pageIds: [], pages: {} }) as unknown as LoadedBodies,
          pageBytes: () => 0,
        }
      );
      expect(paged).toContain("kept words");
      expect(paged).not.toContain("bash-ran");
    });
  });
});
