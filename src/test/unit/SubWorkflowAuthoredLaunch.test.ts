import * as assert from "assert";
import { SubWorkflowStepRunner } from "../../core/SubWorkflowStepRunner";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";
import type { PromptQueue } from "../../core/PromptQueue";
import type { WorkflowExecutionContext } from "../../core/WorkflowExecutor";
import { PromptFileResolver } from "../../core/PromptFileResolver";
import { RunStartView } from "../../utils/RunStartView";

class TestableSubWorkflowStepRunner extends SubWorkflowStepRunner {
  prepareForTest(
    ...args: Parameters<SubWorkflowStepRunner["prepareSubWorkflowLaunch"]>
  ) {
    return this.prepareSubWorkflowLaunch(...args);
  }
}

suite("self-contained inline child launch", () => {
  test("materializes from the parent's authored root", async () => {
    const promptQueue = {
      getWorkflowFile: () => ({
        harness: "claude-cli",
        model: "old-model",
        _runtime: { settingsDefaultedKeys: ["harness", "model"] },
      }),
      getState: () => ({ workflowName: "parent" }),
    } as unknown as PromptQueue;
    const runner = new TestableSubWorkflowStepRunner({
      promptQueue,
      platform: {} as ConstructorParameters<
        typeof SubWorkflowStepRunner
      >[0]["platform"],
      getRunStartView: () => RunStartView.resolve({ steps: [] }),
      settleNonHarnessStep: async () => true,
      isParallelGroupMemberTarget: () => false,
      getRunIndexForTarget: () => 0,
      markMemberStoppingWorkflowAtJoin: () => undefined,
      getParallelGroupStartBoundary: (index) => index,
      getPromptFileResolutionOptions: () => ({
        promptFileResolver: new PromptFileResolver(),
      }),
    });
    const context = {
      executionWorkspace: {
        stateRoot: "",
        executionRoot: "",
        workspaceRoots: [],
        namedWorkspaceRoots: [],
        approvedExternalRoots: [],
      },
      joinsInlineChildren: false,
      workspaceFolderPath: undefined,
      currentPromptFilePath: undefined,
      historyFilePath: "",
      statusReporter: {} as WorkflowExecutionContext["statusReporter"],
      shouldShowCliCommand: false,
      dynamicQueueConfig: {
        maxSteps: 1,
        maxParallelSteps: 1,
        maxWorkflowExecutionTime: 1,
      },
      getIntegrationForPrompt: () => {
        throw new Error("not used");
      },
    } as WorkflowExecutionContext;
    const result = await runner.prepareForTest(
      { type: "workflow", workflow: { prompt: "child" } },
      0,
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      context
    );
    assert.ok(result.ok);
    assert.strictEqual(result.source.kind, "inline");
    if (result.source.kind !== "inline") return;
    assert.strictEqual(result.source.definition.harness, undefined);
    assert.strictEqual(result.source.definition.model, undefined);
    assert.strictEqual(result.source.definitionSeed, undefined);
  });
});
