/**
 * The step list inside a run-mode inline frame (phase 3 design §2.4): the frame
 * is read-only, but selecting a step, **Open run →** and scrolling must work.
 * A started definition-mode wrapper (and a deleted or system lineage) still
 * dims and blocks the whole list.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowStepsPanel } from "@components/layout/WorkflowStepsPanel";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "@/types/messages";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  InlinePath,
  WorkflowLineageViewAddress,
  InlineViewAddress,
} from "@root/types/CtrlYokeTypes";
import type { InlineFrameMode } from "@root/types/DashboardConstants";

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

function openFrame(mode: InlineFrameMode): void {
  useUiStore.setState({
    displayedViewAddress: FRAME_ADDRESS,
    appliedViewAddress: FRAME_ADDRESS,
    inlineProjectionBase: BASE,
    inlineFrames: [
      {
        depth: 1,
        address: FRAME_ADDRESS,
        committed: true,
        label: "Verify",
        summary: "Inline workflow",
        mode,
        selection: { attempt: 1 },
        attempts: [1],
      },
    ],
    inlineProjectionReadOnly: {
      reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
      message:
        INLINE_PROJECTION_READ_ONLY_MESSAGES[
          INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
        ],
    },
  });
}

describe("WorkflowStepsPanel in a run-mode inline frame", () => {
  beforeEach(() => {
    postMessage.mockReset();
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.temporal.getState().clear();
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useUiStore.getState().resetUi();
    useUiStore.setState({ stepsCollapsed: false, loadedWorkflows: [] });
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: {
        postMessage,
        getState: vi.fn(() => null),
        setState: vi.fn(),
      },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "child.prompt.md",
      steps: [
        { prompt: "Plain child step" },
        {
          type: "workflow",
          workflow: { steps: [{ prompt: "grandchild" }] },
          _runtime: { stepId: "p2", childRun: { attempt: 1 } },
        } as never,
      ],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps the list interactive, so a click selects the step for the read-only editor", () => {
    openFrame(INLINE_FRAME_MODES.RUN);
    render(<WorkflowStepsPanel />);

    expect(screen.getByRole("listbox").className).not.toContain(
      "pointer-events-none"
    );
    fireEvent.click(screen.getByText("Plain child step"));
    expect(useEditorStore.getState().selectionTarget).toMatchObject({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 0,
    });
  });

  it("opens the grandchild from Open run → through OPEN_INLINE_ADDRESS", () => {
    openFrame(INLINE_FRAME_MODES.RUN);
    render(<WorkflowStepsPanel />);

    fireEvent.click(
      screen.getByRole("button", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.openRun,
      })
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      child: expect.objectContaining({
        workflowKey: "wf",
        runRef: "run-root",
        child: [
          { segment: "step-a", attempt: 1 },
          { segment: "p2", attempt: 1 },
        ],
      }),
    });
  });

  it("offers no edit through the list: Delete and paste do nothing", () => {
    openFrame(INLINE_FRAME_MODES.RUN);
    render(<WorkflowStepsPanel />);
    fireEvent.click(screen.getByText("Plain child step"));
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Delete" });
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.DELETE_PROMPT })
    );
  });

  it("still dims and blocks the list of a started definition-mode wrapper", () => {
    openFrame(INLINE_FRAME_MODES.DEFINITION);
    render(<WorkflowStepsPanel />);
    expect(screen.getByRole("listbox").className).toContain(
      "pointer-events-none"
    );
  });
});
