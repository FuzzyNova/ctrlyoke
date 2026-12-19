import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  describeStepProgress,
  StepProgressCount,
  withStepProgressLabel,
} from "@components/steps/StepProgressCount";
import { useStepProgress } from "@hooks/useStepProgress";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import { EXECUTION_STATES, STEP_STATUS } from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

function Harness({ layout }: { layout: "inline" | "stacked" }) {
  const progress = useStepProgress();
  return (
    <button type="button" aria-label={withStepProgressLabel("Steps", progress)}>
      <StepProgressCount progress={progress} layout={layout} />
    </button>
  );
}

function showDraft(workflowKey: string) {
  useUiStore.setState({
    displayedViewAddress: {
      workflowKey: workflowKey as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    },
  });
}

function steps(count: number): WorkflowStep[] {
  return Array.from({ length: count }, (_, i) => ({ prompt: `step ${i + 1}` }));
}

function count(): HTMLElement {
  return screen.getByTestId("step-progress-count");
}

describe("StepProgressCount", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    showDraft("workflow-a");
  });

  afterEach(cleanup);

  it("shows only the total while idle", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(4),
      executionState: EXECUTION_STATES.IDLE,
    });
    render(<Harness layout="inline" />);

    expect(count()).toHaveTextContent(/^4$/);
    expect(screen.getByRole("button")).toHaveAccessibleName("Steps, 4 steps");
  });

  it("renders nothing for a workflow with no steps", () => {
    render(<Harness layout="inline" />);

    expect(screen.queryByTestId("step-progress-count")).toBeNull();
    expect(screen.getByRole("button")).toHaveAccessibleName("Steps");
  });

  it("shows completed over total while a run is active", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(4),
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 3,
    });
    render(<Harness layout="inline" />);

    expect(count()).toHaveTextContent(/^3\/4$/);
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Steps, 3 of 4 done"
    );
  });

  it("stacks the completed count over the total in the stacked layout", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(29),
      executionState: EXECUTION_STATES.PAUSED,
      currentStep: 12,
      results: Array.from({ length: 12 }, () => ({
        status: STEP_STATUS.COMPLETED,
      })),
    });
    render(<Harness layout="stacked" />);

    const lines = Array.from(count().children).map((el) => el.textContent);
    expect(lines).toEqual(["12", "", "29"]);
  });

  it("turns the error color and names the failures once a step fails", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(3),
      executionState: EXECUTION_STATES.ERROR,
      currentStep: 1,
      results: [{ status: STEP_STATUS.FAILED }],
    });
    render(<Harness layout="inline" />);

    expect(count()).toHaveClass("text-error-fg");
    expect(count()).toHaveAttribute("data-failed", "true");
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Steps, 3 steps, 1 failed"
    );
  });

  it("bumps each time a step is added to the displayed workflow", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(4),
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 3,
    });
    render(<Harness layout="inline" />);
    expect(count()).not.toHaveClass("animate-count-bump");

    act(() => useWorkflowStore.getState().setPrompts(steps(5)));
    expect(count()).toHaveTextContent(/^3\/5$/);
    expect(count()).toHaveClass("animate-count-bump");
    const firstBump = count();

    act(() => useWorkflowStore.getState().setPrompts(steps(6)));
    expect(count()).toHaveAttribute("data-bump", "2");
    // A new node, so the animation plays again rather than staying finished.
    expect(count()).not.toBe(firstBump);
  });

  it("does not bump when a step is removed", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(4),
      executionState: EXECUTION_STATES.IDLE,
    });
    render(<Harness layout="inline" />);

    act(() => useWorkflowStore.getState().setPrompts(steps(3)));

    expect(count()).toHaveTextContent(/^3$/);
    expect(count()).not.toHaveClass("animate-count-bump");
  });

  it("does not bump when switching to a longer workflow", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(2),
      executionState: EXECUTION_STATES.IDLE,
    });
    render(<Harness layout="inline" />);

    act(() => {
      showDraft("workflow-b");
      useWorkflowStore.getState().loadWorkflow({
        fileName: "b.ctrlyoke.json",
        steps: steps(9),
        executionState: EXECUTION_STATES.IDLE,
      });
    });
    expect(count()).toHaveTextContent(/^9$/);
    expect(count()).not.toHaveClass("animate-count-bump");

    // The new view is the baseline: a step added to it bumps as usual.
    act(() => useWorkflowStore.getState().setPrompts(steps(10)));
    expect(count()).toHaveClass("animate-count-bump");
  });
});

describe("describeStepProgress", () => {
  it("uses the singular for one step", () => {
    expect(
      describeStepProgress({
        total: 1,
        completed: 0,
        failed: 0,
        isActive: false,
        statusCounts: {} as never,
      })
    ).toBe("1 step");
  });
});
