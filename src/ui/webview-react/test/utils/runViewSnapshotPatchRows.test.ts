/**
 * A file-edit diff card falls back to the workspace snapshot's patch when the
 * event's own patch is empty or malformed. On a paged run that patch is a
 * `structuredPatchBody` ref into a snapshot page, so the row must (1) ask for
 * that page, (2) render the same diff as the unpaged run once it is resident,
 * and (3) keep row identity stable for everything else. The history goes
 * through the real `buildPagedRunHistory`, so the snapshot really is stubbed.
 */
import { describe, expect, it } from "vitest";
import type { CliEvent, UnifiedDiffHunk } from "@root/types/CliOutputTypes";
import {
  OUTPUT_HISTORY_KINDS,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type {
  SnapshotFileChange,
  WorkflowOutputHistory,
  WorkspaceSnapshot,
} from "@root/types/OutputHistoryTypes";
import {
  buildPagedRunHistory,
  expandPagedAggregateEvents,
  type RunViewPages,
} from "@root/utils/RunViewPagedHistory";
import type { WorkflowStep } from "@store/workflowStore";
import { mapOrderedHistoryEntriesToMessages } from "@utils/outputProjection";
import {
  buildOutputRows,
  type BuildOutputRowsInput,
  type OutputRenderRow,
  type StructuredEventRow,
} from "@utils/outputRows";
import {
  getSnapshotFallbackPatchRef,
  getUnloadedRunViewBodyPageId,
  RunViewBodyRowSwapper,
} from "@utils/runViewBodyRows";
import {
  planPageRequest,
  type UnloadedStubSpan,
} from "@utils/runViewPageScheduler";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
} from "@/types/messages";

const SNAPSHOT_PATCH: UnifiedDiffHunk[] = [
  {
    oldStart: 3,
    oldLines: 3,
    newStart: 3,
    newLines: 4,
    lines: [" const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = 4;"],
  },
  {
    oldStart: 40,
    oldLines: 2,
    newStart: 41,
    newLines: 2,
    lines: ["-x", "+y", " tail"],
  },
];

/** Hunks that run backwards: `isStructuredPatchMalformed` rejects them. */
const MALFORMED_PATCH: UnifiedDiffHunk[] = [
  { ...SNAPSHOT_PATCH[1] },
  { ...SNAPSHOT_PATCH[0] },
];

const OTHER_PATH_PATCH: UnifiedDiffHunk[] = [
  {
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    lines: ["-old", "+new"],
  },
];

function makeHistory(
  ownPatch: UnifiedDiffHunk[] | undefined,
  extraData: Record<string, unknown> = {}
): WorkflowOutputHistory {
  const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
  const events: CliEvent[] = [
    {
      type: CLI_EVENT_TYPES.TEXT,
      data: { text: "Editing." },
    },
    {
      type: CLI_EVENT_TYPES.FILE_EDIT,
      data: {
        path: "src/a.ts",
        toolCallId: "edit-1",
        status: OPERATION_STATUS.COMPLETED,
        success: true,
        ...(ownPatch ? { structuredPatch: ownPatch } : {}),
        ...extraData,
      },
    } as CliEvent,
    {
      // Has its own good patch: never needs the snapshot page.
      type: CLI_EVENT_TYPES.FILE_EDIT,
      data: {
        path: "src/b.ts",
        toolCallId: "edit-2",
        status: OPERATION_STATUS.COMPLETED,
        success: true,
        structuredPatch: OTHER_PATH_PATCH,
      },
    } as CliEvent,
  ];
  const snapshot = {
    capturedAt: 1,
    strategy: "git",
    changedFiles: [
      {
        path: "src/a.ts",
        changeType: "modified",
        beforeContent: "const a = 1;\nconst b = 2;\n",
        structuredPatch: SNAPSHOT_PATCH,
      } as SnapshotFileChange,
      {
        path: "src/b.ts",
        changeType: "modified",
        structuredPatch: OTHER_PATH_PATCH,
      } as SnapshotFileChange,
    ],
  } as WorkspaceSnapshot;
  return {
    workflowId: "snapshot-patch-fixture",
    runId: 1,
    startedAt: 1_000,
    executionState: "COMPLETED" as WorkflowOutputHistory["executionState"],
    promptOutputs: { 0: { workspaceSnapshot: snapshot } },
    orderedEntries: [
      {
        kind: OUTPUT_HISTORY_KINDS.CLI,
        target,
        runIndex: 0,
        attemptIndex: 0,
        cliOutput: {
          structured: { events, metadata: {} },
          elapsed: 1,
          isStreaming: false,
          timestampMs: 1_002,
        },
        timestampMs: 1_002,
        sequence: 2,
      },
    ],
    activityEntries: [
      {
        timestampMs: 1_001,
        sequence: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
        events,
      },
    ],
  };
}

function rowInput(history: WorkflowOutputHistory): BuildOutputRowsInput {
  return {
    allMessages: mapOrderedHistoryEntriesToMessages(
      history.orderedEntries,
      history.activityEntries
    ),
    steps: [{ name: "one" }] as WorkflowStep[],
    finalStep: { name: "final" } as WorkflowStep,
    parallelGroups: [],
    streamingChunks: {},
    finalStepStreamingChunks: {},
    isExecutionActive: false,
    showChangeActions: false,
    isViewingHistory: true,
    historyOutputs: {
      orderedEntries: history.orderedEntries,
      promptOutputs: history.promptOutputs,
      runMetadata: {
        runId: history.runId,
        startedAt: history.startedAt,
        executionState: history.executionState,
      },
    },
    workspaceSnapshots: {},
    finalStepWorkspaceSnapshots: {},
    undoRecords: {},
    diffCollapseState: new Map(),
    diffExpansionState: new Map(),
    toolCallExpansionState: new Map(),
    defaultDiffCollapsed: false,
    outputContentWidth: 640,
  };
}

const editRow = (rows: readonly OutputRenderRow[], path: string) =>
  rows.find(
    (row): row is StructuredEventRow =>
      row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
      row.event.type === CLI_EVENT_TYPES.FILE_EDIT &&
      (row.event.data as { path?: string }).path === path
  )!;

/** The row without its snapshot, which is filled one page at a time. */
const withoutSnapshot = (row: OutputRenderRow) => ({
  ...row,
  workspaceSnapshot: undefined,
});

const changeFor = (row: StructuredEventRow, path: string) =>
  row.workspaceSnapshot?.changedFiles.find((change) => change.path === path);

describe.each([
  // Nothing to move into a body: the event stays complete, only the
  // snapshot's patch is a ref.
  ["an empty own patch", undefined, {}, false],
  [
    "an empty own patch and event content",
    undefined,
    { oldContent: "const a = 1;\n", newContent: "const a = 2;\n" },
    true,
  ],
  ["a malformed own patch", MALFORMED_PATCH, {}, true],
] as const)(
  "paged snapshot patch fallback with %s",
  (_label, ownPatch, extraData, eventIsStub) => {
    const full = makeHistory(ownPatch, extraData);
    const paged = buildPagedRunHistory(full, {
      // One body per page, so each arrival is separate.
      pageBudgetBytes: 1,
      nextSequence: 1,
    });
    const pagedHistory = expandPagedAggregateEvents(paged.history);
    const input = rowInput(pagedHistory);
    const baseRows = buildOutputRows(input).rows;
    const expectedRows = buildOutputRows(rowInput(full)).rows;

    const snapshotPageIds = paged.pageTable
      .filter((page) => page.kind === "snapshots")
      .map((page) => page.id);
    const editBase = editRow(baseRows, "src/a.ts");
    expect(editBase.event.body !== undefined).toBe(eventIsStub);
    const editEventPageId = editBase.event.body?.pageId;
    const snapshotPageId = editBase.workspaceSnapshot!.changedFiles.find(
      (change) => change.path === "src/a.ts"
    )!.structuredPatchBody!.pageId;
    const pagesOf = (...ids: Array<string | undefined>): RunViewPages =>
      Object.fromEntries(
        ids.flatMap((id) => (id ? [[id, paged.pages[id]]] : []))
      );
    const allPages = paged.pages;

    it("really stubs the snapshot patch into a snapshot page", () => {
      expect(snapshotPageIds).toContain(snapshotPageId);
      expect(snapshotPageId.startsWith("s")).toBe(true);
      expect(
        editBase.workspaceSnapshot!.changedFiles.every(
          (change) => change.structuredPatch === undefined
        )
      ).toBe(true);
    });

    it("renders the filled row without a patch until the snapshot page lands, and asks for that page", () => {
      const swapper = new RunViewBodyRowSwapper();
      const rows = swapper.apply(baseRows, pagesOf(editEventPageId), input);
      const row = editRow(rows, "src/a.ts");
      // The event is filled, but the fallback patch is still a ref.
      expect(row.event.body).toBeUndefined();
      expect(getSnapshotFallbackPatchRef(row)?.pageId).toBe(snapshotPageId);
      if (ownPatch === undefined) {
        expect(row.diff?.addedLines ?? 0).toBeLessThan(
          editRow(expectedRows, "src/a.ts").diff!.addedLines
        );
      }
      // The scheduler is handed that page for the visible row.
      const spans: UnloadedStubSpan[] = [];
      rows.forEach((candidate, index) => {
        const pageId = getUnloadedRunViewBodyPageId(candidate);
        if (pageId !== undefined) {
          spans.push({ pageId, start: index * 100, end: index * 100 + 100 });
        }
      });
      const rowIndex = rows.indexOf(row);
      const plan = planPageRequest({
        stubs: spans,
        viewportStart: rowIndex * 100,
        viewportEnd: rowIndex * 100 + 100,
        direction: null,
        seeking: false,
        jump: null,
        marginPx: 0,
        isExcluded: (id) => id in pagesOf(editEventPageId),
        pageBytes: () => 1,
        maxRequestBytes: 1_000_000,
      });
      expect(plan.pageIds).toContain(snapshotPageId);
    });

    it("equals the unpaged row once the snapshot page is resident", () => {
      const swapper = new RunViewBodyRowSwapper();
      const rows = swapper.apply(
        baseRows,
        pagesOf(editEventPageId, snapshotPageId),
        input
      );
      const row = editRow(rows, "src/a.ts");
      const expected = editRow(expectedRows, "src/a.ts");
      expect(getUnloadedRunViewBodyPageId(row)).toBeUndefined();
      expect(changeFor(row, "src/a.ts")).toEqual(
        changeFor(expected, "src/a.ts")
      );
      expect(withoutSnapshot(row)).toEqual(withoutSnapshot(expected));
      expect(row.estimateSize).toBe(expected.estimateSize);
      expect(row.diff!.addedLines).toBeGreaterThan(0);
    });

    it("fills the same row whichever page arrives first", () => {
      const swapper = new RunViewBodyRowSwapper();
      const first = swapper.apply(baseRows, pagesOf(snapshotPageId), input);
      if (eventIsStub) {
        // The event is still a stub, so the row is a loading placeholder.
        expect(editRow(first, "src/a.ts")).toBe(editBase);
      }
      const second = swapper.apply(
        baseRows,
        pagesOf(snapshotPageId, editEventPageId),
        input
      );
      expect(withoutSnapshot(editRow(second, "src/a.ts"))).toEqual(
        withoutSnapshot(editRow(expectedRows, "src/a.ts"))
      );
    });

    it("fills every row like the unpaged projection with all pages", () => {
      const swapper = new RunViewBodyRowSwapper();
      const rows = swapper.apply(baseRows, allPages, input);
      expect(rows).toHaveLength(expectedRows.length);
      rows.forEach((row, index) => {
        // Header rows carry the aggregate's own stubs; only event rows swap.
        if (row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT) return;
        expect(withoutSnapshot(row), row.key).toEqual(
          withoutSnapshot(expectedRows[index])
        );
      });
    });

    it("leaves other rows alone when only the snapshot page arrives or goes", () => {
      const swapper = new RunViewBodyRowSwapper();
      const eventPages = pagesOf(
        ...paged.pageTable
          .filter((page) => page.kind === "events")
          .map((page) => page.id)
      );
      const before = swapper.apply(baseRows, eventPages, input);
      const after = swapper.apply(
        baseRows,
        { ...eventPages, [snapshotPageId]: allPages[snapshotPageId] },
        input
      );
      const changed = after.filter((row, index) => row !== before[index]);
      expect(changed.map((row) => row.key)).toEqual([editBase.key]);
      // Unchanged inputs hand back the very same array.
      expect(
        swapper.apply(
          baseRows,
          { ...eventPages, [snapshotPageId]: allPages[snapshotPageId] },
          input
        )
      ).toBe(after);
      // Eviction of the snapshot page puts the unpatched row back.
      const evicted = swapper.apply(baseRows, eventPages, input);
      expect(editRow(evicted, "src/a.ts")).toEqual(editRow(before, "src/a.ts"));
      expect(getUnloadedRunViewBodyPageId(editRow(evicted, "src/a.ts"))).toBe(
        snapshotPageId
      );
    });

    it("indexes the row under its snapshot page for eviction and protection", () => {
      const swapper = new RunViewBodyRowSwapper();
      const indexBefore = swapper.getRowIndicesByPage();
      swapper.apply(baseRows, pagesOf(editEventPageId), input);
      const index = baseRows.indexOf(editBase);
      expect(swapper.getRowIndicesByPage().get(snapshotPageId)).toEqual([
        index,
      ]);
      if (eventIsStub) {
        expect(swapper.getRowIndicesByPage().get(editEventPageId!)).toContain(
          index
        );
        // Copy-on-write: a consumer holding the earlier map is not mutated.
        expect(indexBefore.get(snapshotPageId)).toBeUndefined();
      }
    });

    it("never asks for a snapshot page for a row with its own good patch", () => {
      const swapper = new RunViewBodyRowSwapper();
      const rows = swapper.apply(baseRows, allPages, input);
      expect(getSnapshotFallbackPatchRef(editRow(rows, "src/b.ts"))).toBe(
        undefined
      );
      rows.forEach((row) => {
        if (row.key !== editBase.key) {
          expect(getSnapshotFallbackPatchRef(row)).toBeUndefined();
        }
      });
    });
  }
);
