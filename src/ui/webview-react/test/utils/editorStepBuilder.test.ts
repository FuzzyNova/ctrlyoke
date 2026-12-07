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

  describe("matches what Update persists for a prompt step", () => {
    const saved = {
      prompt: "Fix it",
      color: "red",
      sandbox: true,
      sandboxMode: "workspace-write",
      additionalArgs: "--foo",
      secrets: ["TOKEN"],
      endCondition: { script: "npm test" },
    } as unknown as WorkflowStep;

    it("writes changed secrets and removes cleared ones", () => {
      selectQueueStep(saved);
      useEditorStore.getState().setProperty("secrets", ["A", "B"]);
      expect(buildEditorStep(useEditorStore.getState(), saved)).toMatchObject({
        secrets: ["A", "B"],
      });
      useEditorStore.getState().setProperty("secrets", undefined);
      expect(
        buildEditorStep(useEditorStore.getState(), saved)
      ).not.toHaveProperty("secrets");
    });

    it("removes color, sandbox, sandboxMode and additionalArgs reset to default", () => {
      selectQueueStep(saved);
      const editor = useEditorStore.getState();
      editor.setProperty("color", undefined);
      editor.setProperty("sandbox", undefined);
      editor.setProperty("sandboxMode", undefined);
      editor.setProperty("additionalArgs", "");
      const built = buildEditorStep(useEditorStore.getState(), saved);
      for (const key of ["color", "sandbox", "sandboxMode", "additionalArgs"]) {
        expect(built).not.toHaveProperty(key);
      }
    });

    it("drops a custom end condition with a blank script", () => {
      selectQueueStep(saved);
      useEditorStore
        .getState()
        .setProperty("endCondition", { script: "  " } as never);
      expect(
        buildEditorStep(useEditorStore.getState(), saved)
      ).not.toHaveProperty("endCondition");
    });

    it("removes the name once it is blanked", () => {
      const named = { ...saved, name: "Old" } as WorkflowStep;
      selectQueueStep(named);
      useEditorStore.getState().setPromptName("");
      expect(
        buildEditorStep(useEditorStore.getState(), named)
      ).not.toHaveProperty("name");
    });

    it("keeps enabled: false", () => {
      selectQueueStep(saved);
      useEditorStore.getState().setStepEnabled(false);
      expect(buildEditorStep(useEditorStore.getState(), saved)).toMatchObject({
        enabled: false,
      });
    });
  });

  it("drops null script values the host would clear", () => {
    const step = {
      type: STEP_TYPES.SCRIPT,
      script: "echo",
      secrets: ["X"],
    } as WorkflowStep;
    selectQueueStep(step);
    useEditorStore.getState().setProperty("secrets", null);
    expect(buildEditorStep(useEditorStore.getState(), step)).not.toHaveProperty(
      "secrets"
    );
  });
});
