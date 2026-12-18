import type {
  PromptFile,
  PromptRuntimeMetadata,
  SubWorkflowRuntimeMetadata,
  SubWorkflowStep,
  WorkingFileRuntime,
  WorkflowStep,
  ParsedPromptFile,
  QueueState,
  RunRef,
  WorkingFileWorktreeRuntime,
  WorkflowKey,
  WorkflowRunAddress,
} from "./CtrlYokeTypes";
import { isPromptStep } from "./CtrlYokeTypes";
import type {
  HarnessId,
  PromptTerminalStatus,
  SubWorkflowCancellationSource,
  SubWorkflowWorktreePlacement,
} from "./DashboardConstants";
import { FINAL_STEP_PHASES, isHarnessId } from "./DashboardConstants";

export const SUB_WORKFLOW_SOURCE_KINDS = {
  FILE: "file",
  INLINE: "inline",
} as const;

export type SubWorkflowSourceKind =
  (typeof SUB_WORKFLOW_SOURCE_KINDS)[keyof typeof SUB_WORKFLOW_SOURCE_KINDS];

interface SubWorkflowSourceBase {
  readonly displayName: string;
  readonly referenceBase: InlineParentDefinition;
}

/** A file launch always has a recorded definition; it never loads a file again. */
export interface FileSubWorkflowSource extends SubWorkflowSourceBase {
  readonly kind: typeof SUB_WORKFLOW_SOURCE_KINDS.FILE;
  readonly definitionSeed: ChildDefinitionSeed;
  readonly definition?: never;
}

/** Whether a load source is a file launch rather than a materialized definition. */
export function isFileSubWorkflowSource(
  source: PromptFile | FileSubWorkflowSource
): source is FileSubWorkflowSource {
  return "kind" in source && source.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE;
}

/** Inline launches carry their seed and materialized definition. */
export interface InlineSubWorkflowSource extends SubWorkflowSourceBase {
  readonly kind: typeof SUB_WORKFLOW_SOURCE_KINDS.INLINE;
  readonly definition: PromptFile;
  readonly definitionSeed: ChildDefinitionSeed;
}

/** Host boundary used by the shared workflow executor to launch child runs. */
export interface SubWorkflowHost {
  launch(request: SubWorkflowLaunchRequest): Promise<SubWorkflowHandle>;
  /**
   * The outcome of a child that already COMPLETED, for a parent step that
   * reattaches to it (D6) without launching it again: read from the child's
   * run file exactly as a settlement after a launch is, so it carries the
   * same worktree and ran-with metadata. Never rejects: a run file that
   * cannot be located or read settles with the bare COMPLETED status, as a
   * host without this method does.
   */
  readCompletedChild?(
    request: SubWorkflowCompletedChildRequest
  ): Promise<SubWorkflowResult>;
}

/** The recorded child run a reattaching parent step settles on. */
export interface SubWorkflowCompletedChildRequest {
  stateRoot: string;
  address: RunAddress;
}

/**
 * Where a launched child run is published: under its parent run's directory,
 * at `children/<segment>/<attempt>/` (the attempt is allocated when the child
 * starts executing). The parent is the launching step's own run, a root run
 * or another child.
 */
export interface ChildRunLaunchTarget {
  readonly parent: RunAddress;
  readonly segment: ChildRunSegment;
}

/** Input needed to create or resume a child workflow run. */
export interface SubWorkflowLaunchRequest {
  source: FileSubWorkflowSource | InlineSubWorkflowSource;
  parent: SubWorkflowParentLink;
  /** The parent's tree lock; the child executes under it instead of taking its own. */
  treeLease?: RunnerTreeLease;
  /**
   * What the child run records about how it was launched, computed once at
   * dispatch. Absent when continuing a recorded child (`resumeChildRun`),
   * whose own manifest value stays untouched.
   */
  launchContext?: ChildRunLaunchContext;
  parentExecution: {
    /** Where a child with no `worktree` key runs (D4a). */
    executionRoot: string;
    /**
     * The parent's checkout. An inheriting child runs in it (D4a); a child
     * with its own worktree uses it as its source checkout (D4b): it branches
     * from its `HEAD`, targets its branch and `merge: true` lands in it.
     */
    executionCheckoutRoot: string;
    prepareWorktreeChild?: () => Promise<void>;
  };
  delegationChain: readonly string[];
  /** Continue this exact child run (attempt) instead of launching a new attempt. */
  resumeChildRun?: RunAddress;
  stateRoot: string;
  /**
   * The workflow files already active above the child, root first (D10), in
   * the frame of the child's own source checkout. The child refuses to run a
   * file that is already one of its ancestors.
   */
  ancestorPaths?: readonly string[];
  /**
   * True for a member of a parallel group that runs beside its siblings. The
   * CLI factory then builds a headless-only child, so concurrent children
   * never compete for the one TTY (R5).
   */
  concurrent: boolean;
}

/** How a sub-workflow child uses checkouts, from its own `worktree` key. */
export interface SubWorkflowWorktreePlan {
  readonly placement: SubWorkflowWorktreePlacement;
  /** A managed worktree with `merge: true`: it merges into the parent's checkout (D4b). */
  readonly mergesIntoParent: boolean;
  /**
   * A named worktree's branch, normalized as `WorktreeManager` resolves it
   * (`WORKTREE_COLLISION`). Absent for every other placement, and for a
   * branch still holding a `{{var}}` placeholder: the child substitutes it at
   * run start, so the authored text is not the branch it will use.
   */
  readonly namedBranch?: string;
}

/**
 * A sub-workflow step's child, resolved (and, for a file, parsed) before it
 * launches. Parallel-group preflight builds one per member and the launch
 * reuses it; a failure settles the member FAILED under its `onFail`.
 */
export type PreparedSubWorkflowLaunch =
  | {
      readonly ok: true;
      readonly source: SubWorkflowLaunchRequest["source"];
      /** The child file's absolute path; absent for an inline child. */
      readonly resolvedPath?: string;
      /**
       * How the child uses checkouts, from its definition's `worktree` key.
       * Absent only for a prepared launch that carries no definition yet.
       */
      readonly worktreePlan?: SubWorkflowWorktreePlan;
      /**
       * The group already ran the D4c parent-checkout check for this member
       * before fan-out, so its launch must not run it again.
       */
      readonly parentCheckoutPrepared?: boolean;
    }
  | { readonly ok: false; readonly failureMessage: string };

/**
 * The parent definition an inline child was authored in. The child has no
 * file of its own, so it resolves definition-relative references and
 * workflow-scoped trust approvals against the parent's file, mapped from the
 * same source checkout the parent maps it from.
 */
export interface InlineParentDefinition {
  /** The parent's authored definition path, before any worktree mapping. */
  sourceDefinitionPath?: string;
  /** The checkout that path lives in (the parent's source checkout). */
  sourceCheckoutRoot?: string;
  /** Trust identity used by the parent when it has no authored source file. */
  trustIdentityPath?: string;
}

/**
 * What the parent's launching step could see at dispatch (I9). The child's
 * `$parent:` reads resolve against exactly this, never against the parent's
 * current file or timeline, so a continuation after the parent was rewound or
 * extended sees what the original launch saw.
 */
export interface ParentLaunchScope {
  /**
   * Parent queue steps visible to the launcher (0-based count, so steps
   * `[0, queueBoundary)`): the launching step's index for a sequential queue
   * step, the group's start boundary for a parallel member (same admission
   * boundary the runtime uses, ad-hoc promotion included), and the whole
   * queue for a final-step child.
   */
  readonly queueBoundary: number;
  /**
   * Parent final-step passes completed before the launch: a final-step
   * child sees only passes before its own (`loopIndex`), a queue child the
   * passes the run had already completed.
   */
  readonly finalStepPassesVisible: number;
  /**
   * The parent timeline's last sequence number at launch. Output recorded
   * after it (follow-ups to earlier steps, later passes) is never visible.
   */
  readonly timelineCutoff: number;
  /** The parent run's `definitionRevision` at launch. */
  readonly definitionRevision: number;
}

/**
 * The parent's half of a joined child's launch record. The child's load
 * completes it into {@link ChildDefinitionInputs} once it knows the host
 * variables and the settings defaults it applied.
 */
export interface ChildDefinitionSeed {
  /** The wrapper step, its body carrying stable ids at every depth. */
  readonly wrapper: SubWorkflowStep;
  /** Absent on existing inline launch seeds. */
  readonly source?: SubWorkflowSourceKind;
  /**
   * Inline only: the launching queue's root (`inheritedParentRootOf`). The
   * launch inherits from the parent as the root run file resolves it; this
   * copy stands in only where that cannot be read (a host without run files).
   */
  readonly inherited?: PromptFile;
  /** The dispatch-substituted display name. */
  readonly displayName: string;
}

/** Inputs captured when a joined child definition is built. */
export interface ChildDefinitionInputs {
  readonly version: 1;
  readonly builderVersion: number;
  /** Absent for inline records written by phase 4. */
  readonly source?: typeof SUB_WORKFLOW_SOURCE_KINDS.FILE;
  readonly snapshot?: {
    readonly sourcePath: string;
    readonly sourceHash: string;
  };
  readonly inherited?: PromptFile;
  readonly hostVars: Readonly<Record<string, string>>;
  readonly settingsDefaults: Readonly<Record<string, unknown>>;
  readonly displayName: string;
  readonly wrapperBodyHash: string;
  readonly builtDefinitionHash: string;
}

/** Execution state for a joined inline child. */
export interface ChildRunState {
  schemaVersion: number;
  startedAt: number;
  runtime: Omit<
    WorkingFileRuntime,
    | "schemaVersion"
    | "settingsDefaultedKeys"
    | "settingsSnapshot"
    | "cliVarNames"
  >;
  stepRuntime: Record<
    string,
    PromptRuntimeMetadata | SubWorkflowRuntimeMetadata
  >;
  finalStepRuntime?: PromptRuntimeMetadata | SubWorkflowRuntimeMetadata;
  /**
   * The content of each step that froze from a step preset reference when its
   * first attempt started, by step id (step preset references, decision 8).
   * A joined child's definition is rebuilt from its wrapper on every read, and
   * that still holds the reference, so without this a started step would show
   * the preset's current text. Absent when nothing froze (additive).
   */
  frozenSteps?: Record<string, WorkflowStep>;
  timelineRevision: number;
  definitionHash: string;
}

/**
 * Per-run launch context, recorded on the child's manifest in its first
 * manifest write. Optional everywhere (no schema bump): a run
 * seeded re-run can retain the source and trust paths without a parent, and an
 * older manifest without it still reads.
 * Replay, reattach and direct continue read the run's own value, never the
 * lineage's latest source.
 */
export interface ChildRunLaunchContext {
  readonly definitionInputs?: ChildDefinitionInputs;
  /** Base for `./`/`../` references in the child's definition (not Save's destination). */
  readonly sourceDefinitionPath?: string;
  /** Path workflow-scoped trust approvals are keyed by. */
  readonly trustIdentityPath?: string;
  /** Checkout the child's definition lives in, and a worktree child branches from (D4b). */
  readonly sourceCheckoutRoot?: string;
  /** The parent's execution root a child without its own worktree inherits (D4a). */
  readonly executionRoot?: string;
  /**
   * The Git toplevel of the parent's execution checkout, which an inheriting
   * child shares (D4a). Absent on runs recorded before it existed; a direct
   * continue then takes `executionRoot`.
   */
  readonly executionCheckoutRoot?: string;
  /** Workflow files active above the child, root first (D10). */
  readonly ancestorPaths?: readonly string[];
  /** What the launching step could see (I9); absent when it could not be established. */
  readonly parentScope?: ParentLaunchScope;
  /**
   * Set on a Test run (I11) and inherited by every descendant launch: no
   * launch in the tree may switch to the workspace checkout, reuse a named
   * worktree or merge outside the tree (`src/utils/TestRunPlacement.ts`).
   */
  readonly testIsolation?: true;
  /**
   * Only on a Test run of a level-1 inline workflow opened from a run (I9 on
   * I4): the parent run its `$parent:` reads are served from, and what the
   * wrapper's step could see of it at test launch. It is **not** a parent link:
   * the test is nobody's child, so nothing links the parent run to it.
   */
  readonly referenceParent?: {
    readonly workflowKey: WorkflowKey;
    readonly runRef: RunRef;
    readonly scope: ParentLaunchScope;
  };
}

/** The runner lock a tree of runs executes under, shared with in-process children. */
export interface RunnerTreeLease {
  readonly workspaceRoot: string;
  readonly workflowKey: WorkflowKey;
  readonly runRef: RunRef;
  readonly ownerToken: string;
}

/** Load-time inputs a parent hands to the child instance it launches. */
export interface SubWorkflowLoadOptions {
  parentRun?: SubWorkflowParentLink;
  /** The root run's runner lock, which this child registers on (member mode). */
  treeLease?: RunnerTreeLease;
  /** Recorded on the child's first manifest write. */
  launchContext?: ChildRunLaunchContext;
  parentExecution?: SubWorkflowLaunchRequest["parentExecution"];
  delegationChain?: readonly string[];
  /** Only for an inline child; see {@link InlineParentDefinition}. */
  parentDefinition?: InlineParentDefinition;
  /** Only for a joined inline child; see {@link ChildDefinitionSeed}. */
  definitionSeed?: ChildDefinitionSeed;
  /**
   * Load as a Test run (I4) into the test lineage of `rootWorkflowKey` at
   * `inlinePathKey`. A test run is nobody's child; this is its only link.
   */
  testRun?: {
    rootWorkflowKey: WorkflowKey;
    inlinePathKey: string;
    /** See `TestLineageLaunch.seedsCatalogs`. */
    seedsCatalogs?: boolean;
  };
}

/** Durable identity of the parent step requesting the child run. */
export type SubWorkflowParentLink = {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** In-memory address of a nested parent. */
  child?: ChildRunPath;
} & (
  | { phase: typeof FINAL_STEP_PHASES.QUEUE; stepId: string }
  | { phase: typeof FINAL_STEP_PHASES.FINAL_STEP; loopIndex: number }
);

/** The stop/pause controls a parent forwards to the child its step runs. */
export interface SubWorkflowControl {
  /** The child run this control reaches, once it exists. */
  readonly address?: RunAddress;
  /**
   * Stop one descendant of this child, named by its path relative to the
   * child's own run. Absent on a control that cannot reach below the child.
   */
  stopChild?(path: ChildRunPath): Promise<boolean>;
  pause(): Promise<void>;
  /** Resume a pausing or paused child; never awaits the child's remaining run. */
  cancelPause(): Promise<void>;
  stop(): Promise<void>;
}

/** Control surface and run identity for a launched child. */
export interface SubWorkflowHandle extends SubWorkflowControl {
  /** The child run: under its parent run's directory once relocated. */
  readonly address: RunAddress;
  readonly done: Promise<SubWorkflowResult>;
}

/** Terminal outcome of the child run. */
export interface SubWorkflowResult {
  status: Extract<PromptTerminalStatus, "completed" | "failed" | "cancelled">;
  cancelledBy?: SubWorkflowCancellationSource;
  failedToStart?: boolean;
  failureMessage?: string;
  worktree?: Pick<
    WorkingFileWorktreeRuntime,
    | "mode"
    | "branchName"
    | "baseCommit"
    | "finalBranchTip"
    | "changedFileCount"
    | "landingOutcome"
    | "mergeOutcome"
    | "conflictFiles"
  >;
  /**
   * What the child actually ran with, read from its run file when it settles.
   * Optional in the persisted `subWorkflowSettled` payload: absent on events
   * written before it existed, and for a child with no prompt step that ran.
   */
  ranWith?: SubWorkflowRanWith;
}

/**
 * The harness and model of the child's last queue prompt step that started:
 * an inline lane's one step, or a file child's latest prompt step. A child
 * that switches harness between steps reports only the last one.
 */
export interface SubWorkflowRanWith {
  harness?: HarnessId;
  model?: string;
}

/**
 * A ran-with value read from disk (a child's run file, or a persisted
 * `subWorkflowSettled` payload), which is untrusted: an unknown harness id
 * and a non-string model are dropped, and nothing left is undefined.
 */
export function readSubWorkflowRanWith(
  value: unknown
): SubWorkflowRanWith | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { harness, model } = value as Record<string, unknown>;
  const ranWith: SubWorkflowRanWith = {
    ...(isHarnessId(harness) ? { harness } : {}),
    ...(typeof model === "string" && model ? { model } : {}),
  };
  return ranWith.harness !== undefined || ranWith.model !== undefined
    ? ranWith
    : undefined;
}

/**
 * The harness and model of the last queue prompt step that started (its
 * `_runtime` records a start time or a harness): an inline lane's one step,
 * or a file child's latest. A final step is not consulted. The steps may come
 * from disk, so the pair goes through `readSubWorkflowRanWith`. That latest
 * step alone answers: when its harness is unknown (unrecorded, or not a
 * harness id) only its model is reported, never an earlier step's harness,
 * which the child did not end on. Read both at settlement and from a running
 * child's run file (its dashboard row).
 */
export function recordedRanWith(
  steps: readonly WorkflowStep[] | undefined
): SubWorkflowRanWith | undefined {
  for (let i = (steps?.length ?? 0) - 1; i >= 0; i--) {
    const step = steps![i];
    if (!isPromptStep(step)) continue;
    const runtime = step._runtime;
    if (runtime?.startedAt === undefined && !runtime?.harness) continue;
    return readSubWorkflowRanWith({
      harness: runtime.harness,
      model: runtime.model,
    });
  }
  return undefined;
}

/** Narrow instance surface needed by SubWorkflowLauncher. */
export interface SubWorkflowInstance {
  /** Identifies the instance to the host that created it. */
  readonly id: string;
  readonly promptQueue: {
    getState(): QueueState;
    onDidChangeState(listener: (state: QueueState) => void): {
      dispose(): void;
    };
    getWorkflowFile(): PromptFile & {
      _runtime?: { worktree?: WorkingFileWorktreeRuntime };
    };
  };
  loadPromptFile(
    filePath: string,
    parsedPromptFile?: ParsedPromptFile | null,
    options?: SubWorkflowLoadOptions
  ): Promise<boolean>;
  loadFromMemoryOrThrow(
    promptFile: PromptFile | FileSubWorkflowSource,
    displayName: string,
    options?: SubWorkflowLoadOptions
  ): Promise<string | undefined>;
  executeLoadedPromptFile(): Promise<void>;
  /** Stop one live descendant, named relative to this instance's run. */
  stopChild?(path: ChildRunPath): Promise<boolean>;
  /**
   * Give back the child lineage reservation a load took (I5) when the launch
   * fails before a run consumes it. A no-op once a run was promoted.
   */
  releaseLaunchReservation?(): Promise<void>;
  executeContinuationAtAddress(
    address: RunAddress,
    expectedDefinitionRevision: number,
    onPrepared?: () => Promise<void>,
    options?: {
      parentRun: SubWorkflowParentLink;
      treeLease?: RunnerTreeLease;
      parentExecution: SubWorkflowLaunchRequest["parentExecution"];
      delegationChain: readonly string[];
      parentDefinition?: InlineParentDefinition;
    }
  ): Promise<void>;
  pause(): Promise<void>;
  cancelPause(): Promise<void>;
  /** Resume a PAUSED run; starts a new execution cycle on the same run. */
  resume(): Promise<void>;
  stop(): Promise<void>;
  /**
   * Settles when the current execution cycle ends. A run that pauses at a
   * step boundary ends its cycle, and `resume()` starts the next one.
   */
  whenExecutionSettled(): Promise<void>;
  /** Fires once when the instance is disposed (host shutdown). */
  onDidDispose(listener: () => void): { dispose(): void };
  /**
   * Fires when an execution cycle (a start, a continuation or a resume) is
   * RUNNING inside its startup guard: the first point at which `stop()` and
   * `pause()` act on that cycle. Before it, a child being loaded, rewound or
   * reopened is IDLE, STOPPED or PAUSED, where a stop falls back to the
   * detector and a pause is rejected.
   */
  onDidStartExecutionCycle(listener: () => void): { dispose(): void };
}

export interface SubWorkflowInstanceOptions {
  concurrent: boolean;
  ancestorPaths: readonly string[];
}

export type SubWorkflowInstanceFactory = (
  options: SubWorkflowInstanceOptions
) => SubWorkflowInstance;

/** Directory identity of a launching step or a final-step pass. */
export type ChildRunSegment = string;

export interface ChildRunPathEntry {
  readonly segment: ChildRunSegment;
  readonly attempt: number;
}

export type ChildRunPath = readonly ChildRunPathEntry[];

export interface ChildRunAddress {
  readonly workflowKey: WorkflowKey;
  readonly runRef: RunRef;
  readonly child: readonly [ChildRunPathEntry, ...ChildRunPathEntry[]];
}

export type RunAddress = WorkflowRunAddress | ChildRunAddress;

export function isChildRunAddress(
  address: RunAddress
): address is ChildRunAddress {
  return address.child !== undefined;
}

export interface ChildRunSelectorEntry {
  readonly segment: ChildRunSegment;
  readonly attempt?: number;
}

export type ChildRunSelector = readonly ChildRunSelectorEntry[];
