import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import Ajv from "ajv/dist/2020";
import addFormats from "ajv-formats";
import {
  CONDITION_PRESET_ALLOWED_ACTIONS,
  CONDITION_PRESET_ALLOWED_END_ONLY_FIELDS,
  CONDITION_PRESET_END_ONLY_FIELDS,
} from "../../types/ConditionPresetResolver";
import {
  CONDITION_ACTIONS,
  CONDITION_PRESET_USED_AS,
  END_CONDITION_PROPERTIES,
  type ConditionPresetUsedAs,
} from "../../types/DashboardConstants";

/** One `if`/`then` rule of `$defs/conditionPreset`, as the schema writes it. */
interface UsedAsRule {
  if: { properties: { usedAs: { const: string } } };
  then: {
    properties?: {
      onPass?: { enum: string[] };
      onFail?: { enum: string[] };
    };
    required?: string[];
    not?: { anyOf: Array<{ required: string[] }> };
  };
}

const USED_AS_VALUES = Object.values(CONDITION_PRESET_USED_AS);
const ACTION_VALUES = Object.values(CONDITION_ACTIONS);

/** The retry-only fields, with a value the schema accepts on an end condition. */
const END_ONLY_SAMPLES: Record<string, unknown> = {
  [END_CONDITION_PROPERTIES.MAX_RETRIES]: 1,
  [END_CONDITION_PROPERTIES.RETRY_PROMPT]: "retry",
  [END_CONDITION_PROPERTIES.PASS_RETRY_PROMPT]: "pass",
  [END_CONDITION_PROPERTIES.RESUME_SESSION_ON_RETRY]: true,
};

suite("condition preset rules agree with the workflow schema", () => {
  const schema = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../../../schemas/workflow-schema.json"),
      "utf8"
    )
  );
  const preset = schema.$defs.conditionPreset;
  const rules: UsedAsRule[] = preset.allOf.filter(
    (entry: object) => "if" in entry
  );
  const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
  addFormats(ajv);
  const validate = ajv.compile(schema);

  /** Whether the schema accepts `condition` in a workflow's `conditions` map. */
  function schemaAccepts(condition: Record<string, unknown>): boolean {
    return validate({
      schemaVersion: 2,
      conditions: { probe: condition },
      steps: [{ prompt: "hello" }],
    });
  }

  function ruleFor(usedAs: ConditionPresetUsedAs): UsedAsRule {
    const found = rules.find(
      (rule) => rule.if.properties.usedAs.const === usedAs
    );
    assert.ok(found, `the schema has no if/then rule for usedAs '${usedAs}'`);
    return found;
  }

  /** The end-only fields the schema forbids for `usedAs`, by name. */
  function forbiddenEndOnly(usedAs: ConditionPresetUsedAs): string[] {
    return (ruleFor(usedAs).then.not?.anyOf ?? [])
      .map((clause) => clause.required[0])
      .sort();
  }

  test("usedAs values match the schema enum", () => {
    assert.deepStrictEqual(
      [...USED_AS_VALUES].sort(),
      [...preset.properties.usedAs.enum].sort()
    );
  });

  test("allowed onPass and onFail actions match each usedAs rule", () => {
    for (const usedAs of USED_AS_VALUES) {
      const then = ruleFor(usedAs).then;
      const expected = [...CONDITION_PRESET_ALLOWED_ACTIONS[usedAs]].sort();
      assert.deepStrictEqual(
        [...(then.properties?.onPass?.enum ?? [])].sort(),
        expected,
        `onPass for ${usedAs}`
      );
      assert.deepStrictEqual(
        [...(then.properties?.onFail?.enum ?? [])].sort(),
        expected,
        `onFail for ${usedAs}`
      );
    }
  });

  test("end-only field names match the schema's forbidden list", () => {
    // The pre-condition rule forbids exactly the end-only fields.
    assert.deepStrictEqual(
      forbiddenEndOnly(CONDITION_PRESET_USED_AS.PRE_CONDITION),
      [...CONDITION_PRESET_END_ONLY_FIELDS].sort()
    );
    assert.deepStrictEqual(
      forbiddenEndOnly(CONDITION_PRESET_USED_AS.ANY),
      [...CONDITION_PRESET_END_ONLY_FIELDS].sort()
    );
    assert.deepStrictEqual(
      forbiddenEndOnly(CONDITION_PRESET_USED_AS.END_CONDITION),
      []
    );
  });

  test("allowed end-only fields match each usedAs rule", () => {
    for (const usedAs of USED_AS_VALUES) {
      const forbidden = forbiddenEndOnly(usedAs);
      const schemaAllowed = CONDITION_PRESET_END_ONLY_FIELDS.filter(
        (field) => !forbidden.includes(field)
      ).sort();
      assert.deepStrictEqual(
        [...CONDITION_PRESET_ALLOWED_END_ONLY_FIELDS[usedAs]].sort(),
        schemaAllowed,
        `end-only fields for ${usedAs}`
      );
    }
  });

  test("the validator accepts exactly the actions and fields the constants allow", () => {
    for (const usedAs of USED_AS_VALUES) {
      // A valid baseline for this kind: `any` requires onFail, the others take
      // their defaults. onFail continue is allowed for all three kinds.
      const base = {
        usedAs,
        script: "true",
        onFail: CONDITION_ACTIONS.CONTINUE,
      };
      assert.ok(schemaAccepts(base), `baseline ${usedAs} is valid`);

      for (const action of ACTION_VALUES) {
        const allowed =
          CONDITION_PRESET_ALLOWED_ACTIONS[usedAs].includes(action);
        assert.strictEqual(
          schemaAccepts({ ...base, onPass: action }),
          allowed,
          `onPass '${action}' on ${usedAs}`
        );
        assert.strictEqual(
          schemaAccepts({ ...base, onFail: action }),
          allowed,
          `onFail '${action}' on ${usedAs}`
        );
      }

      for (const field of CONDITION_PRESET_END_ONLY_FIELDS) {
        assert.strictEqual(
          schemaAccepts({ ...base, [field]: END_ONLY_SAMPLES[field] }),
          CONDITION_PRESET_ALLOWED_END_ONLY_FIELDS[usedAs].includes(field),
          `${field} on ${usedAs}`
        );
      }
    }
  });

  test("any requires onFail; the other kinds do not", () => {
    const withoutOnFail = { script: "true" };
    assert.ok(
      schemaAccepts({
        ...withoutOnFail,
        usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
      })
    );
    assert.ok(
      schemaAccepts({
        ...withoutOnFail,
        usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
      })
    );
    assert.ok(
      !schemaAccepts({ ...withoutOnFail, usedAs: CONDITION_PRESET_USED_AS.ANY })
    );
  });
});
