import * as assert from "assert";
import { SubWorkflowStepRunner } from "../../core/SubWorkflowStepRunner";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";
import { PromptQueue } from "../../core/PromptQueue";
import type { WorkflowExecutionContext } from "../../core/WorkflowExecutor";
import { PromptFileResolver } from "../../core/PromptFileResolver";
import { StatusMessageReporter } from "../../core/orchestration/StatusMessageReporter";
import type { PromptFile, QueueState } from "../../types/CtrlYokeTypes";
import { RunStartView } from "../../utils/RunStartView";
import { MockPlatform } from "../helpers/mockHarness";

class TestableSubWorkflowStepRunner extends SubWorkflowStepRunner {
  prepareForTest(
    ...args: Parameters<SubWorkflowStepRunner["prepareSubWorkflowLaunch"]>
  ) {
    return this.prepareSubWorkflowLaunch(...args);
  }
}

/** A queue that serves the parent's authored root and name, as a loaded run would. */
class ParentQueue extends PromptQueue {
  override getWorkflowFile(): PromptFile {
    return {
      harness: "claude-cli",
      model: "old-model",
      steps: [],
      _runtime: { settingsDefaultedKeys: ["harness", "model"] },
    } as PromptFile;
  }

  override getState(): QueueState {
    return { ...super.getState(), workflowName: "parent" };
  }
}

suite("self-contained inline child launch", () => {
  test("materializes from the parent's authored root", async () => {
    const promptQueue = new ParentQueue();
    const runner = new TestableSubWorkflowStepRunner({
      promptQueue,
      platform: new MockPlatform(),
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
    const context: WorkflowExecutionContext = {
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
      statusReporter: new StatusMessageReporter(
        () => undefined,
        () => undefined
      ),
      shouldShowCliCommand: false,
      dynamicQueueConfig: {
        maxSteps: 1,
        maxParallelSteps: 1,
        maxWorkflowExecutionTime: 1,
      },
      getIntegrationForPrompt: () => {
        throw new Error("not used");
      },
    };
    const result = await runner.prepareForTest(
      { type: "workflow", workflow: { prompt: "child" } },
      0,
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      context
    );
    assert.ok(result.ok);
    assert.strictEqual(result.source.kind, "inline");
    if (result.source.kind !== "inline") return;
    assert.strictEqual(result.source.definition?.harness, undefined);
    assert.strictEqual(result.source.definition?.model, undefined);
    assert.strictEqual(result.source.definitionSeed, undefined);
  });
});
