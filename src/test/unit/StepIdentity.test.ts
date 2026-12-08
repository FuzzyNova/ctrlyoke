import * as assert from "assert";
import {
  ensureStepIds,
  findStepIndexById,
  positionalStepIds,
  stepKeyOfParentLink,
  withPositionalStepIds,
  resetStepRuntimeForRewind,
  validateUniqueStepIds,
} from "../../core/StepIdentity";
import { stripStepRuntime } from "../../core/WorkflowStepSanitizer";
import type { PromptStep } from "../../types/CtrlYokeTypes";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";

suite("StepIdentity", () => {
  test("assigns unique IDs and resolves them by current index", () => {
    const steps = ensureStepIds([{ prompt: "first" }, { prompt: "second" }]);

    const ids = steps.map((step) => step._runtime?.stepId);
    assert.ok(ids[0]);
    assert.ok(ids[1]);
    assert.notStrictEqual(ids[0], ids[1]);
    assert.strictEqual(findStepIndexById(steps, ids[1]!), 1);
    assert.strictEqual(findStepIndexById(steps, "missing"), -1);
  });

  test("preserves existing IDs while assigning only missing IDs", () => {
    const original: PromptStep = {
      prompt: "first",
      _runtime: { stepId: "stable-first" },
    };
    const steps = ensureStepIds([original, { prompt: "second" }]);

    assert.strictEqual(steps[0], original);
    assert.strictEqual(steps[0]._runtime?.stepId, "stable-first");
    assert.ok(steps[1]._runtime?.stepId);
    assert.doesNotThrow(() => validateUniqueStepIds(steps));
  });

  test("does not assign an earlier fallback ID already used by a later step", () => {
    const originalA: PromptStep = {
      prompt: "A",
      _runtime: { stepId: "step-a" },
    };
    const originalB: PromptStep = {
      prompt: "B",
      _runtime: { stepId: "step-b" },
    };

    const steps = ensureStepIds(
      [{ prompt: "new" }, originalA, originalB],
      [originalA, originalB]
    );

    assert.deepStrictEqual(steps.slice(1), [originalA, originalB]);
    assert.notStrictEqual(steps[0]._runtime?.stepId, "step-a");
    assert.strictEqual(
      new Set(steps.map((step) => step._runtime?.stepId)).size,
      3
    );
    assert.doesNotThrow(() => validateUniqueStepIds(steps));
  });

  test("rejects duplicate IDs within one run", () => {
    assert.throws(
      () =>
        ensureStepIds([
          { prompt: "first", _runtime: { stepId: "duplicate" } },
          { prompt: "second", _runtime: { stepId: "duplicate" } },
        ]),
      /Duplicate stepId "duplicate"/
    );
  });

  test("clears execution runtime during rewind while preserving identity", () => {
    const step: PromptStep = {
      prompt: "rewind me",
      _runtime: {
        stepId: "rewind-id",
        presetLink: { preset: "example", params: { area: "core" } },
        startedAt: 10,
        completedAt: 20,
        sessionId: "stale-session",
        terminalStatus: "completed",
      },
    };

    assert.deepStrictEqual(resetStepRuntimeForRewind(step), {
      prompt: "rewind me",
      _runtime: {
        stepId: "rewind-id",
        presetLink: { preset: "example", params: { area: "core" } },
      },
    });
  });

  test("strips step IDs with runtime for authored Save As output", () => {
    assert.deepStrictEqual(
      stripStepRuntime([
        {
          prompt: "authored",
          _runtime: { stepId: "run-only", startedAt: 10 },
        },
      ]),
      [{ prompt: "authored" }]
    );
  });

  suite("positional IDs", () => {
    test("number queue positions, with a group as one position", () => {
      assert.deepStrictEqual(positionalStepIds(3), ["p1", "p2", "p3"]);
      assert.deepStrictEqual(
        positionalStepIds(5, [{ startIndex: 2, endIndex: 3 }]),
        ["p1", "p2", "p3.1", "p3.2", "p4"]
      );
      assert.deepStrictEqual(positionalStepIds(0), []);
    });

    test("are deterministic, copy their input and keep IDs a step already has", () => {
      const steps: PromptStep[] = [
        { prompt: "a" },
        { prompt: "b", _runtime: { stepId: "kept" } },
      ];
      const file = { steps };
      const first = withPositionalStepIds(file);
      const second = withPositionalStepIds(file);
      assert.notStrictEqual(first, file);
      assert.strictEqual(file.steps[0]._runtime, undefined);
      assert.deepStrictEqual(
        first.steps.map((step) => step._runtime?.stepId),
        ["p1", "kept"]
      );
      assert.deepStrictEqual(first, second);
    });

    test("keep the non-enumerable properties a parsed file carries", () => {
      const parsed = { steps: [{ prompt: "a" }] as PromptStep[] };
      Object.defineProperty(parsed, "warnings", {
        value: ["w"],
        enumerable: false,
      });
      const copy = withPositionalStepIds(parsed) as typeof parsed & {
        warnings?: string[];
      };
      assert.deepStrictEqual(copy.warnings, ["w"]);
    });

    test("never collide with minted IDs, and appended steps get random ones", () => {
      const positional = withPositionalStepIds({
        steps: [{ prompt: "a" }, { prompt: "b" }] as PromptStep[],
      }).steps;
      const grown = ensureStepIds([...positional, { prompt: "appended" }]);
      const appendedId = grown[2]._runtime?.stepId;
      assert.ok(appendedId);
      assert.ok(!/^p\d/.test(appendedId));
      assert.doesNotThrow(() => validateUniqueStepIds(grown));
    });
  });

  test("the step key of a parent link is its stepId, or the constant finalStep", () => {
    assert.strictEqual(
      stepKeyOfParentLink({ phase: FINAL_STEP_PHASES.QUEUE, stepId: "p2" }),
      "p2"
    );
    assert.strictEqual(
      stepKeyOfParentLink({ phase: FINAL_STEP_PHASES.FINAL_STEP }),
      "finalStep"
    );
  });
});
