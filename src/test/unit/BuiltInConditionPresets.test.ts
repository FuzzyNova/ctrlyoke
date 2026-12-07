import { resetPresets } from "../../types/PresetSeeding";
import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import Ajv from "ajv/dist/2020";
import addFormats from "ajv-formats";
import {
  BUILT_IN_CONDITION_PRESETS,
  COMMITTED_CONDITION_PRESET_NAME,
  getReservedConditionPresetNames,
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
    assert.deepStrictEqual(getReservedConditionPresetNames(), [
      COMMITTED_CONDITION_PRESET_NAME,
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
    assert.ok(
      Object.isFrozen(
        BUILT_IN_CONDITION_PRESETS[COMMITTED_CONDITION_PRESET_NAME]
      )
    );
  });
});
