import * as assert from "assert";
import { SubWorkflowStepRunner } from "../../core/SubWorkflowStepRunner";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";

suite("self-contained inline child launch", () => {
  test("materializes from the parent's authored root", async () => {
    const runner = new SubWorkflowStepRunner({
      promptQueue: {
        getWorkflowFile: () => ({
          harness: "claude-cli",
          model: "old-model",
          _runtime: { settingsDefaultedKeys: ["harness", "model"] },
        }),
        getState: () => ({ workflowName: "parent" }),
      },
      getRunStartView: () => ({ vars: {} }),
    } as never);
    const result = await runner["prepareSubWorkflowLaunch"](
      { type: "workflow", workflow: { prompt: "child" } },
      0,
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as never,
      { executionWorkspace: {}, joinsInlineChildren: false } as never
    );
    assert.ok(result.ok);
    assert.strictEqual(result.source.kind, "inline");
    if (result.source.kind !== "inline") return;
    assert.strictEqual(result.source.definition.harness, undefined);
    assert.strictEqual(result.source.definition.model, undefined);
    assert.strictEqual(result.source.definitionSeed, undefined);
  });
});
