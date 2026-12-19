import * as assert from "assert";
import { suite, suiteTeardown, test } from "mocha";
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
} from "../../types/ReasoningEffortDiagnostics";
import { setModelReasoningEfforts } from "../../utils/ReasoningEffortSupport";

function diagnose(harnessId: HarnessId, model: string, level: string) {
  const diagnostics = reasoningEffortDiagnostics({
    harnessId,
    level,
    model,
    fromDefaults: false,
    declaration: reasoningEffortCapabilities(harnessId).effort,
  });
  return { diagnostics, sent: reasoningEffortToSend(level, diagnostics) };
}

suite("reasoningEffortDiagnostics with per-model levels", () => {
  suiteTeardown(() => {
    setModelReasoningEfforts(HARNESS_IDS.CODEX_CLI, []);
    setModelReasoningEfforts(HARNESS_IDS.OPENCODE_CLI, []);
  });

  test("an OpenCode model without the level fails before launch", () => {
    setModelReasoningEfforts(HARNESS_IDS.OPENCODE_CLI, [
      { value: "opencode/deepseek-v4-pro", reasoningEfforts: ["high", "max"] },
    ]);
    const { diagnostics, sent } = diagnose(
      HARNESS_IDS.OPENCODE_CLI,
      "opencode/deepseek-v4-pro",
      "low"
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
      diagnose(HARNESS_IDS.OPENCODE_CLI, "opencode/deepseek-v4-pro", "max")
        .diagnostics,
      []
    );
  });

  test("a Codex model without ultra warns and sends nothing", () => {
    setModelReasoningEfforts(HARNESS_IDS.CODEX_CLI, [
      { value: "gpt-old", reasoningEfforts: ["low", "medium", "high"] },
    ]);
    const { diagnostics, sent } = diagnose(
      HARNESS_IDS.CODEX_CLI,
      "gpt-old",
      "ultra"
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
      diagnose(HARNESS_IDS.CODEX_CLI, "gpt-old", "high").sent,
      "high"
    );
  });
});
