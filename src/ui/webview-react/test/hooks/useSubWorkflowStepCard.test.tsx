import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSubWorkflowStepCard } from "@hooks/useSubWorkflowStepCard";
import { WorkflowStepItem } from "@components/steps/WorkflowStepItem";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import {
  EXECUTION_STATES,
  RESOLVED_WORKFLOW_SOURCE_STATES,
  STEP_STATUS,
  STEP_TYPES,
} from "@root/types/DashboardConstants";

const step: WorkflowStep = {
  type: STEP_TYPES.WORKFLOW,
  workflow: "child.yaml",
  _runtime: { stepId: "p1" },
  resolvedWorkflow: {
    definition: { steps: [{ prompt: "first" }, { prompt: "follow-up" }] },
    sourcePath: "child.yaml",
    sourceHash: "a".repeat(64),
    loadedAt: 1,
  },
};
function Row({
  final = false,
  row = step,
}: {
  final?: boolean;
  row?: WorkflowStep;
}) {
  const card = useSubWorkflowStepCard(
    row,
    STEP_STATUS.PENDING,
    undefined,
    final
  );
  return (
    <WorkflowStepItem
      index={0}
      text="child.yaml"
      status={STEP_STATUS.PENDING}
      stepType={STEP_TYPES.WORKFLOW}
      {...card}
    />
  );
}
describe("file snapshot wrapper row", () => {
  it("marks a parallel group member by its own step id, and shows no marker for UNCHECKED", () => {
    const member = { ...step, _runtime: { stepId: "p3" } };
    useUiStore.setState({
      resolvedWorkflowSources: {
        p3: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
        p4: RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED,
      },
    });
    const { unmount } = render(<Row row={member} />);
    expect(
      screen.getByText("Runs child.yaml · 2 steps · File changed")
    ).toBeInTheDocument();
    unmount();
    render(<Row row={{ ...step, _runtime: { stepId: "p4" } }} />);
    expect(screen.getByText("Runs child.yaml · 2 steps")).toBeInTheDocument();
  });
  beforeEach(() => {
    useUiStore.getState().resetUi();
    useWorkflowStore.getState().resetWorkflow();
  });
  afterEach(cleanup);
  it.each([false, true])(
    "shows snapshot count and source state for final=%s",
    (final) => {
      useUiStore.setState({
        resolvedWorkflowSources: {
          [final ? "finalStep" : "p1"]: RESOLVED_WORKFLOW_SOURCE_STATES.MISSING,
        },
      });
      render(<Row final={final} />);
      expect(
        screen.getByText("Runs child.yaml · 2 steps · File missing")
      ).toBeInTheDocument();
    }
  );
});

describe("child run stats", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
    useWorkflowStore.getState().resetWorkflow();
  });
  afterEach(cleanup);

  const attempt = (
    attemptNumber: number,
    stepsRun: number,
    stepId = "p1"
  ): ChildRunRowData => ({
    attemptsTruncated: false,
    child: { segment: stepId, attempt: attemptNumber },
    stepId,
    name: "child",
    executionState: EXECUTION_STATES.RUNNING,
    stepsRun,
    stepCount: 2,
    activeExecutionMs: 61_000,
    descendantCount: 0,
  });

  it("shows the step's latest attempt, and nothing before it has one", () => {
    const { unmount } = render(<Row />);
    expect(screen.queryByText(/^\d+ \/ \d+ steps$/)).toBeNull();
    unmount();

    useUiStore.setState({
      childRunRows: [attempt(1, 2), attempt(2, 1), attempt(1, 2, "other")],
    });
    render(<Row />);
    expect(screen.getByText("1 / 2 steps")).toBeInTheDocument();
    expect(screen.getByText("1:01")).toBeInTheDocument();
  });
});
