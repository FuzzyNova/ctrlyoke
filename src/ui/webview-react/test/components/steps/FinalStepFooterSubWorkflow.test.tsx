import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FinalStepFooter } from "@components/steps/FinalStepFooter";
import { createMessageHandlers } from "@/messaging/inboundMessageRouter";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import type { WorkflowStep } from "@store/workflowStore";
import {
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  STEP_STATUS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

const postMessage = vi.fn();

const CHILD = { childRunsByPass: { 1: { attempt: 1 } } };

/** The reproduction: a final step that runs an inline script as a child. */
function finalChild(runtime?: Record<string, unknown>): WorkflowStep {
  return {
    type: "workflow",
    name: "final child",
    workflow: { type: "script", script: "sleep 15" },
    _runtime: { stepId: "final-id", ...runtime },
  } as unknown as WorkflowStep;
}

function renderFooter(finalStep: WorkflowStep) {
  return render(
    <FinalStepFooter
      finalStep={finalStep}
      status={STEP_STATUS.RUNNING}
      loopCount={0}
      phase={FINAL_STEP_PHASES.FINAL_STEP}
      isExpanded
      isSelected={false}
      isReadOnly={false}
      isDisabled={false}
      onSelect={vi.fn()}
      onToggleExpanded={vi.fn()}
      onToggleEnabled={vi.fn()}
    />
  );
}

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  // A child run lives under a run, so the step is shown on that run's view.
  useUiStore.setState({
    displayedViewAddress: {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-root",
    } as never,
  });
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockClear();
});

describe("FinalStepFooter with a workflow final step", () => {
  it("titles the card with the step's own name, not the inner script", () => {
    renderFooter(finalChild());

    expect(screen.getByText("final child")).toBeInTheDocument();
    expect(screen.queryByText("sleep 15")).not.toBeInTheDocument();
  });

  it("offers the child run while it is running, and opens it", () => {
    renderFooter(finalChild(CHILD));

    fireEvent.click(
      screen.getByRole("button", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.openRun,
      })
    );

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey: "wf",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-root",
          child: [{ segment: "final-1", attempt: 1 }],
        },
      })
    );
  });

  it("shows no link before the child run is known", () => {
    renderFooter(finalChild());

    expect(
      screen.queryByRole("button", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.openRun,
      })
    ).toBeNull();
  });

  it("shows the link once the host announces the child run to the store", () => {
    useWorkflowStore.getState().setFinalStep(finalChild());
    function Live() {
      const finalStep = useWorkflowStore((s) => s.finalStep);
      return finalStep ? renderFooterElement(finalStep) : null;
    }
    render(<Live />);
    expect(
      screen.queryByRole("button", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.openRun,
      })
    ).toBeNull();

    act(() =>
      createMessageHandlers(false)[MESSAGE_TYPES.FINAL_PROMPT_STATUS_CHANGED]({
        status: STEP_STATUS.RUNNING,
        loopCount: 0,
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        details: CHILD,
      } as never)
    );

    expect(
      screen.getByRole("button", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.openRun,
      })
    ).toBeInTheDocument();
  });
});

function renderFooterElement(finalStep: WorkflowStep) {
  return (
    <FinalStepFooter
      finalStep={finalStep}
      status={STEP_STATUS.RUNNING}
      loopCount={0}
      phase={FINAL_STEP_PHASES.FINAL_STEP}
      isExpanded
      isSelected={false}
      isReadOnly={false}
      isDisabled={false}
      onSelect={vi.fn()}
      onToggleExpanded={vi.fn()}
      onToggleEnabled={vi.fn()}
    />
  );
}
