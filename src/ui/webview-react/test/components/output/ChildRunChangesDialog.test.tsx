import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { ChildRunChangesDialog } from "@components/output/ChildRunChangesDialog";
import { useUiStore } from "@store/uiStore";
import {
  FINAL_STEP_PHASES,
  UNDO_DIALOG_INTENTS,
} from "@root/types/DashboardConstants";
import type { WorkflowOutputHistory } from "@root/types/OutputHistoryTypes";
import type { WorkflowStepEntry } from "@utils/promptUndo";
import { childRunChangesKey } from "@utils/childRunChanges";

const entry = {
  target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
  label: "Step 1",
  undoCandidates: [],
  redoInstructions: [],
} as unknown as WorkflowStepEntry;

const dialogProps = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@components/output/UndoChangesDialog", () => ({
  UndoChangesDialog: (props: unknown) => {
    dialogProps.current = props;
    return <div data-testid="undo-dialog" />;
  },
}));
vi.mock("@utils/childRunChanges", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@utils/childRunChanges")>()),
  buildChildRunChangeData: () => ({ entries: [entry], summary: {} }),
}));
vi.mock("@utils/hydrateWorkflowEntries", () => ({
  hydrateWorkflowStepEntries: async ({
    entries,
  }: {
    entries: WorkflowStepEntry[];
  }) => entries,
}));

const run = {
  workflowKey: "wf",
  runRef: "run-root",
  child: [{ segment: "lane", attempt: 1 }],
} as never;

const history = {
  orderedEntries: [],
  promptOutputs: {},
  executionState: "completed",
} as unknown as WorkflowOutputHistory;

beforeEach(() => {
  dialogProps.current = null;
  useUiStore.setState({
    childChangeHistories: {},
    childChangesDialog: null,
  });
});

describe("ChildRunChangesDialog", () => {
  it("renders nothing until the child's history has loaded", () => {
    useUiStore.getState().openChildChangesDialog(run, "req-1", "Lane");
    render(<ChildRunChangesDialog />);
    expect(screen.queryByTestId("undo-dialog")).not.toBeInTheDocument();
  });

  it("opens the changes dialog over the loaded child history, naming the attempt", async () => {
    useUiStore.getState().openChildChangesDialog(run, "req-1", "Lane");
    useUiStore
      .getState()
      .setChildChangeHistory(childRunChangesKey(run), history);
    render(<ChildRunChangesDialog />);

    await waitFor(() =>
      expect(screen.getByTestId("undo-dialog")).toBeInTheDocument()
    );
    expect(dialogProps.current).toMatchObject({
      intent: UNDO_DIALOG_INTENTS.VIEW,
      workflowKey: "wf",
      runRef: "run-root",
      child: [{ segment: "lane", attempt: 1 }],
      requestId: "req-1",
      workflowName: "Lane",
      workflowEntries: [entry],
    });
  });
});
