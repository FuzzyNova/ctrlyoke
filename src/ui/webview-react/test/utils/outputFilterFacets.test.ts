import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@store/workflowStore";
import {
  computeMessageFacets,
  computeOutputFilterFacets,
  subagentAncestorKeys,
} from "@utils/outputFilterFacets";
import { childOutputKey } from "@utils/outputRows";
import type { OutputMessage } from "@utils/outputProjection";
import { CLI_EVENT_TYPES } from "@/types/cliEvents";
import { EXECUTION_STATES, FINAL_STEP_PHASES } from "@/types/messages";
import {
  HISTORY_EVENT_KINDS,
  SCRIPT_OUTPUT_SOURCES,
  STATUS_MESSAGE_SEVERITY,
  SUBAGENT_SPAWN_STATES,
} from "@root/types/DashboardConstants";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import { subagentGroupKey } from "@root/utils/SubagentAttribution";

const steps = [
  { name: "Analyze" },
  { name: "Review" },
  { name: "Lane", _runtime: { stepId: "lane" } },
] as unknown as WorkflowStep[];

const A = { parentToolCallId: "spawn", agentId: "a" };
const B = { parentToolCallId: "spawn", agentId: "b" };
const NESTED = { parentToolCallId: "nested" };

const withSub = (event: CliEvent, subagent?: CliEvent["subagent"]) =>
  subagent ? { ...event, subagent } : event;
const text = (value: string, subagent?: CliEvent["subagent"]): CliEvent =>
  withSub({ type: CLI_EVENT_TYPES.TEXT, data: { text: value } }, subagent);
const bash = (command: string, subagent?: CliEvent["subagent"]): CliEvent =>
  withSub({ type: CLI_EVENT_TYPES.BASH_COMMAND, data: { command } }, subagent);
const spawn = (): CliEvent => ({
  type: CLI_EVENT_TYPES.TOOL_CALL,
  data: {
    id: "spawn",
    name: "task",
    parameters: {},
    subagentSpawn: {
      description: "Workers",
      children: [
        { agentId: "a", label: "Alpha" },
        { agentId: "b", label: "Beta" },
      ],
      state: SUBAGENT_SPAWN_STATES.COMPLETED,
    },
  },
});
const nestedSpawn = (): CliEvent => ({
  type: CLI_EVENT_TYPES.TOOL_CALL,
  data: {
    id: "nested",
    name: "task",
    parameters: {},
    subagentSpawn: {
      description: "Nested",
      state: SUBAGENT_SPAWN_STATES.RUNNING,
    },
  },
  subagent: A,
});

function cliMessage(events: CliEvent[], stepIndex: number): OutputMessage {
  return {
    type: "cli",
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: stepIndex },
    timestamp: 1000,
    attemptIndex: 0,
    runIndex: 0,
    data: {
      structured: { events, metadata: {} },
      elapsed: 1,
      isStreaming: false,
    },
  } as OutputMessage;
}

function rawMessage(
  fields: Record<string, unknown>,
  data: Record<string, unknown>,
  stepIndex = 0
): OutputMessage {
  return {
    type: "cli",
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: stepIndex },
    timestamp: 1000,
    attemptIndex: 0,
    runIndex: 0,
    data: { elapsed: 1, isStreaming: false, ...data },
    ...fields,
  } as OutputMessage;
}

function statusMessage(severity: string, stepIndex = 0): OutputMessage {
  return {
    type: "status",
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: stepIndex },
    timestamp: 1000,
    data: { message: "note", severity, timestamp: "", timestampMs: 1000 },
  } as OutputMessage;
}

describe("computeOutputFilterFacets", () => {
  describe("rows that are not structured events", () => {
    const kindTotal = (
      messages: OutputMessage[],
      kind: (typeof HISTORY_EVENT_KINDS)[keyof typeof HISTORY_EVENT_KINDS]
    ) =>
      computeOutputFilterFacets({ allMessages: messages, steps }).kinds.get(
        kind
      )?.total ?? 0;

    it("counts a prompt and a CLI command line once per attempt", () => {
      const slice = (sequence: number) =>
        rawMessage(
          {
            prompt: "do it",
            isActivity: true,
            activityKey: `a${sequence}`,
            activityEvents: [text("x")],
          },
          { cliCommand: "claude -p", structured: { events: [], metadata: {} } }
        );
      const messages = [slice(1), slice(2)];
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.PROMPT)).toBe(1);
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.CLI_COMMAND)).toBe(1);
    });

    it("counts a plain response with no structured events", () => {
      const messages = [rawMessage({}, { response: "hello" })];
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.RESPONSE)).toBe(1);
    });

    it("does not count an empty plain response", () => {
      expect(
        kindTotal(
          [rawMessage({}, { response: "" })],
          HISTORY_EVENT_KINDS.RESPONSE
        )
      ).toBe(0);
    });

    it("counts a script's command, output and verdict under its source's kind", () => {
      const messages = [
        rawMessage(
          { prompt: "ignored for scripts" },
          {
            source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
            cliCommand: "node check.js",
            response: "ok",
            scriptVerdict: { passed: true },
          }
        ),
      ];
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.END_CONDITION)).toBe(3);
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.PROMPT)).toBe(0);
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.SCRIPT)).toBe(0);
    });

    it("counts a plain script step under Script", () => {
      const messages = [
        rawMessage(
          {},
          { source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "out" }
        ),
      ];
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.SCRIPT)).toBe(1);
    });

    it("counts non-error status lines only", () => {
      const messages = [
        statusMessage(STATUS_MESSAGE_SEVERITY.INFO),
        statusMessage(STATUS_MESSAGE_SEVERITY.ERROR),
      ];
      expect(kindTotal(messages, HISTORY_EVENT_KINDS.STATUS)).toBe(1);
    });

    it("counts an aggregate once when an activity superseded it", () => {
      const aggregate = rawMessage(
        { prompt: "p" },
        { response: "all of it", cliCommand: "claude" }
      );
      const activity = rawMessage(
        { isActivity: true, activityKey: "k", activityText: "part" },
        {}
      );
      const facets = computeOutputFilterFacets({
        allMessages: [aggregate, activity],
        steps,
      });
      expect(facets.kinds.get(HISTORY_EVENT_KINDS.RESPONSE)?.total).toBe(1);
    });

    it("counts per step target", () => {
      const facets = computeOutputFilterFacets({
        allMessages: [
          rawMessage({}, { response: "a" }, 0),
          rawMessage({}, { response: "b" }, 1),
        ],
        steps,
      });
      expect(facets.kinds.get(HISTORY_EVENT_KINDS.RESPONSE)?.byTarget).toEqual(
        new Map([
          ["queue:0", 1],
          ["queue:1", 1],
        ])
      );
    });
  });

  it("counts kinds overall and per step target", () => {
    const facets = computeOutputFilterFacets({
      allMessages: [
        cliMessage([text("a"), bash("ls"), bash("pwd")], 0),
        cliMessage([text("b")], 1),
      ],
      steps,
    });

    expect(facets.kinds.get(HISTORY_EVENT_KINDS.RESPONSE)).toEqual({
      total: 2,
      byTarget: new Map([
        ["queue:0", 1],
        ["queue:1", 1],
      ]),
    });
    expect(facets.kinds.get(HISTORY_EVENT_KINDS.BASH)?.total).toBe(2);
    expect(facets.kinds.has(HISTORY_EVENT_KINDS.THINKING)).toBe(false);
  });

  it("counts a standalone tool result under its call's kind", () => {
    const facets = computeOutputFilterFacets({
      allMessages: [
        cliMessage(
          [
            {
              type: CLI_EVENT_TYPES.BASH_COMMAND,
              data: { command: "ls", toolCallId: "b1" },
            },
          ] as unknown as CliEvent[],
          0
        ),
        // Its call is in another message, so normalization cannot merge them.
        cliMessage(
          [
            {
              type: CLI_EVENT_TYPES.TOOL_RESULT,
              data: { toolCallId: "b1", result: "ok" },
            },
          ] as unknown as CliEvent[],
          0
        ),
      ],
      steps,
    });

    expect(facets.kinds.get(HISTORY_EVENT_KINDS.BASH)?.total).toBe(2);
    expect(facets.kinds.has(HISTORY_EVENT_KINDS.TOOL)).toBe(false);
  });

  it("lists subagents in spawn order with handles, depth, state and rows", () => {
    const facets = computeOutputFilterFacets({
      allMessages: [
        cliMessage(
          [
            spawn(),
            nestedSpawn(),
            bash("ls", A),
            text("hi", A),
            bash("pwd", B),
            bash("deep", NESTED),
          ],
          1
        ),
      ],
      steps,
    });

    expect(
      facets.subagents.map(
        ({ name, handle, depth, state, rowCount, targetKey }) => ({
          name,
          handle,
          depth,
          state,
          rowCount,
          targetKey,
        })
      )
    ).toEqual([
      {
        name: "Alpha",
        handle: "Step 2 · #1",
        depth: 1,
        state: SUBAGENT_SPAWN_STATES.COMPLETED,
        rowCount: 2,
        targetKey: "queue:1",
      },
      {
        name: "Beta",
        handle: "Step 2 · #2",
        depth: 1,
        state: SUBAGENT_SPAWN_STATES.COMPLETED,
        rowCount: 1,
        targetKey: "queue:1",
      },
      {
        name: "Nested",
        handle: "Step 2 · #1.1",
        depth: 2,
        state: SUBAGENT_SPAWN_STATES.RUNNING,
        rowCount: 1,
        targetKey: "queue:1",
      },
    ]);
    expect(facets.subagents[0].groupKey).toBe(subagentGroupKey(A));
    // Spawn cards are headers: they are in no kind's count.
    expect(facets.kinds.has(HISTORY_EVENT_KINDS.TOOL)).toBe(false);
  });

  it("names the attempt that holds each subagent's spawn card", () => {
    const spawnIn = (attemptIndex: number, id: string) => ({
      ...cliMessage(
        [
          {
            type: CLI_EVENT_TYPES.TOOL_CALL,
            data: {
              id,
              name: "Agent",
              parameters: {},
              subagentSpawn: { description: id },
            },
          } as CliEvent,
        ],
        0
      ),
      attemptIndex,
    });
    const facets = computeMessageFacets({
      allMessages: [spawnIn(0, "early"), spawnIn(1, "late")],
    });

    expect(facets.subagents.map((item) => item.attemptKey)).toEqual([
      "queue:0:run0:attempt0",
      "queue:0:run0:attempt1",
    ]);
  });

  it("describes a child attempt by the key the row builder uses", () => {
    const child: ChildRunRowData = {
      attemptsTruncated: false,
      child: { segment: "lane", attempt: 2 },
      stepId: "lane",
      name: "Lane workflow",
      executionState: EXECUTION_STATES.RUNNING,
      stepsRun: 1,
      stepCount: 2,
      descendantCount: 0,
    };
    const facets = computeOutputFilterFacets({
      allMessages: [cliMessage([text("a")], 0)],
      steps,
      childRunRows: [child],
    });

    expect(facets.childAttempts[0].key).toBe(childOutputKey("queue:2", child));
    expect(facets.childAttempts).toEqual([
      expect.objectContaining({
        key: expect.stringMatching(/^queue:2:child:/),
        stepHandle: "Step 3",
        name: "Lane workflow",
        attempt: 2,
        state: EXECUTION_STATES.RUNNING,
      }),
    ]);
  });

  it("exposes the ordinal and step label, and finds ancestors by ordinal", () => {
    const facets = computeOutputFilterFacets({
      allMessages: [
        cliMessage([spawn(), nestedSpawn(), bash("deep", NESTED)], 1),
      ],
      steps,
    });
    const nested = facets.subagents.find((item) => item.name === "Nested");
    const alpha = facets.subagents.find((item) => item.name === "Alpha");
    expect(nested).toMatchObject({ ordinal: "1.1", stepLabel: "Step 2" });
    expect(subagentAncestorKeys(facets.subagents, nested!)).toEqual([
      alpha!.groupKey,
    ]);
    expect(subagentAncestorKeys(facets.subagents, alpha!)).toEqual([]);
  });

  it("is a function of messages alone, so a filter cannot change it", () => {
    const messages = [cliMessage([text("a"), bash("ls")], 0)];
    const first = computeOutputFilterFacets({ allMessages: messages, steps });
    const second = computeOutputFilterFacets({ allMessages: messages, steps });
    expect(second).toEqual(first);
  });
});
