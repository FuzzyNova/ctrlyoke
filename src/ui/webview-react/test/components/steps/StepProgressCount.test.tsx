import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  describeStepProgress,
  formatStepProgressCount,
  StepProgressCount,
  withStepProgressLabel,
} from "@components/steps/StepProgressCount";
import { useStepProgress } from "@hooks/useStepProgress";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import { EXECUTION_STATES, STEP_STATUS } from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

function Harness({ layout = "inline" }: { layout?: "inline" | "stacked" }) {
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

/** The inline counter's text. */
function text(): string | null {
  return count().textContent;
}

/** The stacked counter's lines top to bottom; the rule between them reads "". */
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

    expect(text()).toBe("4");
    expect(screen.getByRole("button")).toHaveAccessibleName("Steps, 4 steps");
  });

  it("renders nothing for a workflow with no steps", () => {
    render(<Harness />);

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
    render(<Harness />);

    expect(text()).toBe("3/4");
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Steps, 3 of 4 done"
    );
  });

  it("stacks the completed count over the total in the stacked layout", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(4),
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 3,
    });
    const { rerender } = render(<Harness layout="stacked" />);
    expect(lines()).toEqual(["3", "", "4"]);

    act(() =>
      useWorkflowStore.setState({ executionState: EXECUTION_STATES.IDLE })
    );
    rerender(<Harness layout="stacked" />);
    expect(lines()).toEqual(["4"]);
  });

  it("shortens large counts in both layouts and still bumps", () => {
    useWorkflowStore.getState().loadWorkflow({
      fileName: "a.ctrlyoke.json",
      steps: steps(2000),
      executionState: EXECUTION_STATES.PAUSED,
      currentStep: 1500,
      results: Array.from({ length: 1500 }, () => ({
        status: STEP_STATUS.COMPLETED,
      })),
    });
    const { unmount } = render(<Harness />);
    expect(text()).toBe("1.5K/2K");
    unmount();

    render(<Harness layout="stacked" />);
    expect(lines()).toEqual(["1.5K", "", "2K"]);
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "Steps, 1500 of 2000 done"
    );

    // The shortened total doesn't change, but an added step still bumps.
    act(() => useWorkflowStore.getState().setPrompts(steps(2001)));
    expect(lines()).toEqual(["1.5K", "", "2K"]);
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
    expect(text()).toBe("3/5");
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

    expect(text()).toBe("3");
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
    expect(text()).toBe("9");
    expect(count()).not.toHaveClass("animate-count-bump");

    // The new view is the baseline: a step added to it bumps as usual.
    act(() => useWorkflowStore.getState().setPrompts(steps(10)));
    expect(count()).toHaveClass("animate-count-bump");
  });
});

describe("formatStepProgressCount", () => {
  it.each([
    [0, "0"],
    [128, "128"],
    [999, "999"],
    [1_000, "1K"],
    [1_500, "1.5K"],
    [9_999, "9.9K"],
    [12_345, "12K"],
    [999_999, "999K"],
    [1_000_000, "1M"],
    [9_999_999, "9.9M"],
    [10_000_000, "10M"],
    [2_300_000_000, "2.3B"],
  ])("formats %s as %s, never rounding up", (value, expected) => {
    expect(formatStepProgressCount(value)).toBe(expected);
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
