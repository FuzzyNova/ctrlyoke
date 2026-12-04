import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSubWorkflowStepCard } from "@hooks/useSubWorkflowStepCard";
import { WorkflowStepItem } from "@components/steps/WorkflowStepItem";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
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
function Row({ final = false }: { final?: boolean }) {
  const card = useSubWorkflowStepCard(
    step,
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
