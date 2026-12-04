/**
 * The step list and step editor in a joined child's editable run-mode frame
 * (phase 4 design §8.3): executed steps are read-only, pending steps edit, drag
 * and delete as in a finished top-level run, and the workflow properties panel
 * stays read-only (Q3). A frame the host keeps read-only is unchanged.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowStepsPanel } from "@components/layout/WorkflowStepsPanel";
import { useRunModeSelectionLock } from "@hooks/useRunModeSelectionLock";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  STEP_STATUS,
} from "@/types/messages";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  InlinePath,
  InlineViewAddress,
  WorkflowLineageViewAddress,
} from "@root/types/CtrlYokeTypes";

const postMessage = vi.fn();

const BASE = {
  workflowKey: "wf",
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-root",
} as unknown as WorkflowLineageViewAddress;

const FRAME_ADDRESS = {
  workflowKey: "wf",
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: BASE,
  inlinePath: ["step-a"] as unknown as InlinePath,
  levels: [{ attempt: 1 }],
} as unknown as InlineViewAddress;

function openRunFrame(readOnly: boolean): void {
  useUiStore.setState({
    displayedViewAddress: FRAME_ADDRESS,
    appliedViewAddress: FRAME_ADDRESS,
    displayedDefinitionRevision: 3,
    inlineProjectionBase: BASE,
    inlineFrames: [
      {
        depth: 1,
        address: FRAME_ADDRESS,
        committed: true,
        label: "Verify",
        summary: "Inline workflow",
        mode: INLINE_FRAME_MODES.RUN,
        selection: { attempt: 1 },
        attempts: [1],
      },
    ],
    inlineProjectionReadOnly: readOnly
      ? {
          reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
          message:
            INLINE_PROJECTION_READ_ONLY_MESSAGES[
              INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
            ],
        }
      : null,
  });
}

/** A child that stopped after two steps, with a queued follow-up still pending. */
function loadStoppedChild(): void {
  useWorkflowStore.getState().loadWorkflow({
    fileName: "child",
    steps: [
      {
        prompt: "executed one",
        status: STEP_STATUS.COMPLETED,
        _runtime: { stepId: "p1", completedAt: 10 },
      },
      {
        prompt: "executed two",
        status: STEP_STATUS.COMPLETED,
        _runtime: { stepId: "p2", completedAt: 20 },
      },
      { prompt: "pending follow-up", status: STEP_STATUS.PENDING },
    ] as never,
    currentStep: 2,
    executionState: EXECUTION_STATES.STOPPED,
  });
}

describe("joined child run-mode frame: step editing", () => {
  beforeEach(() => {
    postMessage.mockReset();
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.temporal.getState().clear();
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useUiStore.getState().resetUi();
    useUiStore.setState({ stepsCollapsed: false, loadedWorkflows: [] });
    useSettingsStore.setState({
      globalSettings: {
        ...useSettingsStore.getState().globalSettings,
        confirmDeleteOperations: false,
      },
    } as never);
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(() => null), setState: vi.fn() },
    });
    loadStoppedChild();
  });

  afterEach(cleanup);

  describe("the step list", () => {
    it("deletes a pending step, which a finished top-level run also allows", () => {
      openRunFrame(false);
      render(<WorkflowStepsPanel />);

      fireEvent.click(screen.getByText("pending follow-up"));
      fireEvent.keyDown(screen.getByRole("listbox"), { key: "Delete" });

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.DELETE_PROMPT })
      );
    });

    it("does not delete an executed step", () => {
      openRunFrame(false);
      render(<WorkflowStepsPanel />);

      fireEvent.click(screen.getByText("executed one"));
      fireEvent.keyDown(screen.getByRole("listbox"), { key: "Delete" });

      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.DELETE_PROMPT })
      );
    });

    it("does not delete anything in a frame the host keeps read-only", () => {
      openRunFrame(true);
      render(<WorkflowStepsPanel />);

      fireEvent.click(screen.getByText("pending follow-up"));
      fireEvent.keyDown(screen.getByRole("listbox"), { key: "Delete" });

      expect(postMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.DELETE_PROMPT })
      );
    });
  });

  describe("the step editor lock", () => {
    function lockFor(kind: "queue", index: number): string | null {
      useEditorStore.getState().selectPrompt({ kind, index } as never, {
        prompt: "x",
      });
      return renderHook(() => useRunModeSelectionLock()).result.current;
    }

    it("locks an executed step with the reason", () => {
      openRunFrame(false);
      expect(lockFor(FINAL_STEP_PHASES.QUEUE, 0)).toBe(
        INLINE_PROJECTION_UI_TEXT.RUN_MODE_EXECUTED_STEP_LABEL
      );
    });

    it("leaves a pending step editable", () => {
      openRunFrame(false);
      expect(lockFor(FINAL_STEP_PHASES.QUEUE, 2)).toBeNull();
    });

    it("locks an executed final step and leaves a pending one open", () => {
      openRunFrame(false);
      useWorkflowStore.setState({
        finalStep: { prompt: "wrap up" },
        finalStepStatus: STEP_STATUS.COMPLETED,
      } as never);
      useEditorStore.getState().selectFinalStep({ prompt: "wrap up" });
      expect(renderHook(() => useRunModeSelectionLock()).result.current).toBe(
        INLINE_PROJECTION_UI_TEXT.RUN_MODE_EXECUTED_STEP_LABEL
      );

      useWorkflowStore.setState({ finalStepStatus: STEP_STATUS.PENDING });
      expect(
        renderHook(() => useRunModeSelectionLock()).result.current
      ).toBeNull();
    });

    it("adds no lock of its own outside an editable run-mode frame", () => {
      // The host-read-only frame is locked as a whole elsewhere.
      openRunFrame(true);
      expect(lockFor(FINAL_STEP_PHASES.QUEUE, 0)).toBeNull();
    });
  });
});
