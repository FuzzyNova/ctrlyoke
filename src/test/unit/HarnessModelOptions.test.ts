import * as assert from "assert";
import { suite, test } from "mocha";
import { buildHarnessModelOptions } from "../../utils/HarnessModelOptions";
import { isCliModelSupported } from "../../utils/ModelRegistry";
import { COPILOT_AUTO_MODEL } from "../../utils/ModelConstants";
import { HARNESS_IDS, MODEL_NONE_OPTION } from "../../types/DashboardConstants";

suite("HarnessModelOptions", () => {
  test("Copilot lists auto directly below the none option", () => {
    const options = buildHarnessModelOptions()[HARNESS_IDS.COPILOT_CLI];
    assert.strictEqual(options[0].value, MODEL_NONE_OPTION.value);
    assert.deepStrictEqual(options[1], {
      value: COPILOT_AUTO_MODEL,
      label: "Auto",
    });
  });

  test("other harnesses do not get the Copilot auto option", () => {
    const options = buildHarnessModelOptions()[HARNESS_IDS.CLAUDE_CLI];
    assert.ok(!options.some((option) => option.value === COPILOT_AUTO_MODEL));
  });

  test("Copilot accepts auto as a --model value", () => {
    assert.strictEqual(isCliModelSupported(COPILOT_AUTO_MODEL), true);
  });

  test("Antigravity lists one entry per family, with its levels", () => {
    const options = buildHarnessModelOptions()[HARNESS_IDS.ANTIGRAVITY_CLI];
    const neon = options.find((option) => option.value === "gemini-4-neon");
    assert.ok(neon, "base ID is offered");
    assert.deepStrictEqual(neon.reasoningEfforts, [
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    assert.ok(!/\((low|medium|high|xhigh)\)/i.test(neon.label), neon.label);
    assert.ok(!options.some((option) => option.value === "gemini-4-neon-high"));
    const orchestrator = options.find(
      (option) => option.value === "gemini-pro-orchestrator"
    );
    assert.deepStrictEqual(orchestrator?.reasoningEfforts, []);
  });
});
