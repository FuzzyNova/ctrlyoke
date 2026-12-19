import * as assert from "assert";
import { suite, test } from "mocha";
import {
  buildCodexReasoningEffortArgs,
  CodexReasoningEffortMapper,
} from "../../core/harness/codex/CodexReasoningEffortMapper";

suite("CodexReasoningEffortMapper", () => {
  const mapper = new CodexReasoningEffortMapper();

  test("the interactive TUI gets one -c override and no turn params", () => {
    assert.deepStrictEqual(mapper.prepare("high", { isInteractive: true }), {
      cliArgs: ["-c", 'model_reasoning_effort="high"'],
      diagnostics: [],
    });
  });

  test("headless sends the level as turn params, never as an argument", () => {
    assert.deepStrictEqual(mapper.prepare("ultra", { isInteractive: false }), {
      cliArgs: [],
      turnParams: { effort: "ultra" },
      diagnostics: [],
    });
  });

  test("builds the shared legacy config override pair", () => {
    assert.deepStrictEqual(buildCodexReasoningEffortArgs("low"), [
      "-c",
      'model_reasoning_effort="low"',
    ]);
  });
});
