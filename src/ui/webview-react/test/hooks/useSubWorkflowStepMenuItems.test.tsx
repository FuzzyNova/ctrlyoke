import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MESSAGE_TYPES,
  STEP_LIST_READ_ONLY_LABEL,
  STEP_STATUS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import type { WorkflowStep } from "@store/workflowStore";
import { useSubWorkflowStepMenuItems } from "@hooks/useSubWorkflowStepMenuItems";
import type { ContextMenuItem } from "@components/shared/ContextMenu";
import { runViewAddress } from "../fixtures/viewAddresses";

const { postMessage, sendMessage } = vi.hoisted(() => ({
  postMessage: vi.fn(),
  sendMessage: vi.fn(),
}));
vi.mock("@hooks/useVsCodeApi", () => ({
  getVsCodeApi: () => ({ postMessage }),
}));
vi.mock("@messaging/sendMessage", () => ({ sendMessage }));

const LABELS = SUB_WORKFLOW_DASHBOARD_LABELS;

function workflowStep(runtime: Record<string, unknown> = {}): WorkflowStep {
  return {
    type: "workflow",
    workflow: { steps: [{ prompt: "child" }] },
    _runtime: { stepId: "s1", ...runtime },
  } as unknown as WorkflowStep;
}

const item = (entries: unknown[], label: string) =>
  entries.find(
    (entry) => (entry as ContextMenuItem).label === label
  ) as ContextMenuItem;

beforeEach(() => {
  postMessage.mockClear();
  sendMessage.mockClear();
  useUiStore.setState({
    displayedViewAddress: runViewAddress("wf", "run-root"),
    inlineFrames: [],
  });
});

describe("useSubWorkflowStepMenuItems", () => {
  it("offers Open Workflow, and no delete, before the step has run", () => {
    const { result } = renderHook(() => useSubWorkflowStepMenuItems());
    const entries = result.current.buildSubWorkflowMenuItems(
      workflowStep(),
      STEP_STATUS.PENDING,
      "s1"
    );
    expect(item(entries, LABELS.openDefinitionMenu)).toBeDefined();
    expect(item(entries, LABELS.deleteChildRun)).toBeUndefined();
  });

  it("offers nothing for a prompt step", () => {
    const { result } = renderHook(() => useSubWorkflowStepMenuItems());
    expect(
      result.current.buildSubWorkflowMenuItems(
        { prompt: "hi" } as unknown as WorkflowStep,
        STEP_STATUS.PENDING,
        "s1"
      )
    ).toEqual([]);
  });

  it("opens the child run and deletes it after confirmation", () => {
    const { result } = renderHook(() => useSubWorkflowStepMenuItems());
    const entries = result.current.buildSubWorkflowMenuItems(
      workflowStep({ startedAt: 1, completedAt: 2, childRun: { attempt: 1 } }),
      STEP_STATUS.COMPLETED,
      "s1"
    );

    item(entries, LABELS.openRunMenu).onClick();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS })
    );

    const remove = item(entries, LABELS.deleteChildRun);
    expect(remove.disabled).toBe(false);
    act(() => remove.onClick());
    render(<>{result.current.childRunDeleteModal}</>);
    expect(screen.getByText("Attempt 1")).toBeInTheDocument();
    fireEvent.click(screen.getByText(LABELS.runsDeleteConfirm));

    expect(sendMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.DELETE_CHILD_RUN,
      expect.objectContaining({
        run: expect.objectContaining({ workflowKey: "wf", runRef: "run-root" }),
      })
    );
  });

  it("refuses to delete a child run while its step is running", () => {
    const { result } = renderHook(() => useSubWorkflowStepMenuItems());
    const entries = result.current.buildSubWorkflowMenuItems(
      workflowStep({ startedAt: 1, childRun: { attempt: 1 } }),
      STEP_STATUS.RUNNING,
      "s1"
    );
    expect(item(entries, LABELS.deleteChildRun).disabled).toBe(true);
  });

  it("disables delete, but not open, in a read-only workflow", () => {
    useUiStore.setState({ viewedLineageIsSystemGenerated: true });
    const { result } = renderHook(() => useSubWorkflowStepMenuItems());
    const entries = result.current.buildSubWorkflowMenuItems(
      workflowStep({ startedAt: 1, completedAt: 2, childRun: { attempt: 1 } }),
      STEP_STATUS.COMPLETED,
      "s1"
    );

    expect(item(entries, LABELS.openRunMenu).disabled).toBe(false);
    expect(item(entries, LABELS.deleteChildRun)).toMatchObject({
      disabled: true,
      disabledTitle: STEP_LIST_READ_ONLY_LABEL,
    });
    useUiStore.setState({ viewedLineageIsSystemGenerated: false });
  });
});
