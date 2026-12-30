import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStepListContextMenus } from "@hooks/useStepListContextMenus";
import { useEditorStore } from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";
import {
  READ_ONLY_STATES,
  stubOutputNavigation,
} from "../fixtures/readOnlyStates";
import { appendFinalPassAttempt } from "../fixtures/stepAttempts";

vi.mock("@hooks/useVsCodeApi", () => ({
  getVsCodeApi: () => ({
    getState: () => null,
    setState: () => {},
    postMessage: () => {},
  }),
}));

describe("useStepListContextMenus final step clicks", () => {
  let navigation: ReturnType<typeof stubOutputNavigation>;
  const pass = (index: number) => ({
    kind: FINAL_STEP_PHASES.FINAL_STEP,
    index,
  });

  beforeEach(() => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }],
      finalStep: { prompt: "Final" },
    });
    useEditorStore.getState().enterNewPromptMode();
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    navigation = stubOutputNavigation();
  });

  afterEach(() => {
    navigation.restore();
    useUiStore.setState({
      inlineProjectionReadOnly: null,
      inlineFrames: [],
      displayedViewAddress: null,
      appliedViewAddress: null,
      viewingDeletedWorkflow: null,
      viewedLineageIsSystemGenerated: false,
      loadedWorkflows: [],
      activeWorkflowId: null,
    });
    useWorkflowStore.getState().resetWorkflow();
  });

  const editable = { name: "an editable workflow", apply: () => {} };

  describe.each([{ ...editable, selectable: true }, ...READ_ONLY_STATES])(
    "in $name",
    ({ apply, selectable }) => {
      it("scrolls to a pass or an attempt, selecting where allowed", () => {
        act(apply);
        const { result } = renderHook(() => useStepListContextMenus());

        act(() => result.current.handleFinalPassSelect(0));
        expect(navigation.scrollToTarget).toHaveBeenLastCalledWith(
          pass(0),
          expect.anything()
        );
        expect(useEditorStore.getState().isFinalStepMode()).toBe(selectable);

        const attempt = { runIndex: 0, attemptIndex: 0 };
        act(() => result.current.handleFinalPassSelect(1, attempt));
        expect(navigation.scrollToAttempt).toHaveBeenLastCalledWith(
          pass(1),
          attempt,
          expect.anything()
        );
      });
    }
  );

  it("only selects a final step that has no output yet", () => {
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "One" }],
      finalStep: { prompt: "Final" },
    });
    const { result } = renderHook(() => useStepListContextMenus());

    act(() => result.current.handleFinalStepSelect());

    expect(navigation.scrollToTarget).not.toHaveBeenCalled();
    expect(navigation.scrollToAttempt).not.toHaveBeenCalled();
    expect(useEditorStore.getState().isFinalStepMode()).toBe(true);
  });

  it("scrolls the final step itself to its newest pass", () => {
    const { result } = renderHook(() => useStepListContextMenus());

    act(() => result.current.handleFinalStepSelect());

    expect(navigation.scrollToTarget).toHaveBeenCalledWith(
      pass(1),
      expect.anything()
    );
    expect(useEditorStore.getState().isFinalStepMode()).toBe(true);
  });
});
