import * as assert from "assert";
import { suite, test } from "mocha";
import type { WorkingFile, WorkflowStep } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  PARALLEL_GROUP_ADMISSION,
} from "../../types/DashboardConstants";
import { assertInlineIdsPreserved } from "../../core/orchestration/ChildDefinitionTransaction";

function step(id: string, runtime: Record<string, unknown> = {}): WorkflowStep {
  return {
    prompt: id,
    _runtime: { stepId: id, ...runtime },
  } as WorkflowStep;
}

function view(
  steps: WorkflowStep[],
  extra: Partial<WorkingFile> = {}
): WorkingFile {
  return {
    steps,
    parallelGroups: [],
    ...extra,
    _runtime: {
      executionState: EXECUTION_STATES.RUNNING,
      ...extra._runtime,
    },
  } as WorkingFile;
}

suite(
  "ChildDefinitionTransaction: assertInlineIdsPreserved (design §6.3)",
  () => {
    test("accepts an append that keeps every id", () => {
      const before = view([step("p1", { startedAt: 1 }), step("p2")]);
      const after = view([...before.steps!, step("p3")]);
      assert.doesNotThrow(() => assertInlineIdsPreserved(before, after, []));
    });

    test("refuses to drop a step that holds runtime", () => {
      const before = view([step("p1", { startedAt: 1 }), step("p2")]);
      assert.throws(
        () => assertInlineIdsPreserved(before, view([step("p2")]), []),
        /p1 .*holds runtime/
      );
    });

    test("allows removing a step with no runtime", () => {
      const before = view([step("p1", { startedAt: 1 }), step("p2")]);
      assert.doesNotThrow(() =>
        assertInlineIdsPreserved(
          before,
          view([step("p1", { startedAt: 1 })]),
          []
        )
      );
    });

    test("refuses a duplicate or missing id", () => {
      const before = view([step("p1")]);
      assert.throws(
        () =>
          assertInlineIdsPreserved(before, view([step("p1"), step("p1")]), []),
        /share an id/
      );
      assert.throws(
        () =>
          assertInlineIdsPreserved(
            before,
            view([step("p1"), { prompt: "no id" } as WorkflowStep]),
            []
          ),
        /stable id/
      );
    });

    test("refuses a definition whose active parallel group is gone", () => {
      const runtime = {
        activeParallelGroup: {
          groupId: "inline-1",
          admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
        },
      } as WorkingFile["_runtime"];
      const before = view([step("p1", { startedAt: 1 }), step("p2")], {
        parallelGroups: [
          { id: "inline-1", startIndex: 0, endIndex: 1, failFast: true },
        ],
        _runtime: runtime,
      });
      assert.throws(
        () =>
          assertInlineIdsPreserved(
            before,
            view(before.steps!, { parallelGroups: [], _runtime: runtime }),
            []
          ),
        /inline-1 is missing/
      );
    });

    test("refuses to drop the step a recorded grandchild's directory names", () => {
      const before = view([step("p1"), step("p2")]);
      assert.throws(
        () => assertInlineIdsPreserved(before, view([step("p1")]), ["p2"]),
        /own child run p2/
      );
      assert.doesNotThrow(() =>
        assertInlineIdsPreserved(before, view([step("p1"), step("p2")]), [
          "p2",
          "final-1",
        ])
      );
    });
  }
);
