import { describe, expect, it } from "vitest";
import {
  indexToolCallKinds,
  isSubagentSpawnRow,
  outputRowEventKind,
} from "@utils/outputRowEventKind";
import type { OutputRenderRow } from "@utils/outputRows";
import { FINAL_STEP_PHASES } from "@/types/messages";
import {
  CLI_EVENT_TYPES,
  HISTORY_EVENT_KINDS,
  OPERATION_STATUS,
  OUTPUT_ROW_KINDS,
  SCRIPT_OUTPUT_SOURCES,
  STATUS_MESSAGE_SEVERITY,
  SUBAGENT_SPAWN_STATES,
  type OutputRowKind,
} from "@root/types/DashboardConstants";
import type { CliEvent } from "@root/types/CliOutputTypes";

const TARGET = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;

function row(rowKind: OutputRowKind, fields: object = {}): OutputRenderRow {
  return {
    key: "row",
    rowKind,
    target: TARGET,
    estimateSize: 0,
    ...fields,
  } as OutputRenderRow;
}

const eventRow = (event: CliEvent) =>
  row(OUTPUT_ROW_KINDS.STRUCTURED_EVENT, { event });

const status = (severity: string) =>
  row(OUTPUT_ROW_KINDS.STATUS, {
    status: { message: "m", severity, timestamp: "", timestampMs: 0 },
  });

const spawnCard = eventRow({
  type: CLI_EVENT_TYPES.TOOL_CALL,
  data: {
    id: "spawn",
    name: "task",
    parameters: {},
    subagentSpawn: { state: SUBAGENT_SPAWN_STATES.RUNNING },
  },
});

describe("outputRowEventKind", () => {
  it.each<[string, OutputRenderRow, string | undefined]>([
    [
      "a text event",
      eventRow({ type: CLI_EVENT_TYPES.TEXT, data: { text: "hi" } }),
      HISTORY_EVENT_KINDS.RESPONSE,
    ],
    [
      "a bash event",
      eventRow({ type: CLI_EVENT_TYPES.BASH_COMMAND, data: { command: "ls" } }),
      HISTORY_EVENT_KINDS.BASH,
    ],
    [
      "a steer",
      eventRow({ type: CLI_EVENT_TYPES.USER_STEER, data: { text: "go" } }),
      HISTORY_EVENT_KINDS.STEER,
    ],
    [
      "a background-work line",
      eventRow({
        type: CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD,
        data: {} as CliEvent["data"],
      }),
      HISTORY_EVENT_KINDS.STATUS,
    ],
    [
      "an answered question",
      eventRow({
        type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
        data: { questions: [], status: OPERATION_STATUS.COMPLETED },
      }),
      HISTORY_EVENT_KINDS.QUESTION,
    ],
    [
      "a question waiting on the user",
      eventRow({
        type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
        data: { questions: [], status: OPERATION_STATUS.INITIATED },
      }),
      undefined,
    ],
    ["a spawn card", spawnCard, undefined],
    [
      "the follow-up divider",
      eventRow({
        type: CLI_EVENT_TYPES.FOLLOW_UP_RESUMED,
        data: {} as CliEvent["data"],
      }),
      undefined,
    ],
    [
      "a plain response",
      row(OUTPUT_ROW_KINDS.PLAIN_RESPONSE),
      HISTORY_EVENT_KINDS.RESPONSE,
    ],
    ["a prompt", row(OUTPUT_ROW_KINDS.PROMPT), HISTORY_EVENT_KINDS.PROMPT],
    [
      "a CLI command",
      row(OUTPUT_ROW_KINDS.CLI_COMMAND),
      HISTORY_EVENT_KINDS.CLI_COMMAND,
    ],
    [
      "a script command",
      row(OUTPUT_ROW_KINDS.SCRIPT_COMMAND, {
        scriptSource: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
      }),
      HISTORY_EVENT_KINDS.SCRIPT,
    ],
    [
      "a pre-condition's output",
      row(OUTPUT_ROW_KINDS.SCRIPT_OUTPUT, {
        scriptSource: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
      }),
      HISTORY_EVENT_KINDS.PRE_CONDITION,
    ],
    [
      "an end-condition verdict",
      row(OUTPUT_ROW_KINDS.SCRIPT_VERDICT, {
        scriptSource: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
      }),
      HISTORY_EVENT_KINDS.END_CONDITION,
    ],
    [
      "a script row with no recorded source",
      row(OUTPUT_ROW_KINDS.SCRIPT_OUTPUT),
      HISTORY_EVENT_KINDS.SCRIPT,
    ],
    [
      "an info status",
      status(STATUS_MESSAGE_SEVERITY.INFO),
      HISTORY_EVENT_KINDS.STATUS,
    ],
    ["an error status", status(STATUS_MESSAGE_SEVERITY.ERROR), undefined],
    ["an error", row(OUTPUT_ROW_KINDS.ERROR), undefined],
    ["an approval", row(OUTPUT_ROW_KINDS.HEADLESS_APPROVAL), undefined],
    ["an anchor", row(OUTPUT_ROW_KINDS.STEP_ANCHOR), undefined],
    ["a hidden step", row(OUTPUT_ROW_KINDS.STEP_HIDDEN), undefined],
    ["a stub", row(OUTPUT_ROW_KINDS.FILTERED_RUN), undefined],
    ["a final-step label", row(OUTPUT_ROW_KINDS.FINAL_STEP_LABEL), undefined],
    [
      "a parallel header",
      row(OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER),
      undefined,
    ],
    ["a CLI header", row(OUTPUT_ROW_KINDS.CLI_HEADER), undefined],
    [
      "an attempt summary",
      row(OUTPUT_ROW_KINDS.ATTEMPT_GROUP_SUMMARY),
      undefined,
    ],
    ["a stats row", row(OUTPUT_ROW_KINDS.STATS), undefined],
    [
      "a sub-workflow header",
      row(OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER),
      undefined,
    ],
    [
      "a sub-workflow child",
      row(OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD),
      undefined,
    ],
    [
      "a sub-workflow output label",
      row(OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL),
      undefined,
    ],
    [
      "a sub-workflow live window",
      row(OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW),
      undefined,
    ],
  ])("classifies %s", (_name, input, expected) => {
    expect(outputRowEventKind(input)).toBe(expected);
  });

  it("classifies a standalone tool result by its call, else as a tool", () => {
    const kinds = indexToolCallKinds([
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: { command: "ls", toolCallId: "bash-1" },
      },
      {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: { path: "a.ts", toolCallId: "edit-1" },
      },
      {
        type: CLI_EVENT_TYPES.TOOL_RESULT,
        data: { toolCallId: "orphan", result: { success: true } },
      },
    ]);
    const result = (toolCallId: string) =>
      eventRow({
        type: CLI_EVENT_TYPES.TOOL_RESULT,
        data: { toolCallId, result: { success: true, output: "ok" } },
      });
    const lookup = (id: string) => kinds.get(id);
    expect(outputRowEventKind(result("bash-1"), lookup)).toBe(
      HISTORY_EVENT_KINDS.BASH
    );
    expect(outputRowEventKind(result("edit-1"), lookup)).toBe(
      HISTORY_EVENT_KINDS.FILE_EDIT
    );
    expect(outputRowEventKind(result("orphan"), lookup)).toBe(
      HISTORY_EVENT_KINDS.TOOL
    );
    expect(outputRowEventKind(result("bash-1"))).toBe(HISTORY_EVENT_KINDS.TOOL);
  });

  it("recognizes a spawn card", () => {
    expect(isSubagentSpawnRow(spawnCard)).toBe(true);
    expect(
      isSubagentSpawnRow(
        eventRow({
          type: CLI_EVENT_TYPES.TOOL_CALL,
          data: { id: "t", name: "Read", parameters: {} },
        })
      )
    ).toBe(false);
  });
});
