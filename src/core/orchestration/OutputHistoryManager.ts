import * as fs from "fs";
import * as path from "path";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { foldPathForCompare } from "../../utils/PathCasing";
import {
  frozenActiveExecutionMs,
  projectWorktreeRuntime,
  isPromptStep,
} from "../../types/CtrlYokeTypes";
import { resolveStepHarnessAndModel } from "../../types/ExecutionPropertyResolver";
import type {
  ExecutionTiming,
  RunRef,
  WorkflowKey,
  WorkingFile,
  WorkflowTokenTotals,
  WorktreeRunProjection,
} from "../../types/CtrlYokeTypes";
import {
  WorkflowOutputHistory,
  OutputAttemptRef,
  OutputExecutionTarget,
  OutputActivityEntry,
  WorkspaceSnapshot,
  SnapshotFileChange,
  UndoRecord,
  StepOutput,
} from "../../types/OutputHistoryTypes";
import { WorkspaceSnapshotService } from "../../utils/WorkspaceSnapshotService";
import { CliOutput, StatusMessage } from "../../types/WebviewMessageTypes";
import {
  ACTIVE_EXECUTION_STATES,
  IN_FLIGHT_EXECUTION_STATES,
  EXECUTION_STATES,
  HARNESS_IDS,
  HISTORY_TRASH_ENTRY_KINDS,
  NODE_ERROR_CODES,
  OUTPUT_ACTIVITY_KINDS,
  WORKFLOW_LOCK_LIVENESS,
  WORKTREE_EDIT_KINDS,
  type HarnessId,
  type ExecutionState,
  type ExecutionPhase,
} from "../../types/DashboardConstants";
import { Log } from "../../utils/Log";
import {
  deriveRunEndReasonFromRunFile,
  type RunFileEndFields,
} from "../../utils/RunEndReasonDerivation";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import { isNewerRunFile } from "../../utils/PersistedSchemaGuard";
import { readWorkflowLockInspection } from "../../utils/WorkflowLockInspector";
import { isUnstartedRunFile } from "../../utils/StepStatusDerivation";
import { isUnlimited } from "../../utils/LimitUtils";
import { OutputHistoryTimelineAdapter } from "./OutputHistoryTimelineAdapter";
import { HistorySearchIndexService } from "./HistorySearchIndexService";
import { getSharedHistorySearchIndexService } from "./HistorySearchIndexServiceRegistry";
import { TimelineRecorder } from "./TimelineRecorder";
import { outputTargetKey } from "../../utils/OutputTargetKeys";
import { findActiveDescendant } from "./ActiveDescendantScanner";
import { ChildRunStore } from "./ChildRunStore";
import { withFileLock } from "../../utils/FileLockUtils";
import type {
  ChildRunAddress,
  ChildRunLaunchContext,
  ChildRunPathEntry,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import { RunOutputResolver } from "./RunOutputResolver";
import { RunMetadataScanner } from "./RunMetadataScanner";
import { createEmptyRunWarningFacts } from "../../utils/RunWarningDerivation";
import { getOrScanRunWarnings, stampEventsFile } from "./RunWarningsCache";
import type { RunWarning } from "../../types/CtrlYokeTypes";
import { WorkflowTokenTotalsReducer } from "./WorkflowTokenTotalsReducer";
import { observedTotalsFromRunTree } from "../harness/shared/usage/RunTreeManifests";
import { ObservedHarnessUsageStore } from "../harness/shared/usage/ObservedHarnessUsageStore";
import {
  LifetimeUsageStore,
  contributionFromRunTree,
} from "../harness/shared/usage/LifetimeUsageStore";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_ATTEMPT_KINDS,
  TIMELINE_ATTEMPT_START_REASONS,
  getTimelineAttemptKindForScriptOutputSource,
  TIMELINE_STORAGE_FILES,
  type TimelineAttemptKind,
  type TimelineAttemptStartReason,
  type TimelineAttemptTerminalState,
  type WorkflowTimelineEventDraft,
  type WorkflowDefinitionSnapshot,
  type RunSummary,
  type WorkflowRunManifest,
} from "../../types/WorkflowTimelineTypes";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { WorkingFileManager } from "../WorkingFileManager";
import {
  HISTORY_TRASH_REQUESTERS,
  HistoryTrashRepository,
  type HistoryTrashBatch,
} from "./HistoryTrashRepository";
import {
  lookupRunSummary,
  stampRunFiles,
  storeRunSummary,
  type RunFilesStamp,
} from "./RunSummaryCache";

/** The definitionRevision that produced an attempt, plus the snapshot to commit before its first output. */
export interface DefinitionRevisionContext {
  definitionRevision: number;
  definition: WorkflowDefinitionSnapshot;
}

/** Immutable identity/input metadata recorded before an attempt can emit output. */
export interface TimelineAttemptStartContext {
  kind: TimelineAttemptKind;
  startReason: TimelineAttemptStartReason;
  prompt: string;
  phase?: ExecutionPhase;
  /** The resolved reasoning effort level; absent for None (harness default). */
  reasoningEffort?: string;
}

export type OutputActivityHandler = (entry: OutputActivityEntry) => void;
import type { WorkflowRuntimeTransition } from "../../types/CtrlYokeTypes";
import type { CliEvent } from "../../types/CliOutputTypes";
import {
  StreamingHistoryBuffer,
  type StreamingHistoryFlush,
  type StreamingHistoryFlushResult,
} from "./StreamingHistoryBuffer";

function undoFilePathKey(value: string): string {
  return foldPathForCompare(value.replace(/\\/g, "/"));
}

/**
 * Each summary reads a manifest and then its small working definition. Keeping
 * this below common Windows per-process file-handle limits prevents a large,
 * unbounded lineage from turning transient EMFILE errors into silently omitted
 * run rows.
 */
const RUN_SUMMARY_READ_BATCH_SIZE = 32;
const SNAPSHOT_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_CACHE_MAX_ENTRIES = 128;
const snapshotCache = new Map<
  string,
  { snapshot: WorkspaceSnapshot | undefined; bytes: number }
>();
type RunSnapshotMap = Map<
  string,
  { target: OutputExecutionTarget; snapshot: WorkspaceSnapshot }
>;
/**
 * One timeline pass per run (and events.jsonl stamp) answers every target's
 * latest-snapshot lookup. `runSnapshotScans` remembers which targets the last
 * pass found, so a target it did not find is answered "no snapshot" without
 * another pass until the file changes; `runSnapshotLoads` shares an in-flight
 * pass between concurrent requests.
 */
const runSnapshotScans = new Map<
  string,
  { stamp: string; targetKeys: ReadonlySet<string> }
>();
const runSnapshotLoads = new Map<string, Promise<RunSnapshotMap>>();
let snapshotCacheBytes = 0;

function readCachedSnapshot(
  key: string
): { hit: true; snapshot: WorkspaceSnapshot | undefined } | { hit: false } {
  const entry = snapshotCache.get(key);
  if (!entry) return { hit: false };
  snapshotCache.delete(key);
  snapshotCache.set(key, entry);
  return { hit: true, snapshot: entry.snapshot };
}

function cacheSnapshot(
  key: string,
  snapshot: WorkspaceSnapshot | undefined
): void {
  const previous = snapshotCache.get(key);
  if (previous) {
    snapshotCacheBytes -= previous.bytes;
    snapshotCache.delete(key);
  }
  const bytes = snapshot ? Buffer.byteLength(JSON.stringify(snapshot)) : 0;
  if (bytes > SNAPSHOT_CACHE_MAX_BYTES) return;
  snapshotCache.set(key, { snapshot, bytes });
  snapshotCacheBytes += bytes;
  while (
    (snapshotCacheBytes > SNAPSHOT_CACHE_MAX_BYTES ||
      snapshotCache.size > SNAPSHOT_CACHE_MAX_ENTRIES) &&
    snapshotCache.size > 0
  ) {
    const oldestKey = snapshotCache.keys().next().value as string;
    const oldest = snapshotCache.get(oldestKey);
    snapshotCache.delete(oldestKey);
    snapshotCacheBytes -= oldest?.bytes ?? 0;
  }
}

export function isTerminalExecutionState(state: string | undefined): boolean {
  return (
    state === EXECUTION_STATES.COMPLETED ||
    state === EXECUTION_STATES.STOPPED ||
    state === EXECUTION_STATES.ERROR
  );
}

/** Identity stamped on every streamed-events timeline draft. */
interface StreamedEventsDraftIdentity {
  target: OutputExecutionTarget;
  runIndex: number;
  attemptIndex: number;
  phase?: ExecutionPhase;
  /** Timestamp of the first delta in the batch, so ordering stays truthful. */
  timestampMs: number;
}

/**
 * Single source for the streamed-events timeline draft, shared by the live
 * streaming buffer and `recordFollowUpResponse`. A history load turns exactly
 * this event into the activity entries the output pane replays, and those
 * entries supersede the attempt's aggregate — so a producer of streamed events
 * that skips this draft is how a burst renders live and then disappears.
 */
function createCliOutputEventsAppendedDraft(
  identity: StreamedEventsDraftIdentity,
  events: CliEvent[]
): WorkflowTimelineEventDraft {
  return {
    eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
    ...identity,
    payload: { events },
  };
}

/**
 * One run's summary plus the manifest's own lifecycle state, which the resolved
 * summary may have overridden with the working file's. Exported only so
 * `RunSummaryCache` can type its entries; nothing else should consume it.
 */
export interface RunSummaryRecord {
  summary: RunSummary;
  manifestExecutionState: ExecutionState;
}

export interface RunNavigationSummary {
  runCount: number;
  primaryRunId?: number;
  primaryRunRef?: RunRef;
  startedAt?: number;
  executionState?: ExecutionState;
  completedAt?: number;
}

/**
 * OutputHistoryManager
 *
 * RESPONSIBILITY: Workflow Output History Storage & Retrieval
 *
 * Manages per-run output history for workflows. Runs are stored as
 * manifest.json + events.jsonl timeline data under run storage at
 * `<workflowKey>/<runRef>/`.
 * `WorkflowLineageRepository` owns the `RunRef` directory itself (created together with
 * the run's `workflow.ctrlyoke.json` at promotion time); this class only populates and
 * maintains the manifest/events pair inside it.
 *
 * Key design decisions:
 * - History is always on — there is no longer a way to disable it.
 * - Working files do NOT track outputHistory — disk is always authoritative
 * - Outputs stored using existing CliOutput format (zero new types for storage)
 * - History is a self-contained snapshot (renders independently of current prompts)
 */
/**
 * Finalize the history of run files a runner-lock takeover stopped
 * (`WorkflowLockManager.acquireLock`'s return value). A no-op when the lock
 * was free or held by a live owner.
 */
export async function finalizeRecoveredRunFiles(
  stateRoot: string,
  recoveredRunFiles: readonly string[]
): Promise<void> {
  if (recoveredRunFiles.length === 0) return;
  await new OutputHistoryManager(stateRoot).recoverInterruptedRunFiles(
    recoveredRunFiles
  );
}

export class OutputHistoryManager {
  private readonly timelineRecorder = new TimelineRecorder();
  private readonly timelineAdapter = new OutputHistoryTimelineAdapter(
    this.timelineRecorder
  );
  private readonly runOutputResolver = new RunOutputResolver(
    this.timelineRecorder
  );
  private readonly runMetadataScanner = new RunMetadataScanner(
    this.timelineRecorder
  );
  private readonly historySearchIndexService: HistorySearchIndexService;
  private readonly lineageRepository = new WorkflowLineageRepository();
  private readonly observedHarnessUsageStore: ObservedHarnessUsageStore;
  private readonly lifetimeUsageStore: LifetimeUsageStore;
  /** Coalesces token-cadence streaming deltas before they hit events.jsonl. */
  private readonly streamingBuffer = new StreamingHistoryBuffer(
    (historyFilePath, flush) =>
      this.writeStreamingFlush(historyFilePath, flush),
    {},
    (flush, result) => this.publishStreamingFlush(flush, result)
  );
  private readonly snapshotService = new WorkspaceSnapshotService();
  /** Latest snapshots accepted from the live executor, even before disk flush completes. */
  private readonly liveSnapshots = new Map<string, WorkspaceSnapshot>();
  /** Latest fire-and-forget search-index refresh; see flushPendingIndexRefresh. */
  private pendingIndexRefresh: Promise<void> = Promise.resolve();
  /** One aggregate owner per active run manifest. */
  private readonly tokenReducers = new Map<
    string,
    WorkflowTokenTotalsReducer
  >();
  private readonly tokenReducerHydration = new Map<string, Promise<void>>();
  private pendingObservedUsageFeed: Promise<void> = Promise.resolve();
  private tokenTotalsChangedHandler?: (
    historyFilePath: string,
    tokenTotals: WorkflowTokenTotals
  ) => Promise<void> | void;
  private harnessUsageRefreshHandler?: (
    harnessId: HarnessId
  ) => Promise<unknown> | void;
  private outputActivityHandler?: OutputActivityHandler;

  constructor(private _workspaceFolderPath: string) {
    this.historySearchIndexService =
      getSharedHistorySearchIndexService(_workspaceFolderPath);
    this.observedHarnessUsageStore = new ObservedHarnessUsageStore(
      _workspaceFolderPath
    );
    this.lifetimeUsageStore = new LifetimeUsageStore(_workspaceFolderPath);
  }

  setOutputActivityHandler(handler: OutputActivityHandler | undefined): void {
    this.outputActivityHandler = handler;
  }

  hasOutputActivityHandler(): boolean {
    return this.outputActivityHandler !== undefined;
  }

  /** Project reducer snapshots into the owning queue/working file. */
  setTokenTotalsChangedHandler(
    handler: (
      historyFilePath: string,
      tokenTotals: WorkflowTokenTotals
    ) => Promise<void> | void
  ): void {
    this.tokenTotalsChangedHandler = handler;
  }

  /** Configure the non-blocking provider refresh used after terminal attempts. */
  setHarnessUsageRefreshHandler(
    handler: (harnessId: HarnessId) => Promise<unknown> | void
  ): void {
    this.harnessUsageRefreshHandler = handler;
  }

  /** Hydrate a run aggregate once from its durable timeline and repair its manifest copy. */
  async hydrateTokenTotals(
    historyFilePath: string
  ): Promise<WorkflowTokenTotals | undefined> {
    if (!historyFilePath) {
      return undefined;
    }
    const existingReducer = this.tokenReducers.get(historyFilePath);
    if (existingReducer) {
      return existingReducer.snapshot();
    }
    const existingHydration = this.tokenReducerHydration.get(historyFilePath);
    if (existingHydration) {
      await existingHydration;
      return this.tokenReducers.get(historyFilePath)?.snapshot();
    }

    const hydration = (async () => {
      const manifest =
        await this.timelineRecorder.readManifest(historyFilePath);
      const reducer = new WorkflowTokenTotalsReducer({
        workflowId: manifest.workflowId,
        runId: manifest.runId,
        isFinal: !ACTIVE_EXECUTION_STATES.has(manifest.executionState),
      });
      const events = [];
      for await (const event of this.timelineRecorder.streamEvents(
        historyFilePath
      )) {
        events.push(event);
      }
      reducer.reduce(events, {
        isFinal: !ACTIVE_EXECUTION_STATES.has(manifest.executionState),
      });
      this.tokenReducers.set(historyFilePath, reducer);
      const totals = reducer.snapshot();
      if (totals) {
        await this.persistTokenTotals(historyFilePath, totals);
      }
    })();
    this.tokenReducerHydration.set(historyFilePath, hydration);
    try {
      await hydration;
    } finally {
      this.tokenReducerHydration.delete(historyFilePath);
    }
    return this.tokenReducers.get(historyFilePath)?.snapshot();
  }

  /** Get the manifest path for an already-known run. */
  getHistoryFilePath(address: RunAddress): string;
  getHistoryFilePath(workflowKey: WorkflowKey, runRef: RunRef): string;
  getHistoryFilePath(
    addressOrKey: RunAddress | WorkflowKey,
    runRef?: RunRef
  ): string {
    const address =
      typeof addressOrKey === "string"
        ? { workflowKey: addressOrKey, runRef: runRef! }
        : addressOrKey;
    return WorkflowPaths.runAddressManifestPath(
      this._workspaceFolderPath,
      address
    );
  }

  /** Read the manifest of an already-known run; throws when it is missing. */
  async readRunManifest(address: RunAddress): Promise<WorkflowRunManifest>;
  async readRunManifest(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<WorkflowRunManifest>;
  async readRunManifest(
    addressOrKey: RunAddress | WorkflowKey,
    runRef?: RunRef
  ): Promise<WorkflowRunManifest> {
    const address =
      typeof addressOrKey === "string"
        ? { workflowKey: addressOrKey, runRef: runRef! }
        : addressOrKey;
    return this.timelineRecorder.readManifest(this.getHistoryFilePath(address));
  }

  /** Whether `historyFilePath` already records the settlement of this child run. */
  async hasSubWorkflowSettlement(
    historyFilePath: string,
    child: ChildRunPathEntry
  ): Promise<boolean> {
    if (!historyFilePath) return false;
    return this.runMetadataScanner.hasSubWorkflowSettlement(
      historyFilePath,
      child
    );
  }

  /** Streaming response reader shared by active execution and read-output clients. */
  getRunOutputResolver(): RunOutputResolver {
    return this.runOutputResolver;
  }

  /**
   * Populate manifest.json/events.jsonl inside a run directory that
   * `WorkflowLineageRepository.allocateRun` (via `WorkingFileManager.promoteToNewRun`)
   * has already created alongside the run's `workflow.ctrlyoke.json`.
   * Returns { filePath, runCount } where runCount is the total runs after initialization
   * (capped at runs.maxRuns after pruning).
   */
  async initializeRunAt(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    runDir: string,
    runId: number,
    startedAt: number,
    retentionProtectedRunRefs: readonly RunRef[] = [],
    initialDefinition?: WorkflowDefinitionSnapshot,
    launchContext?: ChildRunLaunchContext
  ): Promise<{ filePath: string; runCount: number }> {
    Log.debug(
      `[OutputHistoryManager] initializeRunAt: ${workflowKey}/${runRef} (runId=${runId})`
    );
    try {
      const filePath = await this.timelineRecorder.initializeRunAt(
        runDir,
        workflowKey,
        runId,
        startedAt,
        EXECUTION_STATES.RUNNING,
        1,
        initialDefinition,
        launchContext
      );

      // Prune old runs if needed (disk-only operation)
      const maxRuns = ConfigurationUtils.getMaxRuns();
      await this.pruneOldRuns(
        workflowKey,
        maxRuns,
        new Set([runRef, ...retentionProtectedRunRefs])
      );

      const runCount = (await this.getRunsForWorkflow(workflowKey)).length;
      this.refreshSearchIndex();

      return { filePath, runCount };
    } catch (error) {
      Log.error(
        "[OutputHistoryManager] Failed to initialize history run:",
        error
      );
      return { filePath: "", runCount: 0 };
    }
  }

  /**
   * Save outputs for either a queue step or a finalStep loop.
   */
  async saveExecutionOutput(
    historyFilePath: string,
    target: OutputExecutionTarget,
    cliOutputs: CliOutput[],
    definitionContext?: DefinitionRevisionContext,
    phase?: ExecutionPhase
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }

    try {
      // Land any buffered deltas before the aggregate so events.jsonl stays a
      // faithful log; the adapter seals the attempt once the aggregate lands.
      await this.streamingBuffer.flush(historyFilePath);
      if (definitionContext) {
        await this.commitDefinitionRevisionIfNeeded(
          historyFilePath,
          definitionContext
        );
      }
      await this.saveTimelineExecutionOutput(
        historyFilePath,
        target,
        cliOutputs.map(({ scriptOutput: _scriptOutput, ...output }) => output),
        definitionContext?.definitionRevision,
        phase
      );
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to save step output to history:",
        error
      );
    }
  }

  /**
   * Persist the initial in-flight output record before any streamed deltas arrive.
   * Streaming writes intentionally do not rebuild the search index; the completed
   * aggregate write does that once when the attempt settles.
   */
  async startStreamingExecutionOutput(
    historyFilePath: string,
    target: OutputExecutionTarget,
    cliOutput: CliOutput,
    definitionContext?: DefinitionRevisionContext,
    attemptContext: TimelineAttemptStartContext = {
      kind: TIMELINE_ATTEMPT_KINDS.AI,
      startReason: TIMELINE_ATTEMPT_START_REASONS.INITIAL,
      prompt: "",
    }
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    try {
      if (definitionContext) {
        await this.commitDefinitionRevisionIfNeeded(
          historyFilePath,
          definitionContext
        );
      }
      const definitionRevision = definitionContext?.definitionRevision ?? 1;
      const events = await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: cliOutput.timestampMs ?? Date.now(),
          target,
          runIndex: cliOutput.runIndex ?? 0,
          attemptIndex: cliOutput.attemptIndex ?? 0,
          definitionRevision,
          phase: attemptContext.phase,
          payload: attemptContext,
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: cliOutput.timestampMs ?? Date.now(),
          target,
          runIndex: cliOutput.runIndex ?? 0,
          attemptIndex: cliOutput.attemptIndex ?? 0,
          definitionRevision,
          responseKind: attemptContext.kind,
          phase: attemptContext.phase,
          payload: { cliOutput },
        },
      ]);
      await this.applyTokenEvents(historyFilePath, events);
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to start streaming output history:",
        error
      );
    }
  }

  /**
   * Commit a `DEFINITION_REVISION_COMMITTED` snapshot before this attempt's first
   * output, if the manifest does not already reflect this revision. No-ops for a
   * revision already recorded — cheap to call from every output-writing call site.
   */
  private async commitDefinitionRevisionIfNeeded(
    historyFilePath: string,
    context: DefinitionRevisionContext
  ): Promise<void> {
    try {
      await this.timelineRecorder.commitDefinitionRevisionIfNewer(
        historyFilePath,
        context.definitionRevision,
        context.definition,
        Date.now()
      );
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to commit definition revision snapshot:",
        error
      );
    }
  }

  /** Commit a definition transition that occurs before any new output exists. */
  async commitDefinitionRevision(
    historyFilePath: string,
    context: DefinitionRevisionContext
  ): Promise<void> {
    if (!historyFilePath) {
      throw new Error(
        "Cannot commit a definition revision without a manifest path"
      );
    }
    await this.timelineRecorder.commitDefinitionRevisionIfNewer(
      historyFilePath,
      context.definitionRevision,
      context.definition,
      Date.now()
    );
  }

  /**
   * Buffer a raw text delta for an in-flight attempt. Written on a semantic
   * boundary rather than immediately — see {@link StreamingHistoryBuffer}.
   */
  async appendStreamingChunk(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    chunk: string,
    phase?: ExecutionPhase
  ): Promise<void> {
    if (!historyFilePath || !chunk) {
      return;
    }
    await this.streamingBuffer.addChunk(
      historyFilePath,
      target,
      runIndex,
      attemptIndex,
      chunk,
      phase
    );
  }

  /**
   * Buffer parsed CLI events for an in-flight attempt. Consecutive text-only
   * events merge; a tool call or other boundary event writes immediately.
   */
  async appendStreamingEvents(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    events: CliEvent[],
    phase?: ExecutionPhase
  ): Promise<void> {
    if (!historyFilePath || events.length === 0) {
      return;
    }
    await this.streamingBuffer.addEvents(
      historyFilePath,
      target,
      runIndex,
      attemptIndex,
      events,
      phase
    );
  }

  /** Record the final state of an attempt after its response/error has landed. */
  async recordAttemptTerminal(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    terminalState: TimelineAttemptTerminalState,
    definitionContext?: DefinitionRevisionContext,
    reason?: string,
    harnessId?: HarnessId,
    failure?: {
      kind?: import("../../types/DashboardConstants").FailureKind;
      source?: import("../../types/DashboardConstants").FailureSource;
    }
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    await this.timelineRecorder.appendEvents(historyFilePath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: Date.now(),
        target,
        runIndex,
        attemptIndex,
        definitionRevision: definitionContext?.definitionRevision ?? 1,
        payload: {
          terminalState,
          reason,
          failureKind: failure?.kind,
          failureSource: failure?.source,
        },
      },
    ]);
    this.scheduleTerminalHarnessUsageRefresh(harnessId);
  }

  private scheduleTerminalHarnessUsageRefresh(
    harnessId: HarnessId | undefined
  ): void {
    if (
      harnessId !== HARNESS_IDS.COPILOT_CLI ||
      !this.harnessUsageRefreshHandler
    ) {
      return;
    }
    try {
      Promise.resolve(this.harnessUsageRefreshHandler(harnessId)).catch(() => {
        Log.trace("[OutputHistoryManager] post-attempt usage refresh failed");
      });
    } catch {
      Log.trace("[OutputHistoryManager] post-attempt usage refresh failed");
    }
  }

  /** Persist lossless script process data before runtime metadata can be replaced. */
  async recordScriptExecution(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    scriptOutput: {
      command: string;
      stdout: string;
      stderr: string;
      exitCode?: number;
    },
    definitionContext?: DefinitionRevisionContext,
    phase?: ExecutionPhase
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    await this.timelineRecorder.appendEvents(historyFilePath, [
      {
        eventType: TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
        timestampMs: Date.now(),
        target,
        runIndex,
        attemptIndex,
        phase,
        definitionRevision: definitionContext?.definitionRevision ?? 1,
        payload: scriptOutput,
      },
    ]);
  }

  /** Persist a settled child workflow projection on its parent step. */
  async recordSubWorkflowSettled(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    output: import("../../types/CtrlYokeTypes").SubWorkflowOutput,
    definitionContext?: DefinitionRevisionContext,
    phase?: ExecutionPhase,
    stepId?: string
  ): Promise<{ timestampMs: number; sequence: number } | undefined> {
    if (!historyFilePath) return undefined;
    // A workflow step's settle event is its only output, so nothing else has
    // committed the revision it is stamped with (a pass that appended steps
    // advanced it). Without the snapshot first, a reader streaming the
    // timeline finds no definition for this step and drops its output.
    if (definitionContext) {
      await this.commitDefinitionRevisionIfNeeded(
        historyFilePath,
        definitionContext
      );
    }
    const [event] = await this.timelineRecorder.appendEvents(historyFilePath, [
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: Date.now(),
        target,
        runIndex,
        attemptIndex,
        phase,
        definitionRevision: definitionContext?.definitionRevision ?? 1,
        ...(stepId !== undefined ? { stepId } : {}),
        payload: output,
      },
    ]);
    return event
      ? { timestampMs: event.timestampMs, sequence: event.sequence }
      : undefined;
  }

  /** Persist the exact retry input before the retry attempt is sent. */
  async recordRetryScheduled(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    previousAttemptIndex: number,
    retryPrompt: string,
    definitionContext?: DefinitionRevisionContext
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    await this.timelineRecorder.appendEvents(historyFilePath, [
      {
        eventType: TIMELINE_EVENT_TYPES.RETRY_SCHEDULED,
        timestampMs: Date.now(),
        target,
        runIndex,
        attemptIndex,
        definitionRevision: definitionContext?.definitionRevision ?? 1,
        payload: { retryPrompt, previousAttemptIndex },
      },
    ]);
  }

  /**
   * Persist asynchronous post-completion activity before mutable runtime text is
   * updated.
   *
   * `events` are written as a real streaming-activity batch alongside the
   * marker, not merely counted by it. The marker payload is deliberately
   * content-free, and the merged attempt aggregate is *not* a place a follow-up
   * burst can live alone: `mapOrderedHistoryEntriesToMessages` renders an
   * attempt from its activity entries whenever any exist and drops the
   * aggregate they stand in for, so a burst that reached only
   * `structured.events` rendered live and then vanished on the next history
   * load. The caller passes the same divider-prefixed batch it merges into the
   * aggregate, so both views agree on where the follow-up boundary is.
   */
  async recordFollowUpResponse(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    responseText: string,
    events: CliEvent[],
    contextWindow: { used: number; size: number } | undefined,
    definitionContext?: DefinitionRevisionContext,
    phase?: ExecutionPhase
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    const timestampMs = Date.now();
    const drafts: WorkflowTimelineEventDraft[] = [
      {
        eventType: TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED,
        timestampMs,
        target,
        runIndex,
        attemptIndex,
        phase,
        definitionRevision: definitionContext?.definitionRevision ?? 1,
        payload: {
          responseTextLength: responseText.length,
          eventCount: events.length,
          contextWindow,
        },
      },
    ];
    if (events.length > 0) {
      drafts.push(
        createCliOutputEventsAppendedDraft(
          { target, runIndex, attemptIndex, phase, timestampMs },
          events
        )
      );
    }
    // One appendEvents call so the marker and its events share a write.
    await this.timelineRecorder.appendEvents(historyFilePath, drafts);
  }

  /** Write one coalesced batch of streamed deltas to the timeline. */
  private async writeStreamingFlush(
    historyFilePath: string,
    flush: StreamingHistoryFlush
  ): Promise<StreamingHistoryFlushResult> {
    const drafts: WorkflowTimelineEventDraft[] = [];
    const shared = {
      timestampMs: flush.timestampMs,
      target: flush.target,
      runIndex: flush.runIndex,
      attemptIndex: flush.attemptIndex,
      phase: flush.phase,
    };

    if (flush.chunk) {
      drafts.push({
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
        ...shared,
        payload: { chunk: flush.chunk },
      });
    }
    if (flush.events) {
      drafts.push(createCliOutputEventsAppendedDraft(shared, flush.events));
    }

    try {
      // One appendEvents call so a chunk + event batch cost a single write.
      const events = await this.timelineRecorder.appendEvents(
        historyFilePath,
        drafts
      );
      return { sequences: events.map((event) => event.sequence) };
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to append streamed output deltas to history:",
        error
      );
      return { sequences: [] };
    }
  }

  private publishStreamingFlush(
    flush: StreamingHistoryFlush,
    result: StreamingHistoryFlushResult
  ): void {
    if (!this.outputActivityHandler) {
      return;
    }

    let sequenceIndex = 0;
    if (flush.chunk) {
      const sequence = result.sequences[sequenceIndex++];
      if (sequence !== undefined) {
        this.outputActivityHandler({
          timestampMs: flush.timestampMs,
          sequence,
          target: flush.target,
          runIndex: flush.runIndex,
          attemptIndex: flush.attemptIndex,
          phase: flush.phase,
          kind: OUTPUT_ACTIVITY_KINDS.TEXT,
          text: flush.chunk,
        });
      }
    }
    if (flush.events) {
      const sequence = result.sequences[sequenceIndex];
      if (sequence !== undefined) {
        this.outputActivityHandler({
          timestampMs: flush.timestampMs,
          sequence,
          target: flush.target,
          runIndex: flush.runIndex,
          attemptIndex: flush.attemptIndex,
          phase: flush.phase,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: flush.events,
        });
      }
    }
  }

  /**
   * Write buffered deltas, then wait for all serialized timeline writes already
   * queued by live callbacks.
   */
  async flushPendingWrites(historyFilePath?: string): Promise<void> {
    await this.streamingBuffer.flush(historyFilePath);
    await this.timelineRecorder.flushPendingOperations(historyFilePath);
  }

  /**
   * Append a single status message at the moment it is emitted.
   */
  async appendStatusMessage(
    historyFilePath: string,
    target: OutputExecutionTarget,
    statusMessage: StatusMessage,
    attempt?: OutputAttemptRef
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }

    try {
      await this.timelineRecorder.appendEvents(historyFilePath, [
        this.createStatusMessageRecordedDraft(target, statusMessage, attempt),
      ]);
      this.refreshSearchIndex();
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to append status message to history:",
        error
      );
    }
  }

  /**
   * Record that a ctrlyoke MCP mutation tool refused a call from `target`'s own
   * harness. The executing host is the timeline's only writer, so the host
   * calls this when it sees the refusal in the step's tool results.
   */
  async appendMcpMutationRefusal(
    historyFilePath: string,
    target: OutputExecutionTarget,
    refusal: { tool: string; reason: string }
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    try {
      await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.MCP_MUTATION_REFUSED,
          timestampMs: Date.now(),
          target,
          payload: { tool: refusal.tool, reason: refusal.reason },
        },
      ]);
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to append MCP mutation refusal to history:",
        error
      );
    }
  }

  /**
   * Record that `target` started or stopped waiting for input. The executing
   * host is the timeline's only writer, so it calls this when its in-memory
   * awaiting-input flag flips; `ctrlyoke wait` reads it back from the timeline.
   */
  async appendAwaitingInputChange(
    historyFilePath: string,
    target: OutputExecutionTarget,
    awaiting: boolean
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    try {
      await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.AWAITING_INPUT_CHANGED,
          timestampMs: Date.now(),
          target,
          payload: { awaiting },
        },
      ]);
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to append awaiting-input change to history:",
        error
      );
    }
  }

  /**
   * Record what a launch sent (and later, what the harness reported) for one
   * attempt's reasoning effort. Called from the plan/report seam, after
   * `attemptStarted`, so each attempt and retry gets its own record.
   */
  async appendReasoningEffortRecord(
    historyFilePath: string,
    target: OutputExecutionTarget,
    runIndex: number,
    attemptIndex: number,
    payload: {
      sentReasoningEffort?: string;
      effectiveReasoningEffort?: string;
    },
    phase?: ExecutionPhase
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    try {
      await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.REASONING_EFFORT_RECORDED,
          timestampMs: Date.now(),
          target,
          runIndex,
          attemptIndex,
          phase,
          payload,
        },
      ]);
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to append reasoning effort record to history:",
        error
      );
    }
  }

  /** Warnings a run's timeline gives it; see `deriveRunWarnings`. */
  async findRunWarnings(historyFilePath: string): Promise<RunWarning[]> {
    if (!historyFilePath) {
      return [];
    }
    // Refusals are appended without awaiting; settle them before reading.
    await this.timelineRecorder.flushPendingOperations(historyFilePath);
    const stamp = await stampEventsFile(historyFilePath);
    return getOrScanRunWarnings(historyFilePath, stamp, async () => {
      if (stamp === null) {
        return { facts: createEmptyRunWarningFacts() };
      }
      // Recording the next sequence from the events actually streamed keeps an
      // executing run on the incremental path even if appends land during the
      // scan, and stamping beforehand guarantees an external write only causes
      // a conservative miss on the next read.
      return this.runMetadataScanner.findRunWarningFacts(historyFilePath);
    });
  }

  /**
   * Append an authoritative workflow runtime transition.
   */
  async appendRuntimeTransition(
    historyFilePath: string,
    transition: WorkflowRuntimeTransition
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }

    try {
      const events = await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED,
          timestampMs: transition.timestampMs,
          payload: {
            transition: {
              command: transition.command,
              previous: transition.previous,
              current: transition.current,
            },
          },
        },
      ]);
      await this.applyTokenEvents(
        historyFilePath,
        events,
        isTerminalExecutionState(transition.current.status) ? true : undefined
      );
      // Keep the manifest's executionState authoritative for every transition, not
      // only init/finalize, so manifest-only run lists show paused/pausing/cancelling
      // states correctly. finalizeRun (called after this for terminal transitions,
      // serialized through the same per-manifest queue) still owns completedAt/stepCount.
      await this.timelineRecorder.updateManifest(
        historyFilePath,
        (manifest) => ({
          ...manifest,
          executionState: transition.current.status,
          stopReason: transition.current.stopReason,
          lastUpdatedAt: transition.timestampMs,
        })
      );
      if (isTerminalExecutionState(transition.current.status)) {
        this.feedUsageStores(historyFilePath);
      }
      this.refreshSearchIndex();
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to append workflow runtime transition to history:",
        error
      );
    }
  }

  /**
   * Save workspace snapshot for a specific execution target.
   * Called after a prompt fully completes (including retries).
   */
  async saveSnapshotForTarget(
    historyFilePath: string,
    target: OutputExecutionTarget,
    snapshot: WorkspaceSnapshot
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }
    this.liveSnapshots.set(
      this.getSnapshotCacheKey(historyFilePath, target),
      snapshot
    );
    try {
      const existingSnapshot = await this.findPersistedSnapshot(
        historyFilePath,
        target
      );
      if (
        existingSnapshot &&
        JSON.stringify(existingSnapshot) === JSON.stringify(snapshot)
      ) {
        cacheSnapshot(
          this.getSnapshotCacheKey(historyFilePath, target),
          snapshot
        );
        return;
      }

      await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
          timestampMs: snapshot.capturedAt,
          target,
          payload: {
            workspaceSnapshot: snapshot,
          },
        },
      ]);
      cacheSnapshot(
        this.getSnapshotCacheKey(historyFilePath, target),
        snapshot
      );
      this.recordPersistedSnapshotTarget(historyFilePath, target);
      this.refreshSearchIndex();
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to save workspace snapshot to history:",
        error
      );
    }
  }

  /** Read one file from the latest snapshot for a target without projecting the full run. */
  async getSnapshotFileContent(
    historyFilePath: string,
    target: OutputExecutionTarget,
    filePath: string
  ): Promise<
    | Pick<
        SnapshotFileChange,
        "beforeContent" | "contentToRestore" | "contentCaptureSkipped"
      >
    | undefined
  > {
    if (!historyFilePath || !filePath) return undefined;
    const cacheKey = this.getSnapshotCacheKey(historyFilePath, target);
    let snapshot = this.liveSnapshots.get(cacheKey);
    if (!snapshot) {
      const cached = readCachedSnapshot(cacheKey);
      if (cached.hit) {
        snapshot = cached.snapshot;
      } else {
        snapshot = await this.loadLatestSnapshot(historyFilePath, target);
      }
    }
    const fileChange =
      snapshot?.changedFiles.find((change) => change.path === filePath) ??
      this.findSnapshotChangeForUndoPath(snapshot, filePath);
    if (!snapshot || !fileChange) return undefined;

    const enrichedChange =
      await this.snapshotService.enrichSnapshotFileBeforeContent(
        snapshot,
        fileChange,
        this._workspaceFolderPath
      );
    if (!enrichedChange) return undefined;
    return {
      ...(enrichedChange.beforeContent !== undefined
        ? { beforeContent: enrichedChange.beforeContent }
        : {}),
      ...(enrichedChange.contentToRestore !== undefined
        ? { contentToRestore: enrichedChange.contentToRestore }
        : {}),
      ...(enrichedChange.contentCaptureSkipped !== undefined
        ? { contentCaptureSkipped: enrichedChange.contentCaptureSkipped }
        : {}),
    };
  }

  /**
   * The snapshot already persisted for `target`, for the save path's
   * "unchanged, skip the append" check. Every snapshot event is written by
   * `saveSnapshotForTarget` and a run has one executor, so this process's
   * cache and its record of which targets the run holds are authoritative;
   * they spare each step's save a full timeline pass. Only a run this process
   * has not scanned yet (a resumed run) pays one.
   */
  private async findPersistedSnapshot(
    historyFilePath: string,
    target: OutputExecutionTarget
  ): Promise<WorkspaceSnapshot | undefined> {
    const cached = readCachedSnapshot(
      this.getSnapshotCacheKey(historyFilePath, target)
    );
    if (cached.hit) return cached.snapshot;
    const known = runSnapshotScans.get(historyFilePath);
    if (known && !known.targetKeys.has(outputTargetKey(target))) {
      return undefined;
    }
    return this.loadLatestSnapshot(historyFilePath, target);
  }

  /** Keeps the per-run target record current after this process appends one. */
  private recordPersistedSnapshotTarget(
    historyFilePath: string,
    target: OutputExecutionTarget
  ): void {
    const known = runSnapshotScans.get(historyFilePath);
    if (!known) return;
    runSnapshotScans.set(historyFilePath, {
      stamp: known.stamp,
      targetKeys: new Set([...known.targetKeys, outputTargetKey(target)]),
    });
  }

  /**
   * Latest snapshot for `target` on a cache miss. Scans the run's timeline
   * once for every target and caches them all, so opening the diffs of many
   * steps does not re-stream a large `events.jsonl` per step.
   */
  private async loadLatestSnapshot(
    historyFilePath: string,
    target: OutputExecutionTarget
  ): Promise<WorkspaceSnapshot | undefined> {
    const targetKey = outputTargetKey(target);
    const stamp = await this.stampEventsFile(historyFilePath);
    const previous = runSnapshotScans.get(historyFilePath);
    if (previous?.stamp === stamp) {
      if (!previous.targetKeys.has(targetKey)) return undefined;
      // A concurrent request's pass may have finished while this one was
      // stamping the file.
      const cached = readCachedSnapshot(
        this.getSnapshotCacheKey(historyFilePath, target)
      );
      if (cached.hit) return cached.snapshot;
    }
    const loadKey = `${historyFilePath}:${stamp}`;
    let loading = runSnapshotLoads.get(loadKey);
    if (!loading) {
      loading = this.runMetadataScanner
        .scanLatestWorkspaceSnapshots(historyFilePath)
        .then((latest) => {
          for (const entry of latest.values()) {
            cacheSnapshot(
              this.getSnapshotCacheKey(historyFilePath, entry.target),
              entry.snapshot
            );
          }
          runSnapshotScans.set(historyFilePath, {
            stamp,
            targetKeys: new Set(latest.keys()),
          });
          return latest;
        })
        .finally(() => runSnapshotLoads.delete(loadKey));
      runSnapshotLoads.set(loadKey, loading);
    }
    return (await loading).get(targetKey)?.snapshot;
  }

  private async stampEventsFile(historyFilePath: string): Promise<string> {
    try {
      const stat = await fs.promises.stat(
        TimelineRecorder.getEventsPathFromManifestPath(historyFilePath)
      );
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return "";
    }
  }

  /** Match legacy CLI absolute paths only when they identify one indexed path. */
  private findSnapshotChangeForUndoPath(
    snapshot: WorkspaceSnapshot | undefined,
    filePath: string
  ): SnapshotFileChange | undefined {
    if (!snapshot || !path.isAbsolute(filePath)) return undefined;
    const normalizedRequest = filePath.replace(/\\/g, "/").toLowerCase();
    const matches = snapshot.changedFiles.filter((change) => {
      const normalizedSnapshotPath = change.path
        .replace(/\\/g, "/")
        .toLowerCase();
      return normalizedRequest.endsWith(`/${normalizedSnapshotPath}`);
    });
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * Finalize run (mark as completed/stopped/error and record total step count).
   */
  async finalizeRun(
    historyFilePath: string,
    executionState: ExecutionState,
    stepCount: number,
    activeExecutionMs?: number,
    options: { appendTerminationEvent?: boolean; completedAt?: number } = {}
  ): Promise<void> {
    if (!historyFilePath) {
      return;
    }

    try {
      await this.streamingBuffer.flush(historyFilePath);
      const completedAt = options.completedAt ?? Date.now();
      const events =
        options.appendTerminationEvent === false
          ? []
          : await this.timelineRecorder.appendEvents(historyFilePath, [
              {
                eventType: TIMELINE_EVENT_TYPES.RUN_TERMINATED,
                timestampMs: completedAt,
                payload: { executionState, stepCount },
              },
            ]);
      await this.applyTokenEvents(historyFilePath, events, true);
      await this.timelineRecorder.updateManifest(
        historyFilePath,
        (manifest) => ({
          ...manifest,
          completedAt,
          ...(activeExecutionMs !== undefined ? { activeExecutionMs } : {}),
          executionState,
          stepCount,
          lastUpdatedAt: completedAt,
        })
      );
      this.feedUsageStores(historyFilePath);
      this.refreshSearchIndex();
    } catch (error) {
      Log.error(
        "[OutputHistoryManager] Failed to finalize history run:",
        error
      );
    }
  }

  /** Reopen one known manifest for an explicit same-run continuation. */
  async reopenRun(
    historyFilePath: string,
    executionState: ExecutionState,
    definitionRevision: number,
    stepCount: number
  ): Promise<void> {
    if (!historyFilePath) {
      throw new Error("Cannot reopen a run without a manifest path");
    }
    await this.streamingBuffer.flush(historyFilePath);
    await this.timelineRecorder.reopenRun(
      historyFilePath,
      executionState,
      definitionRevision,
      stepCount
    );
    await this.hydrateTokenTotals(historyFilePath);
    const reducer = this.tokenReducers.get(historyFilePath);
    const totals = reducer?.setFinal(false);
    if (totals) {
      await this.persistTokenTotals(historyFilePath, totals);
    }
    this.refreshSearchIndex();
  }

  /**
   * Finalize the history of every run file a dead owner's settlement stopped
   * (`WorkflowLockManager.normalizeStaleLocks` at startup, or
   * `WorkflowLockManager.acquireLock` taking over a stale lock). Paths include
   * child runs' `run.json` in the dead owner's tree.
   */
  async recoverInterruptedRunFiles(
    recoveredRunFiles: readonly string[]
  ): Promise<void> {
    for (const recoveredPath of recoveredRunFiles) {
      const recoveredAddress = WorkflowPaths.parseRunAddressFromWorkingFile(
        this._workspaceFolderPath,
        recoveredPath
      );
      if (!recoveredAddress) {
        continue;
      }
      let stepCount = 0;
      try {
        // A recovered joined child names its `run.json`, which has no steps:
        // the store joins its definition from the root run file.
        const recoveredWorkingFile = recoveredAddress.child
          ? await ChildRunStore.readRunFileForDisplay(
              this._workspaceFolderPath,
              recoveredAddress
            )
          : (JSON.parse(await fs.promises.readFile(recoveredPath, "utf8")) as {
              steps?: unknown[];
            });
        stepCount = recoveredWorkingFile.steps?.length ?? 0;
      } catch {
        // The history manifest can still be finalized without a step count.
      }
      await this.recoverInterruptedRunAt(recoveredAddress, stepCount);
    }
  }

  /** Finalize the exact interrupted root or child run after detecting a dead owner. */
  async recoverInterruptedRunAt(
    address: RunAddress,
    stepCount: number
  ): Promise<void> {
    const historyFilePath = WorkflowPaths.runAddressManifestPath(
      this._workspaceFolderPath,
      address
    );
    try {
      const manifest =
        await this.timelineRecorder.readManifest(historyFilePath);
      const totals = await this.hydrateTokenTotals(historyFilePath);
      if (IN_FLIGHT_EXECUTION_STATES.has(manifest.executionState)) {
        await this.finalizeRun(
          historyFilePath,
          EXECUTION_STATES.STOPPED,
          stepCount
        );
      }
      const recoveredTotals =
        this.tokenReducers.get(historyFilePath)?.snapshot() ?? totals;
      if (recoveredTotals) {
        await this.repairWorkingFileTokenTotals(address, recoveredTotals);
      }
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to recover interrupted history run:",
        error
      );
    }
  }

  /**
   * Load a history file for display.
   * Enriches gitHead snapshot entries with `beforeContent` fetched from git
   * when the original capture omitted it (e.g. file was >512 KB at HEAD).
   */
  async loadHistory(historyFilePath: string): Promise<WorkflowOutputHistory> {
    const history = await this.timelineAdapter.loadHistory(historyFilePath);
    const enriched = await this.enrichSnapshotsInHistory(history);
    try {
      const runFilePath = path.join(
        path.dirname(historyFilePath),
        WorkflowPaths.WORKING_FILE_NAME
      );
      const address = WorkflowPaths.runAddressOfManifestPath(historyFilePath);
      // Only the runtime is read; a joined child's lives in its `run.json`.
      const workingFile = (
        address?.child
          ? await ChildRunStore.readRunRuntime(
              this._workspaceFolderPath,
              address
            )
          : JSON.parse(await fs.promises.readFile(runFilePath, "utf8"))
      ) as {
        _runtime?: {
          worktree?: import("../../types/CtrlYokeTypes").WorkingFileWorktreeRuntime;
          worktreeNotice?: string;
          stopReason?: import("../../types/CtrlYokeTypes").WorkflowStopReason;
        };
      };
      enriched.worktree = projectWorktreeRuntime(
        workingFile._runtime?.worktree
      );
      enriched.worktreeNotice = workingFile._runtime?.worktreeNotice;
      enriched.stopReason = workingFile._runtime?.stopReason;
    } catch {
      // Older or partially recovered runs may not have a working file. The
      // timeline remains renderable without a worktree projection.
    }
    return enriched;
  }

  /**
   * Next attempt index (one past the highest recorded CLI attempt in `phase`,
   * 0 if none). Streams the timeline via `RunMetadataScanner` instead of
   * loading the full history, since callers only need this one count.
   */
  async findNextAttemptIndexForPhase(
    historyFilePath: string,
    phase: ExecutionPhase
  ): Promise<number> {
    if (!historyFilePath) {
      return 0;
    }
    return this.runMetadataScanner.findNextAttemptIndexForPhase(
      historyFilePath,
      phase
    );
  }

  /**
   * Next run index (one past the highest recorded CLI `runIndex`) for each
   * target in `targetKeys`. Streams the timeline via `RunMetadataScanner`
   * instead of loading the full history, since callers only need these
   * counts. Keys use the `queue:<index>` / `final:<index>` format.
   */
  async findNextRunIndexByTarget(
    historyFilePath: string,
    targetKeys: ReadonlySet<string>
  ): Promise<Map<string, number>> {
    if (!historyFilePath || targetKeys.size === 0) {
      return new Map();
    }
    return this.runMetadataScanner.findNextRunIndexByTarget(
      historyFilePath,
      targetKeys
    );
  }

  /**
   * Get all run refs for a workflow (sorted newest first).
   * Returns empty array if the lineage directory does not exist or has no runs.
   */
  async getRunsForWorkflow(workflowKey: WorkflowKey): Promise<RunRef[]> {
    const lineageDir = WorkflowPaths.lineageDir(
      this._workspaceFolderPath,
      workflowKey
    );

    try {
      const entries = await fs.promises.readdir(lineageDir, {
        withFileTypes: true,
      });
      const runEntries = entries
        .filter((entry) => WorkflowPaths.isRunDirEntry(entry))
        .map((entry) => entry.name as RunRef);

      return runEntries.sort(
        (a, b) =>
          (WorkflowPaths.parseRunRefTimestamp(b) ?? 0) -
          (WorkflowPaths.parseRunRefTimestamp(a) ?? 0)
      );
    } catch {
      return [];
    }
  }

  /**
   * Cheap run-count plus the latest run's manifest `runId`, for workflow-list rows that
   * need to know whether a lineage is drillable without loading every run's summary.
   * `runCount` comes from `getRunsForWorkflow` (directory listing only, no manifest I/O),
   * so a corrupted non-latest run directory still counts — validating every run's
   * manifest just to produce a list-row count would reintroduce the per-run cost this
   * method exists to avoid. Only the newest run's manifest is read, for `primaryRunId`.
   */
  async getRunNavigationSummary(
    workflowKey: WorkflowKey
  ): Promise<RunNavigationSummary> {
    const runs = await this.getRunsForWorkflow(workflowKey);
    if (runs.length === 0) {
      return { runCount: 0 };
    }
    const primaryRunRef = runs[0];
    try {
      const manifest = await this.timelineRecorder.readManifest(
        this.getHistoryFilePath(workflowKey, primaryRunRef)
      );
      // This display-only state comes from the manifest and can differ from
      // RunSummary.executionState, where the working file wins. Keeping this
      // cheaper path manifest-only is deliberate; do not turn list into the
      // per-run summary read just to reconcile a display column.
      return {
        runCount: runs.length,
        primaryRunId: manifest.runId,
        primaryRunRef,
        startedAt: manifest.startedAt,
        executionState: manifest.executionState,
        completedAt: manifest.completedAt,
      };
    } catch (error) {
      Log.warn(
        `[OutputHistoryManager] getRunNavigationSummary: latest run manifest unreadable for ${workflowKey}/${primaryRunRef}:`,
        error
      );
      return { runCount: runs.length, primaryRunRef };
    }
  }

  /**
   * Manifest-only run listing for a lineage, newest first. Reads each run's
   * manifest.json plus its workflow.ctrlyoke.json (for harness/model disclosure only —
   * no output events are loaded). Runs whose manifest cannot be read are treated as
   * recovery candidates and excluded rather than returned as malformed rows.
   */
  async getRunSummaries(workflowKey: WorkflowKey): Promise<RunSummary[]> {
    return (await this.getRunSummaryRecords(workflowKey)).map(
      (record) => record.summary
    );
  }

  /**
   * Batched read of every run's summary plus the manifest's own lifecycle state.
   *
   * The manifest copy is deliberately kept alongside the resolved summary rather
   * than discarded: display answers "what state is this run in" (the working file
   * wins — see `readRunSummaryRecord`), while deletion safety answers "could this
   * run be active" and must not narrow as a side effect of that. Both come from
   * the same pair of file reads, so carrying the extra field is free and keeps
   * `RunSummary` — a webview-facing contract — free of protection plumbing.
   *
   * Stamp validation (two `fs.stat` calls per run) is deliberately **not**
   * subject to `RUN_SUMMARY_READ_BATCH_SIZE`: unlike a manifest/working-file
   * read, a stat holds no file handle open across an await, so there is no
   * EMFILE risk in validating every run's cache entry at once. Gating it behind
   * the same 32-wide batch as full reads serialized a warm-cache lineage into
   * dozens of sequential round trips for no reason — every run paid that cost
   * on every refresh even when nothing on disk had changed. Only the runs that
   * actually miss the cache (typically just the newest, still-executing one)
   * go through the EMFILE-safe batch below.
   */
  private async getRunSummaryRecords(
    workflowKey: WorkflowKey
  ): Promise<RunSummaryRecord[]> {
    const runs = await this.getRunsForWorkflow(workflowKey);

    const stamped = await Promise.all(
      runs.map(async (runRef) => {
        const historyFilePath = this.getHistoryFilePath(workflowKey, runRef);
        const runFilePath = WorkflowPaths.runFilePath(
          this._workspaceFolderPath,
          workflowKey,
          runRef
        );
        const runDirectoryPath = WorkflowPaths.runDir(
          this._workspaceFolderPath,
          workflowKey,
          runRef
        );
        // Stamp before reading — see `stampRunFiles`. The executing run stamps
        // differently on every read and so is a permanent miss, which is
        // correct: the cache is here for the runs that have stopped changing.
        const stamp = await stampRunFiles(historyFilePath, runFilePath);
        const cached = lookupRunSummary(runDirectoryPath, stamp);
        return { runRef, historyFilePath, runFilePath, stamp, cached };
      })
    );

    const misses = stamped.filter((entry) => !entry.cached);
    const missedRecords = new Map<RunRef, RunSummaryRecord | null>();
    for (
      let startIndex = 0;
      startIndex < misses.length;
      startIndex += RUN_SUMMARY_READ_BATCH_SIZE
    ) {
      const batch = misses.slice(
        startIndex,
        startIndex + RUN_SUMMARY_READ_BATCH_SIZE
      );
      const batchResults = await Promise.all(
        batch.map((entry) =>
          this.readRunSummaryRecord(
            workflowKey,
            entry.runRef,
            entry.historyFilePath,
            entry.runFilePath,
            entry.stamp
          )
        )
      );
      batch.forEach((entry, index) =>
        missedRecords.set(entry.runRef, batchResults[index])
      );
    }

    const records = stamped.map(
      (entry) => entry.cached ?? missedRecords.get(entry.runRef) ?? null
    );
    return records.filter(
      (record): record is RunSummaryRecord => record !== null
    );
  }

  private async readRunSummaryRecord(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    historyFilePath: string,
    runFilePath: string,
    stamp: RunFilesStamp
  ): Promise<RunSummaryRecord | null> {
    const runDirectoryPath = WorkflowPaths.runDir(
      this._workspaceFolderPath,
      workflowKey,
      runRef
    );

    try {
      const manifest =
        await this.timelineRecorder.readManifest(historyFilePath);
      const record: RunSummaryRecord = {
        manifestExecutionState: manifest.executionState,
        summary: await this.buildRunSummary(
          workflowKey,
          runRef,
          runDirectoryPath,
          manifest,
          runFilePath
        ),
      };

      storeRunSummary(runDirectoryPath, stamp, record);
      return record;
    } catch (error) {
      // Deliberately not cached: an unreadable manifest means a recovery
      // candidate, and caching the failure would keep it excluded from the
      // listing after a recovery pass repaired it.
      Log.warn(
        `[OutputHistoryManager] getRunSummaries: skipping unreadable run ${workflowKey}/${runRef}:`,
        error
      );
      return null;
    }
  }

  /**
   * The summary of one run directory from its manifest and run file. Shared by
   * the lineage listing and by a child run's own summary
   * ({@link getRunSummaryAtAddress}).
   */
  private async buildRunSummary(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    runDirectoryPath: string,
    manifest: WorkflowRunManifest,
    runFilePath: string
  ): Promise<RunSummary> {
    const {
      executionState,
      executionEndTime,
      primaryHarness,
      primaryModel,
      hasMixedHarnesses,
      hasMixedModels,
      hasFinalStep,
      workingFileStepCount,
      unstarted,
      tokenTotals,
      activeExecutionMs,
      worktree,
      worktreeNotice,
      stopReason,
      endReason,
    } = await this.readRunFileSummaryFields(runFilePath, workflowKey, runRef);
    const runActiveExecutionMs =
      activeExecutionMs ?? manifest.activeExecutionMs;
    return {
      workflowKey,
      runRef,
      runDirectory: runDirectoryPath,
      runId: manifest.runId,
      startedAt: manifest.startedAt,
      // The run's own working file wins over the manifest's denormalized copy
      // whenever the two disagree. `_runtime.executionState` is written on
      // every transition by the executor itself, while the manifest copy is
      // written by a separate best-effort path that can be skipped entirely
      // (see `appendRuntimeTransition`'s empty-path early return), so the
      // manifest can lag permanently behind a run that actually finished.
      // Manifest values remain the fallback for a run whose working file is
      // missing or unreadable.
      completedAt: executionEndTime ?? manifest.completedAt,
      executionState: executionState ?? manifest.executionState,
      definitionRevision: manifest.definitionRevision,
      stepCount: manifest.stepCount,
      ...(workingFileStepCount !== undefined ? { workingFileStepCount } : {}),
      ...(hasFinalStep !== undefined ? { hasFinalStep } : {}),
      primaryHarness,
      primaryModel,
      hasMixedHarnesses,
      hasMixedModels,
      ...(runActiveExecutionMs !== undefined
        ? { activeExecutionMs: runActiveExecutionMs }
        : {}),
      ...(unstarted ? { unstarted } : {}),
      tokenTotals: tokenTotals ?? manifest.tokenTotals,
      worktree,
      worktreeNotice,
      stopReason: stopReason ?? manifest.stopReason,
      ...(endReason ? { endReason } : {}),
    };
  }

  /**
   * One run's summary by directory address, for a child run a run-mode view
   * shows (the lineage listing holds top-level runs only). Undefined when the
   * run's manifest cannot be read. Not cached: a view load reads one run.
   */
  async getRunSummaryAtAddress(
    address: RunAddress
  ): Promise<RunSummary | undefined> {
    try {
      const manifest = await this.readRunManifest(address);
      return await this.buildRunSummary(
        address.workflowKey,
        address.runRef,
        WorkflowPaths.runAddressDir(this._workspaceFolderPath, address),
        manifest,
        WorkflowPaths.runStatePath(this._workspaceFolderPath, address)
      );
    } catch (error) {
      Log.debug(
        `[OutputHistoryManager] no summary for ${address.workflowKey}/${address.runRef}: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * Best-effort read of a run's `workflow.ctrlyoke.json` for summary purposes.
   * @internal see `getRunSummaryRecords`
   *
   * Harness/model disclosure is the resolved value each queue step actually
   * executed with (`_runtime.harness`/`_runtime.model`), falling back to its
   * declared step/workflow-level override for steps that have not executed yet.
   * Script-only runs and runs whose steps disclose nothing report both as
   * undefined.
   *
   * Also returns the run's own lifecycle state, which `readRunSummary` prefers
   * over the manifest's copy — see the divergence note there.
   */
  private async readRunFileSummaryFields(
    runFilePath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<{
    executionState?: ExecutionState;
    executionEndTime?: number;
    tokenTotals?: WorkflowTokenTotals;
    activeExecutionMs?: number;
    worktree?: WorktreeRunProjection;
    worktreeNotice?: string;
    stopReason?: import("../../types/CtrlYokeTypes").WorkflowStopReason;
    endReason?: import("../../types/CtrlYokeTypes").RunEndReason;
    primaryHarness?: string;
    primaryModel?: string;
    hasMixedHarnesses: boolean;
    hasMixedModels: boolean;
    unstarted?: boolean;
    hasFinalStep?: boolean;
    workingFileStepCount?: number;
  }> {
    try {
      // A joined child has no run file of its own to open: the store joins
      // its definition from the root with its `run.json` (design §5.2).
      const childAddress = WorkflowPaths.runAddressOfManifestPath(runFilePath);
      const workingFile = (
        childAddress?.child
          ? await ChildRunStore.readRunFileForDisplay(
              this._workspaceFolderPath,
              childAddress
            )
          : JSON.parse(await fs.promises.readFile(runFilePath, "utf8"))
      ) as {
        harness?: HarnessId;
        model?: string;
        _runtime?: ExecutionTiming & {
          executionState?: ExecutionState;
          currentIndex?: number;
          finalStep?: { status?: string };
          tokenTotals?: WorkflowTokenTotals;
          worktree?: import("../../types/CtrlYokeTypes").WorkingFileWorktreeRuntime;
          worktreeNotice?: string;
          stopReason?: import("../../types/CtrlYokeTypes").WorkflowStopReason;
        };
        steps?: Array<{
          type?: string;
          harness?: HarnessId;
          model?: string;
          _runtime?: {
            harness?: HarnessId;
            model?: string;
            startedAt?: number;
            completedAt?: number;
          };
        }>;
        finalStep?: unknown;
      };

      // Counts per value; Map iteration order keeps first-seen order, so the
      // most-used value wins and ties go to the earliest step.
      const harnesses = new Map<string, number>();
      const models = new Map<string, number>();
      const defaultHarness = ConfigurationUtils.getIntegrationMode();
      for (const step of workingFile.steps ?? []) {
        if (!isPromptStep(step)) {
          continue;
        }
        const { harness, model } = resolveStepHarnessAndModel(
          step,
          workingFile,
          {
            harness: defaultHarness,
            modelForHarness: (harness) =>
              ConfigurationUtils.getModelForHarness(harness) || undefined,
          }
        );
        if (harness) {
          harnesses.set(harness, (harnesses.get(harness) ?? 0) + 1);
        }
        if (model) {
          models.set(model, (models.get(model) ?? 0) + 1);
        }
      }

      const settledState = workingFile._runtime?.executionState;
      // A child run is resumed through its parent, so the top-level resume
      // command would be wrong for it; it gets no end reason here.
      const endReason =
        !childAddress?.child &&
        (settledState === EXECUTION_STATES.ERROR ||
          settledState === EXECUTION_STATES.STOPPED)
          ? deriveRunEndReasonFromRunFile(workingFile as RunFileEndFields, {
              executionState: settledState,
              workflowKey,
              runRef,
            })
          : undefined;

      return {
        executionState: workingFile._runtime?.executionState,
        executionEndTime: workingFile._runtime?.executionEndTime,
        tokenTotals: workingFile._runtime?.tokenTotals,
        activeExecutionMs: frozenActiveExecutionMs(workingFile._runtime ?? {}),
        worktree: projectWorktreeRuntime(workingFile._runtime?.worktree),
        worktreeNotice: workingFile._runtime?.worktreeNotice,
        stopReason: workingFile._runtime?.stopReason,
        endReason,
        primaryHarness: mostUsedValue(harnesses),
        primaryModel: mostUsedValue(models),
        hasMixedHarnesses: harnesses.size > 1,
        hasMixedModels: models.size > 1,
        unstarted: isUnstartedRunFile(workingFile),
        hasFinalStep: workingFile.finalStep !== undefined,
        workingFileStepCount: workingFile.steps?.length ?? 0,
      };
    } catch {
      return {
        hasMixedHarnesses: false,
        hasMixedModels: false,
      };
    }
  }

  /**
   * Prune runs beyond maxRuns limit (oldest first).
   * Disk-only: deletes the oldest run directories, no working file changes.
   */
  async pruneOldRuns(
    workflowKey: WorkflowKey,
    maxRuns: number,
    inFlightRunRefs: ReadonlySet<RunRef> = new Set()
  ): Promise<void> {
    // -1 means keep all runs
    if (isUnlimited(maxRuns)) {
      return;
    }

    const runs = await this.getRunsForWorkflow(workflowKey);
    if (runs.length <= maxRuns) {
      return;
    }

    const protectedRunRefs = await this.getProtectedRunRefs(
      workflowKey,
      inFlightRunRefs
    );
    // The newest completed rows remain the normal retention set. Additional
    // protected rows may temporarily exceed the configured limit, while older
    // eligible rows are removed without retargeting an in-flight source/target.
    for (const runRef of runs.slice(0, maxRuns)) {
      protectedRunRefs.add(runRef);
    }
    // Only the runs about to be deleted are checked, so the cost is
    // O(deletion candidates): one child-tree walk each.
    const candidates = runs.filter((runRef) => !protectedRunRefs.has(runRef));
    const toDelete: RunRef[] = [];
    for (const runRef of candidates) {
      // A run whose child run tree still has a live or paused child run is
      // kept, however the candidate itself looks.
      if (
        await findActiveDescendant(
          WorkflowPaths.runDir(this._workspaceFolderPath, workflowKey, runRef)
        )
      ) {
        continue;
      }
      toDelete.push(runRef);
    }
    for (const runRef of toDelete) {
      try {
        await this.lineageRepository.deleteRun(
          this._workspaceFolderPath,
          workflowKey,
          runRef,
          protectedRunRefs
        );
      } catch (error) {
        Log.warn(
          `[OutputHistoryManager] Failed to delete old run ${runRef}:`,
          error
        );
      }
    }
    if (toDelete.length > 0) {
      await this.refreshSearchIndex();
    }
  }

  /**
   * Moves one stable run identity to Recently deleted. Callers must never
   * resolve a display index late. A caller deleting several runs as one action
   * passes its own `trash` batch and commits it; otherwise the run gets an
   * entry of its own.
   */
  async deleteRunByRef(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    trash?: HistoryTrashBatch
  ): Promise<number> {
    const runs = await this.getRunsForWorkflow(workflowKey);
    if (!runs.includes(runRef)) {
      throw new Error(
        `Run ${runRef} does not exist for workflow ${workflowKey}`
      );
    }
    const protectedRunRefs = await this.getProtectedRunRefs(workflowKey);
    const batch =
      trash ??
      new HistoryTrashRepository(this._workspaceFolderPath).begin(
        HISTORY_TRASH_ENTRY_KINDS.RUN,
        HISTORY_TRASH_REQUESTERS.UNKNOWN
      );
    await this.lineageRepository.deleteRun(
      this._workspaceFolderPath,
      workflowKey,
      runRef,
      protectedRunRefs,
      (runDir) => batch.moveRunDir(workflowKey, runRef, runDir)
    );
    if (!trash) {
      await batch.commit();
    }
    // Returning only after the refreshed documents land makes a deleted run
    // unreachable through search as well as through the run list.
    await this.refreshSearchIndex();
    return (await this.getRunsForWorkflow(workflowKey)).length;
  }

  private async getProtectedRunRefs(
    workflowKey: WorkflowKey,
    inFlightRunRefs: ReadonlySet<RunRef> = new Set()
  ): Promise<Set<RunRef>> {
    const protectedRunRefs = new Set(inFlightRunRefs);
    try {
      const descriptor = JSON.parse(
        await fs.promises.readFile(
          WorkflowPaths.descriptorPath(this._workspaceFolderPath, workflowKey),
          "utf8"
        )
      ) as import("../../types/CtrlYokeTypes").WorkflowLineageDescriptor;
      if (descriptor.pendingEdit?.kind === WORKTREE_EDIT_KINDS.REWIND) {
        protectedRunRefs.add(descriptor.pendingEdit.runRef);
      }
    } catch {
      // A missing/corrupt descriptor cannot make an active run safe to delete.
    }
    // Deletion protection takes the *union* of both lifecycle records, unlike
    // display which prefers the working file's. The two answer different
    // questions: "what state is this run in" has one right answer, but "could
    // this run still be owned by an executor" must stay conservative — keeping a
    // finished run costs nothing, deleting a live one is unrecoverable. The case
    // that splits them is a run seeded for immediate execution but not yet
    // started (manifest already RUNNING, working file still idle): during that
    // window no instance or lock names it, so the manifest is its only
    // protection and it must survive a bulk delete. A run seeded *without*
    // execution (Set start position on the first step) records IDLE in both and
    // is deliberately deletable — nothing owns it.
    for (const {
      summary,
      manifestExecutionState,
    } of await this.getRunSummaryRecords(workflowKey)) {
      if (
        ACTIVE_EXECUTION_STATES.has(summary.executionState) ||
        ACTIVE_EXECUTION_STATES.has(manifestExecutionState)
      ) {
        protectedRunRefs.add(summary.runRef);
      }
    }
    const lockInspection = await readWorkflowLockInspection(
      this._workspaceFolderPath,
      workflowKey
    );
    if (lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) {
      protectedRunRefs.add(lockInspection.lock.runRef);
    }
    return protectedRunRefs;
  }

  /**
   * Persist an UndoRecord for a step after undo has been applied.
   */
  async saveUndoRecord(
    historyFilePath: string,
    target: OutputExecutionTarget,
    undoRecord: UndoRecord
  ): Promise<UndoRecord | undefined> {
    if (!historyFilePath) return undefined;
    try {
      const existingUndoRecord =
        await this.runMetadataScanner.findLatestUndoRecord(
          historyFilePath,
          target
        );
      const restoredFiles = new Map<string, string>();
      const redoInstructions = new Map<
        string,
        UndoRecord["redoInstructions"][number]
      >();
      if (existingUndoRecord?.isRedone !== true) {
        for (const file of existingUndoRecord?.restoredFiles ?? []) {
          restoredFiles.set(undoFilePathKey(file), file);
        }
        for (const instruction of existingUndoRecord?.redoInstructions ?? []) {
          redoInstructions.set(undoFilePathKey(instruction.path), instruction);
        }
      }
      for (const file of undoRecord.restoredFiles) {
        restoredFiles.set(undoFilePathKey(file), file);
      }
      for (const instruction of undoRecord.redoInstructions) {
        redoInstructions.set(undoFilePathKey(instruction.path), instruction);
      }
      const mergedUndoRecord: UndoRecord = {
        ...existingUndoRecord,
        ...undoRecord,
        restoredFiles: [...restoredFiles.values()],
        redoInstructions: [...redoInstructions.values()],
        isRedone: undefined,
        redoneAt: undefined,
      };
      if (
        existingUndoRecord &&
        JSON.stringify(existingUndoRecord) === JSON.stringify(mergedUndoRecord)
      ) {
        return existingUndoRecord;
      }

      await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.UNDO_APPLIED,
          timestampMs: mergedUndoRecord.appliedAt,
          target,
          payload: {
            undoRecord: mergedUndoRecord,
          },
        },
      ]);
      this.refreshSearchIndex();
      return mergedUndoRecord;
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to save undo record to history:",
        error
      );
      return undefined;
    }
  }

  /** Remove successfully redone paths and mark the record complete when empty. */
  async markUndoRecordRedone(
    historyFilePath: string,
    target: OutputExecutionTarget,
    redoneAt: number,
    redoneFiles: readonly string[]
  ): Promise<UndoRecord | undefined> {
    if (!historyFilePath) return undefined;
    try {
      const undoRecord = await this.runMetadataScanner.findLatestUndoRecord(
        historyFilePath,
        target
      );
      if (!undoRecord) {
        return undefined;
      }

      const redonePathKeys = new Set(redoneFiles.map(undoFilePathKey));
      if (redonePathKeys.size === 0) return undoRecord;
      const redoInstructions = undoRecord.redoInstructions.filter(
        (instruction) => !redonePathKeys.has(undoFilePathKey(instruction.path))
      );
      const restoredFiles = undoRecord.restoredFiles.filter(
        (file) => !redonePathKeys.has(undoFilePathKey(file))
      );

      const updatedUndoRecord: UndoRecord = {
        ...undoRecord,
        restoredFiles,
        redoInstructions,
        isRedone: redoInstructions.length === 0,
        redoneAt,
      };

      if (JSON.stringify(undoRecord) === JSON.stringify(updatedUndoRecord)) {
        return undoRecord;
      }

      await this.timelineRecorder.appendEvents(historyFilePath, [
        {
          eventType: TIMELINE_EVENT_TYPES.REDO_APPLIED,
          timestampMs: redoneAt,
          target,
          payload: {
            undoRecord: updatedUndoRecord,
          },
        },
      ]);
      this.refreshSearchIndex();
      return updatedUndoRecord;
    } catch (error) {
      Log.warn(
        "[OutputHistoryManager] Failed to mark undo record as redone:",
        error
      );
      return undefined;
    }
  }

  // ============================================================================
  // Private helpers
  // ============================================================================

  /**
   * Enrich all workspace snapshots in a loaded history by hydrating
   * `beforeContent` for gitHead entries that were missing it.
   * Returns the same history object reference if nothing changed.
   */
  private async enrichSnapshotsInHistory(
    history: WorkflowOutputHistory
  ): Promise<WorkflowOutputHistory> {
    const enrichStep = async (stepOutput: StepOutput): Promise<StepOutput> => {
      if (!stepOutput.workspaceSnapshot) {
        return stepOutput;
      }
      const enriched = await this.enrichWorkspaceSnapshot(
        stepOutput.workspaceSnapshot
      );
      if (enriched === stepOutput.workspaceSnapshot) {
        return stepOutput;
      }
      return { ...stepOutput, workspaceSnapshot: enriched };
    };

    const promptEntries = await Promise.all(
      Object.entries(history.promptOutputs).map(
        async ([k, v]): Promise<[number, StepOutput]> => [
          Number(k),
          await enrichStep(v),
        ]
      )
    );

    let finalStepOutputs = history.finalStepOutputs;
    if (finalStepOutputs) {
      const finalEntries = await Promise.all(
        Object.entries(finalStepOutputs).map(
          async ([k, v]): Promise<[number, StepOutput]> => [
            Number(k),
            await enrichStep(v),
          ]
        )
      );
      finalStepOutputs = Object.fromEntries(finalEntries);
    }

    const promptOutputs: WorkflowOutputHistory["promptOutputs"] =
      Object.fromEntries(promptEntries);

    return { ...history, promptOutputs, finalStepOutputs };
  }

  private enrichWorkspaceSnapshot(
    snapshot: WorkspaceSnapshot
  ): Promise<WorkspaceSnapshot> {
    return this.snapshotService.enrichSnapshotBeforeContent(
      snapshot,
      this._workspaceFolderPath
    );
  }

  private getSnapshotCacheKey(
    historyFilePath: string,
    target: OutputExecutionTarget
  ): string {
    return `${historyFilePath}:${JSON.stringify(target)}`;
  }

  private async saveTimelineExecutionOutput(
    historyFilePath: string,
    target: OutputExecutionTarget,
    cliOutputs: CliOutput[],
    definitionRevision?: number,
    phase?: ExecutionPhase
  ): Promise<void> {
    if (cliOutputs.length === 0) {
      return;
    }

    const eventDrafts: WorkflowTimelineEventDraft[] = cliOutputs.map(
      (cliOutput) => ({
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: cliOutput.timestampMs ?? Date.now(),
        target,
        runIndex: cliOutput.runIndex ?? 0,
        attemptIndex: cliOutput.attemptIndex ?? 0,
        phase,
        definitionRevision,
        responseKind: cliOutput.source
          ? getTimelineAttemptKindForScriptOutputSource(cliOutput.source)
          : TIMELINE_ATTEMPT_KINDS.AI,
        payload: { cliOutput },
      })
    );

    eventDrafts.sort((left, right) => left.timestampMs - right.timestampMs);
    const events = await this.timelineRecorder.appendEvents(
      historyFilePath,
      eventDrafts
    );
    await this.applyTokenEvents(historyFilePath, events);
    this.refreshSearchIndex();
  }

  private async applyTokenEvents(
    historyFilePath: string,
    events: readonly import("../../types/WorkflowTimelineTypes").WorkflowTimelineEvent[],
    isFinal?: boolean
  ): Promise<void> {
    await this.hydrateTokenTotals(historyFilePath);
    const reducer = this.tokenReducers.get(historyFilePath);
    if (!reducer) {
      return;
    }
    const totals = reducer.appendEvents(events, { isFinal });
    if (totals) {
      await this.persistTokenTotals(historyFilePath, totals);
    }
  }

  /** Repair the fast-path copy during startup recovery without rescanning on list reads. */
  private async repairWorkingFileTokenTotals(
    address: RunAddress,
    tokenTotals: WorkflowTokenTotals
  ): Promise<void> {
    try {
      const runFilePath = WorkflowPaths.runStatePath(
        this._workspaceFolderPath,
        address
      );
      const statePath = address.child
        ? WorkflowPaths.childRunStatePath(
            this._workspaceFolderPath,
            address as ChildRunAddress
          )
        : undefined;
      if (statePath) {
        // A child with no `run.json` has nothing to repair: return before
        // taking a lock on a state file that is not there.
        try {
          await fs.promises.access(statePath);
        } catch (error) {
          if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return;
          throw error;
        }
        // A joined child's token totals live in its `run.json`, read and
        // written under its one lock so a concurrent state write is not lost.
        // An unreadable `run.json` throws its own error, never the copy's.
        const childAddress = address as ChildRunAddress;
        await withFileLock(statePath, async () => {
          if (
            await ChildRunStore.hasNewerState(
              this._workspaceFolderPath,
              childAddress
            )
          )
            return;
          const state = await ChildRunStore.readState(
            this._workspaceFolderPath,
            childAddress
          );
          if (
            JSON.stringify(state.runtime.tokenTotals) !==
            JSON.stringify(tokenTotals)
          ) {
            await ChildRunStore.writeState(
              this._workspaceFolderPath,
              childAddress,
              { ...state, runtime: { ...state.runtime, tokenTotals } },
              { skipLock: true }
            );
          }
        });
        return;
      }
      const workingFile = JSON.parse(
        await fs.promises.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      if (
        isNewerRunFile(workingFile) ||
        JSON.stringify(workingFile._runtime?.tokenTotals) ===
          JSON.stringify(tokenTotals)
      ) {
        return;
      }
      const updated = {
        ...workingFile,
        _runtime: {
          ...(workingFile._runtime ?? {}),
          tokenTotals,
        },
      } as WorkingFile;
      await WorkingFileManager.writeWorkingFileAtomic(runFilePath, updated);
    } catch (error) {
      Log.warn(
        `[OutputHistoryManager] failed to repair working-file token totals for ${address.workflowKey}/${address.runRef}${address.child ? ` (child)` : ""}:`,
        error
      );
    }
  }

  private async persistTokenTotals(
    historyFilePath: string,
    tokenTotals: WorkflowTokenTotals
  ): Promise<void> {
    let tokenTotalsChanged = false;
    await this.timelineRecorder.updateManifest(historyFilePath, (manifest) => {
      if (
        JSON.stringify(manifest.tokenTotals) === JSON.stringify(tokenTotals)
      ) {
        return manifest;
      }
      tokenTotalsChanged = true;
      return { ...manifest, tokenTotals };
    });
    if (tokenTotalsChanged) {
      await this.tokenTotalsChangedHandler?.(historyFilePath, tokenTotals);
    }
  }

  /**
   * Feed the workspace rollup only after the terminal aggregate is durable in
   * the run manifest. This is deliberately fire-and-forget: usage persistence
   * must never delay or fail a workflow terminal transition.
   */
  private feedUsageStores(historyFilePath: string): void {
    if (!ConfigurationUtils.shouldPersistObservedHarnessUsage()) return;
    // A child run counts as its root run (Q5): its finalize re-feeds the
    // root, whose tree totals include every descendant.
    const address = WorkflowPaths.parseRunTreeArtifactPath(
      this._workspaceFolderPath,
      historyFilePath
    );
    if (!address || address.fileName !== TIMELINE_STORAGE_FILES.MANIFEST) {
      return;
    }
    const rootManifestPath = WorkflowPaths.manifestPath(
      this._workspaceFolderPath,
      address.workflowKey,
      address.runRef
    );
    this.pendingObservedUsageFeed = this.pendingObservedUsageFeed
      .then(async () => {
        const manifest =
          await this.timelineRecorder.readManifest(rootManifestPath);
        const lifetimeContribution = await contributionFromRunTree(
          this._workspaceFolderPath,
          address.workflowKey,
          address.runRef,
          manifest
        );
        const tree = await observedTotalsFromRunTree(
          this._workspaceFolderPath,
          address.workflowKey,
          address.runRef,
          manifest
        );
        await Promise.all([
          this.observedHarnessUsageStore.upsertRunContribution(
            address.workflowKey,
            address.runRef,
            tree.tokenTotals,
            tree.updatedAt
          ),
          this.lifetimeUsageStore.upsertRunContribution(
            lifetimeContribution,
            lifetimeContribution.updatedAt
          ),
        ]);
      })
      .catch((error) => {
        Log.warn(
          "[OutputHistoryManager] Failed to persist usage rollups:",
          error
        );
      });
  }

  private createStatusMessageRecordedDraft(
    target: OutputExecutionTarget,
    statusMessage: StatusMessage,
    attempt: OutputAttemptRef | undefined
  ): WorkflowTimelineEventDraft {
    const draft = {
      eventType: TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED,
      timestampMs: statusMessage.timestamp,
      target,
      payload: {
        statusMessage,
      },
    };
    return attempt ? { ...draft, ...attempt } : draft;
  }

  /**
   * Kick off a search-index refresh without blocking the history write. The
   * index service coalesces bursts internally, so firing this after every
   * append is cheap. Awaiting it here previously stalled workflow completion on
   * a full index rebuild (and contributed to the extension-host OOM).
   */
  public refreshSearchIndex(): Promise<void> {
    this.pendingIndexRefresh = this.historySearchIndexService
      .enqueueWorkspaceRefresh(this._workspaceFolderPath)
      .then(() => undefined)
      .catch(() => {
        /* index refresh failures are logged inside the index service */
      });
    return this.pendingIndexRefresh;
  }

  /**
   * Resolves once any in-flight background search-index refresh has settled.
   * Search-index writes are intentionally fire-and-forget, so callers that need
   * a quiescent workspace (disposal, tests deleting the workspace dir) should
   * await this first to avoid racing a rebuild still writing to `.search-index`.
   */
  async flushPendingIndexRefresh(): Promise<void> {
    await this.pendingIndexRefresh;
  }
}

/** The key with the highest count; ties resolve to the first-inserted key. */
function mostUsedValue(
  counts: ReadonlyMap<string, number>
): string | undefined {
  let best: string | undefined;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}
