/**
 * "View N changes" for a child attempt, through the real inbound router, row,
 * dialog, hydration and entry builder: nothing between the host's messages and
 * the rendered dialog is mocked except the diff renderer and the toast.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const { notifyUserMock } = vi.hoisted(() => ({ notifyUserMock: vi.fn() }));
vi.mock("@utils/notifyUser", () => ({
  notifyUser: notifyUserMock,
  showWebviewToast: vi.fn(),
}));
vi.mock("@components/diff/TextDiffView", () => ({
  TextDiffView: () => <div data-testid="dialog-diff-view" />,
}));

import { ChildRunChangesDialog } from "@components/output/ChildRunChangesDialog";
import { SubWorkflowHeaderRowView } from "@components/output/ChildRunRowView";
import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { childRunChangesKey } from "@utils/childRunChangesKey";
import type { SubWorkflowHeaderRow } from "@utils/outputRows";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { WorkflowOutputHistory } from "@root/types/OutputHistoryTypes";
import type { ChildRunAddress } from "@root/types/SubWorkflowTypes";
import {
  CLI_EVENT_TYPES,
  EXECUTION_STATES,
  FILE_OPERATION_KINDS,
  FINAL_STEP_PHASES,
  INLINE_FRAME_MODES,
  MESSAGE_TYPES,
  OUTPUT_HISTORY_KINDS,
  OUTPUT_ROW_KINDS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { IMPORTED_OUTPUT_READ_ONLY_MESSAGE } from "@root/utils/ImportedRunUndo";
import { stubElementLayoutForFile } from "../../fixtures/elementLayout";

stubElementLayoutForFile({
  height: (element) => (element.classList.contains("flex-1") ? 600 : 40),
});

const postMessage = vi.fn();

const ROOT = {
  workflowKey: "wf",
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-root",
} as never;

const RUN: ChildRunAddress = {
  workflowKey: "wf" as never,
  runRef: "run-root" as never,
  child: [{ segment: "lane", attempt: 1 }],
};

function historyWithFiles(paths: string[]): WorkflowOutputHistory {
  return {
    executionState: EXECUTION_STATES.COMPLETED,
    orderedEntries: paths.length
      ? [
          {
            kind: OUTPUT_HISTORY_KINDS.CLI,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            runIndex: 0,
            attemptIndex: 0,
            cliOutput: {
              structured: {
                events: paths.map((path) => ({
                  type: CLI_EVENT_TYPES.FILE_WRITE,
                  data: { path, content: "created", success: true },
                })),
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
              timestampMs: 1001,
            },
            timestampMs: 1001,
            sequence: 1,
          },
        ]
      : [],
    promptOutputs: paths.length
      ? {
          0: {
            workspaceSnapshot: {
              capturedAt: 1,
              strategy: "filesystem",
              changedFiles: paths.map((path) => ({
                path,
                changeType: FILE_OPERATION_KINDS.CREATED,
              })),
            },
          },
        }
      : {},
  } as unknown as WorkflowOutputHistory;
}

function row(
  changeCount?: ChildRunRowData["changeCount"]
): SubWorkflowHeaderRow {
  return {
    key: "queue:0:child:lane#1:header",
    rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    stepLabel: "Step 1",
    stepName: "Lane workflow",
    showAttempt: false,
    estimateSize: 60,
    child: {
      attemptsTruncated: false,
      child: { segment: "lane", attempt: 1 },
      stepId: "lane",
      name: "Lane workflow",
      executionState: EXECUTION_STATES.COMPLETED,
      stepsRun: 1,
      stepCount: 1,
      descendantCount: 0,
      ...(changeCount ? { changeCount } : {}),
    },
  };
}

const dispatch = (type: string, payload: Record<string, unknown> = {}) =>
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type, ...payload } })
    );
  });

const sent = (type: string) =>
  postMessage.mock.calls.map((call) => call[0]).filter((m) => m.type === type);

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    childChangeHistories: {},
    displayedViewAddress: ROOT,
    appliedViewAddress: ROOT,
    inlineFrames: [],
    runSummaries: [],
  });
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockReset();
  // The host answers each snapshot-content request with the file's bodies.
  postMessage.mockImplementation(
    (message: { type: string; requestId?: string }) => {
      if (message.type !== MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT)
        return;
      queueMicrotask(() =>
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
              requestId: message.requestId,
              beforeContent: "before",
              contentToRestore: "before",
            },
          })
        )
      );
    }
  );
  notifyUserMock.mockClear();
  renderHook(() => useInboundMessageRouter());
});

afterEach(() => {
  useUiStore.getState().resetUi();
});

function openFromRow(changeCount = { total: 1, undone: 0 }) {
  render(
    <>
      <SubWorkflowHeaderRowView row={row(changeCount)} />
      <ChildRunChangesDialog />
    </>
  );
  fireEvent.click(screen.getByRole("button", { name: /^View \d+ change/ }));
  const request = sent(MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES)[0];
  expect(request).toBeDefined();
  return request as { requestId: string; run: ChildRunAddress };
}

describe("View N changes for a child attempt", () => {
  it("opens the real dialog over the attempt's history and sends undo naming the child", async () => {
    const request = openFromRow();
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: request.requestId,
      run: RUN,
      history: historyWithFiles(["src/a.ts"]),
    });

    fireEvent.click(await screen.findByLabelText("Select src/a.ts"));
    fireEvent.click(await screen.findByRole("button", { name: "Undo 1 file" }));

    const [message] = sent(MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES);
    expect(message.data).toMatchObject({
      workflowKey: "wf",
      runRef: "run-root",
      child: [{ segment: "lane", attempt: 1 }],
    });
    expect(message.data.entries[0].files[0]).toMatchObject({
      path: "src/a.ts",
    });
  });

  it("refreshes the open dialog after an undo is recorded for the child", async () => {
    const request = openFromRow({ total: 2, undone: 0 });
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: request.requestId,
      run: RUN,
      history: historyWithFiles(["src/a.ts", "src/b.ts"]),
    });
    await screen.findByLabelText("Select src/b.ts");
    postMessage.mockClear();

    dispatch(MESSAGE_TYPES.UNDO_RECORD_UPDATED, {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      undoRecord: {
        appliedAt: 1,
        restoredFiles: ["src/a.ts"],
        redoInstructions: [],
      },
      workflowKey: "wf",
      runRef: "run-root",
      child: RUN.child,
    });

    // The loaded history is stale, so it is read again ...
    const [reread] = sent(MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES);
    expect(reread.run).toEqual(RUN);
    // ... and the dialog follows the answer.
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: reread.requestId,
      run: RUN,
      history: historyWithFiles(["src/b.ts"]),
    });
    await waitFor(() =>
      expect(screen.queryByLabelText("Select src/a.ts")).not.toBeInTheDocument()
    );
    expect(screen.getByLabelText("Select src/b.ts")).toBeInTheDocument();
  });

  it("updates the row's change count from the refreshed rows", () => {
    useUiStore.setState({ childRunRows: [row({ total: 2, undone: 0 }).child] });
    render(<SubWorkflowHeaderRowView row={row({ total: 2, undone: 0 })} />);
    expect(
      screen.getByRole("button", { name: "View 2 changes" })
    ).toBeInTheDocument();

    dispatch(MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED, {
      run: { workflowKey: "wf", runRef: "run-root" },
      rows: [row({ total: 1, undone: 1 }).child],
    });
    expect(useUiStore.getState().childRunRows[0].changeCount).toEqual({
      total: 1,
      undone: 1,
    });
  });

  it("says so, and clears the state, when the attempt recorded no file changes", async () => {
    const request = openFromRow();
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: request.requestId,
      run: RUN,
      history: historyWithFiles([]),
    });

    await waitFor(() =>
      expect(useUiStore.getState().childChangesDialog).toBeNull()
    );
    expect(notifyUserMock).toHaveBeenCalledWith(
      SUB_WORKFLOW_DASHBOARD_LABELS.childChangesEmpty,
      USER_FEEDBACK_SEVERITY.INFO
    );
  });

  it("says so when the attempt cannot be read", async () => {
    const request = openFromRow();
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: request.requestId,
      run: RUN,
    });
    expect(useUiStore.getState().childChangesDialog).toBeNull();
    expect(notifyUserMock).toHaveBeenCalledWith(
      SUB_WORKFLOW_DASHBOARD_LABELS.childChangesUnavailable,
      USER_FEEDBACK_SEVERITY.ERROR
    );
  });

  it("does not offer undo when the root run was imported", async () => {
    useUiStore.setState({
      runSummaries: [
        {
          workflowKey: "wf",
          runRef: "run-root",
          importedFrom: { workflowName: "Original" },
        },
      ] as never,
    });
    const request = openFromRow();
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: request.requestId,
      run: RUN,
      history: historyWithFiles(["src/a.ts"]),
    });

    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(undo).toBeDisabled();
    expect(undo).toHaveAttribute("title", IMPORTED_OUTPUT_READ_ONLY_MESSAGE);
    expect(sent(MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES)).toEqual([]);
  });

  it("closes when the client navigates to another run, and forgets the old tree's histories", async () => {
    const request = openFromRow();
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: request.requestId,
      run: RUN,
      history: historyWithFiles(["src/a.ts"]),
    });
    await screen.findByLabelText("Select src/a.ts");

    act(() => {
      useUiStore.getState().setDisplayedRunView(
        {
          workflowKey: "wf",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-other",
        } as never,
        [],
        undefined
      );
    });

    expect(screen.queryByLabelText("Select src/a.ts")).not.toBeInTheDocument();
    expect(
      useUiStore.getState().childChangeHistories[childRunChangesKey(RUN)]
    ).toBeUndefined();
  });

  it("ignores a history answer for a request it did not make", async () => {
    const request = openFromRow();
    dispatch(MESSAGE_TYPES.CHILD_RUN_CHANGES, {
      requestId: `${request.requestId}-stale`,
      run: RUN,
    });
    expect(useUiStore.getState().childChangesDialog).not.toBeNull();
    expect(notifyUserMock).not.toHaveBeenCalled();
  });

  it("applies a child's undo record to the workflow store only while that child is shown", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 };
    const undoRecord = {
      appliedAt: 1,
      restoredFiles: ["src/a.ts"],
      redoInstructions: [],
    };
    const payload = {
      target,
      undoRecord,
      workflowKey: "wf",
      runRef: "run-root",
      child: RUN.child,
    };
    const recorded = () =>
      JSON.stringify(useWorkflowStore.getState()).includes("src/a.ts");

    dispatch(MESSAGE_TYPES.UNDO_RECORD_UPDATED, payload);
    expect(recorded()).toBe(false);

    const inline = {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: ROOT,
      inlinePath: ["lane"],
      levels: [{ attempt: 1 }],
    } as never;
    act(() => {
      useUiStore.setState({
        displayedViewAddress: inline,
        appliedViewAddress: inline,
        inlineFrames: [
          {
            depth: 1,
            address: inline,
            committed: true,
            label: "Lane",
            summary: "Inline workflow",
            mode: INLINE_FRAME_MODES.RUN,
            selection: { attempt: 1 },
            attempts: [1],
          },
        ] as never,
      });
    });
    dispatch(MESSAGE_TYPES.UNDO_RECORD_UPDATED, payload);
    expect(recorded()).toBe(true);
  });
});
