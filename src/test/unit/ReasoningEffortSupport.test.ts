import * as assert from "assert";
import { suite, test } from "mocha";
import type { ModelReasoningEffortLookup } from "../../types/CapabilitiesTypes";
import { HARNESS_IDS } from "../../types/DashboardConstants";
import {
  acceptedReasoningEfforts,
  modelDefaultReasoningEffort,
  splitOpenCodeModel,
  withOpenCodeVariantSuffix,
} from "../../utils/ReasoningEffortSupport";
import { REASONING_EFFORT_LEVELS } from "../../types/DashboardConstants";

suite("ReasoningEffortSupport per-model levels", () => {
  test("uses the model's own list when the harness reported one", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.CODEX_CLI]: [
        {
          value: "gpt-a",
          reasoningEfforts: ["low", "high"],
          defaultReasoningEffort: "low",
        },
      ],
    };
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CODEX_CLI, "gpt-a", lookup),
      ["low", "high"]
    );
    assert.strictEqual(
      modelDefaultReasoningEffort(lookup, HARNESS_IDS.CODEX_CLI, "gpt-a"),
      "low"
    );
  });

  test("falls back to every known level for a model with no reported list", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.CODEX_CLI]: [{ value: "gpt-a", reasoningEfforts: ["low"] }],
    };
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CODEX_CLI, "other", lookup),
      REASONING_EFFORT_LEVELS
    );
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CODEX_CLI),
      REASONING_EFFORT_LEVELS
    );
    assert.strictEqual(
      modelDefaultReasoningEffort(lookup, HARNESS_IDS.CODEX_CLI, "other"),
      undefined
    );
  });

  test("falls back to the harness list when the model has none", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.CLAUDE_CLI]: [{ value: "opus", reasoningEfforts: [] }],
    };
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CLAUDE_CLI, "opus", lookup),
      ["low", "medium", "high", "xhigh", "max"]
    );
  });
});

suite("OpenCode model variants", () => {
  test("splits a model ID at its variant", () => {
    assert.deepStrictEqual(splitOpenCodeModel("opencode/gpt-6-luna"), {
      base: "opencode/gpt-6-luna",
    });
    assert.deepStrictEqual(splitOpenCodeModel("opencode/gpt-6-luna#high"), {
      base: "opencode/gpt-6-luna",
      variant: "high",
    });
    assert.deepStrictEqual(splitOpenCodeModel("a/b#"), { base: "a/b" });
  });

  test("a suffix replaces a variant already written", () => {
    assert.strictEqual(withOpenCodeVariantSuffix("a/b", "#low"), "a/b#low");
    assert.strictEqual(
      withOpenCodeVariantSuffix("a/b#high", "#low"),
      "a/b#low"
    );
  });
});
