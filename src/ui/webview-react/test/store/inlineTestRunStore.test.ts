import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import { MESSAGE_TYPES } from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { InlineViewAddress } from "@root/types/CtrlYokeTypes";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";

vi.mock("@messaging/sendMessage", () => ({ sendMessage: vi.fn() }));

const address = (segment: string): InlineViewAddress => ({
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: {
    workflowKey: "parent" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
  },
  inlinePath: [segment],
});

function load(at: InlineViewAddress, workflowKey: string, runIds: number[]) {
  const store = useInlineTestRunStore.getState();
  store.requestRuns(at);
  const list = Object.entries(useInlineTestRunStore.getState().runLists).find(
    ([key]) => key.endsWith(at.inlinePath[0])
  )![1];
  store.resolveRuns({
    type: MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED,
    requestId: list.requestId,
    address: at,
    workflowKey: workflowKey as never,
    runs: runIds.map((runId) => ({
      summary: { runRef: `run-${runId}`, runId } as unknown as RunSummary,
      label: "Test run",
      crumbLabel: `Test run #${runId}`,
    })),
  } as never);
}

function runIdsOf(segment: string): number[] {
  const list = Object.entries(useInlineTestRunStore.getState().runLists).find(
    ([key]) => key.endsWith(segment)
  )![1];
  return list.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED
    ? list.runs.map((run) => run.summary.runId)
    : [];
}

beforeEach(() => {
  useInlineTestRunStore.getState().reset();
});

describe("inlineTestRunStore.dropRuns", () => {
  it("removes one deleted run from the list of its lineage only", () => {
    load(address("a"), "test-a", [2, 1]);
    load(address("b"), "test-b", [1]);

    useInlineTestRunStore
      .getState()
      .dropRuns("test-a" as never, "run-1" as never);

    expect(runIdsOf("a")).toEqual([2]);
    expect(runIdsOf("b")).toEqual([1]);
  });

  it("empties the list when every run of the lineage is deleted", () => {
    load(address("a"), "test-a", [2, 1]);
    useInlineTestRunStore.getState().dropRuns("test-a" as never);
    expect(runIdsOf("a")).toEqual([]);
  });

  it("leaves the store untouched for a lineage no list holds", () => {
    load(address("a"), "test-a", [1]);
    const before = useInlineTestRunStore.getState().runLists;
    useInlineTestRunStore
      .getState()
      .dropRuns("parent" as never, "run-1" as never);
    expect(useInlineTestRunStore.getState().runLists).toBe(before);
  });
});
