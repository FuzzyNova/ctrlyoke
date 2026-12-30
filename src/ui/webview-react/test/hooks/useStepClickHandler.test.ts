import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStepClickHandler } from "@hooks/useStepClickHandler";
import { useEditorStore } from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { FINAL_STEP_PHASES } from "@/types/messages";
import {
  setActiveOutputNavigationController,
  type OutputNavigationController,
} from "@utils/outputNavigation";

function resetStores() {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useEditorStore.getState().resetEditor();
  useUiStore.getState().resetUi();
}

describe("useStepClickHandler", () => {
  let originalRequestAnimationFrame: typeof window.requestAnimationFrame;

  beforeEach(() => {
    resetStores();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "test.prompt.md",
      steps: [{ prompt: "Step 1" }, { prompt: "Step 2" }, { prompt: "Step 3" }],
    });

    originalRequestAnimationFrame = window.requestAnimationFrame;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }) as typeof window.requestAnimationFrame;
  });

  afterEach(() => {
    setActiveOutputNavigationController(null);
    window.requestAnimationFrame = originalRequestAnimationFrame;
  });

  it("navigates when the active output controller has a target even without a raw CLI entry", () => {
    const scrollToTarget = vi.fn();
    const controller: OutputNavigationController = {
      scrollToRowIndex: vi.fn(),
      scrollToTarget,
      scrollToAttempt: vi.fn(),
      getTargetScrollFraction: vi.fn(() => 0.25),
    };
    setActiveOutputNavigationController(controller);

    const { result } = renderHook(() => useStepClickHandler());

    act(() => {
      result.current(0);
    });

    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 0,
    });
    expect(scrollToTarget).toHaveBeenCalledWith(
      { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      { behavior: "smooth", align: "start" }
    );
  });

  it("skips navigation when the output controller has no anchor for the step", () => {
    const scrollToTarget = vi.fn();
    const controller: OutputNavigationController = {
      scrollToRowIndex: vi.fn(),
      scrollToTarget,
      scrollToAttempt: vi.fn(),
      getTargetScrollFraction: vi.fn(() => null),
    };
    setActiveOutputNavigationController(controller);

    const { result } = renderHook(() => useStepClickHandler());

    act(() => {
      result.current(0);
    });

    expect(scrollToTarget).not.toHaveBeenCalled();
  });

  it("scrolls after a toggle adds the clicked step", () => {
    const scrollToTarget = vi.fn();
    setActiveOutputNavigationController({
      scrollToRowIndex: vi.fn(),
      scrollToTarget,
      scrollToAttempt: vi.fn(),
      getTargetScrollFraction: vi.fn(() => 0.25),
    });
    useEditorStore
      .getState()
      .selectPrompt(
        { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
        useWorkflowStore.getState().steps[0]
      );
    const { result } = renderHook(() => useStepClickHandler());

    act(() => result.current(2, { range: false, toggle: true }));

    expect(scrollToTarget).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().multiSelection?.indices).toEqual([0, 2]);
  });

  it("does not scroll after a toggle removes the clicked step", () => {
    const scrollToTarget = vi.fn();
    setActiveOutputNavigationController({
      scrollToRowIndex: vi.fn(),
      scrollToTarget,
      scrollToAttempt: vi.fn(),
      getTargetScrollFraction: vi.fn(() => 0.25),
    });
    useEditorStore.getState().selectAllSteps();
    const { result } = renderHook(() => useStepClickHandler());

    act(() => result.current(0, { range: false, toggle: true }));

    expect(scrollToTarget).not.toHaveBeenCalled();
    expect(useEditorStore.getState().multiSelection?.indices).toEqual([1, 2]);
  });

  it("navigates without selecting where selection is not allowed", () => {
    const scrollToTarget = vi.fn();
    setActiveOutputNavigationController({
      scrollToRowIndex: vi.fn(),
      scrollToTarget,
      scrollToAttempt: vi.fn(),
      getTargetScrollFraction: vi.fn(() => 0.25),
    });
    const { result } = renderHook(() => useStepClickHandler(false));

    act(() => result.current(1));

    expect(scrollToTarget).toHaveBeenCalledWith(
      { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
      { behavior: "smooth", align: "start" }
    );
    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.QUEUE
    );
  });

  it.each([
    { range: true, toggle: false },
    { range: false, toggle: true },
    { range: true, toggle: true },
  ])(
    "ignores a modifier click where selection is not allowed (%o)",
    (modifiers) => {
      const scrollToTarget = vi.fn();
      setActiveOutputNavigationController({
        scrollToRowIndex: vi.fn(),
        scrollToTarget,
        scrollToAttempt: vi.fn(),
        getTargetScrollFraction: vi.fn(() => 0.25),
      });
      const { result } = renderHook(() => useStepClickHandler(false));

      act(() => result.current(1, modifiers));

      expect(scrollToTarget).not.toHaveBeenCalled();
      expect(useEditorStore.getState().multiSelection).toBeNull();
    }
  );
});
