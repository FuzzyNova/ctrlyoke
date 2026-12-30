/**
 * The step list inside a run-mode inline frame (phase 3 design §2.4): the frame
 * is read-only, but selecting a step, its **Runs** menu and scrolling must work.
 * A started definition-mode wrapper (and a deleted or system lineage) still
 * dims and blocks the whole list.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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
} from "@root/types/DashboardConstants";
import type { InlineFrameMode } from "@root/types/DashboardConstants";
import {
  inlineViewAddress,
  runViewAddress,
} from "../../fixtures/viewAddresses";

const postMessage = vi.fn();

const BASE = runViewAddress("wf", "run-root");

const FRAME_ADDRESS = inlineViewAddress(BASE, ["step-a"], [{ attempt: 1 }]);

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
          _runtime: {
            stepId: "p2",
            startedAt: 1,
            completedAt: 2,
            childRun: { attempt: 1 },
          },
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

  it("opens the grandchild's run from the step's chevron through OPEN_INLINE_ADDRESS", () => {
    openFrame(INLINE_FRAME_MODES.RUN);
    render(<WorkflowStepsPanel />);

    // One attempt and a deeper level (no other runs): nothing to choose, so
    // there is no Runs list, only the one-click drill-in.
    expect(
      screen.queryByRole("button", {
        name: new RegExp(`^${SUB_WORKFLOW_DASHBOARD_LABELS.runsButton}`),
      })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.openRun,
      })
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      child: {
        workflowKey: "wf",
        runRef: "run-root",
        child: [
          { segment: "step-a", attempt: 1 },
          { segment: "p2", attempt: 1 },
        ],
      },
    });
    // Opening the child never selects the step for the editor.
    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.QUEUE
    );
  });

  it("lists the grandchild's attempts once there is more than one, and opens one", () => {
    useUiStore.setState({
      childRunRows: [{ stepId: "p2" }, { stepId: "p2" }] as never,
    });
    openFrame(INLINE_FRAME_MODES.RUN);
    render(<WorkflowStepsPanel />);

    fireEvent.click(
      screen.getByRole("button", {
        name: new RegExp(`^${SUB_WORKFLOW_DASHBOARD_LABELS.runsButton}`),
      })
    );
    // The chain the frame shows is the parent: a deeper level lists no other runs.
    const request = postMessage.mock.calls
      .map(([message]) => message)
      .find((message) => message.type === MESSAGE_TYPES.LIST_STEP_CHILD_RUNS);
    expect(request).toMatchObject({
      parent: {
        workflowKey: "wf",
        runRef: "run-root",
        child: [{ segment: "step-a", attempt: 1 }],
      },
      stepKey: "p2",
    });
    act(() =>
      useUiStore.getState().setStepChildRuns(request.requestId, [
        {
          runRef: "run-root",
          runId: 1,
          child: [
            { segment: "step-a", attempt: 1 },
            { segment: "p2", attempt: 2 },
          ],
          attempt: 2,
          executionState: "completed",
          current: true,
          inThisRun: true,
        },
      ] as never)
    );
    fireEvent.click(screen.getByText(/Attempt 2/));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      child: {
        workflowKey: "wf",
        runRef: "run-root",
        child: [
          { segment: "step-a", attempt: 1 },
          { segment: "p2", attempt: 2 },
        ],
      },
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

  it("dims a started definition-mode wrapper, which scrolls but offers no selection or edit", () => {
    openFrame(INLINE_FRAME_MODES.DEFINITION);
    render(<WorkflowStepsPanel />);
    const list = screen.getByRole("listbox");
    expect(list.className).toContain("opacity-60");
    expect(list.className).toContain("overflow-y-auto");
    expect(list.className).not.toContain("pointer-events-none");

    fireEvent.click(screen.getByText("Plain child step"));
    fireEvent.keyDown(list, { key: "a", ctrlKey: true });
    fireEvent.keyDown(list, { key: "Delete" });

    expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
      FINAL_STEP_PHASES.QUEUE
    );
    expect(useEditorStore.getState().multiSelection).toBeNull();
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.DELETE_PROMPT })
    );
  });
});
