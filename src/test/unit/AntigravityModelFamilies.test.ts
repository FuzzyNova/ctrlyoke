import * as assert from "assert";
import { suite, test } from "mocha";
import {
  antigravityFamilyModelOptions,
  groupAntigravityModelFamilies,
  splitAntigravityModelEffort,
} from "../../utils/AntigravityModelFamilies";
import { ANTIGRAVITY_CLI_MODELS } from "../../utils/ModelConstants";

suite("AntigravityModelFamilies", () => {
  test("splits an effort suffix and leaves other IDs alone", () => {
    assert.deepStrictEqual(splitAntigravityModelEffort("gemini-4-neon-high"), {
      base: "gemini-4-neon",
      effort: "high",
    });
    assert.strictEqual(
      splitAntigravityModelEffort("gemini-pro-orchestrator-neon"),
      undefined
    );
    assert.strictEqual(splitAntigravityModelEffort(undefined), undefined);
  });

  test("groups suffixed IDs by base, levels in the harness's order", () => {
    assert.deepStrictEqual(
      groupAntigravityModelFamilies([
        "gemini-4-neon-high",
        "gemini-4-neon-xhigh",
        "gemini-4-neon-low",
        "gemini-4-neon-medium",
      ]).map(({ base, levels }) => ({ base, levels })),
      [
        {
          base: "gemini-4-neon",
          levels: ["low", "medium", "high", "xhigh"],
        },
      ]
    );
  });

  test("an unsuffixed ID is its own family with no levels", () => {
    const families = groupAntigravityModelFamilies([
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "claude-opus-5-5-low",
    ]);
    assert.deepStrictEqual(
      families.map(({ base, levels }) => ({ base, levels })),
      [
        { base: "gemini-pro-orchestrator-neon", levels: [] },
        { base: "gemini-pro-orchestrator", levels: [] },
        { base: "claude-opus-5-5", levels: ["low"] },
      ]
    );
  });

  test("builds one option per family with the tier removed from the label", () => {
    const labels: Record<string, string> = {
      "gemini-4-neon-high": "Gemini 4 Neon (High)",
      "gemini-4-neon-low": "Gemini 4 Neon (Low)",
      "gemini-pro-orchestrator": "Orchestrator (Carbon)",
    };
    assert.deepStrictEqual(
      antigravityFamilyModelOptions(Object.keys(labels), (id) => labels[id]),
      [
        {
          value: "gemini-4-neon",
          label: "Gemini 4 Neon",
          reasoningEfforts: ["low", "high"],
        },
        {
          value: "gemini-pro-orchestrator",
          label: "Orchestrator (Carbon)",
          reasoningEfforts: [],
        },
      ]
    );
  });

  test("the static list has no family without a base entry", () => {
    const families = groupAntigravityModelFamilies(ANTIGRAVITY_CLI_MODELS);
    assert.ok(families.length < ANTIGRAVITY_CLI_MODELS.length);
    assert.ok(families.some((f) => f.base === "gemini-4-neon"));
  });
});
