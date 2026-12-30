import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStepClickHandler } from "@hooks/useStepClickHandler";
import { useEditorStore } from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { FINAL_STEP_PHASES, OUTPUT_HISTORY_KINDS } from "@/types/messages";
import { STEP_TYPES } from "@root/types/DashboardConstants";
import { stubOutputNavigation } from "../fixtures/readOnlyStates";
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
      isNavigationPending: () => false,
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
      isNavigationPending: () => false,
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
      isNavigationPending: () => false,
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
      isNavigationPending: () => false,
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
      isNavigationPending: () => false,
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
        isNavigationPending: () => false,
      });
      const { result } = renderHook(() => useStepClickHandler(false));

      act(() => result.current(1, modifiers));

      expect(scrollToTarget).not.toHaveBeenCalled();
      expect(useEditorStore.getState().multiSelection).toBeNull();
    }
  );

  describe("a step that was run again", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 1 };
    const options = { behavior: "smooth", align: "start" };
    let navigation: ReturnType<typeof stubOutputNavigation>;
    let scrollToAttempt: ReturnType<
      typeof vi.fn<OutputNavigationController["scrollToAttempt"]>
    >;

    const appendRun = (runIndex: number) =>
      useWorkflowStore.getState().appendLiveEntry({
        kind: OUTPUT_HISTORY_KINDS.CLI,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        runIndex,
        attemptIndex: 0,
        cliOutput: { elapsed: 1, isStreaming: false, runIndex },
        timestampMs: runIndex + 1,
        sequence: runIndex + 1,
      });

    beforeEach(() => {
      navigation = stubOutputNavigation();
      scrollToAttempt = vi.fn<OutputNavigationController["scrollToAttempt"]>();
      setActiveOutputNavigationController({
        scrollToRowIndex: vi.fn(),
        scrollToTarget: navigation.scrollToTarget,
        scrollToAttempt,
        getTargetScrollFraction: () => 0.25,
        isNavigationPending: () => false,
      });
    });

    afterEach(() => navigation.restore());

    it.each([true, false])(
      "goes to the latest run (selection allowed: %s)",
      (allowSelection) => {
        appendRun(0);
        appendRun(1);
        const { result } = renderHook(() =>
          useStepClickHandler(allowSelection)
        );

        act(() => result.current(1));

        expect(scrollToAttempt).toHaveBeenCalledWith(
          target,
          { runIndex: 1, attemptIndex: 0 },
          options
        );
        expect(navigation.scrollToTarget).not.toHaveBeenCalled();
        expect(useEditorStore.getState().selectionTarget).toEqual(
          allowSelection ? target : expect.not.objectContaining(target)
        );
      }
    );

    it("goes to the step's anchor without a re-run", () => {
      appendRun(0);
      const { result } = renderHook(() => useStepClickHandler());

      act(() => result.current(1));

      expect(navigation.scrollToTarget).toHaveBeenCalledWith(target, options);
      expect(scrollToAttempt).not.toHaveBeenCalled();
    });

    it("goes to the step's anchor for a workflow step", () => {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "test.prompt.md",
        steps: [
          { prompt: "Step 1" },
          { type: STEP_TYPES.WORKFLOW, workflow: "child.yaml" } as never,
        ],
      });
      appendRun(1);
      const { result } = renderHook(() => useStepClickHandler());

      act(() => result.current(1));

      expect(navigation.scrollToTarget).toHaveBeenCalledWith(target, options);
      expect(scrollToAttempt).not.toHaveBeenCalled();
    });
  });
});
