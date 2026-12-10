import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOutputUndoActions } from "@hooks/useOutputUndoActions";
import { useUiStore } from "@store/uiStore";
import type { RunRef, WorkflowKey } from "@root/types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  INLINE_FRAME_MODES,
  MESSAGE_TYPES,
  USER_FEEDBACK_SEVERITY,
  UNDO_DIALOG_INTENTS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { UndoRecord } from "@root/types/OutputHistoryTypes";
import type { OutputRowPromptUndoMeta } from "@utils/outputRows";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import {
  RUN_VIEW_PAGE_KINDS,
  type RunViewPages,
} from "@root/utils/RunViewPagedHistory";
import { extractPagedEventBody, stubPagedEvent } from "@root/utils/RunViewStub";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { CliOutput } from "@/types/cliEvents";

const RUN_ADDRESS = {
  workflowKey: "workflow-1" as WorkflowKey,
  kind: "run" as const,
  runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
};

function renderUndoActions() {
  let renderCount = 0;
  const hook = renderHook(() => {
    renderCount += 1;
    return useOutputUndoActions({
      allMessages: [],
      showChangeActions: true,
      finalStepWorkspaceSnapshots: {},
      historyOutputs: null,
      isViewingHistory: true,
      lastCliIndexPerStep: new Map(),
      stepOutputsMap: new Map(),
      undoRecords: {},
      uniqueStepTargets: [],
      workspaceSnapshots: {},
    });
  });
  return { ...hook, getRenderCount: () => renderCount };
}

describe("useOutputUndoActions", () => {
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    useUiStore.setState({ displayedViewAddress: RUN_ADDRESS });
  });

  // Regression: deriving the run address inside the zustand selector returned a
  // freshly built object on every snapshot read, so useSyncExternalStore
  // re-rendered forever ("Maximum update depth exceeded") as soon as a run
  // address was displayed.
  it("stays settled while a run address is displayed", () => {
    const { getRenderCount, rerender } = renderUndoActions();
    const rendersAfterMount = getRenderCount();

    act(() => {
      useUiStore.getState().toggleRunBannerPinned();
    });
    rerender();

    expect(getRenderCount() - rendersAfterMount).toBeLessThanOrEqual(2);
  });

  it("stamps the displayed run address onto workflow dialog state", async () => {
    const { result } = renderUndoActions();

    await act(async () => {
      result.current.handleWorkflowView();
    });

    expect(result.current.workflowDialogState?.address).toEqual({
      workflowKey: RUN_ADDRESS.workflowKey,
      runRef: RUN_ADDRESS.runRef,
    });
  });

  it("closes change dialogs when the displayed run address changes", async () => {
    const { result, rerender } = renderUndoActions();

    await act(async () => {
      result.current.handleWorkflowView();
      await result.current.openMinimapDialog({
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        intent: UNDO_DIALOG_INTENTS.VIEW,
        redoInstructions: [],
      });
    });
    expect(result.current.workflowDialogState).not.toBeNull();
    expect(result.current.minimapDialogState).not.toBeNull();

    rerender();
    expect(result.current.workflowDialogState).not.toBeNull();
    expect(result.current.minimapDialogState).not.toBeNull();

    act(() => {
      useUiStore.setState({
        displayedViewAddress: {
          ...RUN_ADDRESS,
          workflowKey: "workflow-2" as WorkflowKey,
          runRef: "run-2026-01-02T00-00-00-000Z" as RunRef,
        },
      });
    });

    expect(result.current.workflowDialogState).toBeNull();
    expect(result.current.minimapDialogState).toBeNull();
  });

  it("names the shown child attempt on the workflow dialog in a run-mode frame", async () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: RUN_ADDRESS.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base: RUN_ADDRESS,
        inlinePath: ["p1"],
      } as never,
      inlineFrames: [
        { mode: INLINE_FRAME_MODES.RUN, selection: { attempt: 2 } },
      ] as never,
    });
    const { result } = renderUndoActions();

    await act(async () => {
      result.current.handleWorkflowView();
    });

    expect(result.current.workflowDialogState?.address).toEqual({
      workflowKey: RUN_ADDRESS.workflowKey,
      runRef: RUN_ADDRESS.runRef,
      child: [{ segment: "p1", attempt: 2 }],
    });
    useUiStore.setState({ inlineFrames: [] });
  });

  it("does not open a workflow dialog without a displayed run address", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: RUN_ADDRESS.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    const { result } = renderUndoActions();

    act(() => {
      result.current.handleWorkflowView();
    });

    expect(result.current.workflowDialogState).toBeNull();
  });

  it("does not apply undo from an output before an imported run boundary", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const { result } = renderHook(() =>
      useOutputUndoActions({
        allMessages: [],
        showChangeActions: true,
        finalStepWorkspaceSnapshots: {},
        historyOutputs: {
          orderedEntries: [],
          promptOutputs: {},
          runMetadata: {
            runId: 1,
            startedAt: 1,
            executionState: "completed" as never,
            importedSequenceBoundary: 8,
          },
        },
        isViewingHistory: true,
        lastCliIndexPerStep: new Map(),
        stepOutputsMap: new Map(),
        undoRecords: {},
        uniqueStepTargets: [],
        workspaceSnapshots: {},
      })
    );
    const openContentRequest = vi.mocked(window.vscodeApi!.postMessage);
    openContentRequest.mockClear();

    await act(async () => {
      await result.current.handleFileUndo({ target, sequence: 7 } as never, {
        path: "src/file.ts",
        eventIndex: 0,
        event: {} as never,
      });
    });

    expect(openContentRequest).not.toHaveBeenCalled();
    expect(result.current.minimapDialogState).toBeNull();
  });

  it("keeps blocked candidates in the single workflow entry list", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const { result } = renderHook(() =>
      useOutputUndoActions({
        allMessages: [
          {
            type: "cli",
            target,
            timestamp: 1,
            data: { isStreaming: false },
          } as never,
        ],
        showChangeActions: true,
        finalStepWorkspaceSnapshots: {},
        historyOutputs: null,
        isViewingHistory: false,
        lastCliIndexPerStep: new Map([["queue:0", 0]]),
        stepOutputsMap: new Map([["queue:0", []]]),
        undoRecords: {},
        uniqueStepTargets: [target],
        workspaceSnapshots: {
          0: {
            capturedAt: 1,
            strategy: "filesystem",
            changedFiles: [{ path: "src/blocked.ts", changeType: "modified" }],
          },
        },
      })
    );

    await act(async () => result.current.handleWorkflowView());

    expect(result.current.workflowChangeSummary).toMatchObject({
      total: 1,
      undoable: 0,
      undone: 0,
      blocked: 1,
      label: "View 1 change",
    });
    expect(result.current.workflowDialogState?.entries).toHaveLength(1);
    expect(
      result.current.workflowDialogState?.entries[0]?.undoCandidates?.[0]
        ?.instruction
    ).toBeNull();
  });

  it("uses the historical start-step snapshot for a concurrent group", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const nextTarget = { kind: FINAL_STEP_PHASES.QUEUE, index: 1 } as const;
    const groupSnapshot = {
      capturedAt: 1,
      parallelGroupId: "parallel-0-1",
      strategy: "filesystem" as const,
      changedFiles: [
        {
          path: "src/group.ts",
          changeType: "modified" as const,
        },
      ],
    };
    const { result } = renderHook(() =>
      useOutputUndoActions({
        allMessages: [
          {
            type: "cli",
            target,
            timestamp: 1,
            data: { isStreaming: false },
          } as never,
        ],
        showChangeActions: true,
        finalStepWorkspaceSnapshots: {},
        parallelGroups: [
          {
            id: "parallel-0-1",
            startIndex: 0,
            endIndex: 1,
            failFast: false,
          },
        ],
        historyOutputs: {
          orderedEntries: [],
          promptOutputs: { 0: { workspaceSnapshot: groupSnapshot } },
          runMetadata: {
            runId: 1,
            startedAt: 1,
            executionState: "completed" as never,
          },
        },
        isViewingHistory: true,
        lastCliIndexPerStep: new Map([["queue:0", 0]]),
        stepOutputsMap: new Map([["queue:0", []]]),
        undoRecords: {},
        uniqueStepTargets: [target, nextTarget],
        workspaceSnapshots: {},
      })
    );

    expect(result.current.workflowChangeEntries).toHaveLength(1);
    expect(result.current.workflowChangeEntries[0]?.target).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    });
    expect(result.current.workflowChangeSummary.total).toBe(1);
  });

  it("uses a final-step live undo record", () => {
    const target = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      index: 2,
    } as const;
    const undoRecord: UndoRecord = {
      appliedAt: 1,
      restoredFiles: ["src/final.ts"],
      redoInstructions: [{ path: "src/final.ts", action: "delete" }],
    };
    const { result } = renderHook(() =>
      useOutputUndoActions({
        allMessages: [
          {
            type: "cli",
            target,
            timestamp: 1,
            data: { isStreaming: false },
          } as never,
        ],
        showChangeActions: true,
        finalStepWorkspaceSnapshots: {},
        historyOutputs: null,
        isViewingHistory: false,
        lastCliIndexPerStep: new Map([["finalStep:2", 0]]),
        stepOutputsMap: new Map(),
        undoRecords: { "finalStep-2": undoRecord },
        uniqueStepTargets: [target],
        workspaceSnapshots: {},
      })
    );

    expect(result.current.workflowChangeEntries).toEqual([
      expect.objectContaining({
        target: {
          kind: FINAL_STEP_PHASES.FINAL_STEP,
          loopIndex: 2,
        },
        redoInstructions: undoRecord.redoInstructions,
      }),
    ]);
  });

  it("fetches indexed snapshot restore content before opening a prompt dialog", async () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const { result } = renderUndoActions();
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const promptUndo: OutputRowPromptUndoMeta = {
      workspacePath: "/repo",
      allStepOutputs: [],
      workspaceSnapshot: {
        capturedAt: 1,
        strategy: "filesystem",
        changedFiles: [
          {
            path: "src/deleted.ts",
            changeType: "deleted",
            contentAvailableOnDemand: true,
          },
        ],
      },
      summary: {
        total: 1,
        undoable: 0,
        undone: 0,
        blocked: 1,
        label: "View 1 change",
        compactLabel: "View 1",
        title: "1 file changed",
      },
    };

    const opening = result.current.handlePromptViewMeta(target, promptUndo);
    const request = postMessage.mock.calls[0]?.[0] as
      { type: string; requestId: string } | undefined;
    expect(request?.type).toBe(
      MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
            requestId: request?.requestId,
            beforeContent: "before",
            contentToRestore: "original deleted file",
          },
        })
      );
    });
    await act(async () => opening);

    expect(
      result.current.minimapDialogState?.input?.snapshotOnlyFiles[0]
    ).toMatchObject({
      contentToRestore: "original deleted file",
    });
    expect(
      result.current.minimapDialogState?.input?.snapshotOnlyFiles[0]
    ).toMatchObject({ changeType: "deleted" });
  });

  it("shows an error toast when snapshot content requests time out", async () => {
    vi.useFakeTimers();
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const { result } = renderUndoActions();
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const promptUndo: OutputRowPromptUndoMeta = {
      workspacePath: "/repo",
      allStepOutputs: [],
      workspaceSnapshot: {
        capturedAt: 1,
        strategy: "filesystem",
        changedFiles: [
          {
            path: "src/timeout-toast.ts",
            changeType: "deleted",
            contentAvailableOnDemand: true,
          },
        ],
      },
      summary: {
        total: 1,
        undoable: 0,
        undone: 0,
        blocked: 1,
        label: "View 1 change",
        compactLabel: "View 1",
        title: "1 file changed",
      },
    };

    let opening!: Promise<void>;
    act(() => {
      opening = result.current.handlePromptViewMeta(target, promptUndo);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
      await opening;
    });

    expect(
      postMessage.mock.calls.some(([message]) => {
        const feedback = message as {
          type?: string;
          severity?: string;
          message?: string;
        };
        return (
          feedback.type === MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK &&
          feedback.severity === USER_FEEDBACK_SEVERITY.ERROR &&
          feedback.message?.includes("file snapshot")
        );
      })
    ).toBe(true);
    expect(result.current.minimapDialogState).toBeNull();
  });

  it("hydrates a minimap snapshot before opening its dialog", async () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const { result } = renderUndoActions();
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const snapshot = {
      capturedAt: 1,
      strategy: "filesystem" as const,
      changedFiles: [
        {
          path: "src/minimap-deleted.ts",
          changeType: "deleted" as const,
          contentAvailableOnDemand: true,
        },
      ],
    };
    const opening = result.current.openMinimapDialog({
      target,
      snapshot,
      input: {
        scope: "prompt",
        eventAttributedFiles: [],
        snapshotOnlyFiles: snapshot.changedFiles,
        workspacePath: "/repo",
      } as never,
      redoInstructions: undefined,
      intent: "view" as never,
    });
    const request = postMessage.mock.calls[0]?.[0] as
      { type: string; requestId: string } | undefined;
    expect(request?.type).toBe(
      MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
            requestId: request?.requestId,
            contentToRestore: "deleted file contents",
          },
        })
      );
    });
    await act(async () => opening);

    expect(
      result.current.minimapDialogState?.input?.snapshotOnlyFiles[0]
    ).toMatchObject({ contentToRestore: "deleted file contents" });
  });

  it("hydrates live-run snapshots and matches nested files by workspace-relative path", async () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
    const output = {
      prompt: "prompt",
      response: "done",
      elapsed: 1,
      isStreaming: false,
      workingDirectory: "/repo",
      structured: {
        events: [
          {
            type: "file_edit",
            data: { path: "/repo/packages/api/package.json" },
          },
        ],
      },
    };
    const { result } = renderHook(() =>
      useOutputUndoActions({
        allMessages: [
          { type: "cli", target, timestamp: 1, data: output } as never,
        ],
        showChangeActions: true,
        finalStepWorkspaceSnapshots: {},
        historyOutputs: null,
        isViewingHistory: false,
        lastCliIndexPerStep: new Map([["queue:0", 0]]),
        stepOutputsMap: new Map([["queue:0", [output as never]]]),
        undoRecords: {},
        uniqueStepTargets: [target],
        workspaceSnapshots: {
          0: {
            capturedAt: 1,
            strategy: "filesystem",
            changedFiles: [
              {
                path: "package.json",
                changeType: "deleted",
                contentAvailableOnDemand: true,
              },
              {
                path: "packages/api/package.json",
                changeType: "deleted",
                contentAvailableOnDemand: true,
              },
            ],
          },
        },
      })
    );

    act(() => result.current.handleWorkflowView());
    expect(postMessage).toHaveBeenCalledTimes(2);
    for (const [message] of postMessage.mock.calls) {
      const request = message as { requestId: string; path: string };
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
              requestId: request.requestId,
              contentToRestore: `contents of ${request.path}`,
            },
          })
        );
      });
    }
    await waitFor(() =>
      expect(result.current.workflowDialogState).not.toBeNull()
    );

    const nestedCandidate =
      result.current.workflowDialogState?.entries[0]?.undoCandidates?.find(
        (candidate) => candidate.path.endsWith("packages/api/package.json")
      );
    expect(nestedCandidate?.instruction).toMatchObject({
      path: "packages/api/package.json",
      action: "restore-content",
      contentToRestore: "contents of packages/api/package.json",
    });
  });

  describe("paged run view", () => {
    const PATCH = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-old line", "+new line"],
      },
    ];
    const PAGE_ID = "s0-0@1";
    const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;

    function seedPages(pages: RunViewPages) {
      useRunViewPagesStore.getState().applyRunView({
        address: RUN_ADDRESS,
        pagedHistory: true,
        nextSequence: 1,
        pageTable: Object.keys(pages).map((id) => ({
          id,
          kind: RUN_VIEW_PAGE_KINDS.EVENTS,
          firstOrdinal: 0,
          lastOrdinal: 0,
          bodyCount: 1,
          bytes: 100,
        })),
        initialPages: pages,
      });
    }

    const summary = {
      total: 1,
      undoable: 1,
      undone: 0,
      blocked: 0,
      label: "View 1 change",
      compactLabel: "View 1",
      title: "1 file changed",
    };

    afterEach(() => useRunViewPagesStore.getState().clear());

    it("loads a snapshot change's stubbed patch before building the undo dialog", async () => {
      seedPages({ [PAGE_ID]: { b0: { structuredPatch: PATCH } } });
      const { result } = renderUndoActions();
      const promptUndo: OutputRowPromptUndoMeta = {
        workspacePath: "/repo",
        allStepOutputs: [],
        workspaceSnapshot: {
          capturedAt: 1,
          strategy: "filesystem",
          changedFiles: [
            {
              path: "src/a.ts",
              changeType: "modified",
              structuredPatchBody: { pageId: PAGE_ID, bodyId: "b0", bytes: 10 },
            },
          ],
        },
        summary,
      };
      await act(async () => {
        await result.current.handlePromptViewMeta(target, promptUndo);
      });
      const file =
        result.current.minimapDialogState?.input?.snapshotOnlyFiles[0];
      expect(file?.structuredPatch).toEqual(PATCH);
    });

    it("loads the stubbed edit bodies of a step's outputs before building the dialog", async () => {
      const edit = {
        type: "fileEdit",
        timestamp: 1,
        data: {
          path: "src/b.ts",
          structuredPatch: PATCH,
          oldContent: "old line\n".repeat(50),
          newContent: "new line\n".repeat(50),
          success: true,
        },
      } as unknown as CliEvent;
      const body = extractPagedEventBody(edit)!;
      const stub = stubPagedEvent(edit, {
        pageId: "e0-0@1",
        bodyId: "b0",
        bytes: 100,
      });
      expect(stub.body).toBeDefined();
      seedPages({ "e0-0@1": { b0: body } });
      const { result } = renderUndoActions();
      const output = {
        structured: { events: [stub], metadata: {} },
        elapsed: 1,
        isStreaming: false,
      } as unknown as CliOutput;
      const promptUndo: OutputRowPromptUndoMeta = {
        workspacePath: "/repo",
        allStepOutputs: [output],
        workspaceSnapshot: undefined,
        summary,
      };
      await act(async () => {
        await result.current.handlePromptViewMeta(target, promptUndo);
      });
      const input = result.current.minimapDialogState?.input;
      expect(JSON.stringify(input)).toContain("new line");
      expect(JSON.stringify(input)).toContain("src/b.ts");
    });

    it("shows an error and opens nothing when a stubbed page cannot load", async () => {
      seedPages({});
      const postMessage = vi.mocked(window.vscodeApi!.postMessage);
      postMessage.mockClear();
      const { result } = renderUndoActions();
      const promptUndo: OutputRowPromptUndoMeta = {
        workspacePath: "/repo",
        allStepOutputs: [],
        workspaceSnapshot: {
          capturedAt: 1,
          strategy: "filesystem",
          changedFiles: [
            {
              path: "src/a.ts",
              changeType: "modified",
              structuredPatchBody: { pageId: "gone", bodyId: "b0", bytes: 10 },
            },
          ],
        },
        summary,
      };
      await act(async () => {
        await result.current.handlePromptViewMeta(target, promptUndo);
      });
      expect(result.current.minimapDialogState).toBeNull();
      expect(
        postMessage.mock.calls.some(([message]) =>
          JSON.stringify(message).includes("full output")
        )
      ).toBe(true);
    });
  });
});
