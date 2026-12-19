import * as assert from "assert";
import { suite, test } from "mocha";
import { ClaudeReasoningEffortMapper } from "../../core/harness/claude/ClaudeReasoningEffortMapper";
import { CopilotReasoningEffortMapper } from "../../core/harness/copilot/CopilotReasoningEffortMapper";
import { reasoningEffortCapabilities } from "../../core/harness/shared/ReasoningCapabilities";
import {
  reasoningEffortToSend,
  type ReasoningEffortDiagnosticInput,
} from "../../types/ReasoningEffortDiagnostics";
import { HARNESS_IDS, type HarnessId } from "../../types/DashboardConstants";

function effortInput(
  harnessId: HarnessId,
  level: string | null | undefined,
  options: Partial<
    Pick<
      ReasoningEffortDiagnosticInput,
      "fromDefaults" | "additionalArgs" | "model"
    >
  > = {}
): ReasoningEffortDiagnosticInput {
  return {
    harnessId,
    level,
    fromDefaults: false,
    declaration: reasoningEffortCapabilities(harnessId).effort,
    ...options,
  };
}

suite("reasoningEffortToSend", () => {
  test("sends a level nothing objects to", () => {
    assert.strictEqual(
      reasoningEffortToSend(effortInput(HARNESS_IDS.CLAUDE_CLI, "high")),
      "high"
    );
  });

  test("sends nothing for None", () => {
    for (const level of [null, undefined, ""]) {
      assert.strictEqual(
        reasoningEffortToSend(effortInput(HARNESS_IDS.CLAUDE_CLI, level)),
        undefined
      );
    }
  });

  test("sends nothing for a level the harness doesn't list", () => {
    assert.strictEqual(
      reasoningEffortToSend(effortInput(HARNESS_IDS.CLAUDE_CLI, "bogus")),
      undefined
    );
  });

  test("sends nothing for an inherited default the harness can't take", () => {
    assert.strictEqual(
      reasoningEffortToSend(
        effortInput(HARNESS_IDS.COPILOT_CLI, "bogus", { fromDefaults: true })
      ),
      undefined
    );
  });

  test("sends nothing when additionalArgs already sets the effort", () => {
    assert.strictEqual(
      reasoningEffortToSend(
        effortInput(HARNESS_IDS.CLAUDE_CLI, "high", {
          additionalArgs: "--effort low",
        })
      ),
      undefined
    );
  });

  test("sends nothing when the harness needs a model and has none", () => {
    assert.strictEqual(
      reasoningEffortToSend(effortInput(HARNESS_IDS.OPENCODE_CLI, "high")),
      undefined
    );
  });

  test("sends nothing to a harness with no declaration", () => {
    const input: ReasoningEffortDiagnosticInput = {
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      level: "high",
      fromDefaults: false,
    };
    assert.strictEqual(reasoningEffortToSend(input), undefined);
  });

  test("an informational diagnostic doesn't withhold the level", () => {
    const input = effortInput(HARNESS_IDS.ANTIGRAVITY_CLI, "low", {
      model: "gemini-4-neon-high",
    });
    assert.strictEqual(reasoningEffortToSend(input), "low");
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
