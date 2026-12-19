import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  describeStepProgress,
  formatStepProgressCount,
  STEP_PROGRESS_COUNT_MAX,
  StepProgressCount,
  withStepProgressLabel,
} from "@components/steps/StepProgressCount";
import { useStepProgress } from "@hooks/useStepProgress";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import { EXECUTION_STATES, STEP_STATUS } from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

function Harness() {
  const progress = useStepProgress();
  return (
    <button type="button" aria-label={withStepProgressLabel("Steps", progress)}>
      <StepProgressCount progress={progress} size="xs" />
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

/** The counter's lines top to bottom; the rule between them reads "". */
function lines(): Array<string | null> {
  return Array.from(count().children).map((el) => el.textContent);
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
    render(<Harness />);

    expect(lines()).toEqual(["4"]);
    expect(screen.getByRole("button")).toHaveAccessibleName("Steps, 4 steps");
  });

  it("renders nothing for a workflow with no steps", () => {
    render(<Harness />);

    expect(screen.queryByTestId("step-progress-count")).toBeNull();
    expect(screen.getByRole("button")).toHaveAccessibleName("Steps");
  });

  it("stacks the completed count over the total while a run is active", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(4),
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 3,
    });
    render(<Harness />);

    expect(lines()).toEqual(["3", "", "4"]);
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Steps, 3 of 4 done"
    );
  });

  it("caps each line at 999+ and keeps the exact counts in the label", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(1000),
      executionState: EXECUTION_STATES.PAUSED,
      currentStep: 999,
      results: Array.from({ length: 999 }, () => ({
        status: STEP_STATUS.COMPLETED,
      })),
    });
    render(<Harness />);
    expect(lines()).toEqual(["999", "", "999+"]);
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Steps, 999 of 1000 done"
    );

    // Past the cap the number stops changing, but an added step still bumps.
    act(() => useWorkflowStore.getState().setPrompts(steps(1001)));
    expect(lines()).toEqual(["999", "", "999+"]);
    expect(count()).toHaveClass("animate-count-bump");
  });

  it("turns the error color and names the failures once a step fails", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(3),
      executionState: EXECUTION_STATES.ERROR,
      currentStep: 1,
      results: [{ status: STEP_STATUS.FAILED }],
    });
    render(<Harness />);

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
    render(<Harness />);
    expect(count()).not.toHaveClass("animate-count-bump");

    act(() => useWorkflowStore.getState().setPrompts(steps(5)));
    expect(lines()).toEqual(["3", "", "5"]);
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
    render(<Harness />);

    act(() => useWorkflowStore.getState().setPrompts(steps(3)));

    expect(lines()).toEqual(["3"]);
    expect(count()).not.toHaveClass("animate-count-bump");
  });

  it("does not bump when switching to a longer workflow", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(2),
      executionState: EXECUTION_STATES.IDLE,
    });
    render(<Harness />);

    act(() => {
      showDraft("workflow-b");
      useWorkflowStore.getState().loadWorkflow({
        fileName: "b.ctrlyoke.json",
        steps: steps(9),
        executionState: EXECUTION_STATES.IDLE,
      });
    });
    expect(lines()).toEqual(["9"]);
    expect(count()).not.toHaveClass("animate-count-bump");

    // The new view is the baseline: a step added to it bumps as usual.
    act(() => useWorkflowStore.getState().setPrompts(steps(10)));
    expect(count()).toHaveClass("animate-count-bump");
  });
});

describe("formatStepProgressCount", () => {
  it("spells out counts up to the cap and caps the rest", () => {
    expect(formatStepProgressCount(0)).toBe("0");
    expect(formatStepProgressCount(STEP_PROGRESS_COUNT_MAX)).toBe("999");
    expect(formatStepProgressCount(STEP_PROGRESS_COUNT_MAX + 1)).toBe("999+");
    expect(formatStepProgressCount(10_000_000)).toBe("999+");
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
