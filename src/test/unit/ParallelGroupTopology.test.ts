import * as assert from "assert";
import { executionStepText } from "../helpers/stepAssertions";
import { suite, test } from "mocha";
import { getEffectiveParallelGroupWidth } from "../../types/DashboardConstants";
import {
  appendParallelGroupMember,
  appendParallelGroupMembers,
  groupParallelGroupSteps,
  insertParallelGroupStep,
  insertParallelGroupSteps,
  insertParallelGroupTopology,
  normalizeParallelGroupTopology,
  reorderParallelGroupSteps,
  reorderParallelGroupPendingSteps,
  snapParallelGroupIndex,
  ungroupParallelGroup,
  unwrapParallelGroup,
  validateParallelGroupTopology,
  deleteParallelGroupSteps,
  getParallelSiblingReferenceErrors,
  PARALLEL_GROUP_INSERT_POSITIONS,
  flattenParallelItems,
  promoteStepToParallelGroup,
  resolveParallelGroupInsertIndex,
  type ParallelGroupTopology,
} from "../../core/ParallelGroupTopology";
import {
  PARALLEL_GROUP_INSERT_RELOCATION_KINDS,
  PROMPT_TERMINAL_STATUS,
} from "../../types/DashboardConstants";
import type { WorkflowStep } from "../../types/CtrlYokeTypes";

const step = (name: string): WorkflowStep => ({ prompt: name });

/** A member the executor has already claimed: an immutable absolute-index anchor. */
const startedStep = (name: string): WorkflowStep => ({
  prompt: name,
  _runtime: { stepId: `id-${name}`, startedAt: 1 },
});

/**
 * Live group `g1` spanning indices 1-3 whose named members have been claimed.
 * Mirrors the shape the executor sees mid-fan-out, where `currentIndex` is
 * still pinned at the group's `startIndex`.
 */
function liveGroupTopology(
  started: string[] = ["b"],
  steps = ["a", "b", "c", "d", "e"],
  parallelGroups = [{ id: "g1", startIndex: 1, endIndex: 3, failFast: true }]
): ParallelGroupTopology {
  return {
    steps: steps.map((name) =>
      started.includes(name) ? startedStep(name) : step(name)
    ),
    parallelGroups,
  };
}

function topology(
  steps = ["a", "b", "c", "d", "e"],
  parallelGroups = [{ id: "g1", startIndex: 1, endIndex: 3, failFast: true }]
): ParallelGroupTopology {
  return {
    steps: steps.map(step),
    parallelGroups,
  };
}

function ranges(value: ParallelGroupTopology): string {
  return value.parallelGroups
    .map((group) => `${group.id}:${group.startIndex}-${group.endIndex}`)
    .join(",");
}

function names(value: ParallelGroupTopology): string[] {
  return value.steps.map((item) => executionStepText(item));
}

suite("ParallelGroupTopology", () => {
  suite("parallel sibling references", () => {
    const groups = [{ id: "g", startIndex: 0, endIndex: 1, failFast: true }];

    test("ignores step references inside inline code", () => {
      assert.deepStrictEqual(
        getParallelSiblingReferenceErrors(
          [step("Explain `$step:2`"), step("other")],
          groups
        ),
        []
      );
    });

    test("ignores step references inside fenced code", () => {
      assert.deepStrictEqual(
        getParallelSiblingReferenceErrors(
          [step("Example:\n```\n$step:2\n```"), step("other")],
          groups
        ),
        []
      );
    });

    test("ignores a $parent: step number, which is not a sibling", () => {
      assert.deepStrictEqual(
        getParallelSiblingReferenceErrors(
          [
            step("Use $parent:step:2 and $parent:step:summary:1"),
            step("other"),
          ],
          groups
        ),
        []
      );
    });

    test("rejects an unmasked sibling reference in the prompt", () => {
      assert.deepStrictEqual(
        getParallelSiblingReferenceErrors(
          [step("Use $step:2"), step("other")],
          groups
        ),
        [
          "Step 1: Inline priorContext reference 2 cannot target a sibling in parallel group (steps 1, 2)",
        ]
      );
    });

    test("checks retry prompt references", () => {
      assert.match(
        getParallelSiblingReferenceErrors(
          [
            {
              prompt: "first",
              endCondition: { script: "", retryPrompt: "Use $step:2" },
            },
            step("other"),
          ],
          groups
        )[0],
        /Inline priorContext reference 2/
      );
    });
  });

  test("clamps effective group width to one when fan-out is explicitly disabled", () => {
    assert.strictEqual(getEffectiveParallelGroupWidth(12, false), 1);
  });

  test("uses the configured width when fan-out is enabled", () => {
    assert.strictEqual(getEffectiveParallelGroupWidth(12, true), 12);
  });

  suite("validation", () => {
    test("accepts empty, sorted, non-overlapping groups", () => {
      assert.doesNotThrow(() =>
        validateParallelGroupTopology({
          steps: [step("a"), step("b"), step("c"), step("d")],
          parallelGroups: [
            { id: "a", startIndex: 0, endIndex: 1, failFast: true },
            { id: "b", startIndex: 2, endIndex: 3, failFast: false },
          ],
        })
      );
    });

    for (const invalid of [
      {
        steps: [step("a")],
        parallelGroups: [
          { id: "g", startIndex: 0, endIndex: 0, failFast: true },
        ],
      },
      {
        steps: [step("a"), step("b")],
        parallelGroups: [
          { id: "g", startIndex: -1, endIndex: 1, failFast: true },
        ],
      },
      {
        steps: [step("a"), step("b")],
        parallelGroups: [
          { id: "g", startIndex: 0, endIndex: 2, failFast: true },
        ],
      },
      {
        steps: [step("a"), step("b"), step("c")],
        parallelGroups: [
          { id: "a", startIndex: 0, endIndex: 1, failFast: true },
          { id: "b", startIndex: 1, endIndex: 2, failFast: true },
        ],
      },
      {
        steps: [step("a"), step("b"), step("c"), step("d")],
        parallelGroups: [
          { id: "b", startIndex: 2, endIndex: 3, failFast: true },
          { id: "a", startIndex: 0, endIndex: 1, failFast: true },
        ],
      },
      {
        steps: [step("a"), step("b"), step("c"), step("d")],
        parallelGroups: [
          { id: "g", startIndex: 0, endIndex: 1, failFast: true },
          { id: "g", startIndex: 2, endIndex: 3, failFast: false },
        ],
      },
    ]) {
      test(`rejects ${JSON.stringify(invalid.parallelGroups)}`, () => {
        assert.throws(() => validateParallelGroupTopology(invalid));
      });
    }

    test("normalizes missing groups without sharing arrays", () => {
      const input = { steps: [step("a")], parallelGroups: undefined };
      const result = normalizeParallelGroupTopology(input);
      assert.deepStrictEqual(result.parallelGroups, []);
      assert.notStrictEqual(result.steps, input.steps);
    });

    test("assigns an id and default fail-fast policy during normalization", () => {
      const result = normalizeParallelGroupTopology({
        steps: [step("a"), step("b")],
        parallelGroups: [{ startIndex: 0, endIndex: 1 }],
      });
      assert.match(result.parallelGroups[0].id, /^[0-9a-f-]{36}$/);
      assert.strictEqual(result.parallelGroups[0].failFast, true);
    });
  });

  suite("flattening", () => {
    test("flattens a flat-only batch", () => {
      const result = flattenParallelItems([step("a"), step("b")]);

      assert.deepStrictEqual(names(result.topology), ["a", "b"]);
      assert.deepStrictEqual(result.topology.parallelGroups, []);
      assert.strictEqual(result.itemCount, 2);
      assert.strictEqual(result.stepCount, 2);
    });

    test("flattens one container and defaults fail-fast", () => {
      const result = flattenParallelItems([
        { parallel: [step("a"), step("b")] },
      ]);

      assert.deepStrictEqual(names(result.topology), ["a", "b"]);
      assert.strictEqual(result.topology.parallelGroups.length, 1);
      assert.strictEqual(result.topology.parallelGroups[0].startIndex, 0);
      assert.strictEqual(result.topology.parallelGroups[0].endIndex, 1);
      assert.strictEqual(result.topology.parallelGroups[0].failFast, true);
    });

    test("preserves mixed batch order and relative ranges", () => {
      const result = flattenParallelItems([
        step("before"),
        {
          parallel: [step("first"), step("second")],
          failFast: false,
        },
        step("after"),
      ]);

      assert.deepStrictEqual(names(result.topology), [
        "before",
        "first",
        "second",
        "after",
      ]);
      assert.deepStrictEqual(result.topology.parallelGroups, [
        {
          id: result.topology.parallelGroups[0].id,
          startIndex: 1,
          endIndex: 2,
          failFast: false,
        },
      ]);
      assert.strictEqual(result.itemCount, 3);
      assert.strictEqual(result.stepCount, 4);
    });

    test("generates unique ids for multiple containers", () => {
      const result = flattenParallelItems([
        { parallel: [step("a"), step("b")] },
        { parallel: [step("c"), step("d")] },
      ]);
      const ids = result.topology.parallelGroups.map((group) => group.id);

      assert.strictEqual(new Set(ids).size, ids.length);
    });

    for (const parallel of [[], [step("only")]]) {
      test(`rejects a container with ${parallel.length} members`, () => {
        assert.throws(
          () => flattenParallelItems([{ parallel }]),
          /at least two steps/
        );
      });
    }

    test("rejects nested containers", () => {
      assert.throws(
        () =>
          flattenParallelItems([
            {
              parallel: [
                step("outer"),
                {
                  parallel: [step("inner a"), step("inner b")],
                } as unknown as WorkflowStep,
              ],
            },
          ]),
        /nested parallel container/
      );
    });
  });

  suite("insertion and deletion", () => {
    test("appends a member, grows its group, and shifts later groups", () => {
      const anchored = startedStep("b");
      const input: ParallelGroupTopology = {
        steps: [
          step("a"),
          anchored,
          step("c"),
          step("d"),
          step("e"),
          step("f"),
          step("g"),
        ],
        parallelGroups: [
          { id: "g1", startIndex: 1, endIndex: 2, failFast: true },
          { id: "g2", startIndex: 5, endIndex: 6, failFast: false },
        ],
      };

      const result = appendParallelGroupMember(input, "g1", step("late"));

      assert.deepStrictEqual(names(result), [
        "a",
        "b",
        "c",
        "late",
        "d",
        "e",
        "f",
        "g",
      ]);
      assert.deepStrictEqual(result.parallelGroups, [
        { id: "g1", startIndex: 1, endIndex: 3, failFast: true },
        { id: "g2", startIndex: 6, endIndex: 7, failFast: false },
      ]);
      assert.strictEqual(result.steps[1], anchored);
      assert.deepStrictEqual(result.steps[1]._runtime, anchored._runtime);
    });

    test("batch appends shift later groups by the batch size", () => {
      const result = appendParallelGroupMembers(
        {
          steps: [
            step("a"),
            step("b"),
            step("c"),
            step("d"),
            step("e"),
            step("f"),
            step("g"),
          ],
          parallelGroups: [
            { id: "g1", startIndex: 1, endIndex: 2, failFast: true },
            { id: "g2", startIndex: 5, endIndex: 6, failFast: false },
          ],
        },
        "g1",
        [step("late-1"), step("late-2")]
      );

      assert.deepStrictEqual(names(result), [
        "a",
        "b",
        "c",
        "late-1",
        "late-2",
        "d",
        "e",
        "f",
        "g",
      ]);
      assert.strictEqual(ranges(result), "g1:1-4,g2:7-8");
    });

    test("reports relocation after an enclosing parallel group", () => {
      assert.deepStrictEqual(
        resolveParallelGroupInsertIndex(
          topology(),
          2,
          PARALLEL_GROUP_INSERT_POSITIONS.AFTER
        ),
        {
          requestedIndex: 2,
          insertedIndex: 4,
          relocation: {
            kind: PARALLEL_GROUP_INSERT_RELOCATION_KINDS.AFTER_PARALLEL_GROUP,
            groupId: "g1",
          },
        }
      );
    });

    test("reports an ordinary insertion without relocation", () => {
      assert.deepStrictEqual(
        resolveParallelGroupInsertIndex(
          topology(),
          5,
          PARALLEL_GROUP_INSERT_POSITIONS.AFTER
        ),
        { requestedIndex: 5, insertedIndex: 5 }
      );
    });

    test("moves an insertion inside a group after the group", () => {
      const result = insertParallelGroupStep(topology(), 2, step("x"));
      assert.deepStrictEqual(names(result), ["a", "b", "c", "d", "x", "e"]);
      assert.strictEqual(ranges(result), "g1:1-3");
    });

    test("moves a before insertion inside a group before the group", () => {
      const result = insertParallelGroupStep(
        topology(),
        2,
        step("x"),
        PARALLEL_GROUP_INSERT_POSITIONS.BEFORE
      );
      assert.deepStrictEqual(names(result), ["a", "x", "b", "c", "d", "e"]);
      assert.strictEqual(ranges(result), "g1:2-4");
    });

    test("shifts groups after an insertion and never mutates input", () => {
      const input = topology();
      const result = insertParallelGroupStep(input, 0, step("x"));
      assert.strictEqual(ranges(result), "g1:2-4");
      assert.strictEqual(ranges(input), "g1:1-3");
    });

    test("shifts later groups by the number of inserted steps", () => {
      const result = insertParallelGroupSteps(topology(), 0, [
        step("x"),
        step("y"),
        step("z"),
      ]);
      assert.deepStrictEqual(names(result), [
        "x",
        "y",
        "z",
        "a",
        "b",
        "c",
        "d",
        "e",
      ]);
      assert.strictEqual(ranges(result), "g1:4-6");
    });

    test("shifts a group when several steps land directly before it", () => {
      const result = insertParallelGroupSteps(topology(), 1, [
        step("x"),
        step("y"),
      ]);
      assert.deepStrictEqual(names(result), [
        "a",
        "x",
        "y",
        "b",
        "c",
        "d",
        "e",
      ]);
      assert.strictEqual(ranges(result), "g1:3-5");
    });

    test("shifts later groups by the incoming step count when pasting a topology", () => {
      const result = insertParallelGroupTopology(topology(), 0, {
        steps: [step("x"), step("y")],
        parallelGroups: [
          { id: "g2", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      assert.deepStrictEqual(names(result), [
        "x",
        "y",
        "a",
        "b",
        "c",
        "d",
        "e",
      ]);
      assert.deepStrictEqual(result.parallelGroups, [
        { id: "g2", startIndex: 0, endIndex: 1, failFast: false },
        { id: "g1", startIndex: 3, endIndex: 5, failFast: true },
      ]);
    });

    test("inserts a grouped tail without reversing its order", () => {
      const result = insertParallelGroupTopology(topology(), 5, {
        steps: [step("x"), step("y")],
        parallelGroups: [
          { id: "g2", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      assert.deepStrictEqual(names(result), [
        "a",
        "b",
        "c",
        "d",
        "e",
        "x",
        "y",
      ]);
      assert.deepStrictEqual(result.parallelGroups, [
        { id: "g1", startIndex: 1, endIndex: 3, failFast: true },
        { id: "g2", startIndex: 5, endIndex: 6, failFast: false },
      ]);
    });

    test("shrinks a group on deletion and unwraps a two-member group", () => {
      const result = deleteParallelGroupSteps(topology(), [2]);
      assert.strictEqual(ranges(result), "g1:1-2");
      const unwrapped = deleteParallelGroupSteps(result, [1]);
      assert.deepStrictEqual(unwrapped.parallelGroups, []);
    });

    test("shifts groups after a deletion", () => {
      const result = deleteParallelGroupSteps(topology(), [0]);
      assert.strictEqual(ranges(result), "g1:0-2");
    });
  });

  suite("reordering and grouping", () => {
    test("reorders members inside a group without changing its range", () => {
      const result = reorderParallelGroupSteps(topology(), 1, 3);
      assert.deepStrictEqual(names(result), ["a", "c", "d", "b", "e"]);
      assert.strictEqual(ranges(result), "g1:1-3");
    });

    test("moves a selected group as a block", () => {
      const result = reorderParallelGroupSteps(topology(), 2, 4);
      assert.deepStrictEqual(names(result), ["a", "e", "b", "c", "d"]);
      assert.strictEqual(ranges(result), "g1:2-4");
    });

    test("does not let an ungrouped step join a group during reorder", () => {
      const result = reorderParallelGroupSteps(topology(), 0, 2);
      assert.deepStrictEqual(names(result), ["b", "c", "d", "a", "e"]);
      assert.strictEqual(ranges(result), "g1:0-2");
    });

    test("reorders pending members while preserving the group", () => {
      const result = reorderParallelGroupPendingSteps(
        topology(),
        0,
        [0, 2, 1, 3, 4]
      );
      assert.deepStrictEqual(names(result), ["a", "c", "b", "d", "e"]);
      assert.strictEqual(ranges(result), "g1:1-3");
    });

    // The steps panel emits a whole-group drag as an ordinary pending
    // permutation whose `pendingGroups` range has simply moved with it.
    test("moves a whole pending group to a later slot", () => {
      const result = reorderParallelGroupPendingSteps(
        topology(),
        0,
        [0, 4, 1, 2, 3],
        [{ id: "g1", start: 2, end: 4, failFast: true }]
      );
      assert.deepStrictEqual(names(result), ["a", "e", "b", "c", "d"]);
      assert.strictEqual(ranges(result), "g1:2-4");
    });

    test("places an ungrouped step above a leading group", () => {
      const result = reorderParallelGroupPendingSteps(
        topology(
          ["a", "b", "c"],
          [{ id: "g1", startIndex: 0, endIndex: 1, failFast: true }]
        ),
        0,
        [2, 0, 1],
        [{ id: "g1", start: 1, end: 2, failFast: true }]
      );
      assert.deepStrictEqual(names(result), ["c", "a", "b"]);
      assert.strictEqual(ranges(result), "g1:1-2");
    });
    test("applies slice-relative group ranges and creates a new group", () => {
      const result = reorderParallelGroupPendingSteps(
        topology(),
        1,
        [2, 0, 1, 3],
        [{ start: 0, end: 1, failFast: false }]
      );
      assert.deepStrictEqual(names(result), ["a", "d", "b", "c", "e"]);
      assert.strictEqual(result.parallelGroups.length, 1);
      assert.strictEqual(result.parallelGroups[0].startIndex, 1);
      assert.strictEqual(result.parallelGroups[0].endIndex, 2);
      assert.strictEqual(result.parallelGroups[0].failFast, false);
      assert.match(result.parallelGroups[0].id, /^[0-9a-f-]{36}$/);
    });

    // Explicit pendingGroups state the new grouping, so a drag out of a group
    // is not rejected as "splitting" the old one.
    test("drags a member out of a group when pendingGroups is explicit", () => {
      const result = reorderParallelGroupPendingSteps(
        topology(),
        0,
        [0, 2, 3, 4, 1],
        [{ id: "g1", start: 1, end: 2, failFast: true }]
      );
      assert.deepStrictEqual(names(result), ["a", "c", "d", "e", "b"]);
      assert.strictEqual(ranges(result), "g1:1-2");
    });

    test("rejects an order-only reorder that splits a group", () => {
      assert.throws(
        () => reorderParallelGroupPendingSteps(topology(), 0, [0, 2, 3, 4, 1]),
        /split parallel group g1/
      );
    });

    test("ungroups an existing pending group when its range is omitted", () => {
      const result = reorderParallelGroupPendingSteps(
        topology(),
        0,
        [0, 1, 2, 3, 4],
        []
      );
      assert.deepStrictEqual(result.parallelGroups, []);
    });

    test("rejects moving a member out of a partially settled group", () => {
      const partiallySettled = {
        steps: [
          { prompt: "a", _runtime: { startedAt: 1, completedAt: 2 } },
          { prompt: "b" },
          { prompt: "c" },
          { prompt: "d" },
        ],
        parallelGroups: [
          { id: "settled", startIndex: 0, endIndex: 2, failFast: true },
        ],
      };
      assert.throws(
        () =>
          reorderParallelGroupPendingSteps(partiallySettled, 1, [0, 1, 2], []),
        /settled or in-flight/
      );
    });

    test("rejects changing membership of an in-flight group", () => {
      assert.throws(
        () =>
          reorderParallelGroupPendingSteps(
            topology(),
            1,
            [0, 1, 2, 3],
            [{ start: 0, end: 1, failFast: true }],
            true
          ),
        /settled or in-flight/
      );
    });

    test("creates, ungroups, and unwraps groups", () => {
      const created = groupParallelGroupSteps(
        { steps: [step("a"), step("b"), step("c")], parallelGroups: [] },
        0,
        1,
        false,
        "new"
      );
      assert.deepStrictEqual(created.parallelGroups, [
        { id: "new", startIndex: 0, endIndex: 1, failFast: false },
      ]);
      assert.deepStrictEqual(
        ungroupParallelGroup(created, "new").parallelGroups,
        []
      );
      assert.deepStrictEqual(
        unwrapParallelGroup(created, "new").parallelGroups,
        []
      );
    });

    test("promotes a started step into a non-fail-fast two-member group", () => {
      const running = startedStep("running");
      const input: ParallelGroupTopology = {
        steps: [running, step("after")],
        parallelGroups: [],
      };

      const result = promoteStepToParallelGroup(input, 0, step("late"));

      assert.deepStrictEqual(names(result), ["running", "late", "after"]);
      assert.deepStrictEqual(result.parallelGroups, [
        {
          id: result.parallelGroups[0].id,
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ]);
      assert.strictEqual(result.steps[0], running);
      assert.strictEqual(result.steps[0]._runtime?.stepId, "id-running");
      assert.deepStrictEqual(result.steps[0]._runtime, running._runtime);
    });

    test("promotion rejects a started non-anchor member", () => {
      assert.throws(
        () =>
          promoteStepToParallelGroup(
            {
              steps: [startedStep("running"), step("after")],
              parallelGroups: [],
            },
            0,
            startedStep("late")
          ),
        /started step while creating a parallel group/
      );
    });

    test("grouping without the opt-in still rejects a started step", () => {
      assert.throws(
        () =>
          groupParallelGroupSteps(
            {
              steps: [startedStep("running"), step("late")],
              parallelGroups: [],
            },
            0,
            1
          ),
        /started step while creating a parallel group/
      );
    });

    test("append operations reject settled, cancelling, and fail-fast groups", () => {
      const settled = (
        terminalStatus: (typeof PROMPT_TERMINAL_STATUS)[keyof typeof PROMPT_TERMINAL_STATUS]
      ) => ({
        prompt: "settled",
        _runtime: {
          stepId: `id-${terminalStatus}`,
          startedAt: 1,
          completedAt: 2,
          terminalStatus,
        },
      });
      const cancelled: ParallelGroupTopology = {
        steps: [
          settled(PROMPT_TERMINAL_STATUS.CANCELLED),
          settled(PROMPT_TERMINAL_STATUS.CANCELLED),
        ],
        parallelGroups: [
          { id: "cancelled", startIndex: 0, endIndex: 1, failFast: false },
        ],
      };
      assert.throws(
        () => appendParallelGroupMember(cancelled, "cancelled", step("late")),
        /settled parallel group/
      );
      assert.throws(
        () =>
          appendParallelGroupMembers(cancelled, "cancelled", [step("late")]),
        /settled parallel group/
      );

      const failed: ParallelGroupTopology = {
        steps: [settled(PROMPT_TERMINAL_STATUS.FAILED), step("pending")],
        parallelGroups: [
          { id: "failed", startIndex: 0, endIndex: 1, failFast: true },
        ],
      };
      assert.throws(
        () => appendParallelGroupMember(failed, "failed", step("late")),
        /fail-fast parallel group/
      );
    });

    test("rejects invalid group creation ranges and overlaps", () => {
      assert.throws(() =>
        groupParallelGroupSteps(
          { steps: [step("a"), step("b")], parallelGroups: [] },
          0,
          0
        )
      );
      assert.throws(() => groupParallelGroupSteps(topology(), 2, 4));
    });
  });

  suite("snapping", () => {
    test("snaps rewind and start positions inside a group to its start", () => {
      const value = topology();
      assert.strictEqual(snapParallelGroupIndex(value, 1), 1);
      assert.strictEqual(snapParallelGroupIndex(value, 2), 1);
      assert.strictEqual(snapParallelGroupIndex(value, 3), 1);
      assert.strictEqual(snapParallelGroupIndex(value, 4), 4);
      assert.strictEqual(snapParallelGroupIndex(value, 5), 5);
    });

    test("rejects invalid snap indices", () => {
      assert.throws(() => snapParallelGroupIndex(topology(), -1));
      assert.throws(() => snapParallelGroupIndex(topology(), 6));
    });
  });
  suite("live group mutation rules", () => {
    test("evaluates multiple removals against the final started-group topology", () => {
      const value = liveGroupTopology(
        ["b"],
        ["before", "a", "b", "c", "after"],
        [{ id: "g1", startIndex: 1, endIndex: 3, failFast: true }]
      );
      assert.throws(
        () => deleteParallelGroupSteps(value, [1, 3]),
        /Cannot shrink active parallel group g1 from two members to one/
      );
      const removedWholeGroup = deleteParallelGroupSteps(value, [1, 2, 3]);
      assert.deepStrictEqual(names(removedWholeGroup), ["before", "after"]);
      assert.strictEqual(ranges(removedWholeGroup), "");
    });

    test("removes an unstarted member while started anchors keep their index", () => {
      const result = deleteParallelGroupSteps(liveGroupTopology(["b"]), [3]);
      assert.deepStrictEqual(names(result), ["a", "b", "c", "e"]);
      assert.strictEqual(ranges(result), "g1:1-2");
      assert.strictEqual(result.steps[1]._runtime?.stepId, "id-b");
    });

    test("rejects shrinking an active two-member group to one", () => {
      const value = liveGroupTopology(
        ["b"],
        ["a", "b", "c", "d"],
        [{ id: "g1", startIndex: 1, endIndex: 2, failFast: true }]
      );
      assert.throws(
        () => deleteParallelGroupSteps(value, [2]),
        /Cannot shrink active parallel group g1 from two members to one/
      );
    });

    test("still dissolves a two-member group that never started", () => {
      const value = liveGroupTopology(
        [],
        ["a", "b", "c", "d"],
        [{ id: "g1", startIndex: 1, endIndex: 2, failFast: true }]
      );
      const result = deleteParallelGroupSteps(value, [2]);
      assert.deepStrictEqual(names(result), ["a", "b", "d"]);
      assert.strictEqual(ranges(result), "");
    });

    test("rejects a reorder that would move a started member", () => {
      assert.throws(
        () => reorderParallelGroupSteps(liveGroupTopology(["b"]), 1, 3),
        /started/i
      );
    });

    test("reorders unstarted members within a live group's slots", () => {
      // currentIndex is pinned at the group's startIndex for the whole run, so
      // the pending slice is ["b", "c", "d", "e"] and its indices are relative.
      const result = reorderParallelGroupPendingSteps(
        liveGroupTopology(["b"]),
        1,
        [0, 2, 1, 3],
        [{ id: "g1", start: 0, end: 2, failFast: true }],
        true
      );
      assert.deepStrictEqual(names(result), ["a", "b", "d", "c", "e"]);
      assert.strictEqual(ranges(result), "g1:1-3");
      assert.strictEqual(result.steps[1]._runtime?.stepId, "id-b");
    });

    test("rejects moving a member out of an active group", () => {
      assert.throws(
        () =>
          reorderParallelGroupPendingSteps(
            liveGroupTopology(["b"]),
            1,
            [0, 1, 2, 3],
            [{ id: "g1", start: 0, end: 1, failFast: true }],
            true
          ),
        /Cannot change membership of active parallel group g1/
      );
    });

    test("pushes a generic insert past a live group instead of joining it", () => {
      const value = liveGroupTopology(["b"]);
      const result = insertParallelGroupSteps(value, 2, [step("new")]);
      assert.deepStrictEqual(names(result), ["a", "b", "c", "d", "new", "e"]);
      assert.strictEqual(ranges(result), "g1:1-3");
      assert.strictEqual(
        resolveParallelGroupInsertIndex(
          value,
          2,
          PARALLEL_GROUP_INSERT_POSITIONS.AFTER
        ).insertedIndex,
        4
      );
    });
  });
});
