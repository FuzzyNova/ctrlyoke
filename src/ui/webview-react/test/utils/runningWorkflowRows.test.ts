import { describe, expect, it } from "vitest";
import { withoutFoldedChildRuns } from "@utils/runningWorkflowRows";
import type { RunRef, WorkflowKey } from "@root/types/CtrlYokeTypes";

const key = (value: string) => value as WorkflowKey;
const ref = (value: string) => value as RunRef;

describe("withoutFoldedChildRuns", () => {
  const parent = { id: "parent", workflowKey: key("p"), runRef: ref("r1") };
  const child = {
    id: "child",
    rootRun: { workflowKey: key("p"), runRef: ref("r1") },
  };
  const grandchild = {
    id: "grandchild",
    rootRun: { workflowKey: key("p"), runRef: ref("r1") },
  };

  it("folds every descendant into its root run's row", () => {
    expect(
      withoutFoldedChildRuns([child, parent, grandchild]).map((s) => s.id)
    ).toEqual(["parent"]);
  });

  it("keeps a child whose root run has no row, so it is never invisible", () => {
    const otherRun = { id: "other", workflowKey: key("p"), runRef: ref("r2") };
    expect(withoutFoldedChildRuns([otherRun, child]).map((s) => s.id)).toEqual([
      "other",
      "child",
    ]);
  });

  it("keeps a Test run, which is a run of its own", () => {
    const testRun = {
      id: "test",
      workflowKey: key("t"),
      runRef: ref("r1"),
      testRunOf: { workflowKey: key("p"), inlinePath: "p2" },
    };
    expect(withoutFoldedChildRuns([parent, testRun]).map((s) => s.id)).toEqual([
      "parent",
      "test",
    ]);
  });
});
