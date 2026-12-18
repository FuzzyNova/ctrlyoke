import * as assert from "assert";
import { suite, test } from "mocha";
import type {
  PromptFile,
  WorkingFile,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  PARALLEL_GROUP_ADMISSION,
  PROMPT_TERMINAL_STATUS,
  RUN_CONTINUATION_ACTIONS,
} from "../../types/DashboardConstants";
import {
  assertExecutedChildStepsUnchanged,
  assertInlineIdsPreserved,
  assertOnlyAddressedBodyChanged,
  lockedStartedChildRootKeys,
} from "../../core/orchestration/ChildDefinitionTransaction";
import { ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION } from "../../core/RootDefinitionAdoption";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../../types/SubWorkflowTypes";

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

suite("ChildDefinitionTransaction: settings locks", () => {
  test("uses the root adoption locks and adds file trust roots only for file children", () => {
    assert.deepStrictEqual(
      lockedStartedChildRootKeys(SUB_WORKFLOW_SOURCE_KINDS.INLINE),
      ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION
    );
    assert.deepStrictEqual(
      lockedStartedChildRootKeys(SUB_WORKFLOW_SOURCE_KINDS.FILE),
      new Set([
        ...ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION,
        "trustedExternalRoots",
      ])
    );
  });
});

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

    test("refuses giving an existing step another id", () => {
      const before = view([step("p1", { startedAt: 1 }), step("p2")]);
      const renamed = {
        prompt: "p2",
        _runtime: { stepId: "p9" },
      } as WorkflowStep;
      assert.throws(
        () =>
          assertInlineIdsPreserved(
            before,
            view([before.steps![0], renamed]),
            []
          ),
        /Step p2 .*cannot change its id to p9/
      );
    });

    test("refuses giving an existing group another id, or its id to another group", () => {
      const steps = [step("p1"), step("p2"), step("p3"), step("p4")];
      const before = view(steps, {
        parallelGroups: [
          { id: "g1", startIndex: 0, endIndex: 1, failFast: true },
        ],
      });
      assert.throws(
        () =>
          assertInlineIdsPreserved(
            before,
            view(steps, {
              parallelGroups: [
                { id: "g2", startIndex: 0, endIndex: 1, failFast: true },
              ],
            }),
            []
          ),
        /group g1 .*cannot change its id to g2/
      );
      assert.throws(
        () =>
          assertInlineIdsPreserved(
            before,
            view(steps, {
              parallelGroups: [
                { id: "g1", startIndex: 2, endIndex: 3, failFast: true },
              ],
            }),
            []
          ),
        /group id g1 .*cannot name a different group/
      );
      // Growing the same group keeps its id.
      assert.doesNotThrow(() =>
        assertInlineIdsPreserved(
          before,
          view(steps, {
            parallelGroups: [
              { id: "g1", startIndex: 0, endIndex: 2, failFast: true },
            ],
          }),
          []
        )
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

suite(
  "ChildDefinitionTransaction: assertExecutedChildStepsUnchanged (design §6.3)",
  () => {
    const completed = {
      startedAt: 1,
      completedAt: 2,
      terminalStatus: PROMPT_TERMINAL_STATUS.COMPLETED,
    };

    test("refuses changing a completed step's definition", () => {
      const before = view([step("p1", completed), step("p2")]);
      const edited = {
        ...before.steps![0],
        prompt: "rewritten",
      } as WorkflowStep;
      assert.throws(
        () =>
          assertExecutedChildStepsUnchanged(
            before,
            view([edited, step("p2")]),
            RUN_CONTINUATION_ACTIONS.EDIT
          ),
        /Cannot edit: step 1 of the child run has already run/
      );
      assert.doesNotThrow(() =>
        assertExecutedChildStepsUnchanged(
          before,
          view([
            step("p1", completed),
            { prompt: "p2 edited", _runtime: { stepId: "p2" } } as WorkflowStep,
          ]),
          RUN_CONTINUATION_ACTIONS.EDIT
        )
      );
    });

    test("treats the final step as run only once its pass started, not in the queue phase", () => {
      const finalStep = { prompt: "final" } as WorkflowStep;
      const changed = { prompt: "final changed" } as WorkflowStep;
      const inPhase = (phase: string) =>
        view([step("p1")], {
          finalStep,
          _runtime: {
            executionState: EXECUTION_STATES.RUNNING,
            finalStep: { phase, loopCount: 0 },
          },
        } as Partial<WorkingFile>);
      assert.doesNotThrow(() =>
        assertExecutedChildStepsUnchanged(
          inPhase(FINAL_STEP_PHASES.QUEUE),
          view([step("p1")], { finalStep: changed }),
          RUN_CONTINUATION_ACTIONS.EDIT
        )
      );
      assert.throws(
        () =>
          assertExecutedChildStepsUnchanged(
            inPhase(FINAL_STEP_PHASES.FINAL_STEP),
            view([step("p1")], { finalStep: changed }),
            RUN_CONTINUATION_ACTIONS.EDIT
          ),
        /final step has already run/
      );
    });
  }
);

suite(
  "ChildDefinitionTransaction: assertOnlyAddressedBodyChanged (design §6.3 check 1)",
  () => {
    function root(
      body: WorkflowStep[],
      sibling = "sibling",
      wrapperExtra: Record<string, unknown> = {}
    ): PromptFile {
      return {
        steps: [
          {
            type: "workflow",
            workflow: { steps: body },
            ...wrapperExtra,
            _runtime: { stepId: "p1", startedAt: 1 },
          },
          { prompt: sibling, _runtime: { stepId: "p2" } },
        ],
      } as PromptFile;
    }
    const body = [{ prompt: "c1" }, { prompt: "c2" }] as WorkflowStep[];

    test("accepts a change confined to the addressed wrapper's body", () => {
      assert.doesNotThrow(() =>
        assertOnlyAddressedBodyChanged(
          root(body),
          root([...body, { prompt: "c3" } as WorkflowStep]),
          ["p1"],
          RUN_CONTINUATION_ACTIONS.APPEND
        )
      );
    });

    test("refuses a transform result that touches a sibling root step", () => {
      assert.throws(
        () =>
          assertOnlyAddressedBodyChanged(
            root(body),
            root([...body, { prompt: "c3" } as WorkflowStep], "sibling edited"),
            ["p1"],
            RUN_CONTINUATION_ACTIONS.APPEND
          ),
        /Cannot append child run: the change reaches outside its own definition/
      );
    });

    test("refuses a change to the addressed wrapper's own keys", () => {
      assert.throws(
        () =>
          assertOnlyAddressedBodyChanged(
            root(body),
            root(body, "sibling", { name: "renamed" }),
            ["p1"],
            RUN_CONTINUATION_ACTIONS.EDIT
          ),
        /reaches outside its own definition/
      );
    });
  }
);
