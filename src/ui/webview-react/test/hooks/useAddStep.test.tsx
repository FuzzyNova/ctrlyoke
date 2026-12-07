import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAddStep } from "@hooks/useAddStep";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { FINAL_STEP_PHASES, MESSAGE_TYPES, STEP_TYPES } from "@/types/messages";
import { INSERT_STEP_SOURCES } from "@root/types/DashboardConstants";
import type { NewStepKind } from "@utils/addStepMenu";

const postMessage = vi.fn();
let addStep: (kind: NewStepKind, afterIndex: number) => void;

function Probe({ onRequestClose }: { onRequestClose?: () => void }) {
  addStep = useAddStep(onRequestClose);
  return (
    <div className="prompt-editor">
      <textarea data-testid="field" />
    </div>
  );
}

describe("useAddStep", () => {
  beforeEach(() => {
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(() => null), setState: vi.fn() },
    });
    useWorkflowStore.getState().resetWorkflow();
    useEditorStore.getState().resetEditor();
    useUiStore.getState().resetUi();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "t.prompt.md",
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
  });
  afterEach(() => cleanup());

  it("posts the empty step with the new-step source", () => {
    render(<Probe />);
    act(() => addStep(STEP_TYPES.SCRIPT, 1));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
      afterIndex: 1,
      step: { type: STEP_TYPES.SCRIPT, script: "" },
      source: INSERT_STEP_SOURCES.NEW_STEP,
    });
  });

  it("closes the overlay and focuses the editor synchronously, before the step arrives", () => {
    const onRequestClose = vi.fn();
    const { getByTestId } = render(<Probe onRequestClose={onRequestClose} />);
    act(() => addStep(STEP_TYPES.PROMPT, 1));
    // Nothing has echoed yet: this is the tap's own task.
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(getByTestId("field"));
    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.QUEUE
    );
  });

  it("selects the inserted step in the queue once the host echoes it", () => {
    render(<Probe />);
    act(() => addStep(STEP_TYPES.PROMPT, 0));
    act(() => {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "t.prompt.md",
        steps: [{ prompt: "one" }, { prompt: "" }, { prompt: "two" }],
      });
    });
    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 1,
    });
    expect(useEditorStore.getState().pendingPromptEditorFocus).not.toBeNull();
  });

  it("does not select anything for an unrelated queue change", () => {
    render(<Probe />);
    act(() => addStep(STEP_TYPES.PROMPT, 0));
    act(() => {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "t.prompt.md",
        steps: [{ prompt: "one" }],
      });
    });
    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.QUEUE
    );
  });
});
