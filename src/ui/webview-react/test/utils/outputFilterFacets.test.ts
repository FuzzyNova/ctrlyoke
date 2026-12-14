import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@store/workflowStore";
import { computeOutputFilterFacets } from "@utils/outputFilterFacets";
import type { OutputMessage } from "@utils/outputProjection";
import { CLI_EVENT_TYPES } from "@/types/cliEvents";
import { EXECUTION_STATES, FINAL_STEP_PHASES } from "@/types/messages";
import {
  HISTORY_EVENT_KINDS,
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

describe("computeOutputFilterFacets", () => {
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

  it("is a function of messages alone, so a filter cannot change it", () => {
    const messages = [cliMessage([text("a"), bash("ls")], 0)];
    const first = computeOutputFilterFacets({ allMessages: messages, steps });
    const second = computeOutputFilterFacets({ allMessages: messages, steps });
    expect(second).toEqual(first);
  });
});
