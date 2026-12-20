import { describeCheckerProblem } from "../../core/conditions/BuiltInCheckers";
import { resetPresets } from "../../types/PresetSeeding";
import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import Ajv from "ajv/dist/2020";
import addFormats from "ajv-formats";
import {
  BUILT_IN_CONDITION_PRESETS,
  CLEAN_TREE_CONDITION_PRESET_NAME,
  COMMITTED_CONDITION_PRESET_NAME,
  MADE_COMMITS_CONDITION_PRESET_NAME,
  NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME,
  NO_GIT_OPERATION_CONDITION_PRESET_NAME,
  getBuiltInConditionPresetNames,
} from "../../types/BuiltInConditionPresets";

suite("Built-in condition presets", () => {
  test("reset keeps referenced workflow copies over seeded names", () => {
    const edited = { usedAs: "endCondition" as const, script: "edited" };
    const unused = { usedAs: "endCondition" as const, script: "unused" };
    const seeded = { shared: unused, fresh: unused };
    const current = { shared: edited, kept: edited, removed: unused };
    assert.deepStrictEqual(
      resetPresets(current, seeded, {
        shared: 1,
        kept: 2,
        removed: 0,
        missing: 1,
      }),
      {
        shared: edited,
        fresh: unused,
        kept: edited,
      }
    );
    assert.deepStrictEqual(current, {
      shared: edited,
      kept: edited,
      removed: unused,
    });
    assert.deepStrictEqual(seeded, { shared: unused, fresh: unused });
  });

  test("validate against the workflow schema and are frozen", () => {
    const schema = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../../schemas/workflow-schema.json"),
        "utf8"
      )
    );
    const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
    addFormats(ajv);
    const validate = ajv.compile(schema);
    assert.deepStrictEqual(getBuiltInConditionPresetNames(), [
      COMMITTED_CONDITION_PRESET_NAME,
      MADE_COMMITS_CONDITION_PRESET_NAME,
      CLEAN_TREE_CONDITION_PRESET_NAME,
      NO_GIT_OPERATION_CONDITION_PRESET_NAME,
      NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME,
    ]);
    assert.ok(
      validate({
        schemaVersion: 2,
        conditions: BUILT_IN_CONDITION_PRESETS,
        steps: [{ prompt: "hello" }],
      }),
      JSON.stringify(validate.errors)
    );
    assert.ok(Object.isFrozen(BUILT_IN_CONDITION_PRESETS));
    for (const name of getBuiltInConditionPresetNames()) {
      assert.ok(Object.isFrozen(BUILT_IN_CONDITION_PRESETS[name]), name);
    }
  });

  test("every built-in has a description", () => {
    for (const name of getBuiltInConditionPresetNames()) {
      assert.ok(BUILT_IN_CONDITION_PRESETS[name].description, name);
    }
  });

  test("committed is unchanged", () => {
    const committed =
      BUILT_IN_CONDITION_PRESETS[COMMITTED_CONDITION_PRESET_NAME];
    assert.strictEqual(committed.script, "git status --porcelain 2>&1");
    assert.strictEqual(committed.usedAs, "endCondition");
    assert.strictEqual(committed.maxRetries, 2);
  });

  test("the git checks are in-process checkers that print nothing on pass", () => {
    const expected = {
      [MADE_COMMITS_CONDITION_PRESET_NAME]: ["endCondition", undefined],
      [CLEAN_TREE_CONDITION_PRESET_NAME]: ["preCondition", "stopWorkflow"],
      [NO_GIT_OPERATION_CONDITION_PRESET_NAME]: [
        "preCondition",
        "stopWorkflow",
      ],
      [NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME]: ["endCondition", undefined],
    } as const;
    for (const [name, [usedAs, onFail]] of Object.entries(expected)) {
      const preset = BUILT_IN_CONDITION_PRESETS[name];
      assert.strictEqual(preset.script, `ctrlyoke:${name}`, name);
      assert.strictEqual(
        describeCheckerProblem(preset.script),
        undefined,
        name
      );
      assert.strictEqual(preset.compareSource, "stdout", name);
      assert.strictEqual(preset.operator, "isEmpty", name);
      assert.strictEqual(preset.usedAs, usedAs, name);
      assert.strictEqual(preset.onFail, onFail, name);
    }
  });

  test("the end-condition retry prompts show the checker's reason", () => {
    for (const name of [
      MADE_COMMITS_CONDITION_PRESET_NAME,
      NO_CONFLICT_MARKERS_CONDITION_PRESET_NAME,
    ]) {
      const preset = BUILT_IN_CONDITION_PRESETS[name];
      assert.strictEqual(preset.maxRetries, 2, name);
      assert.ok(preset.retryPrompt?.includes("$endCondition:stdout"), name);
    }
    const madeCommits =
      BUILT_IN_CONDITION_PRESETS[MADE_COMMITS_CONDITION_PRESET_NAME];
    assert.match(madeCommits.retryPrompt ?? "", /will not pass the step/);
  });
});
