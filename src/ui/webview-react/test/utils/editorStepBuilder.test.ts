import { afterEach, describe, expect, it } from "vitest";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import { FINAL_STEP_PHASES, STEP_TYPES } from "@root/types/DashboardConstants";
import { buildEditorStep } from "@utils/editorStepBuilder";
import { getExecutionPreviewEditorSnapshot } from "@utils/executionPreview";

afterEach(() => {
  useEditorStore.setState(useEditorStore.getInitialState());
  useWorkflowStore.setState(useWorkflowStore.getInitialState());
});

function selectQueueStep(step: WorkflowStep): void {
  useWorkflowStore.getState().loadWorkflow({
    fileName: "workflow.ctrlyoke.yaml",
    steps: [step],
  });
  useEditorStore
    .getState()
    .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index: 0 }, step);
}

describe("buildEditorStep", () => {
  it.each([
    ["prompt", { prompt: "Fix it", name: "Fix", enabled: false } as const],
    [
      "script",
      { type: STEP_TYPES.SCRIPT, script: "npm test", enabled: false } as const,
    ],
    [
      "workflow",
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: "child.ctrlyoke.yaml",
        enabled: false,
      } as const,
    ],
  ])("round-trips enabled: false for a %s step", (_kind, step) => {
    selectQueueStep(step as WorkflowStep);
    const built = buildEditorStep(
      useEditorStore.getState(),
      step as WorkflowStep
    );
    expect(built).toMatchObject({ enabled: false });
  });

  it("drops enabled once the editor re-enables the step", () => {
    const step = { prompt: "Fix it", enabled: false } as WorkflowStep;
    selectQueueStep(step);
    useEditorStore.getState().setStepEnabled(true);
    expect(buildEditorStep(useEditorStore.getState(), step)).not.toHaveProperty(
      "enabled"
    );
  });

  it("is exactly the step the execution preview snapshot carries", () => {
    const step = {
      prompt: "Fix it",
      name: "Fix",
      model: "m1",
      harness: "claude-cli",
    } as WorkflowStep;
    selectQueueStep(step);
    useEditorStore.getState().setPromptText("Fix it better");
    useEditorStore.getState().setProperty("model", undefined);

    const stored = useWorkflowStore.getState().steps[0];
    expect(getExecutionPreviewEditorSnapshot()?.step).toEqual(
      buildEditorStep(useEditorStore.getState(), stored)
    );
    expect(buildEditorStep(useEditorStore.getState(), step)).toEqual({
      prompt: "Fix it better",
      name: "Fix",
      harness: "claude-cli",
    });
  });

  it("builds over no saved step", () => {
    useEditorStore.getState().setPromptText("hello");
    expect(buildEditorStep(useEditorStore.getState(), undefined)).toEqual({
      prompt: "hello",
    });
  });
});
