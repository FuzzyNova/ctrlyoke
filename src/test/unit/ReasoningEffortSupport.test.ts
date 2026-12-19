import * as assert from "assert";
import { suite, suiteTeardown, test } from "mocha";
import { HARNESS_IDS } from "../../types/DashboardConstants";
import {
  acceptedReasoningEfforts,
  defaultReasoningEffort,
  setModelReasoningEfforts,
} from "../../utils/ReasoningEffortSupport";
import { REASONING_EFFORT_LEVELS } from "../../types/DashboardConstants";

suite("ReasoningEffortSupport per-model levels", () => {
  suiteTeardown(() => {
    setModelReasoningEfforts(HARNESS_IDS.CODEX_CLI, []);
    setModelReasoningEfforts(HARNESS_IDS.OPENCODE_CLI, []);
  });

  test("uses the model's own list when the harness reported one", () => {
    setModelReasoningEfforts(HARNESS_IDS.CODEX_CLI, [
      {
        value: "gpt-a",
        reasoningEfforts: ["low", "high"],
        defaultReasoningEffort: "low",
      },
    ]);
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CODEX_CLI, "gpt-a"),
      ["low", "high"]
    );
    assert.strictEqual(
      defaultReasoningEffort(HARNESS_IDS.CODEX_CLI, "gpt-a"),
      "low"
    );
  });

  test("falls back to every known level for a model with no reported list", () => {
    setModelReasoningEfforts(HARNESS_IDS.CODEX_CLI, [
      { value: "gpt-a", reasoningEfforts: ["low"] },
    ]);
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CODEX_CLI, "other"),
      REASONING_EFFORT_LEVELS
    );
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CODEX_CLI),
      REASONING_EFFORT_LEVELS
    );
    assert.strictEqual(
      defaultReasoningEffort(HARNESS_IDS.CODEX_CLI, "other"),
      undefined
    );
  });

  test("falls back to the harness list when the model has none", () => {
    setModelReasoningEfforts(HARNESS_IDS.CLAUDE_CLI, [
      { value: "opus", reasoningEfforts: [] },
    ]);
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CLAUDE_CLI, "opus"),
      ["low", "medium", "high", "xhigh", "max"]
    );
    setModelReasoningEfforts(HARNESS_IDS.CLAUDE_CLI, []);
  });

  test("replacing a harness's models forgets the old ones", () => {
    setModelReasoningEfforts(HARNESS_IDS.OPENCODE_CLI, [
      { value: "p/m", reasoningEfforts: ["high"] },
    ]);
    setModelReasoningEfforts(HARNESS_IDS.OPENCODE_CLI, []);
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.OPENCODE_CLI, "p/m"),
      REASONING_EFFORT_LEVELS
    );
  });
});
