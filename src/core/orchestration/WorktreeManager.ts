import * as path from "path";
import { resolvedPathKey } from "../../utils/PathCasing";
import * as crypto from "crypto";
import * as fs from "fs/promises";
import { Log } from "../../utils/Log";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import {
  addWorktree,
  abortMerge,
  commitAll,
  currentBranch,
  getDiffFilesBetweenRefs,
  getAheadBehind,
  getBranchUpstream,
  getBranchUpstreamStatus,
  getUnmergedPaths,
  getWorkingTreeCounts,
  getWorkingTreeFileCount,
  deleteLocalBranch,
  deleteLocalBranchIfTipMatches,
  GitLocationMemo,
  getGitTrackedAndUntrackedFiles,
  getGitUntrackedFiles,
  hasGitOperationInProgress,
  hasUncommittedChanges,
  hasUncommittedChangesReadOnly,
  listWorktrees as listGitWorktrees,
  mergeFastForward,
  mergeNoFastForward,
  removeWorktree,
  pruneWorktrees,
  repairWorktree,
  resolveCommit,
  isCommitAncestor,
  localBranchExists,
  switchBranch,
  validateBranchName,
  normalizeBranchName,
  type GitLocationLookup,
  type GitWorkingTreeCounts,
  type GitWorktreeEntry,
} from "../../utils/GitUtils";
import { normalizeNamedWorktreeBranch } from "../../utils/BranchName";
import {
  createManagedBranchName,
  createWorktreeDirectoryName,
  worktreeDirectoryBlockers,
  resolveThroughNearestExistingAncestor,
  resolveWorktreeRoot as resolveConfiguredRoot,
  withWorktreeMutationLock,
  resolveWorktreeDirectory,
  isMainWorktree,
  worktreePlacementCheckout,
  type WorktreeRootResolution,
} from "../../utils/WorktreeUtils";
import { writeFileAtomic } from "../../utils/AtomicFileUtils";
import { childPathKey, safeChildPathKey } from "../../utils/ChildRunSelector";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import {
  FileLockAbortedError,
  FileLockTimeoutError,
  FileLockUnavailableError,
  type FileLockOptions,
} from "../../utils/FileLockUtils";
import { retryOnError, waitForRetryDelay } from "../../utils/RetryUtils";
import { readWorkflowLockInspection } from "../../utils/WorkflowLockInspector";
import {
  WORKTREE_MANAGEMENT_ACTIONS,
  WORKTREE_BRANCH_STATES,
  WORKTREE_DIRECTORY_OUTCOMES,
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_LANDING_OUTCOMES,
  WORKTREE_LIFECYCLE_OWNERS,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
  WORKTREE_DIRECTORY_KINDS,
  WORKTREE_COMPARISON_KINDS,
  WORKTREE_IDENTITY_KINDS,
  WORKTREE_RECOVERY_OUTCOMES,
  WORKTREE_SETUP_OUTCOMES,
  WORKFLOW_LOCK_LIVENESS,
  type WorktreeManagementAction,
  NODE_ERROR_CODES,
  WORKTREE_MERGE_OUTCOMES,
  WORKTREE_MERGE_LEASE_WAIT_MS,
  EXECUTION_LEASE_PURPOSES,
  WORKTREE_FAILURE_TEXT,
} from "../../types/DashboardConstants";
import { isPathWithinDirectory } from "../../utils/PathSecurity";
import { pathsEqual } from "../../utils/PathCasing";
import { classifyWorktreeComparison } from "../../utils/WorktreeComparison";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import {
  WorkspaceInitializer,
  isWorkspaceInitializerRuntimePath,
  isWorkspaceInitializerUnsafePath,
} from "./WorkspaceInitializer";
import {
  ScriptProcessRunner,
  resolveScriptInvocation,
  type ScriptProcessResult,
} from "./ScriptProcessRunner";
import {
  ExecutionLeaseConflictError,
  ExecutionRootLeaseManager,
  isSiblingMergeLeaseConflict,
  type ExecutionLeaseHandle,
  type ExecutionLeaseConflict,
  type ExecutionLeaseRequest,
} from "./ExecutionRootLeaseManager";
import { sweepOrphanedScopeStorage } from "./ExecutionRootScope";
import { summarizeStatusError } from "./ScriptExecutionReporter";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import type { ExecutionWorkspace } from "../../types/WorkflowContextTypes";
import type {
  RunRef,
  WorktreeCompletionResult,
  WorkflowKey,
  WorktreeResolution,
  WorkingFileWorktreeRuntimePatch,
  WorkspaceWorktreeOwnership,
} from "../../types/CtrlYokeTypes";
import { VarSubstitutor } from "../../utils/VarSubstitutor";
import {
  runtimeTrustedRootRegistry,
  type RuntimeTrustedRootHandle,
} from "../../utils/RuntimeTrustedRootRegistry";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
  assertWritableSchema,
  isNewerSchemaVersion,
  readSchemaVersion,
} from "../../utils/PersistedSchemaGuard";
import { migrateToCurrent } from "../../utils/FormatMigrations";

export type WorktreeMode =
  typeof WORKTREE_MODES.MANAGED | typeof WORKTREE_MODES.NAMED;
export const MANAGED_WORKTREE_DIRECTORY_MISSING_MESSAGE =
  "Managed worktree directory is missing.";

/** `classifyManagedPath` outcomes. */
export const MANAGED_PATH_VERDICTS = {
  /** Nothing exists there. */
  FREE: "free",
  /** A directory holding only runtime leftovers that creation clears. */
  RUNTIME_LEFTOVERS: "runtime-leftovers",
  /** Git already registers a worktree there. */
  REGISTERED: "registered",
  /** A directory with other contents. */
  OCCUPIED: "occupied",
  /** A file or symlink. */
  NOT_A_DIRECTORY: "not-a-directory",
} as const;
export interface ManagedPathVerdict {
  kind: (typeof MANAGED_PATH_VERDICTS)[keyof typeof MANAGED_PATH_VERDICTS];
  /** The refusal text, for every verdict that refuses. */
  message?: string;
}

/** What continuing does with a run's managed worktree. */
export const MANAGED_WORKTREE_DISPOSITIONS = {
  REUSED: "reused",
  RECREATED: "recreated",
  CREATED: "created",
} as const;
export type ManagedWorktreeDisposition =
  (typeof MANAGED_WORKTREE_DISPOSITIONS)[keyof typeof MANAGED_WORKTREE_DISPOSITIONS];

export interface ManagedWorktreePreview {
  disposition: ManagedWorktreeDisposition;
  worktreePath?: string;
  branchName?: string;
  /** Reused only: whether the checkout has uncommitted changes. */
  hasUncommittedChanges?: boolean;
  /** Recreated only: whether the branch still exists (otherwise it is cut from the recorded base). */
  branchPresent?: boolean;
  /** Why recreating the checkout would fail at once. */
  problem?: string;
}

export const WORKTREE_ORIGINS = {
  CREATED: "created",
  DISCOVERED: "discovered",
  RECOVERED: "recovered",
} as const;
export type WorktreeOrigin =
  (typeof WORKTREE_ORIGINS)[keyof typeof WORKTREE_ORIGINS];
export type WorktreeLifecycleOwner =
  (typeof WORKTREE_LIFECYCLE_OWNERS)[keyof typeof WORKTREE_LIFECYCLE_OWNERS];
export type ManagedWorktreeRecoveryOutcome =
  (typeof WORKTREE_RECOVERY_OUTCOMES)[keyof typeof WORKTREE_RECOVERY_OUTCOMES];

export const MANAGED_WORKTREE_RECORD_SCHEMA_VERSION =
  CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.MANAGED_WORKTREE_RECORD];
export const NAMED_WORKTREE_SETUP_RECORD_SCHEMA_VERSION =
  CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.NAMED_WORKTREE_SETUP];

export type NamedWorktreeSetupOutcome =
  | typeof WORKTREE_SETUP_OUTCOMES.PENDING
  | typeof WORKTREE_SETUP_OUTCOMES.RUNNING
  | typeof WORKTREE_SETUP_OUTCOMES.SUCCEEDED
  | typeof WORKTREE_SETUP_OUTCOMES.FAILED;

export interface ManagedWorktreeOwnershipRecord {
  schemaVersion: typeof MANAGED_WORKTREE_RECORD_SCHEMA_VERSION;
  branchName: string;
  worktreePath: string;
  sourceCheckoutRoot: string;
  baseCommit: string;
  targetBranch?: string;
  lastVerifiedBranchTip: string;
  stateRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /**
   * A sub-workflow child's path under its root run. `workflowKey`/`runRef`
   * then hold its execution identity (root key, derived ref), and lookups
   * match this path exactly. Absent on a top-level run's record.
   */
  childPath?: ChildRunPath;
  createdAt: number;
  lifecycleState: (typeof WORKTREE_LIFECYCLE_STATES)[keyof typeof WORKTREE_LIFECYCLE_STATES];
  directoryState: (typeof WORKTREE_DIRECTORY_STATES)[keyof typeof WORKTREE_DIRECTORY_STATES];
  branchState: (typeof WORKTREE_BRANCH_STATES)[keyof typeof WORKTREE_BRANCH_STATES];
  recoveryOutcome?: ManagedWorktreeRecoveryOutcome;
  finalBranchTip?: string;
  /** A failed managed setup is eligible for deferred cleanup on re-run. */
  setupOutcome?:
    | typeof WORKTREE_SETUP_OUTCOMES.SUCCEEDED
    | typeof WORKTREE_SETUP_OUTCOMES.FAILED;
}

const MANAGED_CHECKOUT_IDENTITY_MODES = {
  STRICT: "strict",
  FORWARD_PROGRESS: "forward-progress",
} as const;
type ManagedCheckoutIdentityMode =
  (typeof MANAGED_CHECKOUT_IDENTITY_MODES)[keyof typeof MANAGED_CHECKOUT_IDENTITY_MODES];

/**
 * Whether a `git worktree list` entry is the checkout a managed ownership
 * record describes: same branch, same path, and not prunable. Git reports
 * canonical (realpath) worktree paths and records are written from Git's own
 * repository root, so both sides compare canonically; a caller holding a
 * user-supplied path must canonicalize it before comparing it to either.
 * Path equality alone is not ownership: a stale record's path can later hold
 * a user's worktree on another branch.
 */
function gitWorktreeEntryMatchesManagedRecord(
  entry: GitWorktreeEntry,
  record: Pick<ManagedWorktreeOwnershipRecord, "branchName" | "worktreePath">
): boolean {
  return !entry.prunable && gitWorktreeEntryIsRecordCheckout(entry, record);
}

/**
 * Whether a `git worktree list` entry is at a managed record's path on its
 * branch, prunable or not. For callers that report or repair a managed
 * checkout whatever state Git lists it in; ownership decisions use
 * `gitWorktreeEntryMatchesManagedRecord`.
 */
function gitWorktreeEntryIsRecordCheckout(
  entry: GitWorktreeEntry,
  record: Pick<ManagedWorktreeOwnershipRecord, "branchName" | "worktreePath">
): boolean {
  return (
    entry.branchName === record.branchName &&
    pathsEqual(entry.worktreePath, record.worktreePath)
  );
}

function findGitWorktreeEntryForRecord(
  entries: readonly GitWorktreeEntry[],
  record: Pick<ManagedWorktreeOwnershipRecord, "worktreePath">
): GitWorktreeEntry | undefined {
  return entries.find((entry) =>
    pathsEqual(entry.worktreePath, record.worktreePath)
  );
}

/** Whether a record's child path is exactly the requested one (both absent included). */
function sameManagedChildPath(
  recorded: ChildRunPath | undefined,
  requested: ChildRunPath | undefined
): boolean {
  const recordedKey = safeChildPathKey(recorded ?? []);
  return recordedKey !== undefined && recordedKey === childPathKey(requested);
}

/**
 * Whether a managed run belongs to the runs started from `checkoutRoot`, so
 * that checkout may recover or reclaim it. A record names the checkout it
 * branched from; a sub-workflow child's is its parent's managed worktree
 * (D4b), so the chain is followed up to the checkout the root run started
 * in. A chain that reaches a source checkout Git no longer lists (a removed
 * parent worktree) has no other owner left: it belongs here when
 * `includeOrphaned` is set (reclaiming a failed setup), and not otherwise,
 * since such a run can no longer be resumed. A chain that reaches a user's
 * own linked checkout belongs to that checkout.
 */
function managedRecordDescendsFromCheckout(
  record: ManagedWorktreeOwnershipRecord,
  checkoutRoot: string,
  entries: readonly GitWorktreeEntry[],
  records: readonly ManagedWorktreeOwnershipRecord[],
  includeOrphaned: boolean
): boolean {
  const visited = new Set<ManagedWorktreeOwnershipRecord>();
  let current = record;
  while (!visited.has(current)) {
    visited.add(current);
    const source = current.sourceCheckoutRoot;
    if (pathsEqual(source, checkoutRoot)) return true;
    const sourceEntry = findLiveSourceCheckoutEntry(entries, source);
    if (!sourceEntry) return includeOrphaned;
    const owner = records.find((candidate) =>
      gitWorktreeEntryMatchesManagedRecord(sourceEntry, candidate)
    );
    if (!owner) return false;
    current = owner;
  }
  return false;
}

/** The listed, non-prunable checkout at a record's source checkout path. */
function findLiveSourceCheckoutEntry(
  entries: readonly GitWorktreeEntry[],
  sourceCheckoutRoot: string
): GitWorktreeEntry | undefined {
  return entries.find(
    (entry) =>
      !entry.prunable &&
      entry.prunableReason === undefined &&
      pathsEqual(entry.worktreePath, sourceCheckoutRoot)
  );
}

/**
 * A resumed managed run branches from and merges into the checkout its
 * record names. When that checkout is gone (a sub-workflow parent's worktree
 * was removed), retargeting it at the caller's checkout would merge into the
 * wrong branch, so the start fails instead.
 */
function assertRecordedSourceCheckoutExists(
  record: ManagedWorktreeOwnershipRecord,
  entries: readonly GitWorktreeEntry[]
): void {
  if (findLiveSourceCheckoutEntry(entries, record.sourceCheckoutRoot)) return;
  throw new Error(
    `Managed worktree "${record.branchName}" was branched from "${record.sourceCheckoutRoot}", which is no longer a checkout of this repository. Start a new run, or remove the worktree in Settings → Worktrees.`
  );
}

export interface NamedWorktreeSetupRecord {
  schemaVersion: typeof NAMED_WORKTREE_SETUP_RECORD_SCHEMA_VERSION;
  worktreePath: string;
  setupOutcome: NamedWorktreeSetupOutcome;
  /**
   * The run this outcome belongs to. Setup runs again for any other run, so
   * only a resume or continuation of the same run skips a succeeded setup.
   * Absent in records written before setup ran per run.
   */
  workflowKey?: WorkflowKey;
  runRef?: RunRef;
  updatedAt: number;
}

interface ManagedInfoAcquisitionArgs {
  record: ManagedWorktreeOwnershipRecord;
  recordPath: string;
  commonDirectory: string;
  repositoryInputs: ResolvedRepositoryInputs;
  origin: WorktreeOrigin;
  directoryRecreated: boolean;
  options: EnsureManagedWorktreeOptions;
  sourceCheckoutDirty?: boolean;
  git: GitLocationLookup;
}

/** Lease and trust taken under the mutation lock; setup runs after it is released. */
interface AcquiredManagedInfo {
  args: ManagedInfoAcquisitionArgs;
  executionWorkspace: ExecutionWorkspace;
  lease: ExecutionLeaseHandle;
  runtimeTrust: RuntimeTrustedRootHandle;
  shouldRunSetup: boolean;
}

const POST_SETUP_RECORD_LOCK_TIMEOUT_MS = 60_000;

function getManagedWorktreeWatermark(
  record: ManagedWorktreeOwnershipRecord
): string {
  return record.finalBranchTip ?? record.baseCommit;
}

/** The durable and in-memory identity of a resolved worktree run. */
export interface WorktreeInfo {
  mode: WorktreeMode;
  origin: WorktreeOrigin;
  lifecycleOwner: WorktreeLifecycleOwner;
  branchName: string;
  worktreePath: string;
  sourceCheckoutRoot: string;
  baseCommit: string;
  targetBranch?: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /**
   * Display name captured at creation time, in-memory only (never persisted
   * to the ownership record). Used to label the managed auto-commit message;
   * falls back to `branchName` when unavailable (e.g. after crash recovery,
   * when the caller did not resupply it).
   */
  workflowName?: string;
  createdAt: number;
  executionWorkspace: ExecutionWorkspace;
  /** Existing named worktrees are allowed to be dirty; this is informational. */
  dirty: boolean;
  /** Captured at managed-worktree creation; source changes are not copied. */
  sourceCheckoutDirty?: boolean;
  /** The exclusive lease held for the lifetime of this resolved run. */
  lease?: ExecutionLeaseHandle;
  /**
   * In-memory only: the owner tokens of every blocked ancestor of a
   * sub-workflow child, root first (D4d). Its merge lease carries them, so a
   * `merge: true` into the checkout its blocked parent holds is not refused.
   */
  delegationChain?: readonly string[];
  /** Process-session trust held while this worktree remains discoverable. */
  runtimeTrust?: RuntimeTrustedRootHandle;
  setupOutcome?: "pending" | "running" | "succeeded" | "failed";
  recoveryOutcome?: ManagedWorktreeRecoveryOutcome;
}

/** A resolved worktree that owns the process-local lease and trust handles. */
export interface ActiveWorktreeInfo extends WorktreeInfo {
  lease: ExecutionLeaseHandle;
  runtimeTrust: RuntimeTrustedRootHandle;
}

/** Where one operation's repository lives; see `resolveRepositoryContext`. */
interface RepositoryContext {
  repositoryRoot: string;
  commonDirectory: string;
  git: GitLocationMemo;
}

export interface WorktreeManagerOptions {
  /** User-scope placement override. Falls back to the configured setting. */
  worktreeRoot?: string;
  homeDirectory?: string;
  leaseManager?: ExecutionRootLeaseManager;
  now?: () => number;
  /** Disk-authoritative runtime patch, normally PromptQueue.updateWorktreeRuntime. */
  updateWorktreeRuntime?: (
    patch: WorkingFileWorktreeRuntimePatch
  ) => Promise<void>;
  /** Injectable Git seam for merge recovery tests and future adapters. */
  mergeOperations?: Partial<WorktreeMergeOperations>;
  /** Process-level seam for setup; reporters are supplied by workflow owners. */
  worktreeSetupRunner?: WorktreeSetupRunner;
  /**
   * Sibling merge wait budget (D4d): the merge-lease backoff and a chained
   * `merge: true` settlement's mutation-lock wait. Tests shrink it.
   */
  mergeLeaseWaitMs?: number;
  /**
   * Mutation-lock wait for every other settlement; `undefined` keeps the
   * `withFileLock` default (5 s). Tests shrink it.
   */
  mutationLockTimeoutMs?: number;
  /**
   * Backoff sleep for the sibling merge-lease wait; tests may fake it. It
   * should wake early when `signal` aborts; the loop rechecks it after.
   */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * Lock-file open for a settlement's mutation-lock wait; tests observe when
   * it first meets a held lock, or make it fail. Production uses `fs.open`.
   */
  mutationLockOpen?: FileLockOptions["open"];
}

/**
 * A stop ended a settlement's wait for the mutation lock: nothing landed or
 * merged, and the worktree still holds the lane's work.
 */
export const STOPPED_WAITING_FOR_SETTLEMENT_MESSAGE =
  "Stopped while waiting for another lane's settlement or merge into the same checkout; nothing was landed or merged, and this lane's branch and worktree are kept.";

/**
 * A stop ended the merge-lease wait after landing: the lane's work is
 * committed on its branch, and settlement then removes the worktree as for
 * any blocked merge unless `keep` is set.
 */
export const STOPPED_WAITING_FOR_MERGE_MESSAGE =
  "Stopped while waiting for another lane's merge into the same checkout; this lane's work is committed on its branch, which is kept.";

/** A stop ended the D4d sibling merge-lease wait before the lease was free. */
class MergeLeaseWaitStoppedError extends Error {
  constructor() {
    super(STOPPED_WAITING_FOR_MERGE_MESSAGE);
    this.name = "MergeLeaseWaitStoppedError";
  }
}

/** First backoff delay of the D4d sibling merge-lease wait; it doubles. */
const MERGE_LEASE_WAIT_INITIAL_DELAY_MS = 250;
/** Largest backoff delay of the D4d sibling merge-lease wait. */
const MERGE_LEASE_WAIT_MAX_DELAY_MS = 2_000;

/** Runtime-only directories a cancelled managed checkout can recreate. */
const MANAGED_WORKTREE_RUNTIME_LEFTOVER_PATHS = [
  ".ctrlyoke/temp",
  ".ctrlyoke/dev",
  ".ctrlyoke/logs",
  ".vscode-test",
] as const;

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  await waitForRetryDelay(ms, signal);
}

export interface WorktreeMergeOperations {
  fastForward: (dir: string, ref: string) => Promise<void>;
  noFastForward: (dir: string, ref: string) => Promise<void>;
  getUnmergedPaths: (dir: string) => Promise<string[]>;
  abort: (dir: string) => Promise<void>;
}

export interface WorktreeSetupRunner {
  run(args: {
    executionRoot: string;
    command: string;
    vars?: Record<string, string>;
    timeoutMs: number;
    attemptIndex: number;
  }): Promise<ScriptProcessResult>;
}

type WorktreeSetupRunnerArgs = Parameters<WorktreeSetupRunner["run"]>[0];

/** Headless setup transport used when no live reporter is available. */
class DefaultWorktreeSetupRunner implements WorktreeSetupRunner {
  async run({
    executionRoot,
    command,
    vars,
    timeoutMs,
  }: WorktreeSetupRunnerArgs): Promise<ScriptProcessResult> {
    const runner = new ScriptProcessRunner(executionRoot);
    try {
      const invocation = resolveScriptInvocation(command);
      return await runner.run({
        cwd: executionRoot,
        timeout: timeoutMs,
        argv: invocation.argv,
        vars,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      });
    } finally {
      runner.dispose();
    }
  }
}

/** A linked worktree a named worktree's bare-name `directory` can resolve to. */
export interface WorktreeDirectoryCandidate {
  /** Directory basename; always resolves through the exact-basename rule. */
  name: string;
  worktreePath: string;
  branchName?: string;
  detached: boolean;
}

/** One Git-discovered checkout plus read-only ctrlyoke lease/ownership state. */
export interface WorktreeDiscoveryEntry extends GitWorktreeEntry {
  managed: boolean;
  inUse: boolean;
  leaseOwners: ExecutionLeaseConflict[];
  stale: boolean;
}

export interface NamedBranchDivergence {
  comparisonLabel: string;
  comparisonCommit: string;
  ahead: number;
  behind: number;
  calculatedAt: number;
}

export interface WorktreeManagementLeaseOwner extends ExecutionLeaseConflict {
  /**
   * The owning run has ended and only its open harness terminal keeps the
   * lease. Set by `WorkflowOrchestrator` for leases held in this process;
   * WorktreeManager itself cannot see terminals.
   */
  heldByOpenTerminal?: boolean;
}

export interface WorktreeManagementEntry {
  worktreePath: string;
  headCommit: string;
  branchName?: string;
  ownership: "managed" | "user";
  lifecycleState?: ManagedWorktreeOwnershipRecord["lifecycleState"];
  directoryState?: ManagedWorktreeOwnershipRecord["directoryState"];
  branchState: (typeof WORKTREE_BRANCH_STATES)[keyof typeof WORKTREE_BRANCH_STATES];
  createdAt?: number;
  ageMs?: number;
  inUse: boolean;
  leaseOwners: WorktreeManagementLeaseOwner[];
  stale: boolean;
  prunableReason?: string;
  targetBranch?: string;
  branchCleanupEligible: boolean;
  branchCleanupReason?: string;
  divergence?: NamedBranchDivergence;
  /** Uncommitted changes in the worktree; absent when its directory is unavailable. */
  workingTree?: GitWorkingTreeCounts;
  /**
   * Local commit counts against the source checkout's current branch (the
   * branch Sync merges with). Absent for the source checkout itself, a
   * detached source checkout, and branches Git no longer has.
   */
  sourceComparison?: { ahead: number; behind: number };
  upstream?: { label: string; gone: boolean; ahead?: number; behind?: number };
}

export interface WorktreeManagementState {
  resolvedRoot: string;
  /** Canonical Git toplevel entries are compared against, e.g. to hide sync/removal actions on the source checkout's own row. */
  sourceCheckoutRoot: string;
  sourceCheckoutBranch: string | null;
  sourceCheckoutUpstream?: string;
  entries: WorktreeManagementEntry[];
  staleManagedRecords: ManagedWorktreeOwnershipRecord[];
  generatedAt: number;
}

export interface WorktreeManagementActionOptions {
  sourceCheckoutRoot: string;
  action: WorktreeManagementAction;
  worktreePath?: string;
  branchName?: string;
  confirmed?: boolean;
}

/** Activation-time worktree report. It performs no Git or lease mutations. */
export interface WorktreeActivationDiscovery {
  worktrees: WorktreeDiscoveryEntry[];
  recoverableManagedWorktrees: WorktreeInfo[];
  staleManagedWorktrees: ManagedWorktreeOwnershipRecord[];
  currentManagedWorktree?: WorkspaceWorktreeOwnership;
}

export interface CompleteManagedRunOptions {
  keep?: boolean;
  /** Merge the managed branch into the captured source checkout. */
  merge?: boolean;
  /** The integration cleanup barrier must pass before Git is touched. */
  artifactsClean?: boolean;
  cleanupMessage?: string;
  /**
   * Ends a settlement's waits (the repository-wide mutation lock and the
   * D4d sibling merge-lease backoff), never an operation already under way.
   * A wait it ends reports `blocked` and keeps the branch and checkout.
   */
  signal?: AbortSignal;
}

/** Options for {@link WorktreeManager.mergeManagedWorktree}. */
export interface MergeManagedWorktreeOptions {
  /** Ends the D4d sibling merge-lease wait; the merge reports `blocked`. */
  signal?: AbortSignal;
}

export type WorktreeMergeOutcome = Exclude<
  NonNullable<WorktreeCompletionResult["mergeOutcome"]>,
  undefined
>;

export interface WorktreeMergeResult {
  mergeOutcome: WorktreeMergeOutcome;
  conflictFiles?: string[];
  message?: string;
}

/** Result of a two-way named-worktree sync; see `syncNamedWorktree`. */
export interface WorktreeSyncResult {
  sourceBranch: string;
  worktreeBranch: string;
  /** The worktree's branch merged into the source checkout's current branch. */
  intoSource: WorktreeMergeResult;
  /** The source checkout's current branch merged into the worktree. */
  intoWorktree: WorktreeMergeResult;
}

export interface ResolveNamedWorktreeOptions {
  sourceCheckoutRoot: string;
  branchName: string;
  /** Authored named-worktree `directory`: a bare name or a path. */
  directory?: string;
  base?: string;
  stateRoot: string;
  /** Trusted workspace roots as authored; the state root is intentionally omitted from the result. */
  workspaceRoots?: readonly string[];
  /** Open workspace folders as authored, source-side paths. */
  namedWorkspaceRoots: readonly ResolverWorkspaceFolder[];
  /**
   * The checkout `stateRoot`, `workspaceRoots` and `namedWorkspaceRoots`
   * are paths in, when it is not `sourceCheckoutRoot`. A sub-workflow child
   * branches from its parent's checkout (D4b) while its workspace folders are
   * still the window's; they are mapped into the source checkout by their
   * path relative to this checkout's repository root.
   */
  workspaceCheckoutRoot?: string;
  /** These roots are carried through for trust decisions, but never become workspace roots. */
  approvedExternalRoots?: readonly string[];
  /** CLI --add-dir and equivalent caller-supplied roots. */
  additionalRoots?: readonly string[];
  /** Alias used by callers that distinguish trusted from additional roots. */
  additionalTrustedRoots?: readonly string[];
  workflowKey: WorkflowKey;
  runRef: RunRef;
  runner?: ExecutionLeaseRequest["runner"];
  instanceId?: string;
  /** Authored/default selection to retain on the execution workspace. */
  worktree?: WorktreeResolution;
  /**
   * Managed setup is automatically attempted for each newly created or
   * recreated checkout; named setup runs once at the start of every run.
   */
  setup?: string;
  /** Workflow vars are exported as CTRLYOKE_VAR_* by the shared runner. */
  vars?: Record<string, string>;
  /** Attempt identity for setup output within this run. */
  setupAttemptIndex?: number;
  /** Optional per-execution reporter-backed setup transport. */
  worktreeSetupRunner?: WorktreeSetupRunner;
  /** Advisory sink for unresolved workflow variables in worktree setup. */
  reportUnresolvedVariables?: (placeholders: readonly string[]) => void;
}

export interface EnsureManagedWorktreeOptions extends Omit<
  ResolveNamedWorktreeOptions,
  "branchName" | "workflowKey" | "runRef"
> {
  /** Display name used for both the managed branch slug and directory slug. */
  workflowName?: string;
  /** Existing promoted identity. A resolver may supply it for fresh runs. */
  workflowKey?: WorkflowKey;
  runRef?: RunRef;
  /** The child path `workflowKey`/`runRef` is the execution identity of. */
  childPath?: ChildRunPath;
  /** Resolve/promote the run before any Git discovery or mutation. */
  resolveRun?: () => Promise<{ workflowKey: WorkflowKey; runRef: RunRef }>;
  /** Must acquire the lineage runner lock before worktree mutation begins. */
  acquireRunnerLock?: (identity: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }) => Promise<void>;
  targetBranch?: string;
  /** A sub-workflow child's delegation chain; see `WorktreeInfo.delegationChain`. */
  delegationChain?: readonly string[];
}

export interface RecoverManagedWorktreeOptions {
  sourceCheckoutRoot: string;
  stateRoot?: string;
  workflowKey?: WorkflowKey;
  runRef?: RunRef;
  branchName?: string;
  /** Display name for the managed auto-commit message; see `WorktreeInfo.workflowName`. */
  workflowName?: string;
  workspaceRoots?: readonly string[];
  namedWorkspaceRoots?: readonly ResolverWorkspaceFolder[];
  approvedExternalRoots?: readonly string[];
  additionalRoots?: readonly string[];
  additionalTrustedRoots?: readonly string[];
  runner?: ExecutionLeaseRequest["runner"];
  instanceId?: string;
  /** Discovery is read-only; recovery itself acquires a lease and trust. */
  acquireLease?: boolean;
}

export class WorktreeSetupError extends Error {
  readonly worktreePath: string;

  constructor(worktreePath: string, cause: unknown) {
    const causeText = getErrorMessage(cause);
    super(
      `${WORKTREE_FAILURE_TEXT.SETUP_FAILED} in ${worktreePath}: ${summarizeStatusError(causeText)}`
    );
    this.name = "WorktreeSetupError";
    this.worktreePath = worktreePath;
  }
}

interface ResolvedRepositoryInputs {
  sourceCheckoutRoot: string;
  namedWorkspaceRoots: ResolverWorkspaceFolder[];
  workspaceRoots: string[];
  approvedExternalRoots: string[];
  executionRoot: string;
}

/**
 * Build the deterministic, non-AI commit message used to land a managed
 * worktree's changes (see `WORKTREE_SUPPORT_PLAN.md` "Finalization order").
 * `label` is the workflow's display name when available, falling back to the
 * generated branch name (e.g. after crash recovery, when the original caller
 * did not resupply `workflowName`). Newlines are collapsed so the subject
 * always stays a single line.
 */
export function buildManagedAutoCommitMessage(label: string): string {
  const singleLine = label.replace(/\s*\n\s*/g, " ").trim();
  return `chore(ctrlyoke): auto-commit changes for "${singleLine}"`;
}

/** D4c start failure for a dirty user-owned parent checkout (spec wording, verbatim). */
export function dirtyParentWorktreeChildMessage(dirtyCount: number): string {
  return `Commit or stash the parent's changes before starting worktree sub-workflows (dirty: ${dirtyCount} files)`;
}

/** Ensure a child worktree starts from a checkout that includes parent changes. */
export async function prepareParentCheckoutForWorktreeChild(args: {
  checkoutRoot: string;
  managed: boolean;
  managedLabel?: string;
  operations?: {
    getFileCount: typeof getWorkingTreeFileCount;
    commit: typeof commitAll;
  };
}): Promise<void> {
  const dirtyCount = await (
    args.operations?.getFileCount ?? getWorkingTreeFileCount
  )(args.checkoutRoot);
  if (dirtyCount === 0) return;
  if (!args.managed) {
    throw new Error(dirtyParentWorktreeChildMessage(dirtyCount));
  }
  await (args.operations?.commit ?? commitAll)(
    args.checkoutRoot,
    buildManagedAutoCommitMessage(args.managedLabel ?? "workflow")
  );
}

function pathsOverlap(left: string, right: string): boolean {
  const resolvedLeft = path.resolve(left);
  const resolvedRight = path.resolve(right);
  return (
    isPathWithinDirectory(resolvedLeft, resolvedRight) ||
    isPathWithinDirectory(resolvedRight, resolvedLeft)
  );
}

function dedupePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of paths) {
    const resolved = path.resolve(value);
    const key = resolvedPathKey(value);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(resolved);
    }
  }
  return result;
}

/**
 * Owns named-worktree policy. Git remains the source of truth for checkout
 * discovery and mutation; this class supplies the execution-workspace,
 * trust, lease, and runtime-persistence boundaries around it.
 */
export class WorktreeManager {
  private static readonly namedDivergenceCache = new Map<
    string,
    NamedBranchDivergence
  >();
  private readonly leaseManager: ExecutionRootLeaseManager;
  private readonly now: () => number;
  private readonly mergeOperations: WorktreeMergeOperations;
  private readonly worktreeSetupRunner: WorktreeSetupRunner;
  private readonly mergeLeaseWaitMs: number;
  private readonly mutationLockTimeoutMs: number | undefined;
  private readonly mutationLockOpen: FileLockOptions["open"];
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  public constructor(private readonly options: WorktreeManagerOptions = {}) {
    this.leaseManager = options.leaseManager ?? new ExecutionRootLeaseManager();
    this.now = options.now ?? Date.now;
    this.mergeLeaseWaitMs =
      options.mergeLeaseWaitMs ?? WORKTREE_MERGE_LEASE_WAIT_MS;
    this.mutationLockTimeoutMs = options.mutationLockTimeoutMs;
    this.mutationLockOpen = options.mutationLockOpen;
    this.sleep = options.sleep ?? defaultSleep;
    this.mergeOperations = {
      fastForward: mergeFastForward,
      noFastForward: mergeNoFastForward,
      getUnmergedPaths,
      abort: abortMerge,
      ...options.mergeOperations,
    };
    this.worktreeSetupRunner =
      options.worktreeSetupRunner ?? new DefaultWorktreeSetupRunner();
  }

  /** Resolve the configured/sibling/fallback placement root for a repository. */
  public async resolveWorktreeRoot(
    sourceCheckoutRoot: string
  ): Promise<string> {
    const { repositoryRoot, commonDirectory } =
      await this.resolveRepositoryContext(sourceCheckoutRoot);
    return this.resolveWorktreeRootFor(repositoryRoot, commonDirectory);
  }

  /** {@link resolveWorktreeRoot} for a caller that already holds the repository context. */
  private async resolveWorktreeRootFor(
    sourceRoot: string,
    commonDirectory: string
  ): Promise<string> {
    return (
      await this.resolveWorktreeRootResolutionFor(sourceRoot, commonDirectory)
    ).root;
  }

  /**
   * {@link resolveWorktreeRootFor}, keeping which tier the root came from.
   * The root is resolved from the repository's main checkout, not from
   * `sourceRoot`: a child branching from its parent's worktree (D4b) would
   * otherwise get a nested `<parent-worktree>.worktrees/`. For a run started
   * in the main checkout the two are the same.
   */
  private async resolveWorktreeRootResolutionFor(
    sourceRoot: string,
    commonDirectory: string
  ): Promise<WorktreeRootResolution> {
    const worktrees = await listGitWorktrees(sourceRoot);
    return resolveConfiguredRoot({
      sourceCheckoutRoot: worktreePlacementCheckout(
        worktrees,
        commonDirectory,
        sourceRoot
      ),
      commonDirectory,
      explicitRoot:
        this.options.worktreeRoot ?? ConfigurationUtils.getWorktreeRoot(),
      homeDirectory: this.options.homeDirectory,
      discoveredWorktrees: worktrees,
    });
  }

  /**
   * Read-only preview of the `ExecutionWorkspace` a worktree run would use
   * once `executionCheckoutRoot` exists. Dry-run/preview only — performs no
   * Git or filesystem mutation, and never requires `executionCheckoutRoot`
   * to exist yet (a not-yet-created named worktree's deterministic best-guess
   * directory is a valid input). Reuses the exact same source→execution root
   * mapping (`resolveExecutionInputs` + `buildExecutionWorkspace`) real
   * worktree execution uses, so preview and execution can never diverge on
   * which roots are trusted. Returns undefined when the inputs cannot be
   * safely mapped (e.g. an approved external root overlaps the source
   * checkout) rather than throwing, so a preview build degrades to ordinary
   * (non-remapped) behavior instead of failing outright.
   */
  public async previewExecutionWorkspace(
    sourceCheckoutRoot: string,
    executionCheckoutRoot: string,
    options: {
      stateRoot: string;
      namedWorkspaceRoots: readonly ResolverWorkspaceFolder[];
      workspaceRoots?: readonly string[];
      approvedExternalRoots?: readonly string[];
    }
  ): Promise<ExecutionWorkspace | undefined> {
    try {
      const inputs = await this.resolveExecutionInputs(
        sourceCheckoutRoot,
        options
      );
      return this.buildExecutionWorkspace(inputs, executionCheckoutRoot, {
        stateRoot: options.stateRoot,
      });
    } catch (error) {
      Log.warn(
        `[WorktreeManager] Cannot preview execution workspace for ${sourceCheckoutRoot}: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * Return the stable record location for a managed branch. The branch itself
   * is never used as a path component; only its bounded hash is.
   */
  public async managedWorktreeRecordPath(
    sourceCheckoutRoot: string,
    branchName: string
  ): Promise<string> {
    const { commonDirectory } =
      await this.resolveRepositoryContext(sourceCheckoutRoot);
    return this.recordPath(commonDirectory, branchName);
  }

  /**
   * Linked worktrees usable as a named `directory`: never the source
   * checkout, a bare or prunable entry, or a managed run's checkout. Reads
   * only Git's worktree list and the ownership records (no leases or
   * ahead/behind), so it is cheap enough for per-keystroke completions.
   */
  public async listWorktreeDirectories(
    sourceCheckoutRoot: string
  ): Promise<WorktreeDirectoryCandidate[]> {
    const { repositoryRoot, commonDirectory } =
      await this.resolveRepositoryContext(sourceCheckoutRoot);
    const [records, entries] = await Promise.all([
      this.readRecords(commonDirectory),
      listGitWorktrees(repositoryRoot),
    ]);
    return entries
      .filter(
        (entry) =>
          !entry.bare &&
          !isMainWorktree(entry, commonDirectory) &&
          !entry.prunable &&
          entry.prunableReason === undefined &&
          !pathsEqual(entry.worktreePath, repositoryRoot) &&
          !records.some(
            (record) =>
              findGitWorktreeEntryForRecord([entry], record) !== undefined
          )
      )
      .map((entry) => ({
        name: path.basename(entry.worktreePath),
        worktreePath: entry.worktreePath,
        ...(entry.branchName ? { branchName: entry.branchName } : {}),
        detached: entry.detached,
      }));
  }

  /** Read one ownership record without treating its presence as ownership. */
  public async readManagedWorktreeRecord(
    sourceCheckoutRoot: string,
    branchName: string
  ): Promise<ManagedWorktreeOwnershipRecord | undefined> {
    const recordPath = await this.managedWorktreeRecordPath(
      sourceCheckoutRoot,
      normalizeBranchName(branchName.trim())
    );
    return this.tryReadRecord(recordPath);
  }

  /** Find the ctrlyoke ownership record for the checkout at this path. */
  public async findManagedWorktreeRecordForCheckout(
    sourceCheckoutRoot: string,
    checkoutRoot: string
  ): Promise<ManagedWorktreeOwnershipRecord | undefined> {
    let records: ManagedWorktreeOwnershipRecord[];
    let entries: GitWorktreeEntry[];
    let realCheckoutRoot: string;
    try {
      const { repositoryRoot, commonDirectory } =
        await this.resolveRepositoryContext(sourceCheckoutRoot);
      [records, entries, realCheckoutRoot] = await Promise.all([
        this.readRecords(commonDirectory),
        listGitWorktrees(repositoryRoot),
        fs.realpath(checkoutRoot),
      ]);
    } catch (error) {
      // Fail closed: an unclassifiable checkout is treated as user-owned, so
      // the D4c rule refuses a dirty tree instead of committing to it.
      Log.warn(
        `[WorktreeManager] Cannot classify ${checkoutRoot} as a managed worktree; treating it as not managed: ${getErrorMessage(error)}`
      );
      return undefined;
    }
    const entry = entries.find((candidate) =>
      pathsEqual(candidate.worktreePath, realCheckoutRoot)
    );
    if (!entry) return undefined;
    return records.find((record) =>
      gitWorktreeEntryMatchesManagedRecord(entry, record)
    );
  }

  /** Remove a just-created imported worktree after its patch failed to apply. */
  public async removeImportedManagedWorktree(
    info: WorktreeInfo
  ): Promise<void> {
    if (
      info.mode !== WORKTREE_MODES.MANAGED ||
      info.lifecycleOwner !== WORKTREE_LIFECYCLE_OWNERS.CTRLYOKE
    ) {
      throw new Error(
        "Only an owned managed worktree can be removed after import."
      );
    }
    const { repositoryRoot, commonDirectory } =
      await this.resolveRepositoryContext(info.sourceCheckoutRoot);
    const recordPath = this.recordPath(commonDirectory, info.branchName);
    const record = await this.tryReadRecord(recordPath);
    if (
      !record ||
      record.workflowKey !== info.workflowKey ||
      record.runRef !== info.runRef ||
      !pathsEqual(record.worktreePath, info.worktreePath)
    ) {
      throw new Error(
        "Managed worktree ownership did not match the imported run."
      );
    }
    await this.removeCheckout(repositoryRoot, info.worktreePath, true);
    await deleteLocalBranch(repositoryRoot, info.branchName, true);
    await fs.rm(recordPath, { force: true });
    await sweepOrphanedScopeStorage(repositoryRoot);
  }

  /**
   * Settle a managed run while its exclusive execution lease is still held.
   * Cleanup of harness integrations is deliberately supplied by
   * WorkflowInstance; this method owns the Git identity/runtime guards,
   * landing, no-change branch cleanup, record persistence, and removal.
   */
  public async completeManagedRun(
    info: WorktreeInfo,
    options: CompleteManagedRunOptions = {}
  ): Promise<WorktreeCompletionResult> {
    const keep = options.keep === true;
    const git = new GitLocationMemo();
    const blocked = async (
      message: string,
      branchState: WorktreeCompletionResult["branchState"] = WORKTREE_BRANCH_STATES.PRESENT,
      mergeOutcome?: WorktreeMergeOutcome,
      conflictFiles?: string[]
    ): Promise<WorktreeCompletionResult> => {
      await this.persistManagedSettlement(
        info,
        {
          lifecycleState: WORKTREE_LIFECYCLE_STATES.BLOCKED,
          landingOutcome: WORKTREE_LANDING_OUTCOMES.BLOCKED,
          directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
          branchState,
          ...(mergeOutcome ? { mergeOutcome } : {}),
          ...(conflictFiles ? { conflictFiles } : {}),
          message,
        },
        git
      );
      return {
        landingOutcome: WORKTREE_LANDING_OUTCOMES.BLOCKED,
        ...(mergeOutcome ? { mergeOutcome } : {}),
        directoryOutcome: WORKTREE_DIRECTORY_OUTCOMES.KEPT,
        branchState,
        branchName: info.branchName,
        ...(info.targetBranch ? { targetBranch: info.targetBranch } : {}),
        ...(conflictFiles ? { conflictFiles } : {}),
        message,
      };
    };

    // Whether the mutation lock was taken: a lock error before then means
    // this settlement never got its turn, so nothing landed or merged.
    let mutationLockHeld = false;
    try {
      if (
        info.mode !== WORKTREE_MODES.MANAGED ||
        info.lifecycleOwner !== WORKTREE_LIFECYCLE_OWNERS.CTRLYOKE
      ) {
        return blocked("Only ctrlyoke-owned managed worktrees can be settled.");
      }
      if (options.artifactsClean === false) {
        return blocked(
          options.cleanupMessage ??
            "Provider artifacts could not be proven clean; managed landing is blocked."
        );
      }

      const { repositoryRoot, commonDirectory } =
        await this.resolveRepositoryContext(info.sourceCheckoutRoot, git);
      const recordPath = this.recordPath(commonDirectory, info.branchName);
      // D4d: sibling lanes settle under this one repository-wide lock, so a
      // lane whose `merge: true` lands seconds after another's queues here
      // behind the whole settlement (landing, merge, removal), not only at
      // the merge lease. A delegated merging lane waits the same budget as
      // the merge-lease wait instead of the 5 s default. A stop ends either
      // wait at once (`options.signal`).
      const siblingMergeWait = Boolean(
        options.merge && info.delegationChain?.length
      );
      const mutationLockOptions = {
        timeoutMs: siblingMergeWait
          ? this.mergeLeaseWaitMs
          : this.mutationLockTimeoutMs,
        signal: options.signal,
        ...(this.mutationLockOpen ? { open: this.mutationLockOpen } : {}),
      };

      return await withWorktreeMutationLock(
        commonDirectory,
        async () => {
          mutationLockHeld = true;
          const record = await this.tryReadRecord(recordPath);
          if (!record || record.branchName !== info.branchName) {
            return blocked(
              "Managed ownership record is missing or mismatched."
            );
          }
          assertWritableSchema(
            PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
            record,
            recordPath
          );
          if (
            !(await this.tryResolveLocalBranch(repositoryRoot, info.branchName))
          ) {
            return blocked(
              "Managed branch ref is missing; refusing to finalize an unowned checkout.",
              WORKTREE_BRANCH_STATES.MISSING
            );
          }
          const identity = await this.validateManagedCheckoutIdentity(
            repositoryRoot,
            info,
            record,
            MANAGED_CHECKOUT_IDENTITY_MODES.FORWARD_PROGRESS
          );
          if (!identity.ok) return blocked(identity.message);

          const [paths, untrackedPaths] = await Promise.all([
            getGitTrackedAndUntrackedFiles(info.worktreePath),
            getGitUntrackedFiles(info.worktreePath),
          ]);
          const untrackedPathSet = new Set(untrackedPaths);
          const executionRootRelative = path.relative(
            info.executionWorkspace.executionCheckoutRoot ?? info.worktreePath,
            info.executionWorkspace.executionRoot
          );
          const blockedRuntimePaths = paths.filter(
            (repositoryRelativePath) =>
              (untrackedPathSet.has(repositoryRelativePath) &&
                isWorkspaceInitializerRuntimePath(
                  repositoryRelativePath,
                  executionRootRelative
                )) ||
              isWorkspaceInitializerUnsafePath(
                repositoryRelativePath,
                executionRootRelative
              )
          );
          if (blockedRuntimePaths.length > 0) {
            return blocked(
              `Managed landing is blocked by unsafe or non-ignored untracked runtime paths: ${blockedRuntimePaths.join(", ")}`
            );
          }

          const changed = await hasUncommittedChanges(info.worktreePath);
          if (changed) {
            await commitAll(
              info.worktreePath,
              buildManagedAutoCommitMessage(
                info.workflowName ?? info.branchName
              )
            );
          }

          const committedHead = await resolveCommit(info.worktreePath, "HEAD");
          const watermark = getManagedWorktreeWatermark(record);
          if (committedHead === watermark) {
            return this.completeManagedNoChange(
              repositoryRoot,
              recordPath,
              record,
              info,
              keep,
              options.merge === true
            );
          }

          let changedFileCount: number | undefined;
          try {
            changedFileCount = (
              await getDiffFilesBetweenRefs(
                repositoryRoot,
                watermark,
                committedHead
              )
            ).length;
          } catch {
            // A missing count must not turn an already-landed commit into a
            // blocked settlement. The branch and base remain authoritative.
          }
          const landedIdentity = await this.validateManagedCheckoutIdentity(
            repositoryRoot,
            info,
            { ...record, lastVerifiedBranchTip: committedHead },
            MANAGED_CHECKOUT_IDENTITY_MODES.FORWARD_PROGRESS
          );
          if (!landedIdentity.ok) return blocked(landedIdentity.message);
          const finalTip = landedIdentity.headCommit;
          const landedRecord: ManagedWorktreeOwnershipRecord = {
            ...record,
            lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
            directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
            branchState: WORKTREE_BRANCH_STATES.PRESENT,
            lastVerifiedBranchTip: finalTip,
            finalBranchTip: finalTip,
          };
          delete landedRecord.recoveryOutcome;
          await this.writeRecord(recordPath, landedRecord);
          await this.persistRuntime({
            lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
            landingOutcome: WORKTREE_LANDING_OUTCOMES.LANDED,
            directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
            branchState: WORKTREE_BRANCH_STATES.PRESENT,
            finalBranchTip: finalTip,
            ...(changedFileCount !== undefined ? { changedFileCount } : {}),
            updatedAt: this.now(),
          });

          const mergeResult = options.merge
            ? await this.mergeManagedWorktree(info, {
                signal: options.signal,
              })
            : undefined;
          if (mergeResult) {
            await this.persistRuntime({
              mergeOutcome: mergeResult.mergeOutcome,
              ...(mergeResult.conflictFiles
                ? { conflictFiles: mergeResult.conflictFiles }
                : {}),
              ...(mergeResult.message ? { message: mergeResult.message } : {}),
              updatedAt: this.now(),
            });
          }

          if (keep) {
            return {
              landingOutcome: WORKTREE_LANDING_OUTCOMES.LANDED,
              ...(mergeResult
                ? { mergeOutcome: mergeResult.mergeOutcome }
                : {}),
              directoryOutcome: WORKTREE_DIRECTORY_OUTCOMES.KEPT,
              branchState: WORKTREE_BRANCH_STATES.PRESENT,
              branchName: info.branchName,
              ...(info.targetBranch ? { targetBranch: info.targetBranch } : {}),
              autoCommitted: changed,
              ...(changedFileCount !== undefined ? { changedFileCount } : {}),
              ...(mergeResult?.conflictFiles
                ? { conflictFiles: mergeResult.conflictFiles }
                : {}),
              ...(mergeResult?.message ? { message: mergeResult.message } : {}),
            };
          }

          return this.removeAfterLanding(
            repositoryRoot,
            recordPath,
            landedRecord,
            info,
            WORKTREE_LANDING_OUTCOMES.LANDED,
            changed,
            changedFileCount,
            mergeResult
          );
        },
        mutationLockOptions
      );
    } catch (error) {
      if (
        !mutationLockHeld &&
        (error instanceof FileLockAbortedError ||
          error instanceof FileLockTimeoutError ||
          error instanceof FileLockUnavailableError)
      ) {
        // Stopped, out of time, or unable to create the lock file at all
        // while waiting for this settlement's turn: nothing landed, and a
        // merging lane's merge did not happen either, which D4e records as
        // data.
        return blocked(
          error instanceof FileLockAbortedError
            ? STOPPED_WAITING_FOR_SETTLEMENT_MESSAGE
            : getErrorMessage(error),
          WORKTREE_BRANCH_STATES.PRESENT,
          options.merge ? WORKTREE_MERGE_OUTCOMES.BLOCKED : undefined
        );
      }
      return blocked(getErrorMessage(error));
    } finally {
      await info.lease?.release().catch(() => undefined);
    }
  }

  /**
   * Merge the managed branch into the source checkout captured at creation.
   * This is deliberately independent of worktree removal so the dashboard can
   * reuse the same guarded operation once merge actions are exposed.
   */
  public async mergeManagedWorktree(
    info: WorktreeInfo,
    options: MergeManagedWorktreeOptions = {}
  ): Promise<WorktreeMergeResult> {
    const guard = async (): Promise<string | undefined> => {
      if (!info.targetBranch) {
        return "Merge is unavailable because the source checkout was detached when the worktree was created.";
      }
      const checkedOutBranch = await currentBranch(info.sourceCheckoutRoot);
      if (checkedOutBranch !== info.targetBranch) {
        return `Merge blocked: source checkout is on "${checkedOutBranch ?? "detached HEAD"}", expected "${info.targetBranch}".`;
      }
      if (await hasGitOperationInProgress(info.sourceCheckoutRoot)) {
        return "Merge blocked: a Git operation is already in progress in the source checkout.";
      }
      if (await hasUncommittedChanges(info.sourceCheckoutRoot)) {
        return "Merge blocked: the source checkout working tree or index is dirty.";
      }
      return undefined;
    };

    const delegationChain = info.delegationChain?.length
      ? [...info.delegationChain]
      : undefined;
    // A delegated merge may be about to wait for a sibling lane that is
    // merging into this checkout right now, so its checkout can look dirty
    // or mid-merge until that sibling finishes. The guard after the lease is
    // authoritative; checking first would end the waiter `blocked` on a
    // state the wait exists to outlast.
    if (!delegationChain) {
      const initialGuardFailure = await guard();
      if (initialGuardFailure) {
        return {
          mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
          message: initialGuardFailure,
        };
      }
    }

    let sourceLease: ExecutionLeaseHandle;
    try {
      sourceLease = await this.acquireMergeLease(
        {
          mode: "exclusive-worktree",
          purpose: EXECUTION_LEASE_PURPOSES.MERGE,
          stateRoot: info.lease?.stateRoot ?? info.executionWorkspace.stateRoot,
          executionRoot: info.sourceCheckoutRoot,
          workflowKey: info.workflowKey,
          runRef: info.runRef,
          runner: info.lease?.runner ?? "vscode",
          instanceId: info.lease?.instanceId ?? crypto.randomUUID(),
          // D4d rule 1: a child's blocked ancestors' leases on the checkout it
          // merges into (its parent's) do not refuse the merge. Rule 2 does not
          // apply, so a sibling still editing that checkout does. No chain (a
          // top-level run) keeps the fail-fast conflict.
          ...(delegationChain ? { delegationChain } : {}),
        },
        options.signal
      );
    } catch (error) {
      return {
        mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
        message:
          error instanceof MergeLeaseWaitStoppedError
            ? STOPPED_WAITING_FOR_MERGE_MESSAGE
            : `Merge blocked: ${getErrorMessage(error)}`,
      };
    }

    try {
      const postLeaseGuardFailure = await guard();
      if (postLeaseGuardFailure) {
        return {
          mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
          message: postLeaseGuardFailure,
        };
      }
      return await this.attemptGuardedMerge(
        info.sourceCheckoutRoot,
        `refs/heads/${info.branchName}`
      );
    } finally {
      await sourceLease.release().catch(() => undefined);
    }
  }

  /**
   * Acquire a merge lease, waiting out sibling lanes' merges (D4d). Only a
   * request with a delegation chain waits, and only while every conflicting
   * live lease is another merge lease with the same immediate delegator; it
   * retries with backoff (250 ms, doubling, capped at 2 s) for at most
   * `mergeLeaseWaitMs`, then rethrows the last conflict. Any other conflict
   * or error is thrown at once, so every other caller stays fail-fast. An
   * abort of `signal` ends the wait with {@link MergeLeaseWaitStoppedError}.
   */
  private async acquireMergeLease(
    request: ExecutionLeaseRequest,
    signal: AbortSignal | undefined
  ): Promise<ExecutionLeaseHandle> {
    let attempt: () => Promise<ExecutionLeaseHandle> = () =>
      this.leaseManager.acquire(request);
    const isSiblingConflict = (
      error: unknown
    ): error is ExecutionLeaseConflictError =>
      error instanceof ExecutionLeaseConflictError &&
      isSiblingMergeLeaseConflict(
        request.delegationChain,
        error.conflictingLeases
      );
    try {
      return await retryOnError(() => attempt(), {
        shouldRetry: isSiblingConflict,
        budgetMs: this.mergeLeaseWaitMs,
        initialDelayMs: MERGE_LEASE_WAIT_INITIAL_DELAY_MS,
        backoffFactor: 2,
        maxDelayMs: MERGE_LEASE_WAIT_MAX_DELAY_MS,
        signal,
        abortError: () => new MergeLeaseWaitStoppedError(),
        sleep: this.sleep,
        now: this.now,
        // The conflict carries the retry that re-acquires on the same request.
        onRetry: ({ error }) => {
          attempt = (error as ExecutionLeaseConflictError).retry;
        },
      });
    } catch (error) {
      if (!isSiblingConflict(error)) throw error;
      throw new Error(
        `waited ${this.mergeLeaseWaitMs / 1000}s for a sibling lane's merge. ${error.message}`
      );
    }
  }

  /**
   * Attempt to merge `ref` into the checkout at `dir`: fast-forward first,
   * then a non-interactive merge commit, aborting cleanly and reporting
   * conflict paths on failure. Callers are responsible for their own
   * clean/branch/lease guards before calling this — it performs no guard of
   * its own and always leaves `dir` in a well-defined, non-partial state
   * (merged, blocked-and-untouched, cleanly-aborted, or explicitly
   * abort-failed for manual recovery).
   */
  private async attemptGuardedMerge(
    dir: string,
    ref: string
  ): Promise<WorktreeMergeResult> {
    try {
      await this.mergeOperations.fastForward(dir, ref);
      return { mergeOutcome: WORKTREE_MERGE_OUTCOMES.FAST_FORWARD };
    } catch {
      // A fast-forward refusal is the expected signal for a divergent
      // target. The guarded non-ff attempt below handles that case.
    }

    try {
      await this.mergeOperations.noFastForward(dir, ref);
      return { mergeOutcome: WORKTREE_MERGE_OUTCOMES.MERGE_COMMIT };
    } catch (error) {
      const conflictFiles = await this.mergeOperations
        .getUnmergedPaths(dir)
        .catch(() => []);
      const mergeInProgress = await hasGitOperationInProgress(dir);
      const failureMessage = getErrorMessage(error);
      if (!mergeInProgress && conflictFiles.length === 0) {
        return {
          mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
          message: `Merge blocked: ${failureMessage}`,
        };
      }

      try {
        await this.mergeOperations.abort(dir);
      } catch (abortError) {
        return {
          mergeOutcome: WORKTREE_MERGE_OUTCOMES.ABORT_FAILED,
          conflictFiles,
          message: `Merge conflict abort failed: ${getErrorMessage(abortError)}`,
        };
      }

      const abortRestoredCleanState =
        !(await hasGitOperationInProgress(dir)) &&
        !(await hasUncommittedChanges(dir));
      if (!abortRestoredCleanState) {
        return {
          mergeOutcome: WORKTREE_MERGE_OUTCOMES.ABORT_FAILED,
          conflictFiles,
          message:
            "Merge conflict abort did not restore a clean, non-merging checkout.",
        };
      }

      return { mergeOutcome: WORKTREE_MERGE_OUTCOMES.CONFLICT, conflictFiles };
    }
  }

  /**
   * Two-way sync for a user-owned named worktree: fast-forward (or merge)
   * the worktree's branch into whatever branch the source checkout currently
   * has checked out, then merge that same source branch back into the
   * worktree. This is exactly the pair of `git merge` commands worktree
   * users otherwise run by hand before starting new work on a named
   * worktree; see "ctrlyoke does not automatically rebase, pull, or
   * synchronize named branches" in WORKTREE_SUPPORT_PLAN.md for why this is
   * an explicit, user-invoked dashboard action rather than automatic
   * behavior — it deliberately touches the live source checkout.
   */
  public async syncNamedWorktree(options: {
    sourceCheckoutRoot: string;
    worktreePath: string;
  }): Promise<WorktreeSyncResult> {
    const target = await this.resolveNamedWorktreeSyncTarget(options);
    const { sourceCheckoutRoot, entry, worktreeBranch, sourceBranch, git } =
      target;
    if (
      classifyWorktreeComparison({
        upstream: await getBranchUpstreamStatus(
          sourceCheckoutRoot,
          worktreeBranch
        ),
        sourceBranch,
        sourceUpstream: await getBranchUpstream(
          sourceCheckoutRoot,
          sourceBranch
        ),
      }) === WORKTREE_COMPARISON_KINDS.PR
    ) {
      throw new Error(
        `Cannot sync PR branch "${worktreeBranch}" into the source checkout. Use Update from to merge the source branch into this worktree.`
      );
    }

    let sourceLease: ExecutionLeaseHandle | undefined;
    try {
      sourceLease = await this.leaseManager.acquire(
        {
          mode: "exclusive-worktree",
          purpose: EXECUTION_LEASE_PURPOSES.MERGE,
          stateRoot: sourceCheckoutRoot,
          executionRoot: sourceCheckoutRoot,
          workflowKey: "worktree-sync" as WorkflowKey,
          runRef: `sync-${this.now()}` as RunRef,
          runner: "vscode",
          instanceId: crypto.randomUUID(),
        },
        git
      );
    } catch (error) {
      throw new Error(`Sync blocked: ${getErrorMessage(error)}`);
    }

    try {
      const intoSource = await this.guardedSyncMerge(
        sourceCheckoutRoot,
        `refs/heads/${worktreeBranch}`,
        sourceBranch
      );
      const intoWorktree = await this.guardedSyncMerge(
        entry.worktreePath,
        `refs/heads/${sourceBranch}`,
        worktreeBranch
      );
      return { sourceBranch, worktreeBranch, intoSource, intoWorktree };
    } finally {
      await sourceLease.release().catch(() => undefined);
    }
  }

  /** Merge the source checkout's branch into a user-owned worktree only. */
  public async updateNamedWorktreeFromSource(options: {
    sourceCheckoutRoot: string;
    worktreePath: string;
  }): Promise<WorktreeMergeResult> {
    const { entry, worktreeBranch, sourceBranch } =
      await this.resolveNamedWorktreeSyncTarget(options);
    return this.guardedSyncMerge(
      entry.worktreePath,
      `refs/heads/${sourceBranch}`,
      worktreeBranch
    );
  }

  private async resolveNamedWorktreeSyncTarget(options: {
    sourceCheckoutRoot: string;
    worktreePath: string;
  }): Promise<{
    sourceCheckoutRoot: string;
    entry: GitWorktreeEntry;
    worktreeBranch: string;
    sourceBranch: string;
    git: GitLocationLookup;
  }> {
    const {
      repositoryRoot: sourceCheckoutRoot,
      commonDirectory,
      git,
    } = await this.resolveRepositoryContext(options.sourceCheckoutRoot);
    const entry = (await listGitWorktrees(sourceCheckoutRoot)).find(
      (candidate) => pathsEqual(candidate.worktreePath, options.worktreePath)
    );
    if (!entry)
      throw new Error(
        "The worktree admin entry is stale; repair or refresh first."
      );
    if (!entry.branchName)
      throw new Error("A detached worktree has no branch to sync.");
    if (pathsEqual(entry.worktreePath, sourceCheckoutRoot)) {
      throw new Error("The source checkout cannot be synced with itself.");
    }
    const worktreeBranch = entry.branchName;
    const records = await this.readRecords(commonDirectory);
    if (records.some((record) => record.branchName === worktreeBranch)) {
      throw new Error(
        "Managed worktrees use the workflow's own merge action, not sync."
      );
    }
    const inspections = await ExecutionRootLeaseManager.inspectLeases(
      entry.worktreePath,
      undefined,
      git
    );
    const lease = inspections.find((inspection) => !inspection.stale)?.lease;
    if (lease) {
      throw new Error(
        `Worktree is in use by workflow ${lease.workflowKey}, run ${lease.runRef}.`
      );
    }
    const sourceBranch = await currentBranch(sourceCheckoutRoot);
    if (!sourceBranch) {
      throw new Error(
        "Sync is unavailable while the source checkout is on a detached HEAD."
      );
    }
    return { sourceCheckoutRoot, entry, worktreeBranch, sourceBranch, git };
  }

  private async guardedSyncMerge(
    dir: string,
    ref: string,
    expectedCheckedOutBranch: string
  ): Promise<WorktreeMergeResult> {
    const checkedOutBranch = await currentBranch(dir);
    if (checkedOutBranch !== expectedCheckedOutBranch) {
      return {
        mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
        message: `Merge blocked: "${dir}" is on "${checkedOutBranch ?? "detached HEAD"}", expected "${expectedCheckedOutBranch}".`,
      };
    }
    if (await hasGitOperationInProgress(dir)) {
      return {
        mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
        message: `Merge blocked: a Git operation is already in progress in "${dir}".`,
      };
    }
    if (await hasUncommittedChanges(dir)) {
      return {
        mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
        message: `Merge blocked: "${dir}" has uncommitted changes.`,
      };
    }
    return this.attemptGuardedMerge(dir, ref);
  }

  private async validateManagedCheckoutIdentity(
    repositoryRoot: string,
    info: WorktreeInfo,
    record: ManagedWorktreeOwnershipRecord,
    mode: ManagedCheckoutIdentityMode = MANAGED_CHECKOUT_IDENTITY_MODES.STRICT
  ): Promise<
    { ok: true; headCommit: string } | { ok: false; message: string }
  > {
    if (!(await this.pathExists(info.worktreePath))) {
      return { ok: false, message: MANAGED_WORKTREE_DIRECTORY_MISSING_MESSAGE };
    }
    if (await hasGitOperationInProgress(info.worktreePath)) {
      return {
        ok: false,
        message: "A Git operation is in progress in the managed worktree.",
      };
    }
    const checkedOutBranch = await currentBranch(info.worktreePath);
    if (checkedOutBranch !== info.branchName) {
      return {
        ok: false,
        message: `Managed worktree is attached to "${checkedOutBranch ?? "detached HEAD"}", expected "${info.branchName}".`,
      };
    }
    const headCommit = await resolveCommit(info.worktreePath, "HEAD");
    const branchTip = await resolveCommit(
      repositoryRoot,
      `refs/heads/${info.branchName}`
    );
    if (headCommit !== branchTip) {
      return {
        ok: false,
        message: "Managed worktree HEAD does not match its branch ref.",
      };
    }
    const tipIsVerified =
      mode === MANAGED_CHECKOUT_IDENTITY_MODES.FORWARD_PROGRESS
        ? await isCommitAncestor(
            repositoryRoot,
            record.lastVerifiedBranchTip,
            branchTip
          )
        : branchTip === record.lastVerifiedBranchTip;
    if (!tipIsVerified) {
      return {
        ok: false,
        message:
          mode === MANAGED_CHECKOUT_IDENTITY_MODES.FORWARD_PROGRESS
            ? "Managed branch ref was reset or rewritten outside ctrlyoke; refusing to land."
            : "Managed branch ref moved since ctrlyoke last verified it.",
      };
    }
    return { ok: true, headCommit };
  }

  private async completeManagedNoChange(
    repositoryRoot: string,
    recordPath: string,
    record: ManagedWorktreeOwnershipRecord,
    info: WorktreeInfo,
    keep: boolean,
    merge: boolean
  ): Promise<WorktreeCompletionResult> {
    const watermark = getManagedWorktreeWatermark(record);
    const mergeResult =
      merge && watermark !== record.baseCommit
        ? await this.mergeManagedWorktree(info)
        : undefined;
    if (mergeResult) {
      await this.persistRuntime({
        mergeOutcome: mergeResult.mergeOutcome,
        ...(mergeResult.conflictFiles
          ? { conflictFiles: mergeResult.conflictFiles }
          : {}),
        ...(mergeResult.message ? { message: mergeResult.message } : {}),
        updatedAt: this.now(),
      });
    }
    if (keep) {
      await this.writeRecord(recordPath, {
        ...record,
        lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
        directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
        recoveryOutcome: WORKTREE_RECOVERY_OUTCOMES.NO_CHANGES,
        finalBranchTip: getManagedWorktreeWatermark(record),
      });
      await this.persistRuntime({
        lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
        landingOutcome: WORKTREE_LANDING_OUTCOMES.NO_CHANGES,
        directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
        finalBranchTip: getManagedWorktreeWatermark(record),
        changedFileCount: 0,
        updatedAt: this.now(),
      });
      return {
        landingOutcome: WORKTREE_LANDING_OUTCOMES.NO_CHANGES,
        ...(mergeResult ? { mergeOutcome: mergeResult.mergeOutcome } : {}),
        directoryOutcome: WORKTREE_DIRECTORY_OUTCOMES.KEPT,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
        branchName: info.branchName,
        ...(info.targetBranch ? { targetBranch: info.targetBranch } : {}),
      };
    }
    return this.removeAfterLanding(
      repositoryRoot,
      recordPath,
      {
        ...record,
        lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
        recoveryOutcome: WORKTREE_RECOVERY_OUTCOMES.NO_CHANGES,
        finalBranchTip: getManagedWorktreeWatermark(record),
      },
      info,
      WORKTREE_LANDING_OUTCOMES.NO_CHANGES,
      false,
      0,
      mergeResult
    );
  }

  private async removeAfterLanding(
    repositoryRoot: string,
    recordPath: string,
    record: ManagedWorktreeOwnershipRecord,
    info: WorktreeInfo,
    landingOutcome: WorktreeCompletionResult["landingOutcome"],
    autoCommitted: boolean,
    changedFileCount?: number,
    mergeResult?: WorktreeMergeResult
  ): Promise<WorktreeCompletionResult> {
    try {
      await this.removeCheckout(repositoryRoot, info.worktreePath);
    } catch (error) {
      const message = `Managed worktree removal failed: ${getErrorMessage(
        error
      )}`;
      await this.writeRecord(recordPath, {
        ...record,
        lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
        directoryState: WORKTREE_DIRECTORY_STATES.REMOVE_FAILED,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
      });
      await this.persistRuntime({
        lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
        landingOutcome,
        directoryState: WORKTREE_DIRECTORY_STATES.REMOVE_FAILED,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
        ...(mergeResult ? { mergeOutcome: mergeResult.mergeOutcome } : {}),
        ...(mergeResult?.conflictFiles
          ? { conflictFiles: mergeResult.conflictFiles }
          : {}),
        ...(mergeResult?.message ? { message: mergeResult.message } : {}),
        finalBranchTip: record.finalBranchTip,
        ...(changedFileCount !== undefined ? { changedFileCount } : {}),
        updatedAt: this.now(),
      });
      return {
        landingOutcome,
        directoryOutcome: WORKTREE_DIRECTORY_OUTCOMES.REMOVE_FAILED,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
        branchName: info.branchName,
        ...(info.targetBranch ? { targetBranch: info.targetBranch } : {}),
        ...(mergeResult ? { mergeOutcome: mergeResult.mergeOutcome } : {}),
        autoCommitted,
        ...(changedFileCount !== undefined ? { changedFileCount } : {}),
        ...(mergeResult?.conflictFiles
          ? { conflictFiles: mergeResult.conflictFiles }
          : {}),
        ...(mergeResult?.message ? { message: mergeResult.message } : {}),
        message,
      };
    }

    let branchState: WorktreeCompletionResult["branchState"] =
      WORKTREE_BRANCH_STATES.PRESENT;
    let message: string | undefined;
    if (landingOutcome === WORKTREE_LANDING_OUTCOMES.NO_CHANGES) {
      const branchTip = await this.tryResolveLocalBranch(
        repositoryRoot,
        info.branchName
      );
      // Settlement uses the per-attempt watermark above, but deletion must
      // stay gated on the original base so a landed append's branch survives.
      if (branchTip !== record.baseCommit) {
        branchState = branchTip
          ? WORKTREE_BRANCH_STATES.PRESENT
          : WORKTREE_BRANCH_STATES.MISSING;
        message =
          "Managed no-change branch changed before deletion; it was kept.";
      } else {
        try {
          await deleteLocalBranchIfTipMatches(
            repositoryRoot,
            info.branchName,
            record.baseCommit
          );
          branchState = WORKTREE_BRANCH_STATES.DELETED;
        } catch (error) {
          const currentTip = await this.tryResolveLocalBranch(
            repositoryRoot,
            info.branchName
          );
          if (currentTip && currentTip !== record.baseCommit) {
            message =
              "Managed no-change branch changed before deletion; it was kept.";
          } else if (!currentTip) {
            branchState = WORKTREE_BRANCH_STATES.MISSING;
          } else {
            message = `Managed no-change branch deletion failed: ${getErrorMessage(
              error
            )}`;
          }
        }
      }
    }

    const finalRecord: ManagedWorktreeOwnershipRecord = {
      ...record,
      lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
      directoryState: WORKTREE_DIRECTORY_STATES.REMOVED,
      branchState,
    };
    await this.writeRecord(recordPath, finalRecord);
    await this.persistRuntime({
      lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
      landingOutcome,
      directoryState: WORKTREE_DIRECTORY_STATES.REMOVED,
      branchState,
      ...(mergeResult ? { mergeOutcome: mergeResult.mergeOutcome } : {}),
      ...(mergeResult?.conflictFiles
        ? { conflictFiles: mergeResult.conflictFiles }
        : {}),
      ...(mergeResult?.message ? { message: mergeResult.message } : {}),
      finalBranchTip: record.finalBranchTip,
      ...(changedFileCount !== undefined ? { changedFileCount } : {}),
      updatedAt: this.now(),
    });

    if (
      landingOutcome === WORKTREE_LANDING_OUTCOMES.NO_CHANGES &&
      branchState === WORKTREE_BRANCH_STATES.DELETED
    ) {
      // The record is no longer needed only after both independent resources
      // are durably recorded as gone. A crash before this unlink leaves the
      // record as a safe reconciliation tombstone.
      await fs.unlink(recordPath).catch((error: unknown) => {
        if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
      });
    }

    return {
      landingOutcome,
      directoryOutcome: WORKTREE_DIRECTORY_OUTCOMES.REMOVED,
      branchState,
      branchName: info.branchName,
      ...(info.targetBranch ? { targetBranch: info.targetBranch } : {}),
      ...(mergeResult ? { mergeOutcome: mergeResult.mergeOutcome } : {}),
      autoCommitted,
      ...(changedFileCount !== undefined ? { changedFileCount } : {}),
      ...(mergeResult?.conflictFiles
        ? { conflictFiles: mergeResult.conflictFiles }
        : {}),
      ...(mergeResult?.message ? { message: mergeResult.message } : {}),
      ...(message ? { message } : {}),
    };
  }

  private async persistManagedSettlement(
    info: WorktreeInfo,
    patch: WorkingFileWorktreeRuntimePatch & {
      landingOutcome: WorktreeCompletionResult["landingOutcome"];
      message?: string;
    },
    git: GitLocationMemo
  ): Promise<void> {
    const { commonDirectory } = await this.resolveRepositoryContext(
      info.sourceCheckoutRoot,
      git
    );
    const recordPath = this.recordPath(commonDirectory, info.branchName);
    const record = await this.tryReadRecord(recordPath);
    if (record) {
      await this.writeRecord(recordPath, {
        ...record,
        lifecycleState:
          patch.lifecycleState ?? WORKTREE_LIFECYCLE_STATES.BLOCKED,
        directoryState:
          patch.directoryState ?? WORKTREE_DIRECTORY_STATES.PRESENT,
        branchState: patch.branchState ?? WORKTREE_BRANCH_STATES.PRESENT,
        ...(patch.finalBranchTip
          ? { finalBranchTip: patch.finalBranchTip }
          : {}),
      });
    }
    await this.persistRuntime({
      ...patch,
      updatedAt: this.now(),
    });
  }

  /**
   * Create or re-enter a managed worktree. The resolver and runner-lock hook
   * are intentionally before Git discovery so callers cannot accidentally
   * create a worktree for a draft or a merely viewed run.
   */
  public async ensureManagedWorktree(
    options: EnsureManagedWorktreeOptions
  ): Promise<ActiveWorktreeInfo> {
    const identity = options.resolveRun
      ? await options.resolveRun()
      : this.requireRunIdentity(options);
    await options.acquireRunnerLock?.(identity);

    const {
      repositoryRoot: sourceCheckoutRoot,
      commonDirectory,
      git,
    } = await this.resolveRepositoryContext(options.sourceCheckoutRoot);
    const repositoryInputs = await this.resolveExecutionInputs(
      sourceCheckoutRoot,
      options
    );

    const acquired = await withWorktreeMutationLock(
      commonDirectory,
      async () => {
        let records = await this.readRecords(commonDirectory);
        await this.reconcileBlockedManagedWorktrees(
          sourceCheckoutRoot,
          commonDirectory,
          records.filter(
            (record) =>
              !isNewerSchemaVersion(
                PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
                record.schemaVersion
              )
          )
        );
        records = await this.readRecords(commonDirectory);
        // The record, not the caller, owns the source checkout of a run it
        // already describes: a sub-workflow child branched from its parent's
        // worktree (D4b) is found by its identity even when it is continued
        // directly, with no parent link, from the main checkout.
        const existingRecord = records.find(
          (record) =>
            record.workflowKey === identity.workflowKey &&
            record.runRef === identity.runRef &&
            sameManagedChildPath(record.childPath, options.childPath)
        );
        const generatedBranchName = createManagedBranchName(
          options.workflowName ?? String(identity.workflowKey),
          identity.runRef
        );
        const branchName = existingRecord?.branchName ?? generatedBranchName;
        const entries = await listGitWorktrees(sourceCheckoutRoot);
        const existingCheckout = entries.find(
          (entry) => entry.branchName === branchName
        );
        const worktreePath =
          existingRecord?.worktreePath ??
          path.join(
            await this.resolveWorktreeRootFor(
              sourceCheckoutRoot,
              commonDirectory
            ),
            createWorktreeDirectoryName(
              options.workflowName ?? String(identity.workflowKey),
              commonDirectory,
              {
                kind: WORKTREE_IDENTITY_KINDS.MANAGED,
                workflowKey: identity.workflowKey,
                runRef: identity.runRef,
              }
            )
          );
        await this.assertManagedCheckoutUsable({
          commonDirectory,
          sourceCheckoutRoot,
          branchName,
          worktreePath,
          entries,
          existingRecord,
          existingCheckout,
        });
        await validateBranchName(branchName);

        const baseCommit =
          existingRecord?.baseCommit ??
          (await resolveCommit(
            sourceCheckoutRoot,
            options.base?.trim() || "HEAD"
          ));
        const targetBranch =
          existingRecord?.targetBranch ??
          options.targetBranch?.trim() ??
          (await currentBranch(sourceCheckoutRoot)) ??
          undefined;
        const sourceCheckoutDirty = existingRecord
          ? undefined
          : await hasUncommittedChanges(sourceCheckoutRoot);
        await this.assertManagedPathIsAvailable(
          sourceCheckoutRoot,
          worktreePath,
          existingCheckout?.worktreePath
        );
        const localBranchCommit = existingCheckout
          ? undefined
          : await this.tryResolveLocalBranch(sourceCheckoutRoot, branchName);
        if (localBranchCommit && !existingRecord) {
          throw new Error(
            `${WORKTREE_FAILURE_TEXT.BRANCH_COLLISION}: branch "${branchName}" exists without its ownership record.`
          );
        }

        const recordPath = this.recordPath(commonDirectory, branchName);
        const record: ManagedWorktreeOwnershipRecord = existingRecord ?? {
          schemaVersion: MANAGED_WORKTREE_RECORD_SCHEMA_VERSION,
          branchName,
          worktreePath,
          sourceCheckoutRoot,
          baseCommit,
          ...(targetBranch ? { targetBranch } : {}),
          lastVerifiedBranchTip: baseCommit,
          stateRoot: path.resolve(options.stateRoot),
          workflowKey: identity.workflowKey,
          runRef: identity.runRef,
          ...(options.childPath?.length
            ? { childPath: options.childPath }
            : {}),
          createdAt: this.now(),
          lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
          directoryState: WORKTREE_DIRECTORY_STATES.MISSING,
          branchState: WORKTREE_BRANCH_STATES.MISSING,
        };

        if (!existingRecord) {
          await this.writeRecord(recordPath, record);
        }

        const origin: WorktreeOrigin = existingRecord ? "recovered" : "created";
        let attached = existingCheckout;
        let directoryRecreated = false;
        if (!attached) {
          directoryRecreated = true;
          await addWorktree(sourceCheckoutRoot, worktreePath, {
            branchName,
            createBranch: !localBranchCommit,
            ...(localBranchCommit ? {} : { baseRef: baseCommit }),
          });
          attached = (await listGitWorktrees(sourceCheckoutRoot)).find(
            (entry) => entry.branchName === branchName
          );
          if (!attached) {
            throw new Error(
              `Git created managed worktree "${branchName}" but it was not discoverable afterward.`
            );
          }
        }
        if (!pathsEqual(attached.worktreePath, worktreePath)) {
          throw new Error(
            `Managed branch "${branchName}" was attached at an unexpected path.`
          );
        }

        const executionRoot = this.buildExecutionWorkspace(
          repositoryInputs,
          worktreePath,
          options
        ).executionRoot;
        await WorkspaceInitializer.initializeIfNeeded(executionRoot);
        const updatedRecord: ManagedWorktreeOwnershipRecord = {
          ...record,
          worktreePath,
          lifecycleState: WORKTREE_LIFECYCLE_STATES.READY,
          directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
          branchState: WORKTREE_BRANCH_STATES.PRESENT,
        };
        await this.writeRecord(recordPath, updatedRecord);

        return this.acquireManagedInfo({
          record: updatedRecord,
          recordPath,
          commonDirectory,
          repositoryInputs,
          origin,
          // The observed addWorktree call is authoritative: it proves this
          // invocation provisioned a directory. A recorded "removed" state is
          // corroboration for the normal append shape, but may be stale if the
          // checkout was retained, so it must not replace the observation.
          directoryRecreated,
          options,
          sourceCheckoutDirty,
          git,
        });
      }
    );
    return this.completeManagedInfo(acquired);
  }

  private async discoverRecoverableManagedWorktreesIn(
    { repositoryRoot: sourceCheckoutRoot, commonDirectory }: RepositoryContext,
    options: Omit<RecoverManagedWorktreeOptions, "branchName" | "acquireLease">
  ): Promise<WorktreeInfo[]> {
    const records = await this.readRecords(commonDirectory);
    const entries = await listGitWorktrees(sourceCheckoutRoot);
    const result: WorktreeInfo[] = [];
    for (const record of records) {
      if (
        isNewerSchemaVersion(
          PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
          record.schemaVersion
        )
      ) {
        continue;
      }
      if (
        !managedRecordDescendsFromCheckout(
          record,
          sourceCheckoutRoot,
          entries,
          records,
          false
        )
      ) {
        continue;
      }
      if (
        options.workflowKey !== undefined &&
        record.workflowKey !== options.workflowKey
      )
        continue;
      if (options.runRef !== undefined && record.runRef !== options.runRef)
        continue;
      const entry = entries.find((candidate) =>
        gitWorktreeEntryMatchesManagedRecord(candidate, record)
      );
      if (!entry || !(await this.pathExists(record.worktreePath))) continue;
      const lockInspection = await readWorkflowLockInspection(
        record.stateRoot,
        record.workflowKey
      );
      if (lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) continue;
      if (await this.hasLiveLease(record.worktreePath)) continue;
      result.push(
        await this.buildManagedInfoWithoutLease(
          record,
          { ...options, sourceCheckoutRoot },
          "recovered"
        )
      );
    }
    return result;
  }

  /**
   * Read-only activation discovery. Git's porcelain entry, ownership record,
   * lease owners, and prunable marker are returned together so callers can
   * render recovery warnings without guessing from branch names or paths.
   */
  public async discoverActivationState(
    options: Omit<RecoverManagedWorktreeOptions, "branchName" | "acquireLease">
  ): Promise<WorktreeActivationDiscovery> {
    const repository = await this.resolveRepositoryContext(
      options.sourceCheckoutRoot
    );
    const { repositoryRoot: sourceCheckoutRoot, commonDirectory } = repository;
    const [records, entries, recoverableManagedWorktrees] = await Promise.all([
      this.readRecords(commonDirectory),
      listGitWorktrees(sourceCheckoutRoot),
      this.discoverRecoverableManagedWorktreesIn(repository, {
        ...options,
        sourceCheckoutRoot,
      }),
    ]);

    const worktrees: WorktreeDiscoveryEntry[] = [];
    for (const entry of entries) {
      const ownership = records.find((record) =>
        gitWorktreeEntryIsRecordCheckout(entry, record)
      );
      const inspections = await ExecutionRootLeaseManager.inspectLeases(
        entry.worktreePath
      );
      const leaseOwners: ExecutionLeaseConflict[] = inspections
        .filter((inspection) => !inspection.stale)
        .map((inspection) => ({
          lease: inspection.lease,
          ageMs: inspection.ageMs,
          retryAction: "retry",
        }));
      worktrees.push({
        ...entry,
        managed: ownership !== undefined,
        inUse: leaseOwners.length > 0,
        leaseOwners,
        stale: Boolean(entry.prunableReason),
      });
    }

    const staleManagedWorktrees = records.filter((record) => {
      const entry = worktrees.find((candidate) =>
        gitWorktreeEntryMatchesManagedRecord(candidate, record)
      );
      return !entry || entry.stale;
    });

    const currentEntry = worktrees.find((entry) =>
      pathsEqual(entry.worktreePath, sourceCheckoutRoot)
    );
    const currentOwnership = records.find(
      (record) =>
        currentEntry?.managed === true &&
        gitWorktreeEntryIsRecordCheckout(currentEntry, record)
    );

    return {
      worktrees,
      recoverableManagedWorktrees,
      staleManagedWorktrees,
      currentManagedWorktree: currentOwnership
        ? {
            branchName: currentOwnership.branchName,
            worktreePath: currentOwnership.worktreePath,
            sourceCheckoutRoot: currentOwnership.sourceCheckoutRoot,
          }
        : undefined,
    };
  }

  /**
   * Read the settings-page management model. This method never mutates Git;
   * divergence is deliberately served from the process cache when available.
   */
  public async getManagementState(
    sourceCheckoutRoot: string
  ): Promise<WorktreeManagementState> {
    return this.getManagementStateIn(
      await this.resolveRepositoryContext(sourceCheckoutRoot)
    );
  }

  private async getManagementStateIn({
    repositoryRoot: sourceRoot,
    commonDirectory,
  }: RepositoryContext): Promise<WorktreeManagementState> {
    const [records, entries, sourceBranch] = await Promise.all([
      this.readRecords(commonDirectory),
      listGitWorktrees(sourceRoot),
      currentBranch(sourceRoot),
    ]);
    const sourceUpstream = sourceBranch
      ? await getBranchUpstream(sourceRoot, sourceBranch)
      : undefined;
    const now = this.now();
    const managedEntries: WorktreeManagementEntry[] = [];

    for (const entry of entries) {
      const record = records.find(
        (candidate) =>
          findGitWorktreeEntryForRecord(entries, candidate) === entry
      );
      const inspections = await ExecutionRootLeaseManager.inspectLeases(
        entry.worktreePath,
        now
      );
      const leaseOwners = inspections
        .filter((inspection) => !inspection.stale)
        .map((inspection) => ({
          lease: inspection.lease,
          ageMs: inspection.ageMs,
          retryAction: "retry" as const,
        }));
      const inUse = leaseOwners.length > 0;
      const branchName = record?.branchName ?? entry.branchName;
      const branchMatchesRecord =
        !record || entry.branchName === record.branchName;
      const directoryState = (await this.pathExists(entry.worktreePath))
        ? WORKTREE_DIRECTORY_STATES.PRESENT
        : record?.directoryState;
      const branchState =
        branchName && branchMatchesRecord
          ? (await localBranchExists(sourceRoot, branchName))
            ? WORKTREE_BRANCH_STATES.PRESENT
            : WORKTREE_BRANCH_STATES.MISSING
          : WORKTREE_BRANCH_STATES.MISSING;
      const divergence =
        !record && branchName
          ? WorktreeManager.namedDivergenceCache.get(
              this.divergenceCacheKey(sourceRoot, branchName)
            )
          : undefined;
      // Both are informational: a failure leaves the field out rather than
      // failing the whole management snapshot.
      const [workingTree, sourceComparison, upstream] = await Promise.all([
        directoryState === WORKTREE_DIRECTORY_STATES.PRESENT &&
        !entry.prunableReason
          ? getWorkingTreeCounts(entry.worktreePath).catch(() => undefined)
          : undefined,
        sourceBranch &&
        branchName &&
        branchState === WORKTREE_BRANCH_STATES.PRESENT &&
        !pathsEqual(entry.worktreePath, sourceRoot)
          ? getAheadBehind(
              sourceRoot,
              `refs/heads/${sourceBranch}`,
              `refs/heads/${branchName}`
            ).catch(() => undefined)
          : undefined,
        branchName && branchState === WORKTREE_BRANCH_STATES.PRESENT
          ? (async () => {
              const configured = await getBranchUpstreamStatus(
                sourceRoot,
                branchName
              ).catch(() => undefined);
              if (!configured) return undefined;
              if (configured.gone || configured.resolvable === false)
                return configured;
              const counts = await getAheadBehind(
                sourceRoot,
                configured.label,
                `refs/heads/${branchName}`
              ).catch(() => undefined);
              return counts ? { ...configured, ...counts } : configured;
            })()
          : undefined,
      ]);
      const createdAt = record?.createdAt;
      const branchCleanup = record
        ? isNewerSchemaVersion(
            PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
            record.schemaVersion
          )
          ? {
              eligible: false,
              reason: "A newer ctrlyoke owns this worktree record.",
            }
          : await this.getBranchCleanupEligibility(
              sourceRoot,
              record,
              entry,
              inUse
            )
        : { eligible: false, reason: "Only ctrlyoke-owned branches qualify." };
      managedEntries.push({
        worktreePath: entry.worktreePath,
        headCommit: entry.headCommit,
        ...(branchName ? { branchName } : {}),
        ownership: record ? "managed" : "user",
        ...(record?.lifecycleState
          ? { lifecycleState: record.lifecycleState }
          : {}),
        ...(directoryState ? { directoryState } : {}),
        branchState,
        ...(createdAt !== undefined
          ? { createdAt, ageMs: now - createdAt }
          : {}),
        inUse,
        leaseOwners,
        stale: Boolean(entry.prunableReason),
        ...(entry.prunableReason
          ? { prunableReason: entry.prunableReason }
          : {}),
        ...(record?.targetBranch ? { targetBranch: record.targetBranch } : {}),
        branchCleanupEligible: branchCleanup.eligible,
        ...(branchCleanup.reason
          ? { branchCleanupReason: branchCleanup.reason }
          : {}),
        ...(divergence ? { divergence } : {}),
        ...(workingTree ? { workingTree } : {}),
        ...(sourceComparison ? { sourceComparison } : {}),
        ...(upstream ? { upstream } : {}),
      });
    }

    const staleManagedRecords = records.filter(
      (record) => !findGitWorktreeEntryForRecord(entries, record)
    );

    for (const staleRecord of staleManagedRecords) {
      if (
        isNewerSchemaVersion(
          PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
          staleRecord.schemaVersion
        )
      ) {
        managedEntries.push({
          worktreePath: staleRecord.worktreePath,
          headCommit: staleRecord.lastVerifiedBranchTip,
          branchName: staleRecord.branchName,
          ownership: "managed",
          lifecycleState: staleRecord.lifecycleState,
          directoryState: staleRecord.directoryState,
          branchState: staleRecord.branchState,
          createdAt: staleRecord.createdAt,
          ageMs: now - staleRecord.createdAt,
          inUse: false,
          leaseOwners: [],
          stale: false,
          branchCleanupEligible: false,
          branchCleanupReason: "A newer ctrlyoke owns this worktree record.",
        });
        continue;
      }
      // A record lands here only when `listGitWorktrees` returned no matching
      // entry at all — i.e. Git's own admin dir for this worktree is gone.
      // (A merely-prunable worktree, whose admin dir survives but whose
      // directory is missing, is still enumerated by `git worktree list` and
      // was already pushed to `managedEntries` in the loop above.) With no
      // admin dir left, `git worktree repair` has nothing to reconnect this
      // path to and can never succeed here, regardless of whether a leftover
      // directory still happens to exist on disk (e.g. after a Windows file
      // lock left remove-behind files). Reconcile unconditionally on every
      // load/refresh so users never have to click a button just to make a
      // ghost entry disappear.
      const record = await this.markRecordDirectoryReconciled(
        sourceRoot,
        commonDirectory,
        staleRecord
      );
      if (record.branchState !== WORKTREE_BRANCH_STATES.PRESENT) {
        // Both resources this record tracked are gone; drop the tombstone so
        // it stops appearing forever. Best-effort — a failure just leaves it
        // for the next refresh to retry.
        await fs
          .unlink(this.recordPath(commonDirectory, record.branchName))
          .catch(() => undefined);
        continue;
      }
      const branchCleanup = await this.getBranchCleanupEligibility(
        sourceRoot,
        record,
        undefined,
        false
      );
      managedEntries.push({
        worktreePath: record.worktreePath,
        headCommit: record.lastVerifiedBranchTip,
        branchName: record.branchName,
        ownership: "managed",
        lifecycleState: record.lifecycleState,
        directoryState: record.directoryState,
        branchState: record.branchState,
        createdAt: record.createdAt,
        ageMs: now - record.createdAt,
        inUse: false,
        leaseOwners: [],
        stale: false,
        branchCleanupEligible: branchCleanup.eligible,
        ...(branchCleanup.reason
          ? { branchCleanupReason: branchCleanup.reason }
          : {}),
        ...(record.targetBranch ? { targetBranch: record.targetBranch } : {}),
      });
    }

    return {
      resolvedRoot: await this.resolveWorktreeRootFor(
        sourceRoot,
        commonDirectory
      ),
      sourceCheckoutRoot: sourceRoot,
      sourceCheckoutBranch: sourceBranch,
      ...(sourceUpstream ? { sourceCheckoutUpstream: sourceUpstream } : {}),
      entries: managedEntries,
      staleManagedRecords,
      generatedAt: now,
    };
  }

  /** Refresh named-branch divergence and return a new management snapshot. */
  public async refreshManagementState(
    sourceCheckoutRoot: string
  ): Promise<WorktreeManagementState> {
    const repository = await this.resolveRepositoryContext(sourceCheckoutRoot);
    return this.getManagementStateIn(repository);
  }

  /** Apply one explicitly requested management action after revalidation. */
  public async applyManagementAction(
    options: WorktreeManagementActionOptions
  ): Promise<void> {
    const { repositoryRoot: sourceRoot, commonDirectory } =
      await this.resolveRepositoryContext(options.sourceCheckoutRoot);
    if (
      (options.action === WORKTREE_MANAGEMENT_ACTIONS.FORCE_REMOVE ||
        (options.action === WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH &&
          options.confirmed)) &&
      options.confirmed !== true
    ) {
      throw new Error(
        "This destructive worktree action requires confirmation."
      );
    }
    if (options.action === WORKTREE_MANAGEMENT_ACTIONS.PRUNE) {
      const records = await this.readRecords(commonDirectory);
      const newerRecord = records.find((record) =>
        isNewerSchemaVersion(
          PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
          record.schemaVersion
        )
      );
      if (newerRecord) {
        assertWritableSchema(
          PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
          newerRecord,
          this.recordPath(commonDirectory, newerRecord.branchName)
        );
      }
      await pruneWorktrees(sourceRoot);
      return;
    }
    if (!options.worktreePath && !options.branchName) {
      throw new Error("A worktree or branch target is required.");
    }

    await withWorktreeMutationLock(commonDirectory, async () => {
      const records = await this.readRecords(commonDirectory);
      const record = records.find(
        (candidate) =>
          (options.branchName && candidate.branchName === options.branchName) ||
          (options.worktreePath &&
            pathsEqual(candidate.worktreePath, options.worktreePath))
      );
      if (!record) {
        throw new Error(
          "Only a valid ctrlyoke ownership record can be changed."
        );
      }
      assertWritableSchema(
        PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
        record,
        this.recordPath(commonDirectory, record.branchName)
      );
      if (options.action === WORKTREE_MANAGEMENT_ACTIONS.REPAIR) {
        if (!pathsEqual(record.worktreePath, options.worktreePath ?? "")) {
          throw new Error(
            "Targeted repair must name the recorded worktree path."
          );
        }
        await repairWorktree(sourceRoot, record.worktreePath);
        return;
      }

      const currentEntries = await listGitWorktrees(sourceRoot);
      const entry = findGitWorktreeEntryForRecord(currentEntries, record);
      const pathExists = await this.pathExists(record.worktreePath);
      const inspections = pathExists
        ? await ExecutionRootLeaseManager.inspectLeases(record.worktreePath)
        : [];
      const liveLease = inspections.find((inspection) => !inspection.stale);
      if (liveLease) {
        const owner = liveLease.lease;
        throw new Error(
          `Worktree is in use by workflow ${owner.workflowKey}, run ${owner.runRef}.`
        );
      }

      if (
        options.action === WORKTREE_MANAGEMENT_ACTIONS.REMOVE ||
        options.action === WORKTREE_MANAGEMENT_ACTIONS.FORCE_REMOVE
      ) {
        if (!entry) {
          // Git has already fully forgotten this worktree — it is absent
          // from `git worktree list` entirely, not merely prunable. There is
          // no admin dir left for `git worktree repair` to reconnect this
          // path to, so repair can never succeed here; the stale ownership
          // record is what "Remove"/"Force remove" must clear instead. A
          // leftover directory can still exist on disk (e.g. remove-behind
          // files from a Windows file lock during a prior removal); clear it
          // best-effort rather than leaving it for a repair action that can
          // never resolve it.
          if (await this.pathExists(record.worktreePath)) {
            await fs.rm(record.worktreePath, { recursive: true, force: true });
          }
          await this.markRecordDirectoryReconciled(
            sourceRoot,
            commonDirectory,
            record
          );
          return;
        }
        await this.removeCheckout(
          sourceRoot,
          record.worktreePath,
          options.action === WORKTREE_MANAGEMENT_ACTIONS.FORCE_REMOVE
        );
        await this.writeRecord(
          this.recordPath(commonDirectory, record.branchName),
          {
            ...record,
            lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
            directoryState: WORKTREE_DIRECTORY_STATES.REMOVED,
          }
        );
        return;
      }

      if (options.action === WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH) {
        if (entry) throw new Error("A checked-out branch cannot be deleted.");
        const lockInspection = await readWorkflowLockInspection(
          record.stateRoot,
          record.workflowKey
        );
        if (lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) {
          throw new Error("The managed run is still live or recoverable.");
        }
        const currentTip = await this.tryResolveLocalBranch(
          sourceRoot,
          record.branchName
        );
        if (!currentTip) {
          // Branch is already gone — deleted outside ctrlyoke, or a prior
          // cleanup attempt that deleted it on the Git side but failed
          // before the record could be written. Nothing left to delete;
          // reconcile the tombstone so it stops appearing.
          await this.writeRecord(
            this.recordPath(commonDirectory, record.branchName),
            { ...record, branchState: WORKTREE_BRANCH_STATES.DELETED }
          );
          return;
        }
        // Cleanup stays strict: a post-settlement tip change is unowned history.
        if (currentTip !== record.lastVerifiedBranchTip) {
          throw new Error(
            "The branch tip changed outside ctrlyoke; refusing cleanup."
          );
        }
        const eligible = await this.getBranchCleanupEligibility(
          sourceRoot,
          record,
          undefined,
          false
        );
        if (!eligible.eligible && options.confirmed !== true) {
          throw new Error(
            `${eligible.reason ?? "Branch is not provably merged."} Confirm explicit deletion to continue.`
          );
        }
        await deleteLocalBranch(
          sourceRoot,
          record.branchName,
          eligible.eligible || options.confirmed === true
        );
        await this.writeRecord(
          this.recordPath(commonDirectory, record.branchName),
          { ...record, branchState: WORKTREE_BRANCH_STATES.DELETED }
        );
      }
    });
  }

  /**
   * Mark a managed record's directory as reconciled-removed once Git has
   * fully forgotten the worktree (absent from `git worktree list`, not
   * merely prunable) and nothing remains on disk. Callers must have already
   * confirmed the directory is gone — this performs no existence check of
   * its own, since the two call sites (an explicit Remove action, and the
   * automatic sweep in `getManagementState`) need different behavior when
   * the directory is still ambiguous.
   */
  private async markRecordDirectoryReconciled(
    sourceRoot: string,
    commonDirectory: string,
    record: ManagedWorktreeOwnershipRecord
  ): Promise<ManagedWorktreeOwnershipRecord> {
    const survivingBranchTip = await this.tryResolveLocalBranch(
      sourceRoot,
      record.branchName
    );
    const branchState: ManagedWorktreeOwnershipRecord["branchState"] =
      survivingBranchTip
        ? WORKTREE_BRANCH_STATES.PRESENT
        : WORKTREE_BRANCH_STATES.MISSING;
    if (
      record.directoryState === WORKTREE_DIRECTORY_STATES.REMOVED &&
      record.branchState === branchState
    ) {
      // Already reconciled and nothing changed since — skip the redundant
      // write. Branch state is still re-checked above on every call so a
      // branch deleted after the worktree was reconciled (outside ctrlyoke,
      // or by a cleanup action that succeeded on Git but didn't persist)
      // is caught on the next refresh instead of leaving a stale "present"
      // tombstone that can never be swept up.
      return record;
    }
    const updated: ManagedWorktreeOwnershipRecord = {
      ...record,
      lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
      directoryState: WORKTREE_DIRECTORY_STATES.REMOVED,
      branchState,
    };
    await this.writeRecord(
      this.recordPath(commonDirectory, record.branchName),
      updated
    );
    return updated;
  }

  /**
   * Resolve a named branch, attaching or creating its linked checkout as
   * necessary. The returned lease must be released by the execution owner.
   */
  public async resolveNamedWorktree(
    options: ResolveNamedWorktreeOptions
  ): Promise<ActiveWorktreeInfo> {
    // A named-directory switch takes the directory's lease before mutating it. Until
    // that lease is handed to the normal lease path below, any failure must
    // release it, or the directory stays locked for the rest of the session.
    const pending: { directoryLease?: ExecutionLeaseHandle } = {};
    try {
      return await this.resolveNamedWorktreeWith(options, pending);
    } catch (error) {
      await pending.directoryLease?.release().catch(() => undefined);
      throw error;
    }
  }

  private async resolveNamedWorktreeWith(
    options: ResolveNamedWorktreeOptions,
    pending: { directoryLease?: ExecutionLeaseHandle }
  ): Promise<ActiveWorktreeInfo> {
    const branchName = normalizeNamedWorktreeBranch(options.branchName);
    if (!branchName) throw new Error("Named worktree mode requires a branch.");

    const {
      repositoryRoot: sourceCheckoutRoot,
      commonDirectory,
      git,
    } = await this.resolveRepositoryContext(options.sourceCheckoutRoot);
    const repositoryInputs = await this.resolveExecutionInputs(
      sourceCheckoutRoot,
      options
    );
    await validateBranchName(branchName);
    const initialEntries = await listGitWorktrees(sourceCheckoutRoot);
    let initialBranchCheckout = initialEntries.find(
      (entry) => entry.branchName === branchName
    );

    if (
      initialBranchCheckout &&
      pathsEqual(initialBranchCheckout.worktreePath, sourceCheckoutRoot)
    ) {
      throw new Error(
        `Named branch "${branchName}" is already checked out in the initiating source checkout.`
      );
    }

    const root =
      initialBranchCheckout && !options.directory
        ? undefined
        : await this.resolveWorktreeRootResolutionFor(
            sourceCheckoutRoot,
            commonDirectory
          );
    let namedDirectoryPath: string | undefined;
    let previousBranch: string | undefined;
    let directoryLease: ExecutionLeaseHandle | undefined;
    if (options.directory) {
      const resolvedDirectory = await resolveWorktreeDirectory(
        sourceCheckoutRoot,
        options.directory,
        initialEntries,
        commonDirectory,
        root!
      );
      namedDirectoryPath =
        resolvedDirectory.kind === WORKTREE_DIRECTORY_KINDS.EXISTING
          ? resolvedDirectory.entry.worktreePath
          : resolvedDirectory.path;
      if (
        initialBranchCheckout &&
        !pathsEqual(initialBranchCheckout.worktreePath, namedDirectoryPath)
      ) {
        throw new Error(
          worktreeDirectoryBlockers.branchElsewhere(
            branchName,
            options.directory,
            initialBranchCheckout.worktreePath
          )
        );
      }
      if (
        resolvedDirectory.kind === WORKTREE_DIRECTORY_KINDS.EXISTING &&
        resolvedDirectory.entry.branchName !== branchName
      ) {
        const executionRoot = path.resolve(
          namedDirectoryPath,
          path.relative(sourceCheckoutRoot, repositoryInputs.executionRoot)
        );
        directoryLease = await this.leaseManager.acquire(
          {
            mode: "exclusive-worktree",
            stateRoot: options.stateRoot,
            executionRoot,
            workflowKey: options.workflowKey,
            runRef: options.runRef,
            runner: options.runner ?? "vscode",
            instanceId: options.instanceId ?? crypto.randomUUID(),
          },
          git
        );
        try {
          await withWorktreeMutationLock(commonDirectory, async () => {
            const entries = await listGitWorktrees(sourceCheckoutRoot);
            const liveDirectory = entries.find((entry) =>
              pathsEqual(entry.worktreePath, namedDirectoryPath!)
            );
            if (!liveDirectory)
              throw new Error(
                `Directory "${options.directory}" is no longer registered.`
              );
            const operation = await hasGitOperationInProgress(
              namedDirectoryPath!
            );
            if (operation)
              throw new Error(
                worktreeDirectoryBlockers.operation(
                  options.directory!,
                  "operation"
                )
              );
            const current = liveDirectory.branchName ?? "detached HEAD";
            if (await hasUncommittedChanges(namedDirectoryPath!))
              throw new Error(
                worktreeDirectoryBlockers.dirty(options.directory!, current)
              );
            if (
              liveDirectory.branchName &&
              (await this.readRecords(commonDirectory)).some(
                (record) => record.branchName === liveDirectory.branchName
              )
            ) {
              throw new Error(
                `Directory "${options.directory}" holds managed branch "${liveDirectory.branchName}".`
              );
            }
            const elsewhere = entries.find(
              (entry) =>
                entry.branchName === branchName &&
                !pathsEqual(entry.worktreePath, namedDirectoryPath!)
            );
            if (elsewhere)
              throw new Error(
                worktreeDirectoryBlockers.branchElsewhere(
                  branchName,
                  options.directory!,
                  elsewhere.worktreePath
                )
              );
            previousBranch = liveDirectory.branchName ?? undefined;
            const localCommit = await this.tryResolveLocalBranch(
              sourceCheckoutRoot,
              branchName
            );
            const baseCommit =
              localCommit ??
              (await resolveCommit(
                sourceCheckoutRoot,
                options.base?.trim() || "HEAD"
              ));
            await switchBranch(
              namedDirectoryPath!,
              branchName,
              localCommit ? {} : { createFrom: baseCommit }
            );
            initialBranchCheckout = (
              await listGitWorktrees(sourceCheckoutRoot)
            ).find((entry) => entry.branchName === branchName);
          });
        } catch (error) {
          await directoryLease.release();
          throw error;
        }
        pending.directoryLease = directoryLease;
      }
    }
    const existingLocalBranchCommit = initialBranchCheckout
      ? undefined
      : await this.tryResolveLocalBranch(sourceCheckoutRoot, branchName);
    const capturedBase = initialBranchCheckout
      ? initialBranchCheckout.headCommit
      : (existingLocalBranchCommit ??
        (await resolveCommit(
          sourceCheckoutRoot,
          options.base?.trim() || "HEAD"
        )));

    let origin: WorktreeOrigin = initialBranchCheckout
      ? "discovered"
      : "created";
    if (directoryLease) origin = "discovered";
    let worktreePath =
      namedDirectoryPath ?? initialBranchCheckout?.worktreePath;
    const needsProvisioning =
      !worktreePath ||
      (options.directory !== undefined &&
        !initialEntries.some((entry) =>
          pathsEqual(entry.worktreePath, worktreePath!)
        ));
    if (needsProvisioning && namedDirectoryPath === undefined) {
      worktreePath = path.join(
        root!.root,
        createWorktreeDirectoryName(branchName, commonDirectory, {
          kind: WORKTREE_IDENTITY_KINDS.NAMED,
          branchRef: branchName,
        })
      );
    }

    const provisioningRuntime: WorkingFileWorktreeRuntimePatch = {
      ...this.buildRuntime(repositoryInputs, branchName, worktreePath!),
      ...(options.directory !== undefined
        ? { directory: options.directory }
        : {}),
      ...(previousBranch !== undefined ? { previousBranch } : {}),
      origin,
      lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
      directoryState: needsProvisioning
        ? WORKTREE_DIRECTORY_STATES.MISSING
        : WORKTREE_DIRECTORY_STATES.PRESENT,
      branchState: initialBranchCheckout
        ? WORKTREE_BRANCH_STATES.PRESENT
        : WORKTREE_BRANCH_STATES.MISSING,
      baseCommit: capturedBase,
    };
    // Creating a checkout is a side effect the run file must know about before
    // it happens. Attaching to an existing one is not, so its runtime waits for
    // the lease: a continue that cannot get the lease must leave the run file's
    // previous worktree record untouched rather than claim a new provisioning.
    if (needsProvisioning) {
      const pathCollision = initialEntries.find((entry) =>
        pathsEqual(entry.worktreePath, worktreePath!)
      );
      if (pathCollision && pathCollision.branchName !== branchName) {
        throw new Error(
          worktreeDirectoryBlockers.pathCollision(
            worktreePath!,
            pathCollision.branchName ?? "detached HEAD",
            branchName
          )
        );
      }
      await this.persistRuntime(provisioningRuntime);
      const mutation = await withWorktreeMutationLock(
        commonDirectory,
        async () => {
          const entries = await listGitWorktrees(sourceCheckoutRoot);
          const discovered = entries.find(
            (entry) => entry.branchName === branchName
          );
          if (discovered) {
            if (pathsEqual(discovered.worktreePath, sourceCheckoutRoot)) {
              throw new Error(
                `Named branch "${branchName}" is already checked out in the initiating source checkout.`
              );
            }
            if (
              options.directory !== undefined &&
              !pathsEqual(discovered.worktreePath, worktreePath!)
            ) {
              throw new Error(
                worktreeDirectoryBlockers.branchElsewhere(
                  branchName,
                  options.directory,
                  discovered.worktreePath
                )
              );
            }
            return { entry: discovered, created: false };
          }

          const localBranchCommit = await this.tryResolveLocalBranch(
            sourceCheckoutRoot,
            branchName
          );
          const collision = entries.find((entry) =>
            pathsEqual(entry.worktreePath, worktreePath!)
          );
          if (collision && collision.branchName !== branchName) {
            throw new Error(
              worktreeDirectoryBlockers.pathCollision(
                worktreePath!,
                collision.branchName ?? "detached HEAD",
                branchName
              )
            );
          }
          await addWorktree(sourceCheckoutRoot, worktreePath!, {
            branchName,
            ...(localBranchCommit
              ? { createBranch: false }
              : { createBranch: true, baseRef: capturedBase }),
          });
          const attached = (await listGitWorktrees(sourceCheckoutRoot)).find(
            (entry) => entry.branchName === branchName
          );
          if (!attached) {
            throw new Error(
              `Git created named worktree "${branchName}" but it was not discoverable afterward.`
            );
          }
          return { entry: attached, created: true };
        }
      );

      worktreePath = mutation.entry.worktreePath;
      origin = mutation.created ? "created" : "discovered";
    }

    if (!worktreePath) {
      throw new Error(`Named worktree "${branchName}" could not be resolved.`);
    }
    const executionCheckoutRoot = worktreePath;
    const namedSetupRecordPath = this.recordPath(
      commonDirectory,
      executionCheckoutRoot,
      "named-worktrees"
    );
    const namedSetupRecord =
      await this.tryReadNamedSetupRecord(namedSetupRecordPath);
    if (
      namedSetupRecord &&
      isNewerSchemaVersion(
        PERSISTED_STORES.NAMED_WORKTREE_SETUP,
        namedSetupRecord.schemaVersion
      ) &&
      options.setup?.trim()
    ) {
      assertWritableSchema(
        PERSISTED_STORES.NAMED_WORKTREE_SETUP,
        namedSetupRecord,
        namedSetupRecordPath
      );
    }
    const mapSourcePath = (sourcePath: string): string =>
      path.resolve(
        executionCheckoutRoot,
        path.relative(sourceCheckoutRoot, sourcePath)
      );
    const executionRoot = mapSourcePath(repositoryInputs.executionRoot);
    if (
      namedSetupRecord &&
      namedSetupRecord.setupOutcome !== WORKTREE_SETUP_OUTCOMES.SUCCEEDED &&
      !options.setup?.trim()
    ) {
      throw new Error(
        `Named worktree setup is ${namedSetupRecord.setupOutcome}; a setup command is required to re-provision it.`
      );
    }
    await WorkspaceInitializer.initializeIfNeeded(executionRoot);
    const dirty = await hasUncommittedChanges(executionCheckoutRoot);
    const baseCommit = await resolveCommit(executionCheckoutRoot, "HEAD");
    const comparisonBaseLabel = options.base?.trim();
    let comparisonBaseCommit: string | undefined;
    if (comparisonBaseLabel) {
      try {
        comparisonBaseCommit = await resolveCommit(
          executionCheckoutRoot,
          comparisonBaseLabel
        );
        void getAheadBehind(
          executionCheckoutRoot,
          comparisonBaseCommit,
          `refs/heads/${branchName}`
        )
          .then((counts) => {
            WorktreeManager.namedDivergenceCache.set(
              this.divergenceCacheKey(sourceCheckoutRoot, branchName),
              {
                comparisonLabel: comparisonBaseLabel,
                comparisonCommit: comparisonBaseCommit!,
                ...counts,
                calculatedAt: this.now(),
              }
            );
          })
          .catch(() => undefined);
      } catch {
        // A missing configured comparison base is informational only.
        WorktreeManager.namedDivergenceCache.delete(
          this.divergenceCacheKey(sourceCheckoutRoot, branchName)
        );
      }
    } else {
      WorktreeManager.namedDivergenceCache.delete(
        this.divergenceCacheKey(sourceCheckoutRoot, branchName)
      );
    }
    const mappedNamedWorkspaceRoots = repositoryInputs.namedWorkspaceRoots.map(
      (rootEntry) => ({
        ...rootEntry,
        fsPath: mapSourcePath(rootEntry.fsPath),
      })
    );
    const executionWorkspace: ExecutionWorkspace = {
      stateRoot: options.stateRoot,
      executionRoot,
      sourceCheckoutRoot,
      executionCheckoutRoot,
      workspaceRoots: dedupePaths([
        executionRoot,
        ...repositoryInputs.workspaceRoots.map((sourceRoot) =>
          mapSourcePath(sourceRoot)
        ),
      ]),
      namedWorkspaceRoots: mappedNamedWorkspaceRoots,
      approvedExternalRoots: repositoryInputs.approvedExternalRoots,
      ...(options.worktree ? { worktree: options.worktree } : {}),
    };

    let lease: ExecutionLeaseHandle;
    try {
      pending.directoryLease = undefined;
      lease =
        directoryLease ??
        (await this.leaseManager.acquire(
          {
            mode: "exclusive-worktree",
            stateRoot: options.stateRoot,
            executionRoot: executionWorkspace.executionRoot,
            workflowKey: options.workflowKey,
            runRef: options.runRef,
            runner: options.runner ?? "vscode",
            instanceId: options.instanceId ?? crypto.randomUUID(),
          },
          git
        ));
    } catch (error) {
      if (needsProvisioning) {
        // The checkout now exists; record that instead of "missing".
        await this.persistRuntime({
          lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
          directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
          branchState: WORKTREE_BRANCH_STATES.PRESENT,
        }).catch(() => undefined);
      }
      throw error;
    }
    if (!needsProvisioning) {
      try {
        await this.persistRuntime(provisioningRuntime);
      } catch (error) {
        await lease.release();
        throw error;
      }
    }

    let runtimeTrust: RuntimeTrustedRootHandle;
    try {
      runtimeTrust = await runtimeTrustedRootRegistry.register({
        rootPath: executionCheckoutRoot,
        repositoryRoot: sourceCheckoutRoot,
        ownerToken: options.instanceId,
        git,
      });
    } catch (error) {
      await lease.release();
      throw error;
    }

    // A named worktree outlives its runs, and pulls or merges between them
    // change what setup (typically `npm ci`) installs, so setup runs at the
    // start of every run. Only a resume or continuation of the run whose setup
    // already succeeded skips it. A checkout this call created is unprovisioned
    // by definition, so it runs setup even when a record survives from a
    // previous checkout at the same path: named worktree paths are derived
    // deterministically from the branch, so removing and recreating one reuses
    // the earlier record's key.
    const setupSucceededForThisRun =
      namedSetupRecord?.setupOutcome === WORKTREE_SETUP_OUTCOMES.SUCCEEDED &&
      namedSetupRecord.workflowKey === options.workflowKey &&
      namedSetupRecord.runRef === options.runRef;
    const shouldRunSetup =
      Boolean(options.setup?.trim()) &&
      (origin === WORKTREE_ORIGINS.CREATED || !setupSucceededForThisRun);
    let setupOutcome: WorktreeInfo["setupOutcome"] = options.setup?.trim()
      ? namedSetupRecord?.setupOutcome
      : undefined;
    const writeSetupRecord = (outcome: NamedWorktreeSetupOutcome) =>
      this.writeNamedSetupRecord(namedSetupRecordPath, {
        worktreePath: executionCheckoutRoot,
        setupOutcome: outcome,
        workflowKey: options.workflowKey,
        runRef: options.runRef,
      });
    if (shouldRunSetup) {
      setupOutcome = "pending";
      await writeSetupRecord(setupOutcome);
      await this.persistRuntime({
        lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
        directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
        setupOutcome,
        updatedAt: this.now(),
      });
      try {
        setupOutcome = "running";
        await writeSetupRecord(setupOutcome);
        await this.persistRuntime({
          lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
          directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
          branchState: WORKTREE_BRANCH_STATES.PRESENT,
          setupOutcome,
          updatedAt: this.now(),
        });
        await this.runSetup(
          executionCheckoutRoot,
          options.setup!,
          options.vars,
          options.setupAttemptIndex ?? 0,
          options.worktreeSetupRunner,
          options.reportUnresolvedVariables
        );
        setupOutcome = "succeeded";
        await writeSetupRecord(setupOutcome);
      } catch (error) {
        setupOutcome = "failed";
        await writeSetupRecord(setupOutcome);
        await this.persistRuntime({
          lifecycleState: WORKTREE_LIFECYCLE_STATES.BLOCKED,
          directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
          branchState: WORKTREE_BRANCH_STATES.PRESENT,
          setupOutcome,
          dirty: await hasUncommittedChanges(executionCheckoutRoot).catch(
            () => undefined
          ),
          updatedAt: this.now(),
        });
        runtimeTrust.release();
        await lease.release();
        throw new WorktreeSetupError(executionCheckoutRoot, error);
      }
    }

    const info: ActiveWorktreeInfo = {
      mode: "named",
      origin,
      lifecycleOwner: WORKTREE_LIFECYCLE_OWNERS.USER,
      branchName,
      worktreePath: executionCheckoutRoot,
      sourceCheckoutRoot,
      baseCommit,
      ...(comparisonBaseLabel && comparisonBaseCommit
        ? { comparisonBaseLabel, comparisonBaseCommit }
        : {}),
      workflowKey: options.workflowKey,
      runRef: options.runRef,
      createdAt: this.now(),
      executionWorkspace,
      dirty,
      lease,
      runtimeTrust,
      setupOutcome,
    };

    await this.persistRuntime({
      ...this.buildRuntime(repositoryInputs, branchName, executionCheckoutRoot),
      origin,
      lifecycleState: WORKTREE_LIFECYCLE_STATES.READY,
      directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
      branchState: WORKTREE_BRANCH_STATES.PRESENT,
      baseCommit,
      dirty,
      ...(comparisonBaseLabel && comparisonBaseCommit
        ? { comparisonBaseLabel, comparisonBaseCommit }
        : {}),
      ...(setupOutcome ? { setupOutcome } : {}),
    });
    return info;
  }

  /** Release process-session trust after the run/session is no longer loaded. */
  public releaseRuntimeTrust(info: WorktreeInfo): void {
    info.runtimeTrust?.release();
  }

  private async runSetup(
    executionRoot: string,
    setup: string,
    vars: Record<string, string> | undefined,
    attemptIndex: number,
    setupRunner?: WorktreeSetupRunner,
    reportUnresolvedVariables?: (placeholders: readonly string[]) => void
  ): Promise<void> {
    const unresolved = VarSubstitutor.findUnresolvedVariables(
      setup,
      vars ?? {},
      false
    );
    if (unresolved.length > 0) {
      reportUnresolvedVariables?.(unresolved);
    }
    const command = VarSubstitutor.substitute(setup, vars ?? {}, false);
    const result = await (setupRunner ?? this.worktreeSetupRunner).run({
      executionRoot,
      command,
      vars,
      timeoutMs: ConfigurationUtils.getScriptTimeoutMs(),
      attemptIndex,
    });
    if (!result.success) {
      throw new Error(
        result.error ||
          result.stderr ||
          `Setup exited with code ${result.exitCode ?? "unknown"}`
      );
    }
  }

  private requireRunIdentity(options: EnsureManagedWorktreeOptions): {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  } {
    if (!options.workflowKey || !options.runRef) {
      throw new Error(
        "Managed worktree execution requires a promoted workflowKey and runRef."
      );
    }
    return { workflowKey: options.workflowKey, runRef: options.runRef };
  }

  private recordPath(
    commonDirectory: string,
    key: string,
    store: "managed-worktrees" | "named-worktrees" = "managed-worktrees"
  ): string {
    const recordKey =
      store === "managed-worktrees"
        ? normalizeBranchName(key)
        : path.resolve(key);
    const keyHash = crypto
      .createHash("sha256")
      .update(recordKey, "utf8")
      .digest("hex");
    return path.join(commonDirectory, "ctrlyoke", store, `${keyHash}.json`);
  }

  private async readRecords(
    commonDirectory: string
  ): Promise<ManagedWorktreeOwnershipRecord[]> {
    const directory = path.join(
      commonDirectory,
      "ctrlyoke",
      "managed-worktrees"
    );
    let entries: import("fs").Dirent[];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return [];
      throw error;
    }
    const records: ManagedWorktreeOwnershipRecord[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const record = await this.tryReadRecord(path.join(directory, entry.name));
      if (record) records.push(record);
    }
    return records;
  }

  private async tryReadRecord(
    recordPath: string
  ): Promise<ManagedWorktreeOwnershipRecord | undefined> {
    return this.tryReadJsonRecord<ManagedWorktreeOwnershipRecord>(
      recordPath,
      PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
      (parsed) => {
        if (
          readSchemaVersion(parsed) === undefined ||
          typeof parsed.branchName !== "string" ||
          typeof parsed.worktreePath !== "string" ||
          typeof parsed.sourceCheckoutRoot !== "string" ||
          typeof parsed.baseCommit !== "string" ||
          typeof parsed.lastVerifiedBranchTip !== "string" ||
          typeof parsed.stateRoot !== "string" ||
          typeof parsed.workflowKey !== "string" ||
          typeof parsed.runRef !== "string" ||
          typeof parsed.createdAt !== "number" ||
          (parsed.setupOutcome !== undefined &&
            parsed.setupOutcome !== WORKTREE_SETUP_OUTCOMES.SUCCEEDED &&
            parsed.setupOutcome !== WORKTREE_SETUP_OUTCOMES.FAILED) ||
          !parsed.lifecycleState ||
          !parsed.directoryState ||
          !parsed.branchState
        ) {
          return undefined;
        }
        return parsed as ManagedWorktreeOwnershipRecord;
      }
    );
  }

  private async tryReadNamedSetupRecord(
    recordPath: string
  ): Promise<NamedWorktreeSetupRecord | undefined> {
    return this.tryReadJsonRecord<NamedWorktreeSetupRecord>(
      recordPath,
      PERSISTED_STORES.NAMED_WORKTREE_SETUP,
      (parsed) => {
        if (
          readSchemaVersion(parsed) === undefined ||
          typeof parsed.worktreePath !== "string" ||
          (parsed.setupOutcome !== WORKTREE_SETUP_OUTCOMES.PENDING &&
            parsed.setupOutcome !== WORKTREE_SETUP_OUTCOMES.RUNNING &&
            parsed.setupOutcome !== WORKTREE_SETUP_OUTCOMES.SUCCEEDED &&
            parsed.setupOutcome !== WORKTREE_SETUP_OUTCOMES.FAILED) ||
          typeof parsed.updatedAt !== "number"
        ) {
          return undefined;
        }
        return parsed as NamedWorktreeSetupRecord;
      }
    );
  }

  private async tryReadJsonRecord<T>(
    recordPath: string,
    store:
      | typeof PERSISTED_STORES.MANAGED_WORKTREE_RECORD
      | typeof PERSISTED_STORES.NAMED_WORKTREE_SETUP,
    validate: (parsed: Partial<T>) => T | undefined
  ): Promise<T | undefined> {
    try {
      const parsed = JSON.parse(
        await fs.readFile(recordPath, "utf8")
      ) as Partial<T>;
      const version = readSchemaVersion(parsed);
      if (isNewerSchemaVersion(store, version)) {
        return validate(parsed);
      }
      return validate(migrateToCurrent(store, parsed).doc as Partial<T>);
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return undefined;
      // A partially written/corrupt record is not ownership or setup evidence.
      return undefined;
    }
  }

  private async writeNamedSetupRecord(
    recordPath: string,
    record: Omit<NamedWorktreeSetupRecord, "schemaVersion" | "updatedAt">
  ): Promise<void> {
    await this.writeRecord(recordPath, {
      schemaVersion: NAMED_WORKTREE_SETUP_RECORD_SCHEMA_VERSION,
      ...record,
      updatedAt: this.now(),
    });
  }

  private async writeRecord(
    recordPath: string,
    record: ManagedWorktreeOwnershipRecord | NamedWorktreeSetupRecord
  ): Promise<void> {
    const store =
      "branchName" in record
        ? PERSISTED_STORES.MANAGED_WORKTREE_RECORD
        : PERSISTED_STORES.NAMED_WORKTREE_SETUP;
    try {
      const current = JSON.parse(
        await fs.readFile(recordPath, "utf8")
      ) as unknown;
      assertWritableSchema(store, current, recordPath);
    } catch (error) {
      if (
        !hasErrnoCode(error, NODE_ERROR_CODES.ENOENT) &&
        !(error instanceof SyntaxError)
      ) {
        throw error;
      }
    }
    await fs.mkdir(path.dirname(recordPath), { recursive: true });
    await writeFileAtomic(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  }

  protected listManagedWorktrees(
    repositoryRoot: string
  ): Promise<GitWorktreeEntry[]> {
    return listGitWorktrees(repositoryRoot);
  }

  /**
   * Read-only validation shared by `ensureManagedWorktree` and
   * `previewManagedWorktreeForContinuation`. Throws the exact refusal the real
   * command raises when a managed record or checkout cannot be used.
   */
  private async assertManagedCheckoutUsable(options: {
    commonDirectory: string;
    sourceCheckoutRoot: string;
    branchName: string;
    worktreePath: string;
    entries: readonly GitWorktreeEntry[];
    existingRecord?: ManagedWorktreeOwnershipRecord;
    existingCheckout?: GitWorktreeEntry;
  }): Promise<void> {
    const {
      commonDirectory,
      sourceCheckoutRoot,
      branchName,
      worktreePath,
      entries,
      existingRecord,
      existingCheckout,
    } = options;
    if (existingRecord) {
      assertWritableSchema(
        PERSISTED_STORES.MANAGED_WORKTREE_RECORD,
        existingRecord,
        this.recordPath(commonDirectory, existingRecord.branchName)
      );
      assertRecordedSourceCheckoutExists(existingRecord, entries);
    }
    if (
      existingCheckout &&
      (pathsEqual(existingCheckout.worktreePath, sourceCheckoutRoot) ||
        (existingRecord !== undefined &&
          pathsEqual(
            existingCheckout.worktreePath,
            existingRecord.sourceCheckoutRoot
          )))
    ) {
      throw new Error(
        `Managed branch "${branchName}" is already checked out in the source checkout.`
      );
    }
    if (
      existingCheckout &&
      !(await this.pathExists(existingCheckout.worktreePath))
    ) {
      throw new Error(
        `Managed branch "${branchName}" has a stale Git worktree entry at "${existingCheckout.worktreePath}"; explicit repair is required.`
      );
    }
    if (
      existingCheckout &&
      !pathsEqual(existingCheckout.worktreePath, worktreePath)
    ) {
      throw new Error(
        `Managed branch "${branchName}" is checked out at an unexpected path.`
      );
    }
  }

  /**
   * Read-only verdict on a path a managed worktree is about to be created at.
   * `assertManagedPathIsAvailable` acts on it and `continue --dry-run` reports
   * it, so the preview cannot disagree with the real check.
   */
  public async classifyManagedPath(
    repositoryRoot: string,
    worktreePath: string
  ): Promise<ManagedPathVerdict> {
    try {
      const stats = await fs.lstat(worktreePath);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        return {
          kind: MANAGED_PATH_VERDICTS.NOT_A_DIRECTORY,
          message: `${WORKTREE_FAILURE_TEXT.PATH_NOT_AVAILABLE}: ${worktreePath}`,
        };
      }
      const registeredWorktree = (
        await this.listManagedWorktrees(repositoryRoot)
      ).some((entry) => pathsEqual(entry.worktreePath, worktreePath));
      if (registeredWorktree) {
        return {
          kind: MANAGED_PATH_VERDICTS.REGISTERED,
          message: `${WORKTREE_FAILURE_TEXT.PATH_COLLISION}: ${worktreePath}`,
        };
      }
      const entries = await fs.readdir(worktreePath, { withFileTypes: true });
      if (
        entries.length > 0 &&
        (await this.containsOnlyManagedRuntimeLeftovers(worktreePath, entries))
      ) {
        return { kind: MANAGED_PATH_VERDICTS.RUNTIME_LEFTOVERS };
      }
      const names = entries.slice(0, 10).map((entry) => entry.name);
      const listed = names.length ? names.join(", ") : "(empty directory)";
      const more =
        entries.length > names.length
          ? `, and ${entries.length - names.length} more`
          : "";
      return {
        kind: MANAGED_PATH_VERDICTS.OCCUPIED,
        message: `${WORKTREE_FAILURE_TEXT.PATH_COLLISION}: ${worktreePath}. Top-level entries: ${listed}${more}. Remove the directory and continue again.`,
      };
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        return { kind: MANAGED_PATH_VERDICTS.FREE };
      }
      throw error;
    }
  }

  private async assertManagedPathIsAvailable(
    repositoryRoot: string,
    worktreePath: string,
    expectedPath?: string
  ): Promise<void> {
    if (expectedPath && pathsEqual(worktreePath, expectedPath)) return;
    const verdict = await this.classifyManagedPath(
      repositoryRoot,
      worktreePath
    );
    if (verdict.kind === MANAGED_PATH_VERDICTS.FREE) return;
    if (verdict.kind !== MANAGED_PATH_VERDICTS.RUNTIME_LEFTOVERS) {
      throw new Error(verdict.message);
    }
    try {
      for (const relativePath of MANAGED_WORKTREE_RUNTIME_LEFTOVER_PATHS) {
        await fs.rm(path.join(worktreePath, relativePath), {
          recursive: true,
          force: true,
        });
      }
      await fs.rmdir(path.join(worktreePath, ".ctrlyoke")).catch((error) => {
        if (
          !hasErrnoCode(error, NODE_ERROR_CODES.ENOENT) &&
          !hasErrnoCode(error, NODE_ERROR_CODES.ENOTEMPTY)
        ) {
          throw error;
        }
      });
      await fs.rmdir(worktreePath);
      Log.info(
        `[WorktreeManager] Removed runtime leftovers at managed worktree path ${worktreePath}`
      );
    } catch (error) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
    }
  }

  /**
   * What continuing would do with the managed worktree of one run (or child),
   * decided from the ownership record and Git's worktree list. Changes
   * nothing: no lease, no record write, no `git worktree` mutation, and
   * `status` runs with `--no-optional-locks` so it does not refresh the index.
   */
  public async previewManagedWorktreeForContinuation(options: {
    sourceCheckoutRoot: string;
    workflowKey: WorkflowKey;
    runRef: RunRef;
    childPath?: ChildRunPath;
  }): Promise<ManagedWorktreePreview> {
    const { repositoryRoot, commonDirectory } =
      await this.resolveRepositoryContext(options.sourceCheckoutRoot);
    const record = (await this.readRecords(commonDirectory)).find(
      (candidate) =>
        candidate.workflowKey === options.workflowKey &&
        candidate.runRef === options.runRef &&
        sameManagedChildPath(candidate.childPath, options.childPath)
    );
    if (!record) {
      return { disposition: MANAGED_WORKTREE_DISPOSITIONS.CREATED };
    }
    const base = {
      worktreePath: record.worktreePath,
      branchName: record.branchName,
    };
    const entries = await listGitWorktrees(repositoryRoot);
    const checkout = entries.find(
      (entry) => entry.branchName === record.branchName
    );
    try {
      await this.assertManagedCheckoutUsable({
        commonDirectory,
        sourceCheckoutRoot: repositoryRoot,
        branchName: record.branchName,
        worktreePath: record.worktreePath,
        entries,
        existingRecord: record,
        existingCheckout: checkout,
      });
    } catch (error) {
      const reused =
        checkout !== undefined &&
        pathsEqual(checkout.worktreePath, record.worktreePath) &&
        (await this.pathExists(checkout.worktreePath));
      return {
        ...base,
        disposition: reused
          ? MANAGED_WORKTREE_DISPOSITIONS.REUSED
          : MANAGED_WORKTREE_DISPOSITIONS.RECREATED,
        ...(reused
          ? {}
          : {
              branchPresent:
                (await this.tryResolveLocalBranch(
                  repositoryRoot,
                  record.branchName
                )) !== undefined,
            }),
        problem: getErrorMessage(error),
      };
    }
    if (checkout) {
      return {
        ...base,
        disposition: MANAGED_WORKTREE_DISPOSITIONS.REUSED,
        hasUncommittedChanges: await hasUncommittedChangesReadOnly(
          checkout.worktreePath
        ),
      };
    }
    const branchPresent =
      (await this.tryResolveLocalBranch(repositoryRoot, record.branchName)) !==
      undefined;
    const verdict = await this.classifyManagedPath(
      repositoryRoot,
      record.worktreePath
    );
    return {
      ...base,
      disposition: MANAGED_WORKTREE_DISPOSITIONS.RECREATED,
      branchPresent,
      ...(verdict.kind !== MANAGED_PATH_VERDICTS.FREE &&
      verdict.kind !== MANAGED_PATH_VERDICTS.RUNTIME_LEFTOVERS
        ? { problem: verdict.message }
        : {}),
    };
  }

  private async containsOnlyManagedRuntimeLeftovers(
    root: string,
    entries: import("fs").Dirent[],
    parentRelativePath = ""
  ): Promise<boolean> {
    for (const entry of entries) {
      const relativePath = parentRelativePath
        ? `${parentRelativePath}/${entry.name}`
        : entry.name;
      const allowedPath = MANAGED_WORKTREE_RUNTIME_LEFTOVER_PATHS.some(
        (allowed) => allowed === relativePath
      );
      const allowedParent = MANAGED_WORKTREE_RUNTIME_LEFTOVER_PATHS.some(
        (allowed) => allowed.startsWith(`${relativePath}/`)
      );
      const withinAllowedPath = MANAGED_WORKTREE_RUNTIME_LEFTOVER_PATHS.some(
        (allowed) => relativePath.startsWith(`${allowed}/`)
      );
      if (!allowedPath && !allowedParent && !withinAllowedPath) return false;
      if (entry.isSymbolicLink()) return false;
      // An allowed directory (or its parent, such as `.ctrlyoke`) must really
      // be a directory: a same-named file is user content, not a leftover.
      if ((allowedPath || allowedParent) && !entry.isDirectory()) return false;
      if (entry.isDirectory()) {
        const childPath = path.join(root, relativePath);
        if (
          !(await this.containsOnlyManagedRuntimeLeftovers(
            root,
            await fs.readdir(childPath, { withFileTypes: true }),
            relativePath
          ))
        ) {
          return false;
        }
      } else if (!entry.isFile()) {
        return false;
      }
    }
    return true;
  }

  /**
   * Remove a linked checkout, then drop the coordination board and execution
   * leases Git left orphaned in the common dir. Every managed removal goes
   * through here so no path forgets the second half.
   */
  private async removeCheckout(
    repositoryRoot: string,
    worktreePath: string,
    force = false
  ): Promise<void> {
    // Language servers for the worktree run inside it until its release settles.
    await runtimeTrustedRootRegistry.whenReleaseWorkSettles();
    await removeWorktree(repositoryRoot, worktreePath, force);
    await sweepOrphanedScopeStorage(repositoryRoot);
  }

  private async pathExists(candidate: string): Promise<boolean> {
    try {
      await fs.access(candidate);
      return true;
    } catch {
      return false;
    }
  }

  private async hasLiveLease(executionRoot: string): Promise<boolean> {
    const inspections =
      await ExecutionRootLeaseManager.inspectLeases(executionRoot);
    return inspections.some((inspection) => !inspection.stale);
  }

  /**
   * The ensure options a discovered record resolves its execution inputs
   * with. Inputs come from the discovering checkout: a child's record names
   * its parent's worktree (D4b), which may be gone, while the caller's
   * workspace folders are in its own checkout. Every checkout of a
   * repository has the same layout, so the execution workspace maps the same.
   */
  private recoveryAsResolveOptions(
    record: ManagedWorktreeOwnershipRecord,
    options: RecoverManagedWorktreeOptions
  ): EnsureManagedWorktreeOptions {
    const namedWorkspaceRoots = options.namedWorkspaceRoots ?? [
      { name: "repository", fsPath: options.sourceCheckoutRoot },
    ];
    return {
      sourceCheckoutRoot: options.sourceCheckoutRoot,
      stateRoot: options.stateRoot ?? record.stateRoot,
      workspaceRoots: options.workspaceRoots,
      namedWorkspaceRoots,
      approvedExternalRoots: options.approvedExternalRoots,
      additionalRoots: options.additionalRoots,
      additionalTrustedRoots: options.additionalTrustedRoots,
      workflowKey: record.workflowKey,
      runRef: record.runRef,
      ...(record.childPath?.length ? { childPath: record.childPath } : {}),
      runner: options.runner ?? "vscode",
      instanceId: options.instanceId,
      targetBranch: record.targetBranch,
    };
  }

  /**
   * Reclaim failed managed setup attempts when a managed run is retried or a
   * durable record is explicitly recovered. The failed checkout remains
   * inspectable until that trigger, but it must not become permanent state.
   *
   * This method is called while the repository mutation lock is held. It only
   * considers records that explicitly identify a failed setup, checks the
   * worktree lease before removal, and unlinks the ownership record last.
   */
  private async reconcileBlockedManagedWorktrees(
    repositoryRoot: string,
    commonDirectory: string,
    records: readonly ManagedWorktreeOwnershipRecord[]
  ): Promise<void> {
    const failedSetups = records.filter(
      (record) =>
        record.lifecycleState === WORKTREE_LIFECYCLE_STATES.BLOCKED &&
        record.setupOutcome === WORKTREE_SETUP_OUTCOMES.FAILED
    );
    if (failedSetups.length === 0) return;

    let entries = await listGitWorktrees(repositoryRoot);
    const candidates = failedSetups.filter((record) =>
      managedRecordDescendsFromCheckout(
        record,
        repositoryRoot,
        entries,
        records,
        true
      )
    );
    for (const record of candidates) {
      const liveLease = (
        await ExecutionRootLeaseManager.inspectLeases(record.worktreePath)
      ).some((inspection) => !inspection.stale);
      if (liveLease) continue;

      const entry = entries.find((candidate) =>
        gitWorktreeEntryIsRecordCheckout(candidate, record)
      );
      const unexpectedEntry = entries.find(
        (candidate) => candidate.branchName === record.branchName
      );
      if (unexpectedEntry && !entry) continue;

      if (entry) {
        try {
          // A failed setup may have left ignored or untracked output behind.
          // The ownership record and the absence of a live lease authorize
          // removing this managed checkout on the retry/recovery trigger.
          await this.removeCheckout(repositoryRoot, record.worktreePath, true);
        } catch {
          continue;
        }
        entries = await listGitWorktrees(repositoryRoot);
        if (
          entries.some(
            (candidate) => candidate.branchName === record.branchName
          )
        ) {
          continue;
        }
      } else if (await this.pathExists(record.worktreePath)) {
        // A directory without its matching Git admin entry needs explicit
        // repair; never remove an ambiguous path during reconciliation.
        continue;
      }

      const branchTip = await this.tryResolveLocalBranch(
        repositoryRoot,
        record.branchName
      );
      let branchState: ManagedWorktreeOwnershipRecord["branchState"] =
        WORKTREE_BRANCH_STATES.MISSING;
      if (branchTip) {
        // A changed watermark is evidence that ctrlyoke landed or otherwise
        // verified commits on this branch. Keep it even though setup failed.
        // Setup recovery may delete only the original, still-untouched branch.
        const branchIsUntouched =
          branchTip === record.lastVerifiedBranchTip &&
          getManagedWorktreeWatermark(record) === record.baseCommit;
        if (branchIsUntouched) {
          try {
            await deleteLocalBranchIfTipMatches(
              repositoryRoot,
              record.branchName,
              branchTip
            );
            branchState = WORKTREE_BRANCH_STATES.DELETED;
          } catch {
            branchState = WORKTREE_BRANCH_STATES.PRESENT;
          }
        } else {
          branchState = WORKTREE_BRANCH_STATES.PRESENT;
        }
      }

      const recordPath = this.recordPath(commonDirectory, record.branchName);
      const reconciledRecord: ManagedWorktreeOwnershipRecord = {
        ...record,
        lifecycleState: WORKTREE_LIFECYCLE_STATES.SETTLED,
        directoryState: WORKTREE_DIRECTORY_STATES.REMOVED,
        branchState,
      };
      await this.writeRecord(recordPath, reconciledRecord);

      if (
        branchState === WORKTREE_BRANCH_STATES.DELETED ||
        branchState === WORKTREE_BRANCH_STATES.MISSING
      ) {
        // Keep the record as a tombstone until both independently-owned
        // resources have been observed gone. A crash before this unlink is
        // therefore safe to reconcile again.
        await fs.unlink(recordPath).catch((error: unknown) => {
          if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
        });
      }
    }
  }

  private async buildManagedInfoWithoutLease(
    record: ManagedWorktreeOwnershipRecord,
    options: RecoverManagedWorktreeOptions,
    origin: WorktreeOrigin
  ): Promise<WorktreeInfo> {
    const resolvedOptions = this.recoveryAsResolveOptions(record, options);
    const inputs = await this.resolveExecutionInputs(
      resolvedOptions.sourceCheckoutRoot,
      resolvedOptions
    );
    const executionWorkspace = this.buildExecutionWorkspace(
      inputs,
      record.worktreePath,
      resolvedOptions
    );
    return {
      mode: WORKTREE_MODES.MANAGED,
      origin,
      lifecycleOwner: WORKTREE_LIFECYCLE_OWNERS.CTRLYOKE,
      branchName: record.branchName,
      worktreePath: record.worktreePath,
      sourceCheckoutRoot: record.sourceCheckoutRoot,
      baseCommit: record.baseCommit,
      targetBranch: record.targetBranch,
      workflowKey: record.workflowKey,
      runRef: record.runRef,
      ...(options.workflowName ? { workflowName: options.workflowName } : {}),
      createdAt: record.createdAt,
      executionWorkspace,
      dirty: false,
      ...(record.recoveryOutcome
        ? { recoveryOutcome: record.recoveryOutcome }
        : {}),
    };
  }

  private async acquireManagedInfo(
    args: ManagedInfoAcquisitionArgs
  ): Promise<AcquiredManagedInfo> {
    const executionWorkspace = this.buildExecutionWorkspace(
      args.repositoryInputs,
      args.record.worktreePath,
      args.options
    );
    const lease = await this.leaseManager.acquire(
      {
        mode: "exclusive-worktree",
        stateRoot: args.record.stateRoot,
        executionRoot: executionWorkspace.executionRoot,
        workflowKey: args.record.workflowKey,
        runRef: args.record.runRef,
        runner: args.options.runner ?? "vscode",
        instanceId: args.options.instanceId ?? crypto.randomUUID(),
      },
      args.git
    );
    let runtimeTrust: RuntimeTrustedRootHandle;
    try {
      runtimeTrust = await runtimeTrustedRootRegistry.register({
        rootPath: args.record.worktreePath,
        repositoryRoot: args.record.sourceCheckoutRoot,
        ownerToken: args.options.instanceId,
        git: args.git,
      });
    } catch (error) {
      await lease.release();
      throw error;
    }
    const shouldRunSetup =
      Boolean(args.options.setup?.trim()) &&
      (args.origin === WORKTREE_ORIGINS.CREATED || args.directoryRecreated);
    return {
      args,
      executionWorkspace,
      lease,
      runtimeTrust,
      shouldRunSetup,
    };
  }

  private async completeManagedInfo(
    acquired: AcquiredManagedInfo
  ): Promise<ActiveWorktreeInfo> {
    const { args, executionWorkspace, lease, runtimeTrust, shouldRunSetup } =
      acquired;
    let setupOutcome: WorktreeInfo["setupOutcome"];
    let completed = false;
    try {
      if (shouldRunSetup) {
        setupOutcome = "pending";
        await this.persistRuntime({
          lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
          directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
          branchState: WORKTREE_BRANCH_STATES.PRESENT,
          setupOutcome,
          updatedAt: this.now(),
        });
        setupOutcome = "running";
        await this.persistRuntime({
          lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
          directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
          branchState: WORKTREE_BRANCH_STATES.PRESENT,
          setupOutcome,
          updatedAt: this.now(),
        });
        try {
          // Recreated managed directories omit ignored dependencies and caches,
          // so setup must remain idempotent as append continuations re-provision.
          await this.runSetup(
            args.record.worktreePath,
            args.options.setup!,
            args.options.vars,
            args.options.setupAttemptIndex ?? 0,
            args.options.worktreeSetupRunner,
            args.options.reportUnresolvedVariables
          );
          setupOutcome = "succeeded";
        } catch (error) {
          setupOutcome = "failed";
          const setupError = new WorktreeSetupError(
            args.record.worktreePath,
            error
          );
          try {
            await withWorktreeMutationLock(
              args.commonDirectory,
              async () => {
                await this.writeRecord(args.recordPath, {
                  ...args.record,
                  lifecycleState: WORKTREE_LIFECYCLE_STATES.BLOCKED,
                  directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
                  branchState: WORKTREE_BRANCH_STATES.PRESENT,
                  setupOutcome: WORKTREE_SETUP_OUTCOMES.FAILED,
                });
              },
              { timeoutMs: POST_SETUP_RECORD_LOCK_TIMEOUT_MS }
            );
          } catch (recordError) {
            Log.error(
              `Failed to persist failed setup record for ${args.record.worktreePath}`,
              recordError
            );
          }
          let dirty: boolean | undefined;
          try {
            dirty = await hasUncommittedChanges(args.record.worktreePath);
          } catch (dirtyError) {
            Log.error(
              `Failed to inspect worktree after setup failure at ${args.record.worktreePath}`,
              dirtyError
            );
          }
          try {
            await this.persistRuntime({
              lifecycleState: WORKTREE_LIFECYCLE_STATES.BLOCKED,
              directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
              branchState: WORKTREE_BRANCH_STATES.PRESENT,
              setupOutcome,
              dirty,
              updatedAt: this.now(),
            });
          } catch (runtimeError) {
            Log.error(
              `Failed to persist setup failure runtime state for ${args.record.worktreePath}`,
              runtimeError
            );
          }
          throw setupError;
        }
      }
      const readyRecord: ManagedWorktreeOwnershipRecord = {
        ...args.record,
        lifecycleState: WORKTREE_LIFECYCLE_STATES.READY,
        directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
      };
      delete readyRecord.recoveryOutcome;
      if (
        setupOutcome === WORKTREE_SETUP_OUTCOMES.SUCCEEDED ||
        setupOutcome === WORKTREE_SETUP_OUTCOMES.FAILED
      ) {
        readyRecord.setupOutcome = setupOutcome;
      } else {
        delete readyRecord.setupOutcome;
      }
      await withWorktreeMutationLock(
        args.commonDirectory,
        async () => {
          await this.writeRecord(args.recordPath, readyRecord);
        },
        { timeoutMs: POST_SETUP_RECORD_LOCK_TIMEOUT_MS }
      );
      const dirty = await hasUncommittedChanges(args.record.worktreePath);
      const info: ActiveWorktreeInfo = {
        mode: WORKTREE_MODES.MANAGED,
        origin: args.origin,
        lifecycleOwner: WORKTREE_LIFECYCLE_OWNERS.CTRLYOKE,
        branchName: args.record.branchName,
        worktreePath: args.record.worktreePath,
        sourceCheckoutRoot: args.record.sourceCheckoutRoot,
        baseCommit: args.record.baseCommit,
        ...(args.sourceCheckoutDirty !== undefined
          ? { sourceCheckoutDirty: args.sourceCheckoutDirty }
          : {}),
        targetBranch: args.record.targetBranch,
        workflowKey: args.record.workflowKey,
        runRef: args.record.runRef,
        ...(args.options.workflowName
          ? { workflowName: args.options.workflowName }
          : {}),
        ...(args.options.delegationChain?.length
          ? { delegationChain: [...args.options.delegationChain] }
          : {}),
        createdAt: args.record.createdAt,
        executionWorkspace,
        dirty,
        lease,
        runtimeTrust,
        ...(setupOutcome ? { setupOutcome } : {}),
      };
      await this.persistRuntime({
        schemaVersion: 1,
        mode: WORKTREE_MODES.MANAGED,
        origin: args.origin,
        branchName: args.record.branchName,
        worktreePath: args.record.worktreePath,
        executionRoot: executionWorkspace.executionRoot,
        executionCheckoutRoot: args.record.worktreePath,
        sourceCheckoutRoot: args.record.sourceCheckoutRoot,
        namedWorkspaceRoots: [...executionWorkspace.namedWorkspaceRoots],
        baseCommit: args.record.baseCommit,
        ...(args.sourceCheckoutDirty !== undefined
          ? { sourceCheckoutDirty: args.sourceCheckoutDirty }
          : {}),
        ...(args.record.targetBranch
          ? { targetBranch: args.record.targetBranch }
          : {}),
        lifecycleOwner: WORKTREE_LIFECYCLE_OWNERS.CTRLYOKE,
        lifecycleState: WORKTREE_LIFECYCLE_STATES.READY,
        directoryState: WORKTREE_DIRECTORY_STATES.PRESENT,
        branchState: WORKTREE_BRANCH_STATES.PRESENT,
        dirty,
        ...(setupOutcome ? { setupOutcome } : {}),
      });
      completed = true;
      return info;
    } finally {
      if (!completed) {
        try {
          runtimeTrust.release();
        } catch (error) {
          Log.error(
            `Failed to release runtime trust after managed worktree setup at ${args.record.worktreePath}`,
            error
          );
        }
        try {
          await lease.release();
        } catch (error) {
          Log.error(
            `Failed to release execution lease after managed worktree setup at ${args.record.worktreePath}`,
            error
          );
        }
      }
    }
  }

  private buildExecutionWorkspace(
    inputs: ResolvedRepositoryInputs,
    executionCheckoutRoot: string,
    options: { stateRoot: string; worktree?: WorktreeResolution }
  ): ExecutionWorkspace {
    const mapSourcePath = (sourcePath: string): string =>
      path.resolve(
        executionCheckoutRoot,
        path.relative(inputs.sourceCheckoutRoot, sourcePath)
      );
    const executionRoot = mapSourcePath(inputs.executionRoot);
    return {
      stateRoot: path.resolve(options.stateRoot),
      executionRoot,
      executionCheckoutRoot,
      sourceCheckoutRoot: inputs.sourceCheckoutRoot,
      workspaceRoots: dedupePaths([
        executionRoot,
        ...inputs.workspaceRoots.map((sourceRoot) => mapSourcePath(sourceRoot)),
      ]),
      namedWorkspaceRoots: inputs.namedWorkspaceRoots.map((rootEntry) => ({
        ...rootEntry,
        fsPath: mapSourcePath(rootEntry.fsPath),
      })),
      approvedExternalRoots: inputs.approvedExternalRoots,
      ...(options.worktree ? { worktree: options.worktree } : {}),
    };
  }

  /**
   * Ask Git once per operation where the repository lives. Every public
   * operation that needs the repository calls this first and passes the
   * returned `git` to anything else it asks Git about; see `GitLocationMemo`
   * for why this is per operation rather than a cache on the manager.
   */
  private async resolveRepositoryContext(
    sourceCheckoutRoot: string,
    git: GitLocationMemo = new GitLocationMemo()
  ): Promise<RepositoryContext> {
    const repositoryRoot = await this.requireRepositoryRoot(
      sourceCheckoutRoot,
      git
    );
    const commonDirectory = await this.requireCommonDirectory(
      repositoryRoot,
      git
    );
    return { repositoryRoot, commonDirectory, git };
  }

  private async requireRepositoryRoot(
    sourceCheckoutRoot: string,
    git: GitLocationLookup
  ): Promise<string> {
    const root = await git.repoToplevel(sourceCheckoutRoot);
    if (!root) {
      throw new Error(
        `Cannot resolve a Git repository for ${sourceCheckoutRoot}.`
      );
    }
    return path.resolve(root);
  }

  private async requireCommonDirectory(
    repositoryRoot: string,
    git: GitLocationLookup
  ): Promise<string> {
    const common = await git.gitCommonDir(repositoryRoot);
    if (!common)
      throw new Error("Cannot resolve the repository Git common directory.");
    return common;
  }

  private async tryResolveLocalBranch(
    repositoryRoot: string,
    branchName: string
  ): Promise<string | undefined> {
    try {
      return await resolveCommit(repositoryRoot, `refs/heads/${branchName}`);
    } catch {
      return undefined;
    }
  }

  private divergenceCacheKey(sourceRoot: string, branchName: string): string {
    return `${path.resolve(sourceRoot)}\0${branchName}`;
  }

  private async getBranchCleanupEligibility(
    sourceRoot: string,
    record: ManagedWorktreeOwnershipRecord,
    entry: GitWorktreeEntry | undefined,
    inUse: boolean
  ): Promise<{ eligible: boolean; reason?: string }> {
    if (entry) return { eligible: false, reason: "Branch is checked out." };
    if (inUse) return { eligible: false, reason: "Worktree has a live lease." };
    if (!record.targetBranch) {
      return {
        eligible: false,
        reason: "The ownership record has no recorded target branch.",
      };
    }
    const lockInspection = await readWorkflowLockInspection(
      record.stateRoot,
      record.workflowKey
    );
    if (lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) {
      return {
        eligible: false,
        reason: "The managed run is live or recoverable.",
      };
    }
    let currentTip: string;
    try {
      currentTip = await resolveCommit(
        sourceRoot,
        `refs/heads/${record.branchName}`
      );
    } catch {
      return {
        eligible: false,
        reason: "The recorded branch no longer exists.",
      };
    }
    // Cleanup eligibility is evaluated after settlement and requires the exact landed tip.
    if (currentTip !== record.lastVerifiedBranchTip) {
      return {
        eligible: false,
        reason: "The branch tip changed outside ctrlyoke.",
      };
    }
    if (
      !(await isCommitAncestor(
        sourceRoot,
        `refs/heads/${record.branchName}`,
        record.targetBranch
      ))
    ) {
      return {
        eligible: false,
        reason: `The branch is not proven merged into ${record.targetBranch}.`,
      };
    }
    return { eligible: true };
  }

  private async resolveExecutionInputs(
    sourceCheckoutRoot: string,
    options: {
      stateRoot: string;
      namedWorkspaceRoots: readonly ResolverWorkspaceFolder[];
      workspaceRoots?: readonly string[];
      workspaceCheckoutRoot?: string;
      approvedExternalRoots?: readonly string[];
      additionalRoots?: readonly string[];
      additionalTrustedRoots?: readonly string[];
    }
  ): Promise<ResolvedRepositoryInputs> {
    const sourceRoot =
      await resolveThroughNearestExistingAncestor(sourceCheckoutRoot);
    const toSourcePath = await this.workspaceToSourcePathMapper(
      options.workspaceCheckoutRoot,
      sourceRoot
    );
    const stateRoot = toSourcePath(
      await resolveThroughNearestExistingAncestor(options.stateRoot)
    );
    const namedWorkspaceRoots: ResolverWorkspaceFolder[] = [];
    for (const root of options.namedWorkspaceRoots) {
      const resolvedRoot = toSourcePath(
        await resolveThroughNearestExistingAncestor(root.fsPath)
      );
      if (!isPathWithinDirectory(resolvedRoot, sourceRoot)) {
        throw new Error(
          `Named workspace root is outside the source checkout and cannot be mapped: ${root.fsPath}`
        );
      }
      namedWorkspaceRoots.push({ ...root, fsPath: resolvedRoot });
    }

    const repositoryWorkspaceRoots: string[] = [];
    for (const workspaceRoot of options.workspaceRoots ?? [
      ...namedWorkspaceRoots.map((root) => root.fsPath),
    ]) {
      const resolvedRoot = toSourcePath(
        await resolveThroughNearestExistingAncestor(workspaceRoot)
      );
      if (isPathWithinDirectory(resolvedRoot, sourceRoot)) {
        repositoryWorkspaceRoots.push(resolvedRoot);
      } else if (!pathsEqual(resolvedRoot, stateRoot)) {
        throw new Error(
          `Workspace root is outside the source checkout and cannot be mapped: ${workspaceRoot}`
        );
      }
    }

    const trustRoots = dedupePaths([
      ...(options.approvedExternalRoots ?? []),
      ...(options.additionalRoots ?? []),
      ...(options.additionalTrustedRoots ?? []),
    ]);
    for (const trustRoot of trustRoots) {
      const resolvedTrustRoot =
        await resolveThroughNearestExistingAncestor(trustRoot);
      if (pathsOverlap(resolvedTrustRoot, sourceRoot)) {
        throw new Error(
          `Trusted or additional root overlaps the source checkout and is not allowed in worktree mode: ${trustRoot}`
        );
      }
    }

    const executionRoot = isPathWithinDirectory(stateRoot, sourceRoot)
      ? path.resolve(sourceRoot, path.relative(sourceRoot, stateRoot))
      : sourceRoot;

    return {
      sourceCheckoutRoot: sourceRoot,
      namedWorkspaceRoots,
      workspaceRoots: dedupePaths(repositoryWorkspaceRoots),
      approvedExternalRoots: dedupePaths(options.approvedExternalRoots ?? []),
      executionRoot,
    };
  }

  /**
   * Map a path in `workspaceCheckoutRoot` to the same repository-relative
   * path in `sourceRoot` (D4b). Identity when there is no workspace checkout,
   * when it is the source checkout, or for a path outside it.
   */
  private async workspaceToSourcePathMapper(
    workspaceCheckoutRoot: string | undefined,
    sourceRoot: string
  ): Promise<(resolvedPath: string) => string> {
    if (!workspaceCheckoutRoot) return (resolvedPath) => resolvedPath;
    const workspaceRoot = await resolveThroughNearestExistingAncestor(
      await this.requireRepositoryRoot(
        workspaceCheckoutRoot,
        new GitLocationMemo()
      )
    );
    if (pathsEqual(workspaceRoot, sourceRoot)) {
      return (resolvedPath) => resolvedPath;
    }
    return (resolvedPath) =>
      isPathWithinDirectory(resolvedPath, workspaceRoot)
        ? path.resolve(sourceRoot, path.relative(workspaceRoot, resolvedPath))
        : resolvedPath;
  }

  private buildRuntime(
    inputs: ResolvedRepositoryInputs,
    branchName: string,
    worktreePath: string,
    origin: WorktreeOrigin = "created"
  ): WorkingFileWorktreeRuntimePatch {
    return {
      schemaVersion: 1,
      mode: "named",
      origin,
      branchName,
      worktreePath,
      executionRoot: path.resolve(
        worktreePath,
        path.relative(inputs.sourceCheckoutRoot, inputs.executionRoot)
      ),
      executionCheckoutRoot: worktreePath,
      sourceCheckoutRoot: inputs.sourceCheckoutRoot,
      namedWorkspaceRoots: inputs.namedWorkspaceRoots.map((root) => ({
        ...root,
        fsPath: path.resolve(
          worktreePath,
          path.relative(inputs.sourceCheckoutRoot, root.fsPath)
        ),
      })),
      baseCommit: "",
      lifecycleOwner: WORKTREE_LIFECYCLE_OWNERS.USER,
      lifecycleState: WORKTREE_LIFECYCLE_STATES.PROVISIONING,
      directoryState: WORKTREE_DIRECTORY_STATES.MISSING,
      branchState: WORKTREE_BRANCH_STATES.MISSING,
      updatedAt: this.now(),
    };
  }

  private async persistRuntime(
    patch: WorkingFileWorktreeRuntimePatch
  ): Promise<void> {
    await this.options.updateWorktreeRuntime?.({
      ...patch,
      updatedAt: patch.updatedAt ?? this.now(),
    });
  }
}

export type { GitWorktreeEntry } from "../../utils/GitUtils";
export type { WorktreeCompletionResult } from "../../types/CtrlYokeTypes";
