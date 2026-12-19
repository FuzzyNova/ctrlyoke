import * as assert from "assert";
import { suite, test } from "mocha";
import type { ModelReasoningEffortLookup } from "../../types/CapabilitiesTypes";
import { HARNESS_IDS } from "../../types/DashboardConstants";
import {
  acceptedReasoningEfforts,
  additionalArgsSetReasoningEffort,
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

  test("a model reported with an empty list accepts no level", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.ANTIGRAVITY_CLI]: [
        { value: "gemini-pro-orchestrator", reasoningEfforts: [] },
      ],
    };
    assert.deepStrictEqual(
      acceptedReasoningEfforts(
        HARNESS_IDS.ANTIGRAVITY_CLI,
        "gemini-pro-orchestrator",
        lookup
      ),
      []
    );
  });

  test("falls back to the harness list when the model has no reported list", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.CLAUDE_CLI]: [{ value: "opus" }],
    };
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.CLAUDE_CLI, "opus", lookup),
      ["low", "medium", "high", "xhigh", "max"]
    );
  });

  test("an Antigravity family offers its levels, also for a stored suffixed ID", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.ANTIGRAVITY_CLI]: [
        { value: "gemini-4-carbon", reasoningEfforts: ["low", "high"] },
      ],
    };
    for (const model of ["gemini-4-carbon", "gemini-4-carbon-medium"]) {
      assert.deepStrictEqual(
        acceptedReasoningEfforts(HARNESS_IDS.ANTIGRAVITY_CLI, model, lookup),
        ["low", "high"],
        model
      );
    }
  });

  test("uses static Antigravity families only when discovery has no entries", () => {
    for (const lookup of [undefined, {}]) {
      assert.deepStrictEqual(
        acceptedReasoningEfforts(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          "gemini-pro-orchestrator",
          lookup
        ),
        []
      );
      assert.deepStrictEqual(
        acceptedReasoningEfforts(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          "gemini-4-neon",
          lookup
        ),
        ["low", "medium", "high", "xhigh"]
      );
      assert.deepStrictEqual(
        acceptedReasoningEfforts(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          "gemini-4-neon-high",
          lookup
        ),
        ["low", "medium", "high", "xhigh"]
      );
      assert.deepStrictEqual(
        acceptedReasoningEfforts(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          "unknown-x",
          lookup
        ),
        ["none", "low", "medium", "high", "xhigh", "max"]
      );
    }
  });

  test("a discovered Antigravity entry overrides the static family list", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.ANTIGRAVITY_CLI]: [
        { value: "gemini-4-neon", reasoningEfforts: ["high"] },
      ],
    };
    assert.deepStrictEqual(
      acceptedReasoningEfforts(
        HARNESS_IDS.ANTIGRAVITY_CLI,
        "gemini-4-neon",
        lookup
      ),
      ["high"]
    );
  });

  test("an Antigravity model missing from the lookup falls back to the harness list", () => {
    assert.deepStrictEqual(
      acceptedReasoningEfforts(HARNESS_IDS.ANTIGRAVITY_CLI, "unknown-x", {
        [HARNESS_IDS.ANTIGRAVITY_CLI]: [],
      }),
      ["none", "low", "medium", "high", "xhigh", "max"]
    );
  });
});

suite("OpenCode model variants", () => {
  test("detects effort supplied through OpenCode additionalArgs", () => {
    for (const additionalArgs of [
      "--variant high",
      "--variant=high",
      "-m opencode/x#high",
      "--model opencode/x#high",
    ]) {
      assert.strictEqual(
        additionalArgsSetReasoningEffort(
          HARNESS_IDS.OPENCODE_CLI,
          additionalArgs
        ),
        true,
        additionalArgs
      );
    }
    assert.strictEqual(
      additionalArgsSetReasoningEffort(
        HARNESS_IDS.OPENCODE_CLI,
        "-m opencode/x"
      ),
      false
    );
    assert.strictEqual(
      additionalArgsSetReasoningEffort(HARNESS_IDS.QWEN_CLI, "--variant high"),
      false
    );
  });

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
