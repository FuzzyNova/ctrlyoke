import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  ChildRunRowView,
  SubWorkflowHeaderRowView,
} from "@components/output/ChildRunRowView";
import type {
  SubWorkflowChildRow,
  SubWorkflowHeaderRow,
} from "@utils/outputRows";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
  STEP_STATUS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  WORKTREE_MERGE_OUTCOMES,
  WORKTREE_MODES,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";

const postMessage = vi.fn();

function buildChild(child: Partial<ChildRunRowData> = {}): ChildRunRowData {
  return {
    attemptsTruncated: false,
    child: { segment: "lane", attempt: 1 },
    stepId: "lane",
    name: "Lane workflow",
    executionState: EXECUTION_STATES.COMPLETED,
    stepsRun: 3,
    stepCount: 3,
    descendantCount: 0,
    ...child,
  };
}

function buildRow(child: Partial<ChildRunRowData> = {}): SubWorkflowChildRow {
  return {
    key: "queue:1:child:lane#1",
    rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
    estimateSize: 60,
    child: buildChild(child),
  };
}

function buildHeader(
  child: Partial<ChildRunRowData> = {},
  overrides: Partial<SubWorkflowHeaderRow> = {}
): SubWorkflowHeaderRow {
  return {
    key: "queue:1:child:lane#1:header",
    rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
    stepLabel: "Step 2",
    stepName: "Lane workflow",
    showAttempt: false,
    estimateSize: 30,
    child: buildChild(child),
    ...overrides,
  };
}

beforeEach(() => {
  useUiStore.setState({
    displayedViewAddress: {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-root",
    } as never,
    inlineFrames: [],
  });
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockClear();
});

describe("ChildRunRowView", () => {
  it("shows singular and plural follow-ups only when present", () => {
    const { rerender } = render(
      <ChildRunRowView row={buildRow({ followUps: 1 })} />
    );
    expect(screen.getByText("+1 follow-up")).toBeInTheDocument();
    rerender(<ChildRunRowView row={buildRow({ followUps: 2 })} />);
    expect(screen.getByText("+2 follow-ups")).toBeInTheDocument();
    rerender(<ChildRunRowView row={buildRow()} />);
    expect(screen.queryByText(/follow-up/)).not.toBeInTheDocument();
  });
  it("shows a completed child's state, progress, duration, tokens and summary line", () => {
    const { container } = render(
      <ChildRunRowView
        row={buildRow({
          activeExecutionMs: 75_000,
          tokenTotals: {
            total: 12_300,
            costUsd: 0.42,
          } as ChildRunRowData["tokenTotals"],
          summaryLine: "All checks   passed",
        })}
      />
    );

    expect(screen.getByText("Completed")).toHaveClass("text-indicator-success");
    expect(container.querySelector(".codicon-pass")).toHaveClass(
      "text-indicator-success"
    );
    // The step's label is the header's, so the progress never sits next to it.
    expect(screen.queryByText("Step 2")).not.toBeInTheDocument();
    expect(screen.getByText("3 / 3 steps")).toBeInTheDocument();
    expect(screen.getByText("1:15")).toBeInTheDocument();
    expect(screen.getByText(/12\.3k tokens/)).toBeInTheDocument();
    expect(screen.getByText("≈$0.42")).toBeInTheDocument();
    // Whitespace collapses to one line.
    expect(screen.getByText("All checks passed")).toBeInTheDocument();
  });

  it("shows the current step in place of a summary while the child runs, with no worktree or failure yet", () => {
    render(
      <ChildRunRowView
        row={buildRow({
          executionState: EXECUTION_STATES.RUNNING,
          stepsRun: 1,
          stepCount: 3,
          currentStep: { label: "Run tests", status: STEP_STATUS.RUNNING },
          summaryLine: "stale earlier line",
        })}
      />
    );

    expect(screen.getByText("Running")).toHaveClass("text-charts-blue");
    expect(screen.getByText("1 / 3 steps")).toBeInTheDocument();
    expect(screen.getByText(/Run tests · running/).textContent).toBe(
      `${SUB_WORKFLOW_DASHBOARD_LABELS.currentStepPrefix} Run tests · running`
    );
    expect(screen.queryByText("stale earlier line")).not.toBeInTheDocument();
    expect(screen.queryByText(/Branch:/)).not.toBeInTheDocument();
  });

  it("shows a failed child's failure message and error icon", () => {
    const { container } = render(
      <ChildRunRowView
        row={buildRow({
          executionState: EXECUTION_STATES.ERROR,
          failureMessage: "Step 2 exited with code 1",
          summaryLine: "ignored when failed",
        })}
      />
    );

    expect(screen.getByText("Step 2 exited with code 1")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(container.querySelector(".codicon-error")).toHaveClass(
      "text-indicator-error"
    );
  });

  it("shows the worktree branch, merge outcome and conflict files", () => {
    render(
      <ChildRunRowView
        row={buildRow({
          worktree: {
            mode: WORKTREE_MODES.MANAGED,
            branchName: "ctrlyoke/lane",
            baseCommit: "abc",
            mergeOutcome: WORKTREE_MERGE_OUTCOMES.CONFLICT,
            conflictFiles: ["a.ts", "b.ts"],
          },
        })}
      />
    );

    const line = screen.getByText(/Branch: ctrlyoke\/lane/);
    expect(line.textContent).toContain(
      `${SUB_WORKFLOW_DASHBOARD_LABELS.merge}: ${WORKTREE_MERGE_OUTCOMES.CONFLICT}`
    );
    expect(line.textContent).toContain("Conflicts: a.ts, b.ts");
  });

  it("counts nested runs on the status line", () => {
    const { rerender } = render(<ChildRunRowView row={buildRow()} />);
    expect(screen.queryByText(/nested/)).not.toBeInTheDocument();
    rerender(<ChildRunRowView row={buildRow({ descendantCount: 2 })} />);
    expect(screen.getByText("2 nested")).toBeInTheDocument();
  });
});

describe("SubWorkflowHeaderRowView", () => {
  it("is a step header: workflow icon, label and name, no brackets", () => {
    const { container } = render(
      <SubWorkflowHeaderRowView row={buildHeader()} />
    );
    expect(container.querySelector(".codicon-list-tree")).not.toBeNull();
    expect(screen.getByText("Step 2")).toBeInTheDocument();
    expect(screen.getByText("Lane workflow")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/[[\]]/);
    expect(
      screen.getByRole("heading", {
        name: "Step 2, Lane workflow, finished",
      })
    ).toBeInTheDocument();
  });

  it("names the attempt only when the step ran more than once", () => {
    const { rerender } = render(
      <SubWorkflowHeaderRowView row={buildHeader()} />
    );
    expect(screen.queryByText(/Attempt/)).not.toBeInTheDocument();
    rerender(
      <SubWorkflowHeaderRowView row={buildHeader({}, { showAttempt: true })} />
    );
    expect(screen.getByText("Attempt 1")).toBeInTheDocument();
  });

  it("opens the attempt by its directory address from the chevron, and offers no changes button without changes", () => {
    render(<SubWorkflowHeaderRowView row={buildHeader()} />);

    expect(screen.queryByText(/changes/i)).not.toBeInTheDocument();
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
        child: [{ segment: "lane", attempt: 1 }],
      },
    });
  });

  it("offers no changes button when the child recorded none", () => {
    render(
      <SubWorkflowHeaderRowView
        row={buildHeader({ changeCount: { total: 0, undone: 0 } })}
      />
    );
    expect(screen.queryByText(/changes/i)).not.toBeInTheDocument();
  });

  it("requests the child's history and opens the changes dialog from the header button", () => {
    render(
      <SubWorkflowHeaderRowView
        row={buildHeader({ changeCount: { total: 3, undone: 1 } })}
      />
    );

    fireEvent.click(screen.getByText(/changes/i));

    const run = {
      workflowKey: "wf",
      runRef: "run-root",
      child: [{ segment: "lane", attempt: 1 }],
    };
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES,
        run,
      })
    );
    const dialog = useUiStore.getState().childChangesDialog;
    expect(dialog?.run).toEqual(run);
    expect(dialog?.name).toBe("Lane workflow");
  });
});
