import * as assert from "assert";
import { suite, test } from "mocha";
import { ClaudeReasoningEffortMapper } from "../../core/harness/claude/ClaudeReasoningEffortMapper";
import { CopilotReasoningEffortMapper } from "../../core/harness/copilot/CopilotReasoningEffortMapper";
import { reasoningEffortCapabilities } from "../../core/harness/shared/ReasoningCapabilities";
import {
  reasoningEffortDiagnostics,
  reasoningEffortToSend,
} from "../../types/ReasoningEffortDiagnostics";
import { HARNESS_IDS, type HarnessId } from "../../types/DashboardConstants";

function diagnose(
  harnessId: HarnessId,
  level: string | null | undefined,
  options: { fromDefaults?: boolean; additionalArgs?: string } = {}
) {
  return reasoningEffortDiagnostics({
    harnessId,
    level,
    fromDefaults: options.fromDefaults ?? false,
    additionalArgs: options.additionalArgs,
    declaration: reasoningEffortCapabilities(harnessId).effort,
  });
}

suite("reasoningEffortToSend", () => {
  test("sends a level nothing objects to", () => {
    assert.strictEqual(
      reasoningEffortToSend("high", diagnose(HARNESS_IDS.CLAUDE_CLI, "high")),
      "high"
    );
  });

  test("sends nothing for None", () => {
    for (const level of [null, undefined, ""]) {
      assert.strictEqual(
        reasoningEffortToSend(level, diagnose(HARNESS_IDS.CLAUDE_CLI, level)),
        undefined
      );
    }
  });

  test("sends nothing for a level the harness doesn't list", () => {
    assert.strictEqual(
      reasoningEffortToSend("bogus", diagnose(HARNESS_IDS.CLAUDE_CLI, "bogus")),
      undefined
    );
  });

  test("sends nothing for an inherited default the harness can't take", () => {
    assert.strictEqual(
      reasoningEffortToSend(
        "bogus",
        diagnose(HARNESS_IDS.COPILOT_CLI, "bogus", { fromDefaults: true })
      ),
      undefined
    );
  });

  test("sends nothing when additionalArgs already sets the effort", () => {
    assert.strictEqual(
      reasoningEffortToSend(
        "high",
        diagnose(HARNESS_IDS.CLAUDE_CLI, "high", {
          additionalArgs: "--effort low",
        })
      ),
      undefined
    );
  });

  test("sends nothing when the harness needs a model and has none", () => {
    assert.strictEqual(
      reasoningEffortToSend("high", diagnose(HARNESS_IDS.OPENCODE_CLI, "high")),
      undefined
    );
  });

  test("sends nothing to a harness with no declaration", () => {
    const diagnostics = reasoningEffortDiagnostics({
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      level: "high",
      fromDefaults: false,
    });
    assert.strictEqual(reasoningEffortToSend("high", diagnostics), undefined);
  });

  test("an informational diagnostic doesn't withhold the level", () => {
    const diagnostics = diagnose(HARNESS_IDS.ANTIGRAVITY_CLI, "low");
    assert.strictEqual(reasoningEffortToSend("low", diagnostics), "low");
  });
});

suite("reasoning effort mappers", () => {
  test("Claude passes --effort <level>", () => {
    assert.deepStrictEqual(new ClaudeReasoningEffortMapper().prepare("xhigh"), {
      cliArgs: ["--effort", "xhigh"],
      diagnostics: [],
    });
  });

  test("Copilot passes --reasoning-effort <level>", () => {
    assert.deepStrictEqual(
      new CopilotReasoningEffortMapper().prepare("medium"),
      { cliArgs: ["--reasoning-effort", "medium"], diagnostics: [] }
    );
  });
});
