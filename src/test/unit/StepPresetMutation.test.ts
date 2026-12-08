import { suite, test } from "mocha";
import * as assert from "assert";
import { applyStepPresetMutation } from "../../utils/StepPresetMutation";
import { STEP_PRESET_MUTATION_LABELS } from "../../types/DashboardConstants";
import type { StepPreset } from "../../types/CtrlYokeTypes";

suite("applyStepPresetMutation", () => {
  const fix: StepPreset = { description: "Fix", step: { prompt: "Fix it" } };
  const lint: StepPreset = { step: { prompt: "Lint" } };

  test("adds and replaces an entry without touching the input", () => {
    const current = { lint };
    const added = applyStepPresetMutation(current, {
      name: "fix",
      preset: fix,
    });
    assert.deepStrictEqual(added.next, { lint, fix });
    assert.strictEqual(added.changed, true);
    assert.strictEqual(added.label, STEP_PRESET_MUTATION_LABELS.SAVE);
    assert.deepStrictEqual(current, { lint });

    const replaced = applyStepPresetMutation(added.next, {
      name: "fix",
      preset: lint,
    });
    assert.deepStrictEqual(replaced.next, { lint, fix: lint });
  });

  test("renames atomically in the same slot and refuses conflicts or a missing source", () => {
    const current = { fix, lint };
    const renamed = applyStepPresetMutation(current, {
      name: "repair",
      preset: fix,
      renameFrom: "fix",
    });
    assert.deepStrictEqual(renamed.next, { repair: fix, lint });
    assert.deepStrictEqual(Object.keys(renamed.next!), ["repair", "lint"]);
    assert.throws(
      () =>
        applyStepPresetMutation(current, {
          name: "lint",
          preset: fix,
          renameFrom: "fix",
        }),
      /already exists/
    );
    assert.throws(
      () =>
        applyStepPresetMutation(current, {
          name: "repair",
          preset: fix,
          renameFrom: "missing",
        }),
      /no longer exists/
    );
    assert.deepStrictEqual(current, { fix, lint });
  });

  test("deleting the last entry removes the map", () => {
    const removed = applyStepPresetMutation(
      { fix },
      { name: "fix", preset: null }
    );
    assert.strictEqual(removed.next, undefined);
    assert.strictEqual(removed.changed, true);
    assert.strictEqual(removed.label, STEP_PRESET_MUTATION_LABELS.DELETE);
  });

  test("an identical save and a delete of a missing name change nothing", () => {
    assert.strictEqual(
      applyStepPresetMutation(
        { fix },
        { name: "fix", preset: structuredClone(fix) }
      ).changed,
      false
    );
    assert.strictEqual(
      applyStepPresetMutation(undefined, { name: "fix", preset: null }).changed,
      false
    );
  });

  test("built-in names are allowed in a workflow map", () => {
    const result = applyStepPresetMutation(undefined, {
      name: "fix-tests",
      preset: fix,
    });
    assert.deepStrictEqual(result.next, { "fix-tests": fix });
  });

  test("refuses invalid names, invalid presets and a mismatched expectation", () => {
    for (const name of ["", "1a", "a b", "a.b", "__proto__x!"]) {
      assert.throws(
        () => applyStepPresetMutation(undefined, { name, preset: fix }),
        /Invalid step preset name/,
        name
      );
    }
    assert.throws(
      () =>
        applyStepPresetMutation(undefined, {
          name: "a",
          preset: { step: { prompt: 1 } } as never,
        }),
      /not a valid step preset/
    );
    assert.throws(
      () =>
        applyStepPresetMutation(
          { fix },
          {
            name: "fix",
            preset: fix,
            expectExisting: false,
          }
        ),
      /already exists/
    );
    assert.throws(
      () =>
        applyStepPresetMutation(undefined, {
          name: "fix",
          preset: null,
          expectExisting: true,
        }),
      /no longer exists/
    );
  });

  test("an inherited name does not count as existing", () => {
    assert.strictEqual(
      applyStepPresetMutation({}, { name: "toString", preset: null }).changed,
      false
    );
  });

  suite("whole-map replacement", () => {
    test("replaces the map in one write and labels it", () => {
      const current = { fix, lint };
      const result = applyStepPresetMutation(current, {
        presets: { lint, extra: fix },
      });
      assert.deepStrictEqual(result.next, { lint, extra: fix });
      assert.strictEqual(result.changed, true);
      assert.strictEqual(result.label, STEP_PRESET_MUTATION_LABELS.REPLACE);
      assert.deepStrictEqual(current, { fix, lint });
    });

    test("an empty map removes the key and an identical map changes nothing", () => {
      const emptied = applyStepPresetMutation({ fix }, { presets: {} });
      assert.strictEqual(emptied.next, undefined);
      assert.strictEqual(emptied.changed, true);
      assert.strictEqual(
        applyStepPresetMutation({ fix }, { presets: { fix: { ...fix } } })
          .changed,
        false
      );
      assert.strictEqual(
        applyStepPresetMutation(undefined, { presets: {} }).changed,
        false
      );
    });

    test("refuses an invalid name or preset without writing", () => {
      assert.throws(
        () => applyStepPresetMutation({ fix }, { presets: { "1bad": fix } }),
        /Invalid step preset name/
      );
      assert.throws(
        () =>
          applyStepPresetMutation(
            { fix },
            { presets: { ok: { step: 3 } as any } }
          ),
        /not a valid step preset/
      );
    });
  });
});
