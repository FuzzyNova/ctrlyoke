import {
  ExecutionState,
  FINAL_STEP_PHASES,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
  UNDO_DIALOG_SCOPE_MODES,
  type ExecutionPhase,
  type FileOperationKind,
  type OutputActivityKind,
  type SnapshotBaseSource,
} from "./DashboardConstants";
import type { SubWorkflowOutput } from "./CtrlYokeTypes";
import type { RunAddress } from "./SubWorkflowTypes";
import type {
  WorkflowRuntimeCommand,
  WorkflowRuntimeState,
  WorktreeRunProjection,
  WorkflowStopReason,
} from "./CtrlYokeTypes";
import {
  CliEvent,
  CliOutput,
  UndoFileInstruction,
} from "./WebviewMessageTypes";
import type { StatusMessage } from "./WebviewMessageTypes";
import type { RunViewBodyRef, UnifiedDiffHunk } from "./CliOutputTypes";

export type OutputExecutionTarget =
  | { kind: typeof FINAL_STEP_PHASES.QUEUE; stepIndex: number }
  | { kind: typeof FINAL_STEP_PHASES.FINAL_STEP; loopIndex: number };

export interface OrderedHistoryEntryBase extends SequenceOrigin {
  timestampMs: number;
  sequence: number;
}

export interface SequenceOrigin {
  /**
   * Set when `sequence` was numbered by the webview and is not the timeline's.
   * Such a number can equal a real timeline sequence, so it identifies nothing
   * after a reload. Never set on anything read from a timeline.
   */
  localSequence?: boolean;
}

export interface OrderedCliHistoryEntry extends OrderedHistoryEntryBase {
  kind: typeof OUTPUT_HISTORY_KINDS.CLI;
  target: OutputExecutionTarget;
  runIndex?: number;
  attemptIndex: number;
  /** Execution phase; absent is the default prompt phase. */
  phase?: ExecutionPhase;
  cliOutput: CliOutput;
  /**
   * The prompt this attempt sent, from its `ATTEMPT_STARTED` event. It lives
   * on the attempt rather than in `cliOutput` because the timeline records it
   * once per attempt; live updates that omit it keep the one already held.
   */
  prompt?: string;
}

/** One execution attempt of a target. */
export interface OutputAttemptRef {
  /** Manual re-run, 0-based (0 = the original run). */
  runIndex: number;
  /** Retry within that run, 0-based (0 = the initial attempt). */
  attemptIndex: number;
}

/** An attempt that may be unknown: both indices are present, or neither. */
export type OptionalOutputAttempt =
  OutputAttemptRef | { runIndex?: undefined; attemptIndex?: undefined };

/**
 * A status message. Its attempt is the one it is about; without one it is about
 * the run, or predates attempt recording, and belongs to the whole target.
 */
export type OrderedStatusHistoryEntry = OrderedHistoryEntryBase &
  OptionalOutputAttempt & {
    kind: typeof OUTPUT_HISTORY_KINDS.STATUS;
    target: OutputExecutionTarget;
    statusMessage: StatusMessage;
  };

export interface OrderedRuntimeHistoryEntry extends OrderedHistoryEntryBase {
  kind: typeof OUTPUT_HISTORY_KINDS.RUNTIME;
  transition: {
    command: WorkflowRuntimeCommand;
    previous: WorkflowRuntimeState;
    current: WorkflowRuntimeState;
  };
}

export interface OrderedSubWorkflowHistoryEntry extends OrderedHistoryEntryBase {
  kind: typeof OUTPUT_HISTORY_KINDS.SUB_WORKFLOW;
  target: OutputExecutionTarget;
  subWorkflowOutput: SubWorkflowOutput;
  /** The child run the settlement names, when it recorded a relocated `child`. */
  childRun?: RunAddress;
}

/** Every activity names its attempt, except a status about no attempt. */
export type OutputActivityEntry = OutputActivityEntryBase &
  (
    | (OptionalOutputAttempt & {
        kind: typeof OUTPUT_ACTIVITY_KINDS.STATUS;
      })
    | (OutputAttemptRef & {
        kind: Exclude<OutputActivityKind, typeof OUTPUT_ACTIVITY_KINDS.STATUS>;
      })
  );

interface OutputActivityEntryBase extends SequenceOrigin {
  timestampMs: number;
  sequence: number;
  target: OutputExecutionTarget;
  phase?: ExecutionPhase;
  events?: CliEvent[];
  /** Events were normalized across the complete attempt; do not normalize them again.
   * Set on every structured slice of that attempt. A slice normalization emptied
   * is omitted from the paged run view (it projects nothing).
   */
  eventsNormalized?: boolean;
  text?: string;
  /**
   * Severity for `OUTPUT_ACTIVITY_KINDS.STATUS` entries, mirroring the
   * `StatusMessage.severity` of the entry this was projected from.
   *
   * Load-bearing, not decorative: the activity projection *replaces* the
   * `OrderedStatusHistoryEntry` for the same target (`outputProjection.ts`
   * drops the aggregate when a STATUS activity exists), so this is the only
   * severity the rendered row can read. Without it every status message —
   * including "Execution failed" — painted as info.
   *
   * Absent on entries projected before this field existed, which read as info.
   */
  severity?: StatusMessage["severity"];
}

export type OrderedHistoryEntry =
  | OrderedCliHistoryEntry
  | OrderedStatusHistoryEntry
  | OrderedRuntimeHistoryEntry
  | OrderedSubWorkflowHistoryEntry;

/**
 * Complete output history for a single workflow run.
 * Timeline-backed runs are projected into this shape from
 * manifest.json + events.jsonl storage.
 */
export interface WorkflowOutputHistory {
  // Run metadata
  workflowId: string;
  runId: number;
  startedAt: number;
  completedAt?: number;
  executionState: ExecutionState;
  /** Structured reason when a run ended because an execution guardrail fired. */
  stopReason?: WorkflowStopReason;
  /** Status projection sourced from this run's persisted `_runtime.worktree`. */
  worktree?: WorktreeRunProjection;
  /** Durable notice when an inherited worktree default degraded to none. */
  worktreeNotice?: string;
  /** Sequence of the import marker; entries before it are read-only history. */
  importedSequenceBoundary?: number;
  /** Bundle provenance for imported runs. */
  importedFrom?: import("./CtrlYokeTypes").WorkflowLineageDescriptor["importedFrom"];

  // Per-step outputs (keyed by stepIndex)
  promptOutputs: {
    [stepIndex: number]: StepOutput;
  };

  // Per-loop finalStep outputs (keyed by loopIndex)
  finalStepOutputs?: {
    [loopIndex: number]: StepOutput;
  };

  // Canonical ordered entries for timeline-backed runs.
  orderedEntries: OrderedHistoryEntry[];
  /** Chronological activity projection of streamed/status/script timeline events. */
  activityEntries?: OutputActivityEntry[];
}

export type WorkflowRunMetadata = Pick<
  WorkflowOutputHistory,
  | "runId"
  | "startedAt"
  | "completedAt"
  | "executionState"
  | "stopReason"
  | "worktree"
  | "worktreeNotice"
> &
  Pick<WorkflowOutputHistory, "importedSequenceBoundary" | "importedFrom">;

/**
 * Output data for a single workflow step.
 * Only stores workspace/undo metadata — CLI outputs and status messages
 * are stored in orderedEntries on WorkflowOutputHistory.
 */
export interface StepOutput {
  /** Workspace snapshot captured around this step's execution (for undo) */
  workspaceSnapshot?: WorkspaceSnapshot;
  /** Undo record: set if user has applied undo for this step */
  undoRecord?: UndoRecord;
}

// UndoExecutionTarget is identical in shape to OutputExecutionTarget but semantically
// scoped to undo operations. Use a type alias to keep things DRY.
export type UndoExecutionTarget = OutputExecutionTarget;

/**
 * Record of an undo operation applied to a step's changes.
 * Persisted in StepOutput so history view can show redo buttons.
 */
export interface UndoRecord {
  /** Timestamp when undo was applied (ms since epoch) */
  appliedAt: number;
  /** Paths of files successfully restored */
  restoredFiles: string[];
  /**
   * Instructions to re-apply the AI's changes (redo).
   * Captured by reading current file content just before it was overwritten.
   */
  redoInstructions: UndoFileInstruction[];
  /** True while redo has been applied (undo available again) */
  isRedone?: boolean;
  /** Timestamp when redo was last applied */
  redoneAt?: number;
}

export type UndoDialogScope =
  | {
      mode: typeof UNDO_DIALOG_SCOPE_MODES.PROMPT;
      target: UndoExecutionTarget;
    }
  | {
      mode: typeof UNDO_DIALOG_SCOPE_MODES.SINGLE_FILE;
      target: UndoExecutionTarget;
      attemptIndex: number;
      path: string;
    };

export type PromptChangeType = FileOperationKind;

export interface WorkspaceSnapshotGitInfo {
  /**
   * Repository HEAD commit at the moment the snapshot was captured.
   * This lets history consumers retrieve the exact tracked file content for
   * git-backed snapshots when the working tree still matches that revision.
   */
  headCommit: string;
  /**
   * Checked-out branch name at capture time.
   * Omitted when HEAD was detached or the branch name could not be resolved.
   */
  branch?: string;
}

export interface SnapshotFileChange {
  /** Workspace-relative POSIX path (forward slashes, no leading slash) */
  path: string;
  changeType: PromptChangeType;
  /**
   * Provenance for modified-file snapshot diffs.
   * - "gitHead": diff base came from git HEAD at snapshot.git.headCommit
   * - "capturedBefore": diff base came from the pre-prompt working tree content
   */
  baseSource?: SnapshotBaseSource;
  /**
   * Content to restore for 'deleted' files.
   * Undefined if content capture was skipped.
   */
  contentToRestore?: string;
  /**
   * Full file content before a modified file was changed.
   * Stored only when capture stayed under the snapshot size limit.
   */
  beforeContent?: string;
  /** True if before-content was skipped due to size (>512 KB) or binary detection. */
  contentCaptureSkipped?: boolean;
  /** Run-view index omitted captured content; the client can fetch it on demand. */
  contentAvailableOnDemand?: boolean;
  /**
   * SHA-256 of file content after the prompt completed.
   * Enables reliable drift detection: if current hash differs at dialog-open time,
   * show an amber warning "File has changed since this prompt completed".
   */
  afterHash?: string;
  /**
   * Structured patch (before→after) for modified files.
   * Used for display diff and prompt-level undo via reverse-patch.
   * More storage-efficient than full contentToRestore for modified files.
   * Always stored with LF-normalized line endings for consistent display.
   */
  structuredPatch?: UnifiedDiffHunk[];
  /**
   * Paged run view: set instead of `structuredPatch`, whose hunks live in the
   * referenced body as `{ structuredPatch }` (`src/utils/RunViewPagedHistory.ts`).
   */
  structuredPatchBody?: RunViewBodyRef;
  /**
   * Original line ending style of the file before the prompt ran.
   * Only set to 'crlf' when the before-content had CRLF endings.
   * Used by reverse-patch undo to restore the correct line endings
   * without needing to store the full file content.
   */
  lineEnding?: "crlf";
  /**
   * Multi-repo only: the folder-name prefix (matching `SnapshotRepoInfo.prefix`)
   * of the repo/root this change belongs to. Absent/`""` for single-root
   * snapshots. `path` is already folder-name-prefixed with this value in
   * multi-root, so undo resolution keys off `path`; `repo` links the change to
   * its `SnapshotRepoInfo` for per-repo `beforeContent` enrichment.
   */
  repo?: string;
}

/**
 * Per-repo metadata for a multi-root workspace whose roots span several git
 * repos. One entry per capture segment (git repo or filesystem root). Present
 * on `WorkspaceSnapshot.repos` only in multi-root; single-root snapshots keep
 * using the top-level `strategy`/`git` fields and omit `repos` entirely.
 */
export interface SnapshotRepoInfo {
  /** Folder-name prefix for this segment's viewer paths (the workspace root's name). */
  prefix: string;
  /** Absolute path git ran against — the git toplevel for git repos, the root dir for filesystem roots. */
  root: string;
  /**
   * The workspace root's path relative to `root` (POSIX), used to scope git to
   * the root's subtree and to reconstruct repo-relative paths for enrichment.
   * `""` when the root IS the git toplevel (the common case).
   */
  rootRelative: string;
  strategy: "git" | "filesystem";
  /** Git HEAD info for this repo at capture time; absent for filesystem segments. */
  git?: WorkspaceSnapshotGitInfo;
}

export interface WorkspaceSnapshot {
  /** Timestamp when the after-snapshot was captured */
  capturedAt: number;
  /** Present when this snapshot represents the cumulative state of a parallel group. */
  parallelGroupId?: string;
  /** Strategy used to capture the snapshot ('git' or 'filesystem'). */
  strategy: "git" | "filesystem";
  /**
   * Git repository metadata captured alongside git-backed snapshots.
   * Absent for filesystem snapshots or when git metadata could not be resolved.
   * In multi-root snapshots this holds the PRIMARY root's git info (for
   * back-compat/display); per-repo info lives in `repos`.
   */
  git?: WorkspaceSnapshotGitInfo;
  /**
   * Multi-root only: per-repo capture metadata, one entry per segment. Present
   * only when the workspace spans multiple roots; single-root snapshots omit
   * this and rely on the top-level `strategy`/`git`. Drives per-repo
   * `beforeContent` enrichment for large git-clean files.
   */
  repos?: SnapshotRepoInfo[];
  /** Git state at the start and end of the prompt attempt, when both captures succeeded. */
  gitOutcome?: {
    repositories: Array<{
      /** Folder-name prefix for multi-root workspaces. */
      prefix?: string;
      headAtStart?: string;
      headAtEnd?: string;
      dirtyAtEnd?: boolean;
    }>;
    /** Present only when every workspace segment had a successful git status capture. */
    dirtyAtEnd?: boolean;
  };
  /**
   * Files changed during this prompt that have NO structured event attribution.
   * May include changes from parallel workflows — shown with a warning in the dialog.
   */
  changedFiles: SnapshotFileChange[];
}
