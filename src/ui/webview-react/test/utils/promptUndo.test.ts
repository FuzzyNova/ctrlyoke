/**
 * Tests for promptUndo utilities.
 *
 * Strategy: construct realistic CliOutput structs with structured events and
 * WorkspaceSnapshot fixture data, then assert that the undo logic builds the
 * correct instructions.  No filesystem access is needed — the extension owns
 * the actual apply step; we only test the candidate/instruction derivation.
 */
import { describe, it, expect } from "vitest";
import * as Diff from "diff";
import {
  sameFilePath,
  getFileEventPaths,
  buildUndoCandidatesForOutputs,
  getPromptUndoSummary,
  buildUndoDialogInputForPrompt,
  buildUndoDialogInputForSpecificEvent,
  buildPromptUndoDialogModel,
  aggregateWorkflowUndoFiles,
  computePromptChangeSummary,
  UNDO_FILE_CANDIDATE_TIERS,
} from "@utils/promptUndo";
import { CLI_EVENT_TYPES, OPERATION_STATUS } from "@/types/cliEvents";
import { FINAL_STEP_PHASES, UNDO_FILE_ACTIONS } from "@/types/messages";
import type { UndoFileCandidate, UndoFileInstruction } from "@/types/messages";
import {
  FILE_OPERATION_KINDS,
  MAX_CONTENT_SIZE,
  UNDO_REDO_DIRECTIONS,
  type FileOperationKind,
} from "@root/types/DashboardConstants";
import type { CliOutput } from "@/types/cliEvents";
import type {
  WorkspaceSnapshot,
  SnapshotFileChange,
} from "@root/types/OutputHistoryTypes";
import type { UnifiedDiffHunk } from "@/types/cliEvents";

// ─────────────────────────────────────────────────────────────────────────────
// Fixture helpers
// ─────────────────────────────────────────────────────────────────────────────

const PATCH: UnifiedDiffHunk[] = [
  {
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    lines: ["-old content", "+new content"],
  },
];

function makeFileEditEvent(
  path: string,
  opts: {
    oldContent?: string;
    newContent?: string;
    structuredPatch?: UnifiedDiffHunk[];
    status?: string;
    success?: boolean;
  } = {}
) {
  return {
    type: CLI_EVENT_TYPES.FILE_EDIT,
    data: {
      path,
      oldContent: opts.oldContent ?? "old",
      newContent: opts.newContent ?? "new",
      structuredPatch: opts.structuredPatch ?? PATCH,
      status: opts.status ?? OPERATION_STATUS.COMPLETED,
      success: opts.success,
    },
  };
}

function makeFileWriteEvent(
  path: string,
  opts: { content?: string; success?: boolean } = {}
) {
  return {
    type: CLI_EVENT_TYPES.FILE_WRITE,
    data: {
      path,
      content: opts.content ?? "created content",
      success: opts.success,
    },
  };
}

function makeFileDeleteEvent(path: string) {
  return {
    type: CLI_EVENT_TYPES.FILE_DELETE,
    data: { path, success: true },
  };
}

function makeCliOutput(events: unknown[]): CliOutput {
  return {
    structured: {
      events: events as NonNullable<CliOutput["structured"]>["events"],
      metadata: {},
    },
  } as unknown as CliOutput;
}

function makeSnapshot(files: SnapshotFileChange[]): WorkspaceSnapshot {
  return {
    capturedAt: Date.now(),
    strategy: "git",
    git: {
      headCommit: "0123456789abcdef0123456789abcdef01234567",
      branch: "main",
    },
    changedFiles: files,
  };
}

function makeModifiedSnap(
  path: string,
  patch = PATCH,
  beforeContent?: string
): SnapshotFileChange {
  return {
    path,
    changeType: FILE_OPERATION_KINDS.MODIFIED,
    structuredPatch: patch,
    beforeContent,
  };
}

function makeCreatedSnap(path: string): SnapshotFileChange {
  return { path, changeType: FILE_OPERATION_KINDS.CREATED };
}

function makeDeletedSnap(path: string, content: string): SnapshotFileChange {
  return {
    path,
    changeType: FILE_OPERATION_KINDS.DELETED,
    contentToRestore: content,
  };
}

const TARGET = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 };

// ─────────────────────────────────────────────────────────────────────────────
// sameFilePath
// ─────────────────────────────────────────────────────────────────────────────

describe("sameFilePath", () => {
  it("identical paths → true", () => {
    expect(sameFilePath("src/foo.ts", "src/foo.ts")).toBe(true);
  });

  it("case-insensitive match → true", () => {
    expect(sameFilePath("Src/Foo.TS", "src/foo.ts")).toBe(true);
  });

  it("backslash vs forward-slash → true", () => {
    expect(sameFilePath("src\\foo.ts", "src/foo.ts")).toBe(true);
  });

  it("absolute event path ending with relative snapshot path → true", () => {
    expect(sameFilePath("C:/dev/project/src/foo.ts", "src/foo.ts")).toBe(true);
  });

  it("relative is a suffix of absolute (reversed argument order) → true", () => {
    expect(sameFilePath("src/foo.ts", "C:/dev/project/src/foo.ts")).toBe(true);
  });

  it("completely different paths → false", () => {
    expect(sameFilePath("src/foo.ts", "src/bar.ts")).toBe(false);
  });

  it("same filename but different directories → false", () => {
    expect(sameFilePath("a/foo.ts", "b/foo.ts")).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// getFileEventPaths
// ─────────────────────────────────────────────────────────────────────────────

describe("getFileEventPaths", () => {
  it("returns empty set for no outputs", () => {
    expect(getFileEventPaths([])).toEqual(new Set());
  });

  it("collects FILE_EDIT paths", () => {
    const output = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    expect(getFileEventPaths([output])).toContain("src/a.ts");
  });

  it("collects FILE_WRITE paths", () => {
    const output = makeCliOutput([makeFileWriteEvent("src/new.ts")]);
    expect(getFileEventPaths([output])).toContain("src/new.ts");
  });

  it("collects FILE_DELETE paths", () => {
    const output = makeCliOutput([makeFileDeleteEvent("src/old.ts")]);
    expect(getFileEventPaths([output])).toContain("src/old.ts");
  });

  it("skips non-file events (TEXT, BASH_COMMAND)", () => {
    const output = makeCliOutput([
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "hello" } },
      { type: CLI_EVENT_TYPES.BASH_COMMAND, data: { command: "ls" } },
    ]);
    expect(getFileEventPaths([output]).size).toBe(0);
  });

  it("deduplicates the same path across multiple events", () => {
    const output = makeCliOutput([
      makeFileEditEvent("src/a.ts"),
      makeFileEditEvent("src/a.ts"),
    ]);
    expect(getFileEventPaths([output]).size).toBe(1);
  });

  it("collects paths across multiple CliOutputs (initial + retries)", () => {
    const o1 = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    const o2 = makeCliOutput([makeFileEditEvent("src/b.ts")]);
    const paths = getFileEventPaths([o1, o2]);
    expect(paths).toContain("src/a.ts");
    expect(paths).toContain("src/b.ts");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// buildUndoCandidatesForOutputs — Tier 1 (event-attributed)
// ─────────────────────────────────────────────────────────────────────────────

describe("buildUndoCandidatesForOutputs — Tier 1", () => {
  it("FILE_EDIT with snapshot structuredPatch → reverse-patch instruction", () => {
    const output = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    const snapshot = makeSnapshot([makeModifiedSnap("src/a.ts")]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates).toHaveLength(1);
    const c = candidates[0];
    expect(c.tier).toBe(UNDO_FILE_CANDIDATE_TIERS.TIER1);
    expect(c.changeType).toBe(FILE_OPERATION_KINDS.MODIFIED);
    expect(c.instruction?.action).toBe(UNDO_FILE_ACTIONS.REVERSE_PATCH);
  });

  it("FILE_WRITE → 'created' changeType, delete instruction", () => {
    const output = makeCliOutput([makeFileWriteEvent("src/new.ts")]);
    const snapshot = makeSnapshot([makeCreatedSnap("src/new.ts")]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates).toHaveLength(1);
    const c = candidates[0];
    expect(c.changeType).toBe(FILE_OPERATION_KINDS.CREATED);
    expect(c.instruction?.action).toBe(UNDO_FILE_ACTIONS.DELETE);
  });

  it("merges FILE_WRITE events whose paths use different separators", () => {
    const output = makeCliOutput([
      makeFileWriteEvent("C:\\dev\\project\\src\\same.ts"),
      makeFileWriteEvent("C:/dev/project/src/same.ts"),
    ]);

    const candidates = buildUndoCandidatesForOutputs([output], undefined);

    expect(candidates).toHaveLength(1);
    expect(candidates[0].path).toBe("C:\\dev\\project\\src\\same.ts");
  });

  it("matches a backslash Windows event path to its snapshot entry under a workspace root", () => {
    const output = makeCliOutput([makeFileWriteEvent("C:\\repo\\src\\new.ts")]);
    const snapshot = makeSnapshot([makeCreatedSnap("src/new.ts")]);
    const candidates = buildUndoCandidatesForOutputs(
      [output],
      snapshot,
      "c:\\repo"
    );

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      tier: UNDO_FILE_CANDIDATE_TIERS.TIER1,
      instruction: { path: "src/new.ts", action: UNDO_FILE_ACTIONS.DELETE },
    });
  });

  it("FILE_WRITE-only step captures content and provides an added diff", () => {
    const output = makeCliOutput([
      makeFileWriteEvent("src/new.ts", { content: "created content" }),
    ]);
    const snapshot = makeSnapshot([makeCreatedSnap("src/new.ts")]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates[0]).toMatchObject({
      oldContent: "",
      newContent: "created content",
      changeType: FILE_OPERATION_KINDS.CREATED,
    });

    const model = buildPromptUndoDialogModel({
      mode: UNDO_REDO_DIRECTIONS.UNDO,
      input: buildUndoDialogInputForPrompt(
        TARGET,
        [output],
        snapshot,
        "/workspace"
      ),
    });
    expect(model.tier1Rows[0]).toMatchObject({
      hasDiff: true,
      source: {
        kind: "content",
        oldContent: "",
        newContent: "created content",
      },
    });
  });

  it("FILE_WRITE onto a modified file keeps the snapshot before-to-after diff", () => {
    const snapshotPatch: UnifiedDiffHunk[] = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-before", "+after"],
      },
    ];
    const output = makeCliOutput([
      makeFileWriteEvent("src/existing.ts", { content: "after" }),
    ]);
    const snapshot = makeSnapshot([
      {
        path: "src/existing.ts",
        changeType: FILE_OPERATION_KINDS.MODIFIED,
        beforeContent: "before",
        structuredPatch: snapshotPatch,
      },
    ]);

    const candidate = buildUndoCandidatesForOutputs([output], snapshot)[0];

    expect(candidate.changeType).toBe(FILE_OPERATION_KINDS.MODIFIED);
    expect(candidate.oldContent).toBe("before");
    expect(candidate.newContent).toBeUndefined();
    expect(candidate.structuredPatch).toEqual(snapshotPatch);
  });

  it("over-threshold FILE_WRITE skips content capture", () => {
    const output = makeCliOutput([
      makeFileWriteEvent("src/large.ts", {
        content: "x".repeat(MAX_CONTENT_SIZE + 1),
      }),
    ]);
    const snapshot = makeSnapshot([makeCreatedSnap("src/large.ts")]);

    const candidate = buildUndoCandidatesForOutputs([output], snapshot)[0];

    expect(candidate.oldContent).toBe("");
    expect(candidate.newContent).toBeUndefined();
    expect(candidate.contentCaptureSkipped).toBe(true);
  });

  it("FILE_DELETE with snapshot contentToRestore → restore-content instruction", () => {
    const output = makeCliOutput([makeFileDeleteEvent("src/gone.ts")]);
    const snapshot = makeSnapshot([
      makeDeletedSnap("src/gone.ts", "original content"),
    ]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates).toHaveLength(1);
    const c = candidates[0];
    expect(c.changeType).toBe(FILE_OPERATION_KINDS.DELETED);
    expect(c.instruction?.action).toBe(UNDO_FILE_ACTIONS.RESTORE_CONTENT);
  });

  it("FILE_DELETE without snapshot contentToRestore → null instruction (non-undoable)", () => {
    const output = makeCliOutput([makeFileDeleteEvent("src/gone.ts")]);
    // Snapshot has no contentToRestore
    const snapshot = makeSnapshot([
      { path: "src/gone.ts", changeType: FILE_OPERATION_KINDS.DELETED },
    ]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates[0].instruction).toBeNull();
  });

  it("no snapshot match → null instruction (can't undo without snapshot)", () => {
    const output = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    const candidates = buildUndoCandidatesForOutputs([output], undefined);

    expect(candidates[0].instruction).toBeNull();
  });

  it("failed FILE_EDIT (success=false) → skipped, does not appear as tier1 or tier2", () => {
    // Only event is a failed edit — the file wasn't actually changed, so the
    // snapshot won't show it as modified either. Nothing to undo.
    const output = makeCliOutput([
      makeFileEditEvent("src/a.ts", { success: false }),
    ]);
    const candidates = buildUndoCandidatesForOutputs([output], undefined);
    expect(candidates).toHaveLength(0);
  });

  it("prior successful FILE_WRITE then failed FILE_EDIT → write stays in tier1", () => {
    // The write succeeded (file was created). The subsequent edit failed.
    // The created file should still be undoable via tier1 — the failed edit
    // must not wipe the accumulated state for that path.
    const output = makeCliOutput([
      makeFileWriteEvent("src/a.ts"),
      makeFileEditEvent("src/a.ts", { success: false }),
    ]);
    const snapshot = makeSnapshot([makeCreatedSnap("src/a.ts")]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates).toHaveLength(1);
    expect(candidates[0].tier).toBe(UNDO_FILE_CANDIDATE_TIERS.TIER1);
    expect(candidates[0].changeType).toBe(FILE_OPERATION_KINDS.CREATED);
    expect(candidates[0].instruction?.action).toBe(UNDO_FILE_ACTIONS.DELETE);
  });

  it("multiple edits to same file: first oldContent kept, last newContent wins", () => {
    const output = makeCliOutput([
      makeFileEditEvent("src/a.ts", {
        oldContent: "v1",
        newContent: "v2",
        structuredPatch: [],
      }),
      makeFileEditEvent("src/a.ts", {
        oldContent: "v2",
        newContent: "v3",
        structuredPatch: [],
      }),
    ]);
    const candidates = buildUndoCandidatesForOutputs([output], undefined);

    expect(candidates).toHaveLength(1);
    // oldContent = first edit's old (first-write-wins)
    // newContent = last edit's new (last-write-wins)
    // (only visible when no structuredPatch from snapshot — instruction may be null)
    expect(candidates[0].oldContent).toBe("v1");
    expect(candidates[0].newContent).toBe("v3");
  });

  it("FILE_WRITE followed by FILE_EDIT → changeType stays 'created'", () => {
    const output = makeCliOutput([
      makeFileWriteEvent("src/new.ts", { content: "written content" }),
      makeFileEditEvent("src/new.ts", {
        oldContent: "written content",
        newContent: "edited content",
        structuredPatch: [],
      }),
      makeFileEditEvent("src/new.ts", {
        oldContent: "edited content",
        newContent: "final content",
        structuredPatch: [],
      }),
    ]);
    const snapshot = makeSnapshot([makeCreatedSnap("src/new.ts")]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates[0].changeType).toBe(FILE_OPERATION_KINDS.CREATED);
    expect(candidates[0].oldContent).toBe("");
    expect(candidates[0].newContent).toBe("final content");
  });

  it("absolute event path matched to relative snapshot path via sameFilePath", () => {
    const output = makeCliOutput([
      makeFileEditEvent("C:/dev/project/src/a.ts"),
    ]);
    const snapshot = makeSnapshot([makeModifiedSnap("src/a.ts")]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates).toHaveLength(1);
    expect(candidates[0].instruction).not.toBeNull();
  });

  it("matches the most specific snapshot path and keeps the shallower file in tier 2", () => {
    const output = makeCliOutput([
      makeFileEditEvent("C:/ws/packages/api/package.json"),
    ]);
    const rootPatch: UnifiedDiffHunk[] = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-root", "+root changed"],
      },
    ];
    const nestedPatch: UnifiedDiffHunk[] = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-lodash@1", "+lodash@2"],
      },
    ];
    const snapshot = makeSnapshot([
      { ...makeModifiedSnap("package.json", rootPatch), beforeContent: "root" },
      {
        ...makeModifiedSnap("packages/api/package.json", nestedPatch),
        beforeContent: "nested",
      },
    ]);

    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates[0]).toMatchObject({
      path: "C:/ws/packages/api/package.json",
      instruction: { path: "packages/api/package.json" },
      structuredPatch: nestedPatch,
    });
    expect(candidates).toContainEqual(
      expect.objectContaining({
        path: "package.json",
        tier: UNDO_FILE_CANDIDATE_TIERS.TIER2,
      })
    );
  });

  it("does not match a nested edit to a root snapshot file when workspace root is known", () => {
    const output = makeCliOutput([
      makeFileEditEvent("C:/ws/packages/api/package.json"),
    ]);
    const snapshot = makeSnapshot([makeModifiedSnap("package.json")]);

    const candidates = buildUndoCandidatesForOutputs(
      [output],
      snapshot,
      "C:/ws"
    );

    expect(candidates[0].instruction).toBeNull();
    expect(candidates[0].structuredPatch).toEqual(PATCH);
    expect(candidates[1]).toMatchObject({
      path: "package.json",
      tier: UNDO_FILE_CANDIDATE_TIERS.TIER2,
    });
  });

  it("uses snapshot structuredPatch over per-event patches for display", () => {
    const snapPatch: UnifiedDiffHunk[] = [
      {
        oldStart: 10,
        oldLines: 1,
        newStart: 10,
        newLines: 1,
        lines: ["-snap old", "+snap new"],
      },
    ];
    const output = makeCliOutput([
      makeFileEditEvent("src/a.ts", { structuredPatch: PATCH }),
    ]);
    const snapshot = makeSnapshot([
      { ...makeModifiedSnap("src/a.ts"), structuredPatch: snapPatch },
    ]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    // Snapshot patch wins for display
    expect(candidates[0].structuredPatch).toEqual(snapPatch);
  });

  it("uses snapshot beforeContent when the snapshot patch wins for display", () => {
    const output = makeCliOutput([
      makeFileEditEvent("src/a.ts", {
        oldContent: "event-old",
        newContent: "event-new",
        structuredPatch: PATCH,
      }),
    ]);
    const snapshot = makeSnapshot([
      makeModifiedSnap("src/a.ts", PATCH, "snapshot-before"),
    ]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    expect(candidates[0].structuredPatch).toEqual(PATCH);
    expect(candidates[0].oldContent).toBe("snapshot-before");
    expect(candidates[0].newContent).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// buildUndoCandidatesForOutputs — Tier 2 (snapshot-only)
// ─────────────────────────────────────────────────────────────────────────────

describe("buildUndoCandidatesForOutputs — Tier 2", () => {
  it("snapshot file with no matching event → tier2 candidate", () => {
    const output = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    const snapshot = makeSnapshot([
      makeModifiedSnap("src/a.ts"),
      makeModifiedSnap("src/b.ts"), // no event for b.ts
    ]);
    const candidates = buildUndoCandidatesForOutputs([output], snapshot);

    const tier2 = candidates.filter(
      (c) => c.tier === UNDO_FILE_CANDIDATE_TIERS.TIER2
    );
    expect(tier2).toHaveLength(1);
    expect(tier2[0].path).toBe("src/b.ts");
  });

  it("snapshot-only modified file without structuredPatch → null instruction", () => {
    const candidates = buildUndoCandidatesForOutputs(
      [],
      makeSnapshot([
        { path: "src/x.ts", changeType: FILE_OPERATION_KINDS.MODIFIED },
      ])
    );
    expect(candidates[0].tier).toBe(UNDO_FILE_CANDIDATE_TIERS.TIER2);
    expect(candidates[0].instruction).toBeNull();
  });

  it("snapshot-only modified file keeps beforeContent for diff display", () => {
    const candidates = buildUndoCandidatesForOutputs(
      [],
      makeSnapshot([makeModifiedSnap("src/x.ts", PATCH, "snapshot-before")])
    );

    expect(candidates[0].tier).toBe(UNDO_FILE_CANDIDATE_TIERS.TIER2);
    expect(candidates[0].oldContent).toBe("snapshot-before");
    expect(candidates[0].structuredPatch).toEqual(PATCH);
  });

  it("snapshot-only created file → delete instruction", () => {
    const candidates = buildUndoCandidatesForOutputs(
      [],
      makeSnapshot([makeCreatedSnap("src/x.ts")])
    );
    expect(candidates[0].instruction?.action).toBe(UNDO_FILE_ACTIONS.DELETE);
  });

  it("snapshot-only deleted file with contentToRestore → restore-content instruction", () => {
    const candidates = buildUndoCandidatesForOutputs(
      [],
      makeSnapshot([makeDeletedSnap("src/x.ts", "restore me")])
    );
    expect(candidates[0].instruction?.action).toBe(
      UNDO_FILE_ACTIONS.RESTORE_CONTENT
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// buildUndoCandidatesForOutputs — reuse across rebuilds
// ─────────────────────────────────────────────────────────────────────────────

describe("buildUndoCandidatesForOutputs — reuse across rebuilds", () => {
  it("returns the same candidates for a finished step's unchanged outputs", () => {
    const output = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    const snapshot = makeSnapshot([makeModifiedSnap("src/a.ts")]);
    const first = buildUndoCandidatesForOutputs([output], snapshot);

    // Each rebuild passes a fresh array holding the same outputs.
    expect(buildUndoCandidatesForOutputs([output], snapshot)).toBe(first);
  });

  it("recomputes when an event is appended in place", () => {
    const events = [makeFileEditEvent("src/a.ts")];
    const output = makeCliOutput(events);
    const first = buildUndoCandidatesForOutputs([output], undefined);
    expect(first.map((c) => c.path)).toEqual(["src/a.ts"]);

    events.push(makeFileEditEvent("src/b.ts"));
    expect(
      buildUndoCandidatesForOutputs([output], undefined).map((c) => c.path)
    ).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("recomputes for a different snapshot, workspace root or output list", () => {
    const retry = makeCliOutput([makeFileEditEvent("src/b.ts")]);
    const output = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    const snapshot = makeSnapshot([makeModifiedSnap("src/a.ts")]);
    const first = buildUndoCandidatesForOutputs([retry, output], snapshot);

    const otherSnapshot = makeSnapshot([makeModifiedSnap("src/a.ts")]);
    expect(
      buildUndoCandidatesForOutputs([retry, output], otherSnapshot)
    ).not.toBe(first);
    expect(
      buildUndoCandidatesForOutputs([retry, output], snapshot, "C:/other")
    ).not.toBe(first);
    expect(
      buildUndoCandidatesForOutputs([output], snapshot).map((c) => c.path)
    ).toEqual(["src/a.ts"]);
    // The earlier answers are still kept alongside the new ones.
    expect(buildUndoCandidatesForOutputs([retry, output], snapshot)).toBe(
      first
    );
  });

  it("does not reuse a streaming output's candidates", () => {
    const output = {
      ...makeCliOutput([makeFileEditEvent("src/a.ts")]),
      isStreaming: true,
    } as CliOutput;
    const first = buildUndoCandidatesForOutputs([output], undefined);

    // A streaming event's data can change without the event count changing.
    expect(buildUndoCandidatesForOutputs([output], undefined)).not.toBe(first);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// getPromptUndoSummary
// ─────────────────────────────────────────────────────────────────────────────

describe("getPromptUndoSummary", () => {
  it("returns zeros for empty candidates", () => {
    const s = getPromptUndoSummary([]);
    expect(s.undoableCount).toBe(0);
    expect(s.hasTier2).toBe(false);
    expect(s.hasNonUndoable).toBe(false);
  });

  it("counts only candidates with a non-null instruction", () => {
    const candidates = [
      {
        tier: UNDO_FILE_CANDIDATE_TIERS.TIER1,
        instruction: { path: "a.ts", action: UNDO_FILE_ACTIONS.DELETE },
        path: "a.ts",
        changeType: FILE_OPERATION_KINDS.CREATED,
      },
      {
        tier: UNDO_FILE_CANDIDATE_TIERS.TIER1,
        instruction: null,
        path: "b.ts",
        changeType: FILE_OPERATION_KINDS.MODIFIED,
      },
    ];
    const s = getPromptUndoSummary(candidates);
    expect(s.undoableCount).toBe(1);
    expect(s.blockedCount).toBe(1);
    expect(s.hasNonUndoable).toBe(true);
  });

  it("reports hasTier2 when any candidate is tier2", () => {
    const candidates = [
      {
        tier: UNDO_FILE_CANDIDATE_TIERS.TIER2,
        instruction: null,
        path: "b.ts",
        changeType: FILE_OPERATION_KINDS.MODIFIED,
      },
    ];
    expect(getPromptUndoSummary(candidates).hasTier2).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// computePromptChangeSummary
// ─────────────────────────────────────────────────────────────────────────────

describe("computePromptChangeSummary", () => {
  const recordWithRedo = (path: string) => ({
    appliedAt: 1,
    restoredFiles: [path],
    redoInstructions: [{ path, action: UNDO_FILE_ACTIONS.DELETE }],
  });

  it("counts undoable and blocked rows and builds the zero-undone labels", () => {
    const summary = computePromptChangeSummary(
      [],
      undefined,
      makeSnapshot([
        makeCreatedSnap("src/undoable.ts"),
        makeModifiedSnap("src/blocked.ts", []),
      ])
    );

    expect(summary).toMatchObject({
      total: 2,
      undoable: 1,
      undone: 0,
      blocked: 1,
      label: "View 2 changes",
      compactLabel: "View 2",
      title: "2 files changed",
    });
  });

  it("includes undone rows and uses the mixed-state labels", () => {
    const summary = computePromptChangeSummary(
      [],
      recordWithRedo("src/undone.ts"),
      makeSnapshot([
        makeCreatedSnap("src/undone.ts"),
        makeCreatedSnap("src/still-applied.ts"),
      ])
    );

    expect(summary).toMatchObject({
      total: 2,
      undoable: 1,
      undone: 1,
      blocked: 0,
      label: "View 2 changes (1 undone)",
      compactLabel: "View 2",
      title: "2 files changed · 1 undone, can be redone",
    });
  });

  it("excludes an undone relative snapshot path for an absolute Windows event path", () => {
    const output = {
      ...makeCliOutput([makeFileEditEvent("C:\\Ws\\src\\undone.ts")]),
      workingDirectory: "c:\\WS",
    } as CliOutput;
    const summary = computePromptChangeSummary(
      [output],
      recordWithRedo("src/undone.ts"),
      makeSnapshot([makeModifiedSnap("src/undone.ts")])
    );

    expect(summary).toMatchObject({
      total: 1,
      undoable: 0,
      undone: 1,
      blocked: 0,
      label: "View 1 change (all undone)",
    });
  });

  it("uses all-undone wording when every row is redoable", () => {
    const summary = computePromptChangeSummary(
      [],
      recordWithRedo("src/undone.ts"),
      makeSnapshot([makeCreatedSnap("src/undone.ts")])
    );

    expect(summary).toMatchObject({
      total: 1,
      undoable: 0,
      undone: 1,
      blocked: 0,
      label: "View 1 change (all undone)",
      compactLabel: "View 1",
      title: "1 file changed · 1 undone, can be redone",
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// buildUndoDialogInputForPrompt
// ─────────────────────────────────────────────────────────────────────────────

describe("buildUndoDialogInputForPrompt", () => {
  it("sets scope to prompt mode with the correct target", () => {
    const result = buildUndoDialogInputForPrompt(
      TARGET,
      [],
      undefined,
      "/workspace"
    );
    expect(result.scope.mode).toBe("prompt");
    expect(result.scope.target).toEqual(TARGET);
  });

  it("splits tier1 and tier2 candidates into correct arrays", () => {
    const output = makeCliOutput([makeFileEditEvent("src/a.ts")]);
    const snapshot = makeSnapshot([
      makeModifiedSnap("src/a.ts"),
      makeModifiedSnap("src/b.ts"), // tier2
    ]);
    const result = buildUndoDialogInputForPrompt(
      TARGET,
      [output],
      snapshot,
      "/workspace"
    );

    expect(result.eventAttributedFiles).toHaveLength(1);
    expect(result.eventAttributedFiles[0].path).toBe("src/a.ts");
    expect(result.snapshotOnlyFiles).toHaveLength(1);
    expect(result.snapshotOnlyFiles[0].path).toBe("src/b.ts");
  });

  it("includes workspacePath", () => {
    const result = buildUndoDialogInputForPrompt(
      TARGET,
      [],
      undefined,
      "/my/workspace"
    );
    expect(result.workspacePath).toBe("/my/workspace");
  });

  it("excludes an undone relative snapshot path for an absolute Windows event path", () => {
    const output = {
      ...makeCliOutput([makeFileEditEvent("C:\\ws\\src\\undone.ts")]),
      workingDirectory: "C:\\ws",
    } as CliOutput;
    const result = buildUndoDialogInputForPrompt(
      TARGET,
      [output],
      makeSnapshot([makeModifiedSnap("src/undone.ts")]),
      "c:\\WS",
      [{ path: "src/undone.ts", action: UNDO_FILE_ACTIONS.DELETE }]
    );

    expect(result.eventAttributedFiles).toEqual([]);
    expect(result.snapshotOnlyFiles).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// buildUndoDialogInputForSpecificEvent
// ─────────────────────────────────────────────────────────────────────────────

describe("buildUndoDialogInputForSpecificEvent", () => {
  it("sets scope to singleFile mode", () => {
    const event = makeFileEditEvent("src/a.ts");
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/a.ts",
      event as never,
      undefined,
      "/workspace"
    );
    expect(result.scope.mode).toBe("singleFile");
    expect((result.scope as { path: string }).path).toBe("src/a.ts");
  });

  it("FILE_EDIT with structuredPatch → reverse-patch instruction", () => {
    const event = makeFileEditEvent("src/a.ts", { structuredPatch: PATCH });
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/a.ts",
      event as never,
      undefined,
      "/workspace"
    );
    expect(result.eventAttributedFiles[0].instruction?.action).toBe(
      UNDO_FILE_ACTIONS.REVERSE_PATCH
    );
  });

  it("agy edit_file with a step-database patch → reverse-patch instruction", () => {
    // Shape AntigravityToolEventBuilder emits for agy 1.5+ edit_file: the
    // Target/Replacement fragments plus hunks rebuilt from agy's step
    // database, one per replaced occurrence.
    const agyPatch: UnifiedDiffHunk[] = [
      {
        oldStart: 9,
        oldLines: 7,
        newStart: 9,
        newLines: 7,
        lines: [
          " line 9",
          " line 10",
          " line 11",
          "-line 12",
          "+line twelve",
          " line 13",
          " line 14",
          " line 15",
        ],
      },
      {
        oldStart: 27,
        oldLines: 7,
        newStart: 27,
        newLines: 7,
        lines: [
          " line 27",
          " line 28",
          " line 29",
          "-line 12",
          "+line twelve",
          " line 31",
          " line 32",
          " line 33",
        ],
      },
    ];
    const event = makeFileEditEvent("/workspace/src/a.txt", {
      oldContent: "line 12",
      newContent: "line twelve",
      structuredPatch: agyPatch,
    });
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "/workspace/src/a.txt",
      { ...event, data: { ...event.data, replaceAll: true } } as never,
      undefined,
      "/workspace"
    );
    expect(result.eventAttributedFiles[0].instruction).toEqual({
      path: "/workspace/src/a.txt",
      action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
      structuredPatch: agyPatch,
    });
  });

  it("FILE_EDIT without structuredPatch → null instruction (can't undo specific edit)", () => {
    const event = makeFileEditEvent("src/a.ts", { structuredPatch: [] });
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/a.ts",
      event as never,
      undefined,
      "/workspace"
    );
    expect(result.eventAttributedFiles[0].instruction).toBeNull();
  });

  it("FILE_WRITE over an existing file → reverse-patch instruction", () => {
    const snapshot = makeSnapshot([
      makeModifiedSnap("src/existing.ts", PATCH, "previous content"),
    ]);
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/existing.ts",
      makeFileWriteEvent("src/existing.ts") as never,
      snapshot,
      "/workspace"
    );

    expect(result.eventAttributedFiles[0].instruction).toMatchObject({
      action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
      structuredPatch: PATCH,
    });
  });

  it("FILE_WRITE of a newly created file → delete instruction", () => {
    const event = makeFileWriteEvent("src/new.ts");
    const snapshot = makeSnapshot([makeCreatedSnap("src/new.ts")]);
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/new.ts",
      event as never,
      snapshot,
      "/workspace"
    );
    expect(result.eventAttributedFiles[0].instruction?.action).toBe(
      UNDO_FILE_ACTIONS.DELETE
    );
  });

  it("FILE_WRITE without a snapshot match → null instruction", () => {
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/unknown.ts",
      makeFileWriteEvent("src/unknown.ts") as never,
      undefined,
      "/workspace"
    );

    expect(result.eventAttributedFiles[0].instruction).toBeNull();
  });

  it("FILE_DELETE with snapshot contentToRestore → restore-content instruction", () => {
    const snapshot = makeSnapshot([makeDeletedSnap("src/gone.ts", "original")]);
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/gone.ts",
      makeFileDeleteEvent("src/gone.ts") as never,
      snapshot,
      "/workspace"
    );
    expect(result.eventAttributedFiles[0].instruction?.action).toBe(
      UNDO_FILE_ACTIONS.RESTORE_CONTENT
    );
  });

  it("FILE_DELETE without snapshot → null instruction", () => {
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/gone.ts",
      makeFileDeleteEvent("src/gone.ts") as never,
      undefined,
      "/workspace"
    );
    expect(result.eventAttributedFiles[0].instruction).toBeNull();
  });

  it("invalid event index → empty candidates", () => {
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      99,
      "src/a.ts",
      undefined,
      undefined,
      "/workspace"
    );
    expect(result.eventAttributedFiles).toHaveLength(0);
    expect(result.snapshotOnlyFiles).toHaveLength(0);
  });

  it("non-file event type → empty candidates", () => {
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      0,
      "src/a.ts",
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "hello" } } as never,
      undefined,
      "/workspace"
    );
    expect(result.eventAttributedFiles).toHaveLength(0);
  });

  it("falls back to rendered diff data when the event itself lacks patch content", () => {
    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      3,
      "src/a.ts",
      {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: {
          path: "src/a.ts",
          status: OPERATION_STATUS.COMPLETED,
          structuredPatch: [],
        },
      } as never,
      undefined,
      "/workspace",
      {
        oldContent: "snapshot before",
        structuredPatch: PATCH,
      }
    );

    expect(result.eventAttributedFiles[0].oldContent).toBe("snapshot before");
    expect(result.eventAttributedFiles[0].structuredPatch).toEqual(PATCH);
    expect(result.eventAttributedFiles[0].instruction?.action).toBe(
      UNDO_FILE_ACTIONS.REVERSE_PATCH
    );
  });

  it("prefers the rendered diff patch over the raw event patch for single-file undo", () => {
    const rawPatch: UnifiedDiffHunk[] = [
      {
        oldStart: 20,
        oldLines: 1,
        newStart: 20,
        newLines: 1,
        lines: ["-raw old", "+raw new"],
      },
    ];
    const renderedPatch: UnifiedDiffHunk[] = [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: ["-rendered old", "+rendered new"],
      },
    ];

    const result = buildUndoDialogInputForSpecificEvent(
      TARGET,
      4,
      "src/a.ts",
      makeFileEditEvent("src/a.ts", {
        oldContent: "raw old",
        newContent: "raw new",
        structuredPatch: rawPatch,
      }) as never,
      undefined,
      "/workspace",
      {
        oldContent: "rendered old",
        newContent: "rendered new",
        structuredPatch: renderedPatch,
      }
    );

    expect(result.eventAttributedFiles[0].oldContent).toBe("rendered old");
    expect(result.eventAttributedFiles[0].newContent).toBe("rendered new");
    expect(result.eventAttributedFiles[0].structuredPatch).toEqual(
      renderedPatch
    );
    expect(result.eventAttributedFiles[0].instruction).toEqual({
      path: "src/a.ts",
      action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
      structuredPatch: renderedPatch,
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// aggregateWorkflowUndoFiles
// ─────────────────────────────────────────────────────────────────────────────

function makeForwardPatch(
  oldContent: string,
  newContent: string
): UnifiedDiffHunk[] {
  return Diff.structuredPatch("file.ts", "file.ts", oldContent, newContent)
    .hunks as UnifiedDiffHunk[];
}

function makeWorkflowCandidate(
  path: string,
  changeType: FileOperationKind,
  instruction: UndoFileInstruction | null,
  options: Partial<UndoFileCandidate> = {}
): UndoFileCandidate {
  return {
    path,
    changeType,
    tier: UNDO_FILE_CANDIDATE_TIERS.TIER1,
    instruction,
    ...options,
  };
}

function makeWorkflowEntry(stepIndex: number, candidate: UndoFileCandidate) {
  return {
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
    label: `Step ${stepIndex + 1}`,
    undoCandidates: [candidate],
  };
}

describe("aggregateWorkflowUndoFiles", () => {
  it("merges separator variants and lists each workflow step only once", () => {
    const candidate = (path: string): UndoFileCandidate => ({
      path,
      changeType: FILE_OPERATION_KINDS.MODIFIED,
      tier: UNDO_FILE_CANDIDATE_TIERS.TIER1,
      instruction: {
        path,
        action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
        structuredPatch: PATCH,
      },
      structuredPatch: PATCH,
    });
    const files = aggregateWorkflowUndoFiles([
      {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        label: "Step 1",
        undoCandidates: [
          candidate("C:\\repo\\src\\same.ts"),
          candidate("C:/repo/src/same.ts"),
        ],
      },
    ]);

    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe("C:\\repo\\src\\same.ts");
    expect(files[0]?.steps.map((step) => step.label)).toEqual(["Step 1"]);
  });

  it("contains malformed FILE_EDIT patches after a FILE_WRITE to the same file", () => {
    const writeOutput = makeCliOutput([
      makeFileWriteEvent("src/new.ts", { content: "a\n" }),
    ]);
    const editOutput = makeCliOutput([
      makeFileEditEvent("src/new.ts", {
        oldContent: "a\n",
        newContent: "a\nb\n",
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 1,
            newStart: 1,
            newLines: 2,
            lines: [" a", "not a patch line", "+b"],
          },
        ],
      }),
    ]);

    expect(() =>
      aggregateWorkflowUndoFiles([
        {
          ...makeWorkflowEntry(
            0,
            buildUndoCandidatesForOutputs([writeOutput], undefined)[0]!
          ),
        },
        {
          ...makeWorkflowEntry(
            1,
            buildUndoCandidatesForOutputs([editOutput], undefined)[0]!
          ),
        },
      ])
    ).not.toThrow();
  });

  it("merges a create followed by an edit into one created diff", () => {
    const created = "created\n";
    const edited = "created\nsecond line\n";
    const files = aggregateWorkflowUndoFiles([
      makeWorkflowEntry(
        0,
        makeWorkflowCandidate(
          "C:\\repo\\src\\new.ts",
          FILE_OPERATION_KINDS.CREATED,
          {
            path: "src/new.ts",
            action: UNDO_FILE_ACTIONS.DELETE,
          },
          { oldContent: "", newContent: created }
        )
      ),
      makeWorkflowEntry(
        1,
        makeWorkflowCandidate(
          "src/new.ts",
          FILE_OPERATION_KINDS.MODIFIED,
          {
            path: "src/new.ts",
            action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
            structuredPatch: makeForwardPatch(created, edited),
          },
          {
            oldContent: created,
            structuredPatch: makeForwardPatch(created, edited),
          }
        )
      ),
    ]);

    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      path: "C:\\repo\\src\\new.ts",
      changeType: FILE_OPERATION_KINDS.CREATED,
      oldContent: "",
      newContent: edited,
    });
    expect(files[0]?.steps.map((step) => step.label)).toEqual([
      "Step 1",
      "Step 2",
    ]);
  });

  it("composes edits in separate line ranges into one diff", () => {
    const base = "1\n2\n3\n4\n5\n6\n7\n8\n";
    const afterFirst = "1\n2\n3\nfour\nfive\n6\n7\n8\n";
    const afterSecond = "1\n2\n3\nfour\nfive\nsix\nseven\n8\n";
    const patch1 = makeForwardPatch(base, afterFirst);
    const patch2 = makeForwardPatch(afterFirst, afterSecond);
    const files = aggregateWorkflowUndoFiles([
      makeWorkflowEntry(
        0,
        makeWorkflowCandidate(
          "src/file.ts",
          FILE_OPERATION_KINDS.MODIFIED,
          {
            path: "src/file.ts",
            action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
            structuredPatch: patch1,
          },
          { oldContent: base, structuredPatch: patch1 }
        )
      ),
      makeWorkflowEntry(
        1,
        makeWorkflowCandidate(
          "src/file.ts",
          FILE_OPERATION_KINDS.MODIFIED,
          {
            path: "src/file.ts",
            action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
            structuredPatch: patch2,
          },
          { oldContent: afterFirst, structuredPatch: patch2 }
        )
      ),
    ]);

    expect(files[0]).toMatchObject({
      changeType: FILE_OPERATION_KINDS.MODIFIED,
      oldContent: base,
      newContent: afterSecond,
      isPartialDiff: false,
    });
  });

  it("drops a create followed by a delete as a net no-op", () => {
    const files = aggregateWorkflowUndoFiles([
      makeWorkflowEntry(
        0,
        makeWorkflowCandidate(
          "src/new.ts",
          FILE_OPERATION_KINDS.CREATED,
          {
            path: "src/new.ts",
            action: UNDO_FILE_ACTIONS.DELETE,
          },
          { oldContent: "", newContent: "created\n" }
        )
      ),
      makeWorkflowEntry(
        1,
        makeWorkflowCandidate("src/new.ts", FILE_OPERATION_KINDS.DELETED, {
          path: "src/new.ts",
          action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
          contentToRestore: "created\n",
        })
      ),
    ]);

    expect(files).toEqual([]);
  });

  it("falls back to concatenated patches and marks the diff partial", () => {
    const patch1 = makeForwardPatch("before\n", "first\n");
    const patch2 = makeForwardPatch("unrelated\n", "second\n");
    const files = aggregateWorkflowUndoFiles([
      makeWorkflowEntry(
        0,
        makeWorkflowCandidate(
          "src/file.ts",
          FILE_OPERATION_KINDS.MODIFIED,
          {
            path: "src/file.ts",
            action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
            structuredPatch: patch1,
          },
          { oldContent: "before\n", structuredPatch: patch1 }
        )
      ),
      makeWorkflowEntry(
        1,
        makeWorkflowCandidate(
          "src/file.ts",
          FILE_OPERATION_KINDS.MODIFIED,
          {
            path: "src/file.ts",
            action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
            structuredPatch: patch2,
          },
          { structuredPatch: patch2 }
        )
      ),
    ]);

    expect(files[0]?.structuredPatch).toEqual([...patch1, ...patch2]);
    expect(files[0]?.isPartialDiff).toBe(true);
  });

  it("merges redo instructions and keeps their steps ascending", () => {
    const base = "base\n";
    const afterFirst = "first\n";
    const afterSecond = "second\n";
    const patch1 = makeForwardPatch(base, afterFirst);
    const patch2 = makeForwardPatch(afterFirst, afterSecond);
    const files = aggregateWorkflowUndoFiles([
      {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        label: "Step 1",
        redoInstructions: [
          {
            path: "src/file.ts",
            action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
            contentToRestore: afterFirst,
            structuredPatch: patch1,
          },
        ],
      },
      {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        label: "Step 2",
        redoInstructions: [
          {
            path: "C:\\repo\\src\\file.ts",
            action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
            contentToRestore: afterSecond,
            structuredPatch: patch2,
          },
        ],
      },
    ]);

    expect(files).toHaveLength(1);
    expect(files[0]?.steps.map((step) => step.label)).toEqual([
      "Step 1",
      "Step 2",
    ]);
  });

  it("keeps a blocked candidate as a disabled undo row", () => {
    const files = aggregateWorkflowUndoFiles([
      {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        label: "Step 1",
        undoCandidates: [
          makeWorkflowCandidate(
            "src/blocked.ts",
            FILE_OPERATION_KINDS.MODIFIED,
            null
          ),
        ],
      },
    ]);

    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      key: "src/blocked.ts::undo",
      direction: UNDO_REDO_DIRECTIONS.UNDO,
      steps: [
        {
          instruction: null,
          direction: UNDO_REDO_DIRECTIONS.UNDO,
        },
      ],
    });

    const model = buildPromptUndoDialogModel({
      mode: UNDO_REDO_DIRECTIONS.UNDO,
      workflowEntries: [
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          label: "Step 1",
          undoCandidates: [
            makeWorkflowCandidate(
              "src/blocked.ts",
              FILE_OPERATION_KINDS.MODIFIED,
              null
            ),
          ],
        },
      ],
    });
    expect(model.workflowRows[0]).toMatchObject({
      direction: UNDO_REDO_DIRECTIONS.UNDO,
      instruction: null,
      disabledReason: "Cannot undo",
    });
  });

  it("keeps mixed directions as adjacent rows for one file", () => {
    const files = aggregateWorkflowUndoFiles([
      makeWorkflowEntry(
        1,
        makeWorkflowCandidate("src/mixed.ts", FILE_OPERATION_KINDS.MODIFIED, {
          path: "src/mixed.ts",
          action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
          structuredPatch: PATCH,
        })
      ),
      {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 },
        label: "Step 3",
        redoInstructions: [
          {
            path: "src/mixed.ts",
            action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
            contentToRestore: "after",
          },
        ],
      },
    ]);

    expect(files).toHaveLength(2);
    expect(files.map((file) => file.key)).toEqual([
      "src/mixed.ts::undo",
      "src/mixed.ts::redo",
    ]);
    expect(files.map((file) => file.direction)).toEqual([
      UNDO_REDO_DIRECTIONS.UNDO,
      UNDO_REDO_DIRECTIONS.REDO,
    ]);
  });
});
