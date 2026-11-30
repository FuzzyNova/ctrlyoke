import * as assert from "assert";
import { suite, test } from "mocha";
import {
  bubbledChildState,
  buildRecentWorkflowTree,
  type RecentWorkflowTreeNode,
} from "../../utils/RecentWorkflowTree";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import type { WorkflowKey } from "../../types/CtrlYokeTypes";

function node(
  key: string,
  executionState: string,
  options: { parent?: string; at?: number } = {}
): RecentWorkflowTreeNode {
  return {
    address: { workflowKey: key as WorkflowKey },
    executionState,
    lastModifiedAt: options.at,
    ...(options.parent
      ? { parentLineage: { workflowKey: options.parent as WorkflowKey } }
      : {}),
  };
}

suite("RecentWorkflowTree", () => {
  test("nests children, hides them from the top level and lists live ones first", () => {
    const entries = [
      node("p", EXECUTION_STATES.IDLE),
      node("old", EXECUTION_STATES.COMPLETED, { parent: "p", at: 9 }),
      node("live", EXECUTION_STATES.RUNNING, { parent: "p", at: 1 }),
      node("newer", EXECUTION_STATES.COMPLETED, { parent: "p", at: 20 }),
      node("solo", EXECUTION_STATES.IDLE),
    ];
    const { topLevel, childrenOf } = buildRecentWorkflowTree(entries);

    assert.deepStrictEqual(
      topLevel.map((e) => e.address.workflowKey),
      ["p", "solo"]
    );
    assert.deepStrictEqual(
      childrenOf.get("p" as WorkflowKey)?.map((e) => e.address.workflowKey),
      ["live", "newer", "old"]
    );
  });

  test("a child whose parent is not in the list stays at the top level", () => {
    const { topLevel, childrenOf } = buildRecentWorkflowTree([
      node("orphan", EXECUTION_STATES.IDLE, { parent: "gone" }),
    ]);
    assert.strictEqual(topLevel.length, 1);
    assert.strictEqual(childrenOf.size, 0);
  });

  test("bubbles the most urgent descendant at any depth", () => {
    const { childrenOf } = buildRecentWorkflowTree([
      node("p", EXECUTION_STATES.IDLE),
      node("c", EXECUTION_STATES.RUNNING, { parent: "p" }),
      node("g", EXECUTION_STATES.ERROR, { parent: "c" }),
      node("q", EXECUTION_STATES.COMPLETED, { parent: "p" }),
    ]);
    const bubbled = bubbledChildState(childrenOf, "p" as WorkflowKey);
    assert.strictEqual(bubbled?.state, EXECUTION_STATES.ERROR);
    assert.strictEqual(bubbled?.waitingOnTerminal, false);
  });

  test("ranks paused above running and a waiting terminal above both", () => {
    const { childrenOf } = buildRecentWorkflowTree([
      node("p", EXECUTION_STATES.IDLE),
      node("a", EXECUTION_STATES.RUNNING, { parent: "p" }),
      node("b", EXECUTION_STATES.PAUSED, { parent: "p" }),
    ]);
    assert.strictEqual(
      bubbledChildState(childrenOf, "p" as WorkflowKey)?.state,
      EXECUTION_STATES.PAUSED
    );
    const waiting = bubbledChildState(
      childrenOf,
      "p" as WorkflowKey,
      (entry) => entry.address.workflowKey === ("a" as WorkflowKey)
    );
    assert.strictEqual(waiting?.state, EXECUTION_STATES.RUNNING);
    assert.strictEqual(waiting?.waitingOnTerminal, true);
  });

  test("quiet descendants bubble nothing", () => {
    const { childrenOf } = buildRecentWorkflowTree([
      node("p", EXECUTION_STATES.RUNNING),
      node("c", EXECUTION_STATES.COMPLETED, { parent: "p" }),
      node("d", EXECUTION_STATES.IDLE, { parent: "p" }),
    ]);
    assert.strictEqual(
      bubbledChildState(childrenOf, "p" as WorkflowKey),
      undefined
    );
  });
});
