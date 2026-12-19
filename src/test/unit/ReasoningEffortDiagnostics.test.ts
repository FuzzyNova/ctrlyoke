import * as assert from "assert";
import { suite, test } from "mocha";
import type { ModelReasoningEffortLookup } from "../../types/CapabilitiesTypes";
import { reasoningEffortCapabilities } from "../../core/harness/shared/ReasoningCapabilities";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  HARNESS_IDS,
  type HarnessId,
} from "../../types/DashboardConstants";
import { COMPATIBILITY_DIAGNOSTIC_CODES } from "../../types/CompatibilityTypes";
import {
  reasoningEffortDiagnostics,
  reasoningEffortToSend,
  type ReasoningEffortDiagnosticInput,
} from "../../types/ReasoningEffortDiagnostics";

function diagnose(
  harnessId: HarnessId,
  model: string,
  level: string,
  modelReasoningEfforts?: ModelReasoningEffortLookup
) {
  const input: ReasoningEffortDiagnosticInput = {
    harnessId,
    level,
    model,
    modelReasoningEfforts,
    fromDefaults: false,
    declaration: reasoningEffortCapabilities(harnessId).effort,
  };
  return {
    diagnostics: reasoningEffortDiagnostics(input),
    sent: reasoningEffortToSend(input),
  };
}

suite("reasoningEffortDiagnostics with per-model levels", () => {
  test("an OpenCode model without the level fails before launch", () => {
    const model = "opencode/deepseek-v4-pro";
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.OPENCODE_CLI]: [
        { value: model, reasoningEfforts: ["high", "max"] },
      ],
    };
    const { diagnostics, sent } = diagnose(
      HARNESS_IDS.OPENCODE_CLI,
      model,
      "low",
      lookup
    );
    assert.strictEqual(
      diagnostics[0]?.code,
      COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
    );
    assert.strictEqual(
      diagnostics[0].severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    );
    assert.strictEqual(sent, undefined);
    assert.deepStrictEqual(
      diagnose(HARNESS_IDS.OPENCODE_CLI, model, "max", lookup),
      {
        diagnostics: [],
        sent: "max",
      }
    );
  });

  test("a Codex model without ultra warns and sends nothing", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.CODEX_CLI]: [
        { value: "gpt-old", reasoningEfforts: ["low", "medium", "high"] },
      ],
    };
    const { diagnostics, sent } = diagnose(
      HARNESS_IDS.CODEX_CLI,
      "gpt-old",
      "ultra",
      lookup
    );
    assert.strictEqual(
      diagnostics[0]?.code,
      COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
    );
    assert.strictEqual(
      diagnostics[0].severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
    );
    assert.strictEqual(sent, undefined);
    assert.strictEqual(
      diagnose(HARNESS_IDS.CODEX_CLI, "gpt-old", "high", lookup).sent,
      "high"
    );
  });

  test("falls back to harness levels when no lookup is supplied", () => {
    assert.deepStrictEqual(
      diagnose(HARNESS_IDS.OPENCODE_CLI, "opencode/deepseek-v4-pro", "low"),
      { diagnostics: [], sent: "low" }
    );
    assert.strictEqual(
      diagnose(HARNESS_IDS.CLAUDE_CLI, "opus", "ultra").diagnostics[0]?.code,
      COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED
    );
  });
});
