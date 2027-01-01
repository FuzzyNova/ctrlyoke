import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OUTPUT_MESSAGE_TYPES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import { useOutputMinimapModel } from "@hooks/useOutputMinimapModel";
import { locateOutputBookmarks } from "@utils/outputBookmarkPlacement";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";
import type { OutputMessage } from "@utils/outputProjection";
import type { OutputRenderRow } from "@utils/outputRows";
import type { WorkspaceSnapshot } from "@root/types/OutputHistoryTypes";

const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 2 } as const;

function makeMessage(timestamp: number): OutputMessage {
  return {
    type: OUTPUT_MESSAGE_TYPES.STATUS,
    target,
    timestamp,
    data: {
      message: "still working",
      severity: "info",
      timestamp: "12:00:00",
      timestampMs: timestamp,
    },
  } as OutputMessage;
}

function renderModel(
  allMessages: OutputMessage[],
  hiddenAtMs: number,
  workspaceSnapshot?: WorkspaceSnapshot,
  onOpenMinimapDialog = vi.fn(),
  rows: OutputRenderRow[] = []
) {
  const outputMessage = workspaceSnapshot
    ? ({
        type: "cli",
        target,
        timestamp: 201,
        attemptIndex: 0,
        runIndex: 0,
        data: {
          prompt: "prompt",
          response: "done",
          elapsed: 1,
          isStreaming: false,
          workingDirectory: "/repo",
        },
      } as OutputMessage)
    : undefined;
  const messages = outputMessage
    ? [...allMessages, outputMessage]
    : allMessages;
  return renderHook(() =>
    useOutputMinimapModel({
      allMessages: messages,
      showChangeActions: workspaceSnapshot !== undefined,
      finalStep: null,
      finalStepWorkspaceSnapshots: {},
      firstRowIndexByTarget: new Map([["queue:2", 0]]),
      hiddenAtMs: { "queue:2": hiddenAtMs },
      hiddenTargetKeys: ["queue:2"],
      historyOutputs: null,
      isViewingHistory: false,
      lastCliIndexPerStep: outputMessage
        ? new Map([["queue:2", 1]])
        : new Map(),
      onOpenMinimapDialog,
      outputFontSize: 14,
      rowLayout: {
        rowStartsByIndex: [0],
        rowStartsByKey: new Map([
          ["stub", 10],
          ["edit", 15],
        ]),
        totalSize: 40,
      },
      rows,
      stepOutputsMap: new Map(
        workspaceSnapshot
          ? [
              [
                "queue:2",
                [
                  {
                    prompt: "prompt",
                    response: "done",
                    elapsed: 1,
                    isStreaming: false,
                    workingDirectory: "/repo",
                  },
                ],
              ],
            ]
          : []
      ),
      steps: [],
      undoRecords: {},
      uniqueStepTargets: [target],
      workspaceSnapshots: workspaceSnapshot ? { 2: workspaceSnapshot } : {},
    })
  );
}

describe("useOutputMinimapModel hidden activity", () => {
  it("places a filtered edit at its stub and restores its visible mark", () => {
    const edit = {
      key: "edit",
      target,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      diff: {
        key: "diff",
        addedLines: 1,
        removedLines: 0,
        runs: [],
        isCollapsed: false,
        renderPlan: { diffBlockHeight: 20 },
      },
    } as unknown as OutputRenderRow;
    const stub = {
      key: "stub",
      target,
      rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
      estimateSize: 28,
      hiddenDiffRows: [edit],
    } as OutputRenderRow;
    const hidden = renderModel([], 0, undefined, vi.fn(), [stub]);
    expect(hidden.result.current.minimapSteps[0].diffBlocks[0]).toMatchObject({
      rowKey: "edit",
      scrollFraction: 0.25,
      filtered: true,
    });
    const visible = renderModel([], 0, undefined, vi.fn(), [edit]);
    expect(visible.result.current.minimapSteps[0].diffBlocks[0]).toMatchObject({
      rowKey: "edit",
      scrollFraction: 0.375,
      filtered: false,
    });
  });

  it("leaves a step with one hidden attempt undimmed", () => {
    // Attempt keys never reach the model: only a hidden step's key dims.
    const { result } = renderHook(() =>
      useOutputMinimapModel({
        allMessages: [makeMessage(200)],
        showChangeActions: false,
        finalStep: null,
        finalStepWorkspaceSnapshots: {},
        firstRowIndexByTarget: new Map([["queue:2", 0]]),
        hiddenAtMs: { "queue:2:run0:attempt0": 100 },
        hiddenTargetKeys: [],
        historyOutputs: null,
        isViewingHistory: false,
        lastCliIndexPerStep: new Map(),
        onOpenMinimapDialog: vi.fn(),
        outputFontSize: 14,
        rowLayout: {
          rowStartsByIndex: [0],
          rowStartsByKey: new Map(),
          totalSize: 40,
        },
        rows: [] as OutputRenderRow[],
        stepOutputsMap: new Map(),
        steps: [],
        undoRecords: {},
        uniqueStepTargets: [target],
        workspaceSnapshots: {},
      })
    );

    expect(result.current.minimapSteps[0]).toMatchObject({
      hidden: false,
      hasHiddenActivity: false,
    });
  });

  it("marks a hidden target active when newer output arrives", () => {
    const { result } = renderModel([makeMessage(200)], 100);

    expect(result.current.minimapSteps[0]).toMatchObject({
      hidden: true,
      hasHiddenActivity: true,
    });
  });

  describe("useOutputMinimapModel interleaved activity", () => {
    it("highlights the visible target when a filter selects one writer", () => {
      const visibleTarget = {
        kind: FINAL_STEP_PHASES.QUEUE,
        index: 0,
      } as const;
      const hiddenTarget = { kind: FINAL_STEP_PHASES.QUEUE, index: 1 } as const;
      const { result } = renderHook(() =>
        useOutputMinimapModel({
          allMessages: [makeMessage(100)],
          showChangeActions: false,
          finalStep: null,
          finalStepWorkspaceSnapshots: {},
          firstRowIndexByTarget: new Map([
            ["queue:0", 0],
            ["queue:1", 1],
          ]),
          hiddenAtMs: {},
          hiddenTargetKeys: ["queue:1"],
          historyOutputs: null,
          isViewingHistory: false,
          lastCliIndexPerStep: new Map(),
          onOpenMinimapDialog: vi.fn(),
          outputFontSize: 14,
          rowLayout: {
            rowStartsByIndex: [0, 10],
            rowStartsByKey: new Map(),
            totalSize: 40,
          },
          rows: [] as OutputRenderRow[],
          stepOutputsMap: new Map(),
          steps: [],
          undoRecords: {},
          uniqueStepTargets: [visibleTarget, hiddenTarget],
          workspaceSnapshots: {},
        })
      );

      expect(result.current.minimapSteps[0]?.selected).toBe(true);
      expect(result.current.minimapSteps[1]?.selected).toBe(false);
    });
  });

  it("does not mark a target active for output that predates hiding", () => {
    const { result } = renderModel([makeMessage(100)], 100);

    expect(result.current.minimapSteps[0]).toMatchObject({
      hidden: true,
      hasHiddenActivity: false,
    });
  });

  it("keeps changed-step flags from the snapshot index without file bodies", () => {
    const snapshot: WorkspaceSnapshot = {
      capturedAt: 1,
      strategy: "filesystem",
      changedFiles: [
        {
          path: "src/changed.ts",
          changeType: "created",
          contentAvailableOnDemand: true,
        },
      ],
    };
    const { result } = renderModel([makeMessage(200)], 100, snapshot);

    expect(result.current.minimapSteps[0]?.changeSummary).toMatchObject({
      total: 1,
    });
  });

  it("passes the snapshot with the minimap change action for hydration", () => {
    const snapshot: WorkspaceSnapshot = {
      capturedAt: 1,
      strategy: "filesystem",
      changedFiles: [
        {
          path: "src/deleted.ts",
          changeType: "deleted",
          contentAvailableOnDemand: true,
        },
      ],
    };
    const onOpenMinimapDialog = vi.fn();
    const { result } = renderModel(
      [makeMessage(200)],
      100,
      snapshot,
      onOpenMinimapDialog
    );

    result.current.minimapSteps[0]?.changeAction?.onTrigger();

    expect(onOpenMinimapDialog).toHaveBeenCalledWith(
      expect.objectContaining({ snapshot })
    );
  });

  it("uses a history snapshot for a final-step minimap action", () => {
    const target = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      index: 1,
    } as const;
    const snapshot: WorkspaceSnapshot = {
      capturedAt: 1,
      strategy: "filesystem",
      changedFiles: [
        {
          path: "src/history-final.ts",
          changeType: "created",
          contentAvailableOnDemand: true,
        },
      ],
    };
    const liveSnapshot: WorkspaceSnapshot = {
      capturedAt: 2,
      strategy: "filesystem",
      changedFiles: [
        {
          path: "src/live-final.ts",
          changeType: "created",
          contentAvailableOnDemand: true,
        },
      ],
    };
    const onOpenMinimapDialog = vi.fn();
    const output = {
      prompt: "finish",
      response: "done",
      elapsed: 1,
      isStreaming: false,
      workingDirectory: "/repo",
    };
    const { result } = renderHook(() =>
      useOutputMinimapModel({
        allMessages: [
          {
            type: "cli",
            target,
            timestamp: 201,
            data: output,
          } as OutputMessage,
        ],
        showChangeActions: true,
        finalStep: { name: "Finish" } as never,
        finalStepWorkspaceSnapshots: { 1: liveSnapshot },
        firstRowIndexByTarget: new Map([["finalStep:1", 0]]),
        hiddenAtMs: {},
        hiddenTargetKeys: [],
        historyOutputs: {
          orderedEntries: [],
          promptOutputs: {},
          finalStepOutputs: { 1: { workspaceSnapshot: snapshot } },
          runMetadata: {
            runId: 1,
            startedAt: 1,
            executionState: "completed" as never,
          },
        },
        isViewingHistory: true,
        lastCliIndexPerStep: new Map([["finalStep:1", 0]]),
        onOpenMinimapDialog,
        outputFontSize: 14,
        rowLayout: {
          rowStartsByIndex: [0],
          rowStartsByKey: new Map(),
          totalSize: 40,
        },
        rows: [] as OutputRenderRow[],
        stepOutputsMap: new Map([["finalStep:1", [output]]]),
        steps: [],
        undoRecords: {},
        uniqueStepTargets: [target],
        workspaceSnapshots: {},
      })
    );

    expect(result.current.minimapSteps[0]?.changeSummary).toMatchObject({
      total: 1,
    });
    result.current.minimapSteps[0]?.changeAction?.onTrigger();
    expect(onOpenMinimapDialog).toHaveBeenCalledWith(
      expect.objectContaining({ snapshot })
    );
  });
});

describe("useOutputMinimapModel bookmark flags", () => {
  function bookmarkAt(sequence: number): OutputBookmark {
    return {
      id: `b${sequence}`,
      color: "orange",
      createdAt: 1,
      anchor: {
        sequence,
        eventIndex: 0,
        eventType: CLI_EVENT_TYPES.TEXT,
        snippet: `text ${sequence}`,
      },
    };
  }

  const textRow = (key: string, sequence: number) =>
    ({
      key,
      target,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      sequence,
      eventIndex: 0,
      event: {
        type: CLI_EVENT_TYPES.TEXT,
        data: { text: `text ${sequence}` },
      },
    }) as OutputRenderRow;

  const hiddenTarget = { kind: FINAL_STEP_PHASES.QUEUE, index: 3 } as const;
  const rows = [
    textRow("visible", 1),
    {
      key: "stub",
      target,
      rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
      hiddenRows: [textRow("folded", 2)],
    } as OutputRenderRow,
    {
      key: "queue:3:hidden",
      target: hiddenTarget,
      rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
      attemptKey: "queue:3:run0:attempt0",
    } as OutputRenderRow,
  ];
  const message = (sequence: number, localSequence?: boolean) =>
    ({
      ...makeMessage(sequence),
      target: hiddenTarget,
      sequence,
      localSequence,
    }) as OutputMessage;

  function locate(bookmarks: OutputBookmark[]) {
    return locateOutputBookmarks({
      resolved: {
        byRowKey: new Map(
          bookmarks
            .filter(({ anchor }) => anchor.sequence === 1)
            .map((bookmark) => ["visible", bookmark])
        ),
        unresolved: bookmarks.filter(({ anchor }) => anchor.sequence !== 1),
      },
      rows,
      allMessages: [message(3), message(4, true)],
      attemptKeyOf: () => "queue:3:run0:attempt0",
      anchorRowIndexByTarget: new Map(),
      hiddenTargetKeys: ["queue:3"],
    });
  }

  it("places visible, folded, and hidden-step events", () => {
    const bookmarkPlacements = locate([3, 2, 1].map(bookmarkAt));
    const { result } = renderHook(() =>
      useOutputMinimapModel({
        allMessages: [],
        bookmarkPlacements,
        showChangeActions: false,
        finalStep: null,
        finalStepWorkspaceSnapshots: {},
        firstRowIndexByTarget: new Map(),
        hiddenAtMs: {},
        hiddenTargetKeys: [],
        historyOutputs: null,
        isViewingHistory: false,
        lastCliIndexPerStep: new Map(),
        onOpenMinimapDialog: vi.fn(),
        outputFontSize: 14,
        rowLayout: {
          rowStartsByIndex: [0, 10, 30],
          rowStartsByKey: new Map([
            ["visible", 0],
            ["stub", 10],
            ["queue:3:hidden", 30],
          ]),
          totalSize: 40,
        },
        rows,
        stepOutputsMap: new Map(),
        steps: [],
        undoRecords: {},
        uniqueStepTargets: [],
        workspaceSnapshots: {},
      })
    );

    expect(
      result.current.minimapBookmarks.map(({ key, scrollFraction, dimmed }) => [
        key,
        scrollFraction,
        dimmed,
      ])
    ).toEqual([
      ["b1", 0, false],
      ["b2", 0.25, true],
      ["b3", 0.75, true],
    ]);
  });

  it("leaves out an event found nowhere, or only by a local sequence", () => {
    expect(locate([4, 99].map(bookmarkAt))).toEqual([]);
  });
});
