import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { findRunViewBodyCandidates } from "../../utils/RunViewBodyFind";
import { RUN_VIEW_INITIAL_BODY_BUDGET_BYTES } from "../../utils/RunViewPaging";
import {
  RUN_VIEW_PAGE_KINDS,
  type RunViewPages,
} from "../../utils/RunViewPagedHistory";
import * as fs from "fs";
import * as path from "path";
import {
  type RunRef,
  type RunWarning,
  type WorkflowKey,
  type WorkflowLineageViewAddress,
  type WorkflowViewAddress,
  type InlineViewAddress,
  type WorkingFile,
  type WorkflowSummary,
  type WorkflowRunAddress,
} from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  MESSAGE_TYPES,
  NODE_ERROR_CODES,
  RUN_DEFINITION_INTEGRITY,
  RUN_UNAVAILABLE_NOTICES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type ExecutionState,
} from "../../types/DashboardConstants";
import { WorkingFileManager } from "../WorkingFileManager";
import {
  describeViewAddress,
  requireLineageViewAddress,
  sameViewAddress,
} from "../../utils/WorkflowViewAddress";
import type {
  ActiveTerminalWorkflowRef,
  RunSummariesLoadedMessage,
  RunViewLoadedMessage,
  RunViewPagesLoadedMessage,
  OutputBookmarkRequestMessage,
  OutputBookmarksUpdatedMessage,
  ShownRunSummaryUpdatedMessage,
  WorkflowViewIdentityMessage,
} from "../../types/WebviewMessageTypes";
import { Log } from "../../utils/Log";
import { pathsEqual, resolvedPathKey } from "../../utils/PathCasing";
import { sameRunWarnings } from "../../utils/RunWarningDerivation";
import { noteMemoryActivity } from "../../utils/MemoryDiagnostics";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import { secretRedactionService } from "../../utils/SecretRedactionService";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  isTerminalExecutionState,
  OutputHistoryManager,
} from "./OutputHistoryManager";
import { ChildRunRowReader } from "./ChildRunRowReader";
import {
  readResolvedWorkflowSources,
  resolvedWorkflowSourceCheck,
  type ResolvedWorkflowSourceCheck,
} from "./ResolvedWorkflowSourceCheck";
import { ChildRunStore } from "./ChildRunStore";
import type { OutputBookmarkList } from "../../types/OutputBookmarkTypes";
import {
  changeRunOutputBookmarks,
  readRunOutputBookmarks,
} from "./RunOutputBookmarks";
import { RunUnavailableError } from "./RunUnavailableError";
import {
  isChildRunAddress,
  type ChildRunAddress,
  type RunAddress,
} from "../../types/SubWorkflowTypes";
import { childPathKey } from "../../utils/ChildRunSelector";
import { resolve as resolveInlineChildRun } from "./InlineChildRunResolver";
import type { InlineChildRunResolution } from "./InlineChildRunResolver";
import type {
  WorkflowOutputHistory,
  WorkspaceSnapshot,
} from "../../types/OutputHistoryTypes";
import { PostMessageDashboardSink } from "../../ui/PostMessageDashboardSink";
import { sendAsMessageBatch } from "../../ui/MessageBatchSender";
import { WorkflowTaggedSink } from "../WorkflowTaggedSink";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type {
  HeadlessApprovalRequestMessage,
  HeadlessControlTargetMessage,
} from "../../types/WebviewMessageTypes";
import {
  getLineageLastModifiedAt,
  stripLegacyWorkingFileLineageMetadata,
} from "../../utils/WorkingFileMetadata";
import type { RunLifecycleViewPort } from "./RunLifecycleService";
import { RunHistoryCache, type RunHistoryCacheLimits } from "./RunHistoryCache";
import {
  onRunWarningsChanged,
  type RunWarningsChangedEvent,
} from "./RunWarningsCache";

/** The active-workflow id announced for a child view no live instance serves. */
const CHILD_RUN_VIEW_WORKFLOW_ID_PREFIX = "child-run-view:";

/** Whether a live state's execution state is one of {@link ACTIVE_EXECUTION_STATES}. */
function isActiveExecutionState(state: string): boolean {
  return [...ACTIVE_EXECUTION_STATES].some((active) => active === state);
}

/** Whether a run has reached a state whose summary push is ready without retrying. */
function isSettledOrPausedExecutionState(state: ExecutionState): boolean {
  return isTerminalExecutionState(state) || state === EXECUTION_STATES.PAUSED;
}

export interface DefinitionRollbackInvalidation {
  fromRevision: number;
  restoredRevision: number;
  descriptorRevision: number;
}

export interface StepColorInvalidation {
  kind: "stepColor";
  indices: number[];
}

/** The instance/view state consumed by the addressed-view read path. */
export interface RunViewPublisherRegistryPort {
  getViewAddressRegistry(): Map<string, WorkflowViewAddress | null>;
  setViewAddress(clientId: string, address: WorkflowViewAddress): void;
  getViewMessageSinks(): Map<string, (message: unknown) => void>;
  getLineageBindingClients(): Set<string>;
  getViewedWorkflowId(clientId: string): string | null;
  setViewedWorkflowId(clientId: string, workflowId: string | null): void;
  findInstanceForLineage(
    workflowKey: WorkflowKey
  ): RunViewPublisherInstance | undefined;
  /** The live instance executing exactly this run (a launcher-owned child included). */
  findInstanceForRunAddress(
    address: RunAddress
  ): RunViewPublisherInstance | undefined;
  findInstance(workflowId: string): RunViewPublisherInstance | undefined;
}

export interface RunViewPublisherInstance {
  readonly id: string;
  getSummary(): WorkflowSummary;
  replayBufferedOutputTo(sink: IDashboardSink): void;
  getActiveStepIndices(): number[];
  getRunViewLiveState(): RunViewLoadedMessage["liveState"];
  replayOpenHeadlessControlTargets(
    send: (message: HeadlessControlTargetMessage) => void
  ): void;
  replayPendingHeadlessApprovals(
    send: (message: HeadlessApprovalRequestMessage) => void
  ): void;
}

export interface RunViewPublisherExternalRunWatchPort {
  ensureExternalRunWatchSession?(workingFilePath: string): Promise<boolean>;
  watchChildRows?(
    clientId: string,
    runDirectory: string,
    onChange: () => void
  ): Promise<void>;
  unwatchChildRows?(clientId: string): void;
  hasSession(workflowId: string): boolean;
  getEntry(workflowId: string): { summary: WorkflowSummary } | undefined;
}

export interface RunViewPublisherHost {
  readonly workspaceRoot: string | undefined;
  readonly lineageRepository: RunViewPublisherLineageRepository;
  readonly registry: RunViewPublisherRegistryPort;
  readonly externalRunWatch: RunViewPublisherExternalRunWatchPort;
  readonly loadFreshInstanceAndReplay: (
    filePath: string,
    clientId: string,
    send: (message: unknown) => void,
    options?: { skipReplay?: boolean }
  ) => Promise<void>;
  readonly findExecutionRunRef: (
    workflowKey: WorkflowKey
  ) => RunRef | undefined;
  readonly getActiveTerminalWorkflowRefs: () => ActiveTerminalWorkflowRef[];
  readonly replayTerminalSessionsTo: (
    workflowId: string,
    send: (message: unknown) => void,
    clientId: string
  ) => void;
}

export interface RunViewPublisherLineageRepository {
  readDescriptor(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<{
    revision: number;
    lastModifiedAt: number;
    workflowName: string;
    isSystemGenerated?: boolean;
    importedFrom?: import("../../types/CtrlYokeTypes").WorkflowLineageDescriptor["importedFrom"];
  }>;
}

interface AddressedRunView {
  workingFile: WorkingFile;
  history: RunViewLoadedMessage["history"];
  runSummaries: RunViewLoadedMessage["runSummaries"];
  workflowProperties: RunViewLoadedMessage["workflowProperties"];
  descriptorRevision: number;
  workflowName: string;
  importedFrom?: import("../../types/CtrlYokeTypes").WorkflowLineageDescriptor["importedFrom"];
  isSystemGenerated: boolean;
  definitionChangedOutside?: RunViewLoadedMessage["definitionChangedOutside"];
  shownRunSummary?: RunViewLoadedMessage["shownRunSummary"];
  childRunRows?: RunViewLoadedMessage["childRunRows"];
  runWarnings?: RunViewLoadedMessage["runWarnings"];
  resolvedWorkflowSources?: RunViewLoadedMessage["resolvedWorkflowSources"];
  bookmarks?: RunViewLoadedMessage["bookmarks"];
  bookmarksReadOnly?: RunViewLoadedMessage["bookmarksReadOnly"];
}

/** Keep the snapshot index in run-view messages; full file bodies are fetched per consumer. */
function stripSnapshotContents(
  history: WorkflowOutputHistory | null
): WorkflowOutputHistory | null {
  if (!history) return history;
  const stripSnapshot = (snapshot: WorkspaceSnapshot | undefined) => {
    if (!snapshot) return snapshot;
    return {
      ...snapshot,
      changedFiles: snapshot.changedFiles.map((change) => {
        const hasCapturedContent =
          change.beforeContent !== undefined ||
          change.contentToRestore !== undefined;
        if (!hasCapturedContent) return change;
        const {
          beforeContent: _beforeContent,
          contentToRestore: _contentToRestore,
          ...indexEntry
        } = change;
        return { ...indexEntry, contentAvailableOnDemand: true };
      }),
    };
  };
  const stripOutputs = (outputs: WorkflowOutputHistory["promptOutputs"]) =>
    Object.fromEntries(
      Object.entries(outputs).map(([index, output]) => [
        index,
        {
          ...output,
          workspaceSnapshot: stripSnapshot(output.workspaceSnapshot),
        },
      ])
    );
  return {
    ...history,
    promptOutputs: stripOutputs(history.promptOutputs),
    ...(history.finalStepOutputs
      ? { finalStepOutputs: stripOutputs(history.finalStepOutputs) }
      : {}),
  };
}

interface HistoryCacheStamp {
  nextSequence: number;
  lastUpdatedAt: number;
  sourceFilesStamp: string;
}

/** The top-level run a RUN view address names. */
export function runAddressOfView(
  address: Extract<WorkflowViewAddress, { kind: "run" }>
): WorkflowRunAddress {
  return { workflowKey: address.workflowKey, runRef: address.runRef };
}

/**
 * The run whose data a view address shows, or undefined when it shows none: a
 * RUN address maps to its root, and
 * a run-mode INLINE address to the child run its resolution selected. A draft
 * and a definition-mode INLINE address show no run.
 */
export function runAddressOfViewAddress(
  address: WorkflowViewAddress,
  resolution?: Pick<InlineChildRunResolution, "runAddress">
): RunAddress | undefined {
  switch (address.kind) {
    case WORKFLOW_VIEW_ADDRESS_KIND.RUN:
      return runAddressOfView(address);
    case WORKFLOW_VIEW_ADDRESS_KIND.INLINE:
      return resolution?.runAddress;
    default:
      return undefined;
  }
}

const CHILD_ROWS_THROTTLE_MS = 500;

/** Owns addressed run-view reads, fan-out, identity publication, and refreshes. */
export class RunViewPublisher implements RunLifecycleViewPort {
  private readonly childRunRowReader = new ChildRunRowReader();
  private disposed = false;
  private readonly childRowTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly summaryRetryWaiters = new Map<string, () => void>();
  private readonly coldWarningScansInFlight = new Map<
    string,
    { rerun: boolean; run: RunAddress; manifestPath: string }
  >();

  private cancelChildRowTimer(key: string): void {
    const pending = this.childRowTimers.get(key);
    if (pending) clearTimeout(pending);
    this.childRowTimers.delete(key);
    const cancelWaiter = this.summaryRetryWaiters.get(key);
    if (cancelWaiter) {
      this.summaryRetryWaiters.delete(key);
      cancelWaiter();
    }
  }

  /** Whether any connected dashboard client currently displays `run`. */
  hasViewerForRun(run: RunAddress): boolean {
    for (const [clientId] of this.host.registry.getViewMessageSinks()) {
      const shown = this.shownRunOfClient(clientId);
      if (shown && WorkflowPaths.isSameRunAddress(shown, run)) {
        return true;
      }
    }
    return false;
  }

  /** A child attempt was deleted: drop its cached row and the rows of anything beneath it. */
  forgetChildRun(child: ChildRunAddress): void {
    const root = this.host.workspaceRoot;
    if (!root) return;
    this.childRunRowReader.clearRun(WorkflowPaths.runAddressDir(root, child));
  }

  /** Coalesce a child's progress into one parent-row refresh per client. */
  scheduleChildRows(child: ChildRunAddress): void {
    const parent = WorkflowPaths.parentAddressOf(child);
    for (const [clientId] of this.host.registry.getViewMessageSinks()) {
      const shown = this.shownRunOfClient(clientId);
      if (
        !shown ||
        !WorkflowPaths.isSameRunAddress(shown, parent) ||
        this.childRowTimers.has(clientId)
      )
        continue;
      this.scheduleRowsForClient(clientId, parent);
    }
  }

  /**
   * A child run settled: send its final summary to every client showing it.
   * Delegates to {@link scheduleShownRunSummary}.
   */
  scheduleShownChildSummary(child: ChildRunAddress): void {
    this.scheduleShownRunSummary(child);
  }

  /**
   * A run (top-level or inline child) settled or paused: send its fresh
   * summary (including `endReason`) and warnings to every client showing it.
   * Coalesced by default, which also lets the run file's final write land
   * before it is read.
   */
  scheduleShownRunSummary(
    run: RunAddress,
    options?: { immediate?: boolean }
  ): void {
    if (this.disposed) return;
    for (const [clientId] of this.host.registry.getViewMessageSinks()) {
      const shown = this.shownRunOfClient(clientId);
      if (!shown || !WorkflowPaths.isSameRunAddress(shown, run)) continue;
      const timerKey = `${clientId}:summary`;
      if (options?.immediate) {
        this.cancelChildRowTimer(timerKey);
        this.cancelChildRowTimer(`${clientId}:summary-retry`);
        void this.publishShownRunSummary(clientId, run);
        continue;
      }
      if (this.childRowTimers.has(timerKey)) continue;
      this.childRowTimers.set(
        timerKey,
        setTimeout(() => {
          this.childRowTimers.delete(timerKey);
          void this.publishShownRunSummary(clientId, run);
        }, CHILD_ROWS_THROTTLE_MS)
      );
    }
  }

  /** Push live warning updates directly to every client showing `run`. */
  publishShownRunWarnings(run: RunAddress, runWarnings: RunWarning[]): void {
    if (this.disposed) return;
    const message: ShownRunSummaryUpdatedMessage = {
      type: MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED,
      run,
      runWarnings,
    };
    for (const [clientId, send] of this.host.registry.getViewMessageSinks()) {
      const shown = this.shownRunOfClient(clientId);
      if (!shown || !WorkflowPaths.isSameRunAddress(shown, run)) continue;
      send(message);
    }
  }

  /** Send `run`'s bookmark list to every client showing it. */
  private publishShownRunBookmarks(
    run: RunAddress,
    list: OutputBookmarkList
  ): void {
    if (this.disposed) return;
    const message: OutputBookmarksUpdatedMessage = {
      type: MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED,
      run,
      ...list,
    };
    for (const [clientId, send] of this.host.registry.getViewMessageSinks()) {
      const shown = this.shownRunOfClient(clientId);
      if (!shown || !WorkflowPaths.isSameRunAddress(shown, run)) continue;
      send(message);
    }
  }

  /**
   * Apply a client's bookmark change and publish the new list. An unknown run
   * is ignored. Whether the run is executing, here or elsewhere, does not
   * matter. Throws when the write fails.
   */
  async changeOutputBookmarks(
    request: OutputBookmarkRequestMessage
  ): Promise<void> {
    const bookmarks = await changeRunOutputBookmarks(
      this.requireWorkspaceRoot(),
      request
    );
    if (!bookmarks) {
      Log.warn(`[OutputBookmarks] ignored ${request.type} for an unknown run`);
      return;
    }
    this.publishShownRunBookmarks(request.run, { bookmarks });
  }

  /** The bookmark list of `run` as it is on disk, for one client. */
  async readOutputBookmarksMessage(
    run: RunAddress
  ): Promise<OutputBookmarksUpdatedMessage> {
    return {
      type: MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED,
      run,
      ...(await readRunOutputBookmarks(this.requireWorkspaceRoot(), run)),
    };
  }

  private handleRunWarningsChanged(event: RunWarningsChangedEvent): void {
    if (this.disposed || !this.host.workspaceRoot) return;
    const run = WorkflowPaths.runAddressOfManifestPath(event.manifestPath);
    if (!run) return;
    const expectedManifest = WorkflowPaths.runAddressManifestPath(
      this.host.workspaceRoot,
      run
    );
    if (!pathsEqual(event.manifestPath, expectedManifest)) return;

    if (!this.hasViewerForRun(run)) return;

    if (event.warnings !== undefined) {
      this.publishShownRunWarnings(run, event.warnings);
      return;
    }
    const key = resolvedPathKey(event.manifestPath);
    const existing = this.coldWarningScansInFlight.get(key);
    if (existing) {
      existing.rerun = true;
      return;
    }
    const state = { rerun: false, run, manifestPath: event.manifestPath };
    this.coldWarningScansInFlight.set(key, state);
    void this.drainColdWarningScan(key, state);
  }

  private async drainColdWarningScan(
    key: string,
    state: { rerun: boolean; run: RunAddress; manifestPath: string }
  ): Promise<void> {
    let lastPublished: RunWarning[] | undefined;
    try {
      for (;;) {
        state.rerun = false;
        const root = this.host.workspaceRoot;
        if (this.disposed || !root || !this.hasViewerForRun(state.run)) {
          return;
        }
        const history = new OutputHistoryManager(root);
        const warnings = await history
          .findRunWarnings(state.manifestPath)
          .catch(() => undefined);
        if (this.disposed) {
          return;
        }
        if (
          warnings !== undefined &&
          (lastPublished === undefined ||
            !sameRunWarnings(lastPublished, warnings))
        ) {
          lastPublished = warnings;
          this.publishShownRunWarnings(state.run, warnings);
        }
        if (!state.rerun) {
          return;
        }
      }
    } finally {
      if (this.coldWarningScansInFlight.get(key) === state) {
        this.coldWarningScansInFlight.delete(key);
      }
    }
  }

  private async publishShownRunSummary(
    clientId: string,
    run: RunAddress
  ): Promise<void> {
    const root = this.host.workspaceRoot;
    if (!root) return;
    const stillShown = (): boolean => {
      // A dispose() while a read is in flight must not arm the retry or push.
      if (this.disposed) return false;
      const shown = this.shownRunOfClient(clientId);
      return !!shown && WorkflowPaths.isSameRunAddress(shown, run);
    };
    if (!stillShown()) return;
    const history = new OutputHistoryManager(root);
    let summary = await history.getRunSummaryAtAddress(run);
    if (
      summary &&
      !isSettledOrPausedExecutionState(summary.executionState) &&
      stillShown()
    ) {
      const timerKey = `${clientId}:summary-retry`;
      this.cancelChildRowTimer(timerKey);
      const shouldRetry = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          this.childRowTimers.delete(timerKey);
          this.summaryRetryWaiters.delete(timerKey);
          resolve(true);
        }, CHILD_ROWS_THROTTLE_MS);
        this.childRowTimers.set(timerKey, timer);
        this.summaryRetryWaiters.set(timerKey, () => resolve(false));
      });
      if (!shouldRetry || !stillShown()) return;
      summary = await history.getRunSummaryAtAddress(run);
    }
    if (!summary || !stillShown()) return;
    const runWarnings = await history
      .findRunWarnings(history.getHistoryFilePath(run))
      .catch(() => []);
    if (!stillShown()) return;
    const message: ShownRunSummaryUpdatedMessage = {
      type: MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED,
      run,
      summary,
      runWarnings,
    };
    this.host.registry.getViewMessageSinks().get(clientId)?.(message);
  }

  private scheduleRowsForClient(clientId: string, run: RunAddress): void {
    if (this.childRowTimers.has(clientId)) return;
    const timer = setTimeout(() => {
      this.childRowTimers.delete(clientId);
      void this.publishChildRows(clientId, run);
    }, CHILD_ROWS_THROTTLE_MS);
    this.childRowTimers.set(clientId, timer);
  }

  private async publishChildRows(
    clientId: string,
    run: RunAddress
  ): Promise<void> {
    const root = this.host.workspaceRoot;
    const address = this.getViewAddress(clientId);
    const shown = this.shownRunOfClient(clientId);
    if (!root || !shown || !WorkflowPaths.isSameRunAddress(shown, run)) return;
    try {
      const working = await ChildRunStore.readRunFileForDisplay(root, run);
      const rows = await this.childRunRowReader.read(root, run, working);
      if (!sameViewAddress(this.getViewAddress(clientId), address)) return;
      const currentShown = this.shownRunOfClient(clientId);
      if (!currentShown || !WorkflowPaths.isSameRunAddress(currentShown, run))
        return;
      this.watchChildRows(clientId, run);
      this.host.registry.getViewMessageSinks().get(clientId)?.({
        type: MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED,
        run,
        rows,
      });
    } catch (error) {
      Log.warn(
        `[RunViewPublisher] Could not refresh child rows: ${String(error)}`
      );
    }
  }
  /**
   * Redacted run histories shared between clients. The workspace root is fixed
   * for the life of a publisher (a new workspace builds a new one), so this
   * cache cannot outlive its workspace.
   */
  private readonly runHistoryCache: RunHistoryCache;
  /** Clients whose current view is an interim child-run view. */
  private readonly childViewClients = new Set<string>();
  /** The in-flight view load per client; a newer load or forgetting the client voids it. */
  private readonly loadTokens = new Map<string, symbol>();
  /** The run whose child rows each client was last sent, for cache eviction. */
  private readonly rowRuns = new Map<string, RunAddress>();
  /** Evictions deferred while a related run is still shown. */
  private readonly deferredRowEvictions = new Set<string>();
  /** The child run each run-mode client was last shown, so paging need not re-resolve its address. */
  private readonly shownRuns = new Map<
    string,
    { address: InlineViewAddress; runAddress: ChildRunAddress }
  >();

  private readonly sourceCheck: Pick<ResolvedWorkflowSourceCheck, "check">;
  private readonly unsubscribeWarningsChanged: () => void;

  constructor(
    private readonly host: RunViewPublisherHost,
    options: {
      historyCacheLimits?: RunHistoryCacheLimits;
      pagingThresholdBytes?: number;
      sourceCheck?: Pick<ResolvedWorkflowSourceCheck, "check">;
    } = {}
  ) {
    this.sourceCheck = options.sourceCheck ?? resolvedWorkflowSourceCheck;
    this.runHistoryCache = new RunHistoryCache(
      options.historyCacheLimits,
      options.pagingThresholdBytes
    );
    this.unsubscribeWarningsChanged = onRunWarningsChanged((event) => {
      this.handleRunWarningsChanged(event);
    });
  }

  private beginLoad(clientId: string): symbol {
    const token = Symbol(clientId);
    this.loadTokens.set(clientId, token);
    return token;
  }

  private isCurrentLoad(clientId: string, token: symbol): boolean {
    return this.loadTokens.get(clientId) === token;
  }

  private endLoad(clientId: string, token: symbol): void {
    if (this.isCurrentLoad(clientId, token)) this.loadTokens.delete(clientId);
  }

  /** Void the client's in-flight load, so it delivers nothing and installs nothing. */
  voidClientLoad(clientId: string): void {
    this.loadTokens.delete(clientId);
  }

  private shownRunOfClient(clientId: string): RunAddress | undefined {
    const address = this.getViewAddress(clientId);
    return address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ? this.shownRuns.get(clientId)?.runAddress
      : address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
        ? runAddressOfView(address)
        : undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribeWarningsChanged();
    for (const key of [...this.childRowTimers.keys()]) {
      this.cancelChildRowTimer(key);
    }
    for (const cancelWaiter of this.summaryRetryWaiters.values()) {
      cancelWaiter();
    }
    this.summaryRetryWaiters.clear();
    this.coldWarningScansInFlight.clear();
    this.rowRuns.clear();
    this.deferredRowEvictions.clear();
    this.loadTokens.clear();
    for (const [clientId] of this.host.registry.getViewMessageSinks()) {
      this.runHistoryCache.unpin(clientId);
      this.host.externalRunWatch.unwatchChildRows?.(clientId);
    }
    this.childRunRowReader.clear();
  }

  private watchChildRows(clientId: string, run: RunAddress): void {
    const root = this.host.workspaceRoot;
    if (!root) return;
    const watch = this.host.externalRunWatch.watchChildRows?.(
      clientId,
      WorkflowPaths.runAddressDir(root, run),
      () => {
        const shown = this.shownRunOfClient(clientId);
        if (!shown || !WorkflowPaths.isSameRunAddress(shown, run)) {
          this.host.externalRunWatch.unwatchChildRows?.(clientId);
          return;
        }
        this.scheduleRowsForClient(clientId, run);
      }
    );
    void watch?.catch((error: unknown) =>
      Log.warn(
        `[RunViewPublisher] Could not watch child rows: ${String(error)}`
      )
    );
  }

  dropClientPin(clientId: string): void {
    this.releaseClientPin(clientId);
    const run = this.rowRuns.get(clientId);
    this.rowRuns.delete(clientId);
    if (run) this.evictRowCaches(run);
  }

  private releaseClientPin(clientId: string): void {
    this.runHistoryCache.unpin(clientId);
    this.host.externalRunWatch.unwatchChildRows?.(clientId);
    for (const key of [
      clientId,
      `${clientId}:summary`,
      `${clientId}:summary-retry`,
    ]) {
      // Also settles a pending summary-retry waiter, so its publish returns.
      this.cancelChildRowTimer(key);
    }
  }

  /**
   * Drop the reader caches of the run a client's rows described, unless
   * a client still shows that run, one inside it, or one containing it.
   */
  private evictRowCaches(run: RunAddress): void {
    const root = this.host.workspaceRoot;
    if (!root) return;
    const dir = WorkflowPaths.runAddressDir(root, run);
    this.deferredRowEvictions.add(dir);
    const shownDirs = [...this.rowRuns.values()].map((other) =>
      WorkflowPaths.runAddressDir(root, other)
    );
    for (const pending of this.deferredRowEvictions) {
      if (
        shownDirs.some(
          (other) =>
            other === pending ||
            other.startsWith(pending + path.sep) ||
            pending.startsWith(other + path.sep)
        )
      )
        continue;
      this.deferredRowEvictions.delete(pending);
      this.childRunRowReader.clearRun(pending);
    }
  }

  /** The cached JSON of a history this publisher delivered, for transports that splice it. */
  getSerializedHistory(history: object): string | undefined {
    return this.runHistoryCache.getSerializedHistory(history);
  }

  getViewAddress(clientId: string): WorkflowViewAddress | null {
    return this.host.registry.getViewAddressRegistry().get(clientId) ?? null;
  }

  getViewFilePath(clientId: string): string | null {
    const address = this.getViewAddress(clientId);
    if (!address || !this.host.workspaceRoot) return null;
    // A projection has no file under its own address, and its base's file is
    // its parent's definition, not its own. Callers that want the projection
    // go through the orchestrator's `getViewDefinition`.
    if (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) return null;
    return this.resolveAddressFilePath(this.host.workspaceRoot, address);
  }

  private resolveAddressFilePath(
    workspaceRoot: string,
    viewAddress: WorkflowViewAddress
  ): string {
    const address = requireLineageViewAddress(viewAddress);
    return address.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
      ? WorkflowPaths.draftFilePath(workspaceRoot, address.workflowKey)
      : WorkflowPaths.runStatePath(workspaceRoot, runAddressOfView(address));
  }

  private resolveAddressDirectory(
    workspaceRoot: string,
    viewAddress: WorkflowViewAddress
  ): string {
    const address = requireLineageViewAddress(viewAddress);
    return address.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
      ? WorkflowPaths.draftDir(workspaceRoot, address.workflowKey)
      : WorkflowPaths.runAddressDir(workspaceRoot, runAddressOfView(address));
  }

  async getViewIdentity(
    clientId: string
  ): Promise<WorkflowViewIdentityMessage | null> {
    const address = this.getViewAddress(clientId);
    return address ? this.buildViewIdentityForAddress(address) : null;
  }

  private async buildViewIdentityForAddress(
    address: WorkflowViewAddress
  ): Promise<WorkflowViewIdentityMessage | null> {
    const workspaceRoot = this.host.workspaceRoot;
    if (!workspaceRoot) return null;
    // A projection has no revisions of its own: its edits are checked against
    // and commit to its base, so its identity carries the base's revisions
    // under the projection's own address.
    const fileAddress =
      address.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        ? address.base
        : address;
    try {
      const [content, descriptor] = await Promise.all([
        fs.promises.readFile(
          this.resolveAddressFilePath(workspaceRoot, fileAddress),
          "utf8"
        ),
        this.host.lineageRepository.readDescriptor(
          workspaceRoot,
          address.workflowKey
        ),
      ]);
      return {
        type: MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY,
        address,
        runDirectory: this.resolveAddressDirectory(workspaceRoot, fileAddress),
        definitionRevision:
          (JSON.parse(content) as WorkingFile).definitionRevision ?? 1,
        descriptorRevision: descriptor.revision,
        isSystemGenerated: descriptor.isSystemGenerated ?? false,
      };
    } catch (error) {
      Log.warn(
        `[WorkflowOrchestrator] Could not resolve view identity for ${describeViewAddress(address)}: ${getErrorMessage(error)}`
      );
      return null;
    }
  }

  async publishRunRevisionsToViewers(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void> {
    const address: WorkflowViewAddress = {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef,
    };
    const sends: Array<(message: unknown) => void> = [];
    for (const [
      clientId,
      viewed,
    ] of this.host.registry.getViewAddressRegistry()) {
      if (!sameViewAddress(viewed, address)) continue;
      const send = this.host.registry.getViewMessageSinks().get(clientId);
      if (send) sends.push(send);
    }
    if (sends.length === 0) return;
    const identity = await this.buildViewIdentityForAddress(address);
    if (!identity) return;
    for (const send of sends) send(identity);
  }

  async publishViewIdentityToViewers(
    clientId: string
  ): Promise<WorkflowViewIdentityMessage | null> {
    const identity = await this.getViewIdentity(clientId);
    if (!identity) return null;
    for (const [otherId, send] of this.host.registry.getViewMessageSinks()) {
      if (
        otherId !== clientId &&
        sameViewAddress(this.getViewAddress(otherId), identity.address)
      ) {
        send(identity);
      }
    }
    return identity;
  }

  async bindClientToAddressedLineage(
    address: WorkflowViewAddress,
    send: (message: unknown) => void,
    clientId: string
  ): Promise<string | null> {
    const binding = this.host.registry.getLineageBindingClients();
    if (binding.has(clientId)) return null;

    const boundId = this.host.registry.getViewedWorkflowId(clientId);
    if (
      address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
      !this.host.externalRunWatch.hasSession(address.workflowKey)
    ) {
      const workspaceRoot = this.requireWorkspaceRoot();
      const filePath = this.resolveAddressFilePath(workspaceRoot, address);
      if (
        await this.host.externalRunWatch.ensureExternalRunWatchSession?.(
          filePath
        )
      ) {
        this.host.registry.setViewedWorkflowId(clientId, address.workflowKey);
        return address.workflowKey;
      }
    }
    const resident = this.host.externalRunWatch.hasSession(address.workflowKey)
      ? address.workflowKey
      : this.host.registry.findInstanceForLineage(address.workflowKey)?.id;
    // Coming back from a child view the client's active workflow is the
    // child's (or a placeholder), so the unchanged binding is re-announced.
    const leavingChildView = this.childViewClients.delete(clientId);
    if (boundId === resident && !leavingChildView) return null;

    binding.add(clientId);
    try {
      if (resident) {
        this.host.registry.setViewedWorkflowId(clientId, resident);
        return resident;
      }
      const workspaceRoot = this.requireWorkspaceRoot();
      await this.host.loadFreshInstanceAndReplay(
        this.resolveAddressFilePath(workspaceRoot, address),
        clientId,
        send,
        { skipReplay: true }
      );
      return this.host.registry.getViewedWorkflowId(clientId);
    } finally {
      binding.delete(clientId);
    }
  }

  /**
   * Bind a client to the run it is shown. A child run (a run-mode INLINE frame) binds to the child's own live instance when
   * this process runs it, so its terminal and live output still reach the
   * client; otherwise it announces a placeholder that matches no live message,
   * so the root run's output (the host's binding is untouched) never paints
   * there. A lineage re-binds to the lineage's resident, re-announcing it when
   * the client was last shown a child.
   */
  async bindClientToShownRun(
    target: ChildRunAddress,
    clientId: string
  ): Promise<string | null> {
    this.childViewClients.add(clientId);
    const child = this.host.registry.findInstanceForRunAddress(target);
    if (child) {
      this.host.registry.setViewedWorkflowId(clientId, child.id);
      return child.id;
    }
    return `${CHILD_RUN_VIEW_WORKFLOW_ID_PREFIX}${target.workflowKey}/${target.runRef}/${childPathKey(target.child)}`;
  }

  /**
   * Show a run-mode INLINE frame's child run: bind the client to it and send
   * `RUN_VIEW_LOADED` under the INLINE `address`, with the child's own working
   * file and history. `runSummaries` stay the root lineage's. Resolves to false
   * (and delivers nothing) when the client was forgotten while the view was
   * being read, so a disconnect cannot leave state behind.
   */
  async loadShownRunViewForClient(
    address: InlineViewAddress,
    runAddress: ChildRunAddress,
    send: (message: unknown) => void,
    clientId: string,
    requestId?: string
  ): Promise<boolean> {
    const workspaceRoot = this.requireWorkspaceRoot();
    const token = this.beginLoad(clientId);
    try {
      const view = await this.readAddressedRunView(
        workspaceRoot,
        address,
        `request=${requestId ?? "none"}`,
        runAddress
      );
      // A voided load must not bind: the bind is synchronous, so checking
      // first and binding straight after leaves nothing behind.
      if (!this.isCurrentLoad(clientId, token)) return false;
      const boundWorkflowId = await this.bindClientToShownRun(
        runAddress,
        clientId
      );
      this.shownRuns.set(clientId, { address, runAddress });
      this.deliverRunView(
        address,
        view,
        send,
        clientId,
        boundWorkflowId,
        requestId,
        undefined,
        false,
        false,
        runAddress
      );
      return true;
    } finally {
      this.endLoad(clientId, token);
    }
  }

  /**
   * The client stopped being shown a child run: it binds to its parent's
   * lineage again, and, when it returned to the base itself, gets the base's
   * view back (a definition-mode frame needs no snapshot: its own view
   * carries the definition).
   */
  async leaveShownRunView(
    base: WorkflowLineageViewAddress,
    send: (message: unknown) => void,
    clientId: string,
    options: { reloadBase: boolean }
  ): Promise<void> {
    this.shownRuns.delete(clientId);
    if (options.reloadBase) {
      await this.loadRunViewForClient(base, send, clientId);
      return;
    }
    const boundWorkflowId = await this.bindClientToAddressedLineage(
      base,
      send,
      clientId
    );
    if (!boundWorkflowId) return;
    this.announceBinding(send, boundWorkflowId);
    this.host.replayTerminalSessionsTo(boundWorkflowId, send, clientId);
  }

  /** Release state retained for a disconnected or navigating client. */
  forgetClient(clientId: string): void {
    this.voidClientLoad(clientId);
    this.childViewClients.delete(clientId);
    this.shownRuns.delete(clientId);
    this.dropClientPin(clientId);
  }

  /** Tell a client which workflow it is now bound to. */
  private announceBinding(
    send: (message: unknown) => void,
    workflowId: string,
    requestId?: string
  ): void {
    const instance = this.host.registry.findInstance(workflowId);
    send({
      type: MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS,
      workflows: this.host.getActiveTerminalWorkflowRefs(),
    });
    send({
      type: MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED,
      workflowId,
      workingFilePath:
        instance?.getSummary().workingFilePath ??
        this.host.externalRunWatch.getEntry(workflowId)?.summary
          .workingFilePath ??
        null,
      requestId,
    });
  }

  /**
   * The run a client's view address shows: the cached child run of its
   * run-mode frame when `address` is the one it was shown, else resolved from
   * disk. Undefined when the address shows no run.
   */
  private async resolveShownRun(
    clientId: string,
    address: WorkflowViewAddress
  ): Promise<RunAddress | undefined> {
    if (address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      return runAddressOfViewAddress(address);
    }
    const shown = this.shownRuns.get(clientId);
    if (shown && sameViewAddress(shown.address, address)) {
      return shown.runAddress;
    }
    const workspaceRoot = this.host.workspaceRoot;
    if (!workspaceRoot) return undefined;
    return runAddressOfViewAddress(
      address,
      await resolveInlineChildRun(workspaceRoot, address)
    );
  }

  /** Re-send a client's current run view: its run-mode child, or a draft/run lineage view. */
  private async reloadShownView(
    address: WorkflowViewAddress,
    send: (message: unknown) => void,
    clientId: string
  ): Promise<void> {
    if (address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      await this.loadRunViewForClient(address, send, clientId);
      return;
    }
    const runAddress = await this.resolveShownRun(clientId, address);
    if (runAddress && isChildRunAddress(runAddress)) {
      await this.loadShownRunViewForClient(address, runAddress, send, clientId);
    }
  }

  async loadRunViewForClient(
    address: WorkflowViewAddress,
    send: (message: unknown) => void,
    clientId: string,
    requestId?: string,
    definitionRollback?: DefinitionRollbackInvalidation,
    announceReplayBoundary = false,
    skipTerminalReplay = false
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    // A deleted run is refused before anything is bound, so the client keeps
    // the view it had instead of being bound to a lineage it never shows.
    await this.assertRunAvailable(workspaceRoot, address);
    // Only now is the client really leaving a child view, so its shown run and
    // pin go. `childViewClients` stays for the bind below to consume: it is
    // what makes a placeholder-bound child re-announce its binding and replay.
    this.releaseShownRun(clientId);
    const token = this.beginLoad(clientId);
    try {
      // This must remain first: binding is lineage-scoped and controls terminals,
      // live-message filtering, prompt execution, and every edit.
      const boundWorkflowId = await this.bindClientToAddressedLineage(
        address,
        send,
        clientId
      );
      const view = await this.readAddressedRunView(
        workspaceRoot,
        address,
        `request=${requestId ?? "none"}`
      );
      // The client disconnected or moved on while the view was read.
      if (!this.isCurrentLoad(clientId, token)) return;
      this.deliverRunView(
        address,
        view,
        send,
        clientId,
        boundWorkflowId,
        requestId,
        definitionRollback,
        announceReplayBoundary,
        skipTerminalReplay
      );
    } finally {
      this.endLoad(clientId, token);
    }
  }

  /** The client's shown child run and history pin, released; its binding is left to the next bind. */
  private releaseShownRun(clientId: string): void {
    this.voidClientLoad(clientId);
    this.shownRuns.delete(clientId);
    this.releaseClientPin(clientId);
  }

  /** Refuses (see {@link assertRunAvailable}) before a caller tears down state that the navigation would replace. */
  async assertAddressAvailable(address: WorkflowViewAddress): Promise<void> {
    await this.assertRunAvailable(this.requireWorkspaceRoot(), address);
  }

  /**
   * Throws {@link RunUnavailableError} when `address` names a run whose
   * working file is gone. A link can outlive its run: an explicit delete of a
   * child run is allowed (its parent step still names it), and a parent run
   * can be deleted while its children still link back to it. One `stat`, paid
   * only on a navigation.
   */
  private async assertRunAvailable(
    workspaceRoot: string,
    address: WorkflowViewAddress
  ): Promise<void> {
    if (address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return;
    try {
      await fs.promises.access(
        this.resolveAddressFilePath(workspaceRoot, address)
      );
      return;
    } catch (error) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return;
    }
    const descriptor = await this.host.lineageRepository
      .readDescriptor(workspaceRoot, address.workflowKey)
      .catch(() => undefined);
    const notice = !descriptor
      ? RUN_UNAVAILABLE_NOTICES.WORKFLOW
      : RUN_UNAVAILABLE_NOTICES.RUN;
    Log.info(
      `[RunViewPublisher] ${describeViewAddress(address)} is no longer available (lineage ${descriptor ? "present" : "gone"})`
    );
    throw new RunUnavailableError(address.workflowKey, address.runRef, notice);
  }

  async publishRunViewToClients(
    address: WorkflowViewAddress,
    targets: ReadonlyArray<{
      clientId: string;
      send: (message: unknown) => void;
    }>,
    definitionRollback?: DefinitionRollbackInvalidation
  ): Promise<void> {
    if (targets.length === 0) return;
    const workspaceRoot = this.requireWorkspaceRoot();
    const boundWorkflowIds = new Map<string, string | null>();
    for (const target of targets) {
      boundWorkflowIds.set(
        target.clientId,
        await this.bindClientToAddressedLineage(
          address,
          target.send,
          target.clientId
        )
      );
    }
    const view = await this.readAddressedRunView(
      workspaceRoot,
      address,
      `clients=${targets.length}`
    );
    for (const target of targets) {
      this.deliverRunView(
        address,
        view,
        target.send,
        target.clientId,
        boundWorkflowIds.get(target.clientId) ?? null,
        undefined,
        definitionRollback
      );
    }
  }

  /**
   * `shownRun` is the child run a run-mode INLINE `address` shows: its file and
   * history are read instead of the address's own, while the run summaries,
   * descriptor and integrity stay the root lineage's.
   */
  private async readAddressedRunView(
    workspaceRoot: string,
    address: WorkflowViewAddress,
    logContext: string,
    shownRun?: ChildRunAddress
  ): Promise<AddressedRunView> {
    const startTime = Date.now();
    const addressLabel = `${describeViewAddress(address)}`;
    const logPrefix = `[readAddressedRunView] ${logContext} address=${addressLabel}`;
    // A child shows the root's integrity verdict (design §5.6): a joined
    // child's definition is the root run file's.
    const filePath = shownRun
      ? WorkflowPaths.runStatePath(workspaceRoot, {
          workflowKey: shownRun.workflowKey,
          runRef: shownRun.runRef,
        })
      : this.resolveAddressFilePath(workspaceRoot, address);
    // Linked steps expand at the read boundary.
    const joined = shownRun
      ? await ChildRunStore.readJoined(workspaceRoot, shownRun, {
          includeAuthoredDefinition: true,
        })
      : undefined;
    const workingFile = expandStepPresetReferences(
      stripLegacyWorkingFileLineageMetadata(
        joined?.workingFile ??
          (JSON.parse(
            await fs.promises.readFile(filePath, "utf-8")
          ) as WorkingFile)
      )
    );
    Log.debug(`${logPrefix} definition read at ${Date.now() - startTime}ms`);

    const historyManager = new OutputHistoryManager(workspaceRoot);
    const [runSummaries, descriptor, integrity, shownRunSummary] =
      await Promise.all([
        historyManager.getRunSummaries(address.workflowKey),
        this.host.lineageRepository.readDescriptor(
          workspaceRoot,
          address.workflowKey
        ),
        WorkingFileManager.inspectDefinitionIntegrity(filePath),
        shownRun ? historyManager.getRunSummaryAtAddress(shownRun) : undefined,
      ]);
    const historyRun =
      shownRun ??
      (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
        ? runAddressOfView(address)
        : undefined);
    const history = historyRun
      ? await this.readCachedRunHistory(
          historyManager,
          historyRun,
          descriptor.importedFrom
        )
      : null;
    if (descriptor.importedFrom) {
      for (const summary of runSummaries) {
        summary.importedFrom = descriptor.importedFrom;
      }
    }
    Log.debug(
      `${logPrefix} summaries/descriptor/history read at ${Date.now() - startTime}ms`
    );

    const { prompt, steps, finalStep, ...workflowProperties } =
      joined?.authoredDefinition ?? workingFile;
    void prompt;
    void steps;
    void finalStep;
    // Display only: a file that cannot be checked simply shows no marker.
    const resolvedWorkflowSources = await readResolvedWorkflowSources(
      workingFile,
      this.sourceCheck,
      workspaceRoot
    ).catch((error: unknown) => {
      Log.debug(
        `${logPrefix} no file source states: ${getErrorMessage(error)}`
      );
      return undefined;
    });
    // Display only: a timeline that cannot be read simply shows no warning.
    const runWarnings = historyRun
      ? await historyManager
          .findRunWarnings(historyManager.getHistoryFilePath(historyRun))
          .catch(() => [])
      : [];
    const childRunRows = historyRun
      ? await this.childRunRowReader.read(
          workspaceRoot,
          historyRun,
          workingFile
        )
      : undefined;
    // Read last: a change published while the view is read is not sent again.
    const bookmarks = historyRun
      ? await readRunOutputBookmarks(workspaceRoot, historyRun)
      : undefined;
    return {
      workingFile,
      history,
      runSummaries,
      ...(runWarnings.length > 0 ? { runWarnings } : {}),
      ...(childRunRows ? { childRunRows } : {}),
      ...bookmarks,
      ...(shownRunSummary ? { shownRunSummary } : {}),
      ...(resolvedWorkflowSources ? { resolvedWorkflowSources } : {}),
      importedFrom: descriptor.importedFrom,
      workflowProperties,
      descriptorRevision: descriptor.revision,
      workflowName: descriptor.workflowName,
      isSystemGenerated: descriptor.isSystemGenerated ?? false,
      ...(integrity.status === RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
        ? { definitionChangedOutside: { changes: integrity.changes ?? [] } }
        : integrity.status === RUN_DEFINITION_INTEGRITY.UNRECORDED
          ? { definitionChangedOutside: { changes: [], unrecorded: true } }
          : {}),
    };
  }

  /** What `loadHistory` reads besides the event log, as a cheap freshness stamp. */
  private async readHistoryCacheStamp(
    historyManager: OutputHistoryManager,
    runAddress: RunAddress,
    historyFilePath: string
  ): Promise<HistoryCacheStamp> {
    const workingFilePath = path.join(
      path.dirname(historyFilePath),
      WorkflowPaths.WORKING_FILE_NAME
    );
    const stateRoot = this.host.workspaceRoot;
    const [manifest, manifestStat, workingFileMtime] = await Promise.all([
      historyManager.readRunManifest(runAddress),
      fs.promises.stat(historyFilePath),
      runAddress.child && stateRoot
        ? // `loadHistory` reads a child's runtime from its `run.json`, which
          // a joined child has beside its root run file, not a copy.
          ChildRunStore.stamp(stateRoot, runAddress as ChildRunAddress)
        : fs.promises.stat(workingFilePath).then(
            (stat) => stat.mtimeMs,
            () => null
          ),
    ]);
    return {
      nextSequence: manifest.nextSequence,
      lastUpdatedAt: manifest.lastUpdatedAt ?? manifestStat.mtimeMs,
      sourceFilesStamp: `${manifestStat.mtimeMs}:${workingFileMtime ?? "none"}`,
    };
  }

  /**
   * Serves `LOAD_RUN_VIEW_PAGES` by slicing the cached paged form. An evicted
   * entry is rebuilt through the cache's coalesced path; page ids are
   * deterministic for a given `nextSequence`, so a rebuild at the request's
   * watermark serves the pages. Only a moved watermark (or a history that is
   * no longer paged) is answered with a fresh, requestless paged
   * `RUN_VIEW_LOADED`. A request for an address the client no longer views is
   * dropped, so a late answer cannot yank the client back.
   */
  async loadRunViewPagesForClient(
    request: {
      address: WorkflowViewAddress;
      requestId: string;
      pageIds: readonly string[];
      nextSequence: number;
    },
    send: (message: unknown) => void,
    clientId: string
  ): Promise<void> {
    const startedAt = Date.now();
    const { address, requestId, pageIds, nextSequence } = request;
    const label = `address=${describeViewAddress(address)} client=${clientId.slice(0, 12)}`;
    if (!sameViewAddress(this.getViewAddress(clientId), address)) {
      Log.info(
        `[RunViewPaging] pages dropped (client no longer views address) ${label} request=${requestId}`
      );
      return;
    }
    const resolved = await this.resolvePagedDelivery(
      address,
      clientId,
      nextSequence
    );
    if (!sameViewAddress(this.getViewAddress(clientId), address)) return;
    const { delivery, cache } = resolved;
    if (!delivery || delivery.nextSequence !== nextSequence) {
      Log.info(
        `[RunViewPaging] pages stale cache=stale ${label} request=${requestId} requested=${nextSequence} current=${delivery?.nextSequence ?? "none"} pageIds=${pageIds.length} ms=${Date.now() - startedAt}`
      );
      await this.reloadShownView(address, send, clientId);
      return;
    }
    const pages: RunViewPages = {};
    let unknown = 0;
    let bytes = 0;
    for (const pageId of pageIds) {
      const page = Object.hasOwn(delivery.paged.pages, pageId)
        ? delivery.paged.pages[pageId]
        : undefined;
      if (!page) {
        unknown += 1;
        continue;
      }
      pages[pageId] = page;
      bytes +=
        delivery.paged.pageTable.find((entry) => entry.id === pageId)?.bytes ??
        0;
    }
    if (unknown > 0) {
      Log.warn(
        `[RunViewPaging] dropped ${unknown} unknown page id(s) ${label} request=${requestId}`
      );
    }
    const response: RunViewPagesLoadedMessage = {
      type: MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED,
      requestId,
      address,
      nextSequence,
      pages,
    };
    // Pages are already redacted and individually marked; marking the record
    // keeps a transport from copying it just to reach them.
    if (
      secretRedactionService.isRedactedAtCurrentGeneration(delivery.history)
    ) {
      secretRedactionService.markRedacted(pages);
    }
    send(response);
    Log.info(
      `[RunViewPaging] pages served cache=${cache} ${label} request=${requestId} pages=${Object.keys(pages).length} bytes=${bytes} stale=0 unknown=${unknown} ms=${Date.now() - startedAt}`
    );
  }

  /** Search the same current or pinned snapshot used for page requests. */
  async findInRunViewForClient(
    request: {
      address: WorkflowViewAddress;
      requestId: string;
      nextSequence: number;
      query: string;
      caseSensitive: boolean;
    },
    send: (message: unknown) => void,
    clientId: string
  ): Promise<void> {
    const startedAt = Date.now();
    const { address, requestId, nextSequence, query, caseSensitive } = request;
    if (!sameViewAddress(this.getViewAddress(clientId), address)) return;
    const { delivery } = await this.resolvePagedDelivery(
      address,
      clientId,
      nextSequence
    );
    if (!sameViewAddress(this.getViewAddress(clientId), address)) return;
    if (!delivery || delivery.nextSequence !== nextSequence) {
      await this.reloadShownView(address, send, clientId);
      return;
    }
    const { candidates, truncated } = findRunViewBodyCandidates(
      delivery.paged,
      query,
      caseSensitive
    );
    if (
      secretRedactionService.isRedactedAtCurrentGeneration(delivery.history)
    ) {
      secretRedactionService.markRedacted(candidates);
    }
    send({
      type: MESSAGE_TYPES.FIND_IN_RUN_VIEW_RESULT,
      requestId,
      address,
      nextSequence,
      candidates,
      truncated,
    });
    Log.info(
      `[RunViewPaging] find queryLength=${query.length} candidates=${candidates.length} truncated=${truncated} ms=${Date.now() - startedAt}`
    );
  }

  private async resolvePagedDelivery(
    address: WorkflowViewAddress,
    clientId: string,
    nextSequence: number
  ) {
    const runAddress = await this.resolveShownRun(clientId, address);
    let delivery = runAddress
      ? await this.peekPagedDelivery(address.workflowKey, runAddress)
      : undefined;
    let cache = "hit";
    if (
      runAddress &&
      delivery?.nextSequence !== nextSequence &&
      this.host.workspaceRoot
    ) {
      const manifestPath = new OutputHistoryManager(
        this.host.workspaceRoot
      ).getHistoryFilePath(runAddress);
      const history = this.runHistoryCache.peekPinned(
        clientId,
        manifestPath,
        nextSequence
      );
      if (history) {
        const pinned = this.runHistoryCache.getDelivery(history);
        if (pinned.paged) {
          delivery = { history, ...pinned, paged: pinned.paged };
          cache = "pinned";
        }
      }
    }
    if (!delivery && runAddress) {
      const workspaceRoot = this.requireWorkspaceRoot();
      const descriptor = await this.host.lineageRepository.readDescriptor(
        workspaceRoot,
        address.workflowKey
      );
      const history = await this.readCachedRunHistory(
        new OutputHistoryManager(workspaceRoot),
        runAddress,
        descriptor.importedFrom
      );
      if (history) {
        const rebuilt = this.runHistoryCache.getDelivery(history);
        if (rebuilt.paged)
          delivery = { history, ...rebuilt, paged: rebuilt.paged };
      }
      cache = "rebuilt";
    }
    return { delivery, cache };
  }

  /** The current cached paged form for a run, or undefined. */
  private async peekPagedDelivery(
    workflowKey: WorkflowKey,
    runAddress: RunAddress
  ): Promise<
    | {
        history: WorkflowOutputHistory;
        nextSequence: number;
        paged: NonNullable<ReturnType<RunHistoryCache["getDelivery"]>["paged"]>;
      }
    | undefined
  > {
    const workspaceRoot = this.host.workspaceRoot;
    if (!workspaceRoot) return undefined;
    const historyManager = new OutputHistoryManager(workspaceRoot);
    const historyFilePath = historyManager.getHistoryFilePath(runAddress);
    try {
      const [stamp, descriptor] = await Promise.all([
        this.readHistoryCacheStamp(historyManager, runAddress, historyFilePath),
        this.host.lineageRepository.readDescriptor(workspaceRoot, workflowKey),
      ]);
      const history = this.runHistoryCache.peek({
        manifestPath: historyFilePath,
        ...stamp,
        importedFromKey: JSON.stringify(descriptor.importedFrom ?? null),
      });
      if (!history) return undefined;
      const delivery = this.runHistoryCache.getDelivery(history);
      return delivery.paged
        ? { history, ...delivery, paged: delivery.paged }
        : undefined;
    } catch (error) {
      Log.debug(
        `[RunViewPaging] page lookup failed: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * One child attempt's redacted history, for its "View N changes" dialog. It
   * is the child's own timeline (not the root's), read through the same cache
   * and redaction as a run view; undefined when the attempt cannot be read.
   */
  async readChildRunChanges(
    run: ChildRunAddress
  ): Promise<WorkflowOutputHistory | undefined> {
    try {
      const workspaceRoot = this.requireWorkspaceRoot();
      const descriptor = await this.host.lineageRepository.readDescriptor(
        workspaceRoot,
        run.workflowKey
      );
      const history = await this.readCachedRunHistory(
        new OutputHistoryManager(workspaceRoot),
        run,
        descriptor.importedFrom
      );
      return history ?? undefined;
    } catch (error) {
      Log.debug(
        `[ChildRunChanges] history unreadable: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * The run's history as clients receive it: snapshot contents stripped,
   * `importedFrom` applied and secrets redacted, built once per
   * (manifest state, redaction generation, importedFrom) and then shared.
   * The returned object is shared between clients and must never be mutated.
   */
  private async readCachedRunHistory(
    historyManager: OutputHistoryManager,
    runAddress: RunAddress,
    importedFrom: AddressedRunView["importedFrom"]
  ): Promise<WorkflowOutputHistory | null> {
    const historyFilePath = historyManager.getHistoryFilePath(runAddress);
    const build = async (): Promise<WorkflowOutputHistory | null> => {
      const loaded = await historyManager.loadHistory(historyFilePath);
      if (importedFrom) loaded.importedFrom = importedFrom;
      return stripSnapshotContents(loaded);
    };
    let stamp: HistoryCacheStamp;
    try {
      stamp = await this.readHistoryCacheStamp(
        historyManager,
        runAddress,
        historyFilePath
      );
    } catch (error) {
      // No readable manifest to key on: behave as before, uncached.
      Log.debug(
        `[RunViewCache] uncached (manifest unreadable): ${getErrorMessage(error)}`
      );
      const history = await build();
      return history ? secretRedactionService.redactValue(history) : history;
    }
    const result = await this.runHistoryCache.getOrBuild(
      {
        manifestPath: historyFilePath,
        ...stamp,
        importedFromKey: JSON.stringify(importedFrom ?? null),
      },
      build
    );
    return result?.history ?? null;
  }

  private deliverRunView(
    address: WorkflowViewAddress,
    view: AddressedRunView,
    send: (message: unknown) => void,
    clientId: string,
    boundWorkflowId: string | null,
    requestId?: string,
    definitionRollback?: DefinitionRollbackInvalidation,
    announceReplayBoundary = false,
    skipTerminalReplay = false,
    shownRun?: ChildRunAddress
  ): void {
    const { workingFile } = view;
    const executionRunRef = this.host.findExecutionRunRef(address.workflowKey);
    const workspaceRoot = this.host.workspaceRoot;
    this.host.registry.setViewAddress(clientId, address);
    this.host.registry.getViewMessageSinks().set(clientId, send);

    // Only a live view can hold in-memory output the timeline read above could
    // have missed: the run that is actually executing, or a draft, which has no
    // persisted timeline of its own. Every other addressed run is *fully*
    // described by the history snapshot, so replaying the bound instance's
    // buffer there re-sends an earlier execution's output on top of it. This
    // must be evaluated independently of `boundWorkflowId` — that is non-null on
    // every lineage switch, so folding the check into the `??` fallback below
    // left it unreachable in exactly the case that matters.
    const isChildView = shownRun !== undefined;
    // A child view is live only through the child's own instance, which the
    // bind returned; the root's executing run is not what it shows.
    const isLiveAddress = isChildView
      ? boundWorkflowId !== null &&
        !boundWorkflowId.startsWith(CHILD_RUN_VIEW_WORKFLOW_ID_PREFIX)
      : address.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT ||
        (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
          address.runRef === executionRunRef);
    const runtimeWorkflowId =
      boundWorkflowId ??
      (isLiveAddress ? this.host.registry.getViewedWorkflowId(clientId) : null);
    const boundInstance = runtimeWorkflowId
      ? this.host.registry.findInstance(runtimeWorkflowId)
      : undefined;
    const liveState =
      boundInstance && isLiveAddress
        ? boundInstance.getRunViewLiveState()
        : undefined;
    // A child instance's queue is the run's only while it executes: a child
    // definition commit is adopted by active instances alone
    // (`WorkflowInstanceRegistry.adoptChildDefinitionCommit`), so a settled
    // one predates every edit made in the frame since. Its binding stays (its
    // terminal and output still reach the client); the disk file is the run.
    const servesLiveState =
      liveState !== undefined &&
      (!isChildView || isActiveExecutionState(liveState.executionState));

    // LOAD_RUN_VIEW carries no restore/deep-link anchor yet; start at the tail.
    const delivery = view.history
      ? this.runHistoryCache.getDelivery(view.history)
      : { nextSequence: 0 };
    if (delivery.paged && view.history)
      this.runHistoryCache.pin(clientId, view.history);
    else this.runHistoryCache.unpin(clientId);
    const initialPages: RunViewPages = {};
    if (delivery.paged) {
      let bytes = 2; // JSON object braces
      for (const page of [...delivery.paged.pageTable]
        .filter((entry) => entry.kind === RUN_VIEW_PAGE_KINDS.EVENTS)
        .reverse()) {
        const body = delivery.paged.pages[page.id];
        const addition =
          Buffer.byteLength(JSON.stringify(page.id), "utf8") +
          1 +
          Buffer.byteLength(JSON.stringify(body), "utf8") +
          (Object.keys(initialPages).length ? 1 : 0);
        if (bytes + addition > RUN_VIEW_INITIAL_BODY_BUDGET_BYTES) break;
        initialPages[page.id] = body;
        bytes += addition;
      }
    }
    const snapshot: RunViewLoadedMessage = {
      type: MESSAGE_TYPES.RUN_VIEW_LOADED,
      requestId,
      address,
      ...(workspaceRoot
        ? {
            runDirectory: shownRun
              ? WorkflowPaths.runAddressDir(workspaceRoot, shownRun)
              : this.resolveAddressDirectory(workspaceRoot, address),
          }
        : {}),
      workingFile,
      workflowName: view.workflowName,
      importedFrom: view.importedFrom,
      history: delivery.paged?.history ?? view.history,
      pagedHistory: !!delivery.paged,
      nextSequence: delivery.nextSequence,
      ...(delivery.paged
        ? { pageTable: delivery.paged.pageTable, initialPages }
        : {}),
      runSummaries: view.runSummaries,
      childRunRows: view.childRunRows,
      ...(view.bookmarks ? { bookmarks: view.bookmarks } : {}),
      ...(view.bookmarksReadOnly ? { bookmarksReadOnly: true } : {}),
      ...(view.runWarnings ? { runWarnings: view.runWarnings } : {}),
      ...(view.shownRunSummary
        ? { shownRunSummary: view.shownRunSummary }
        : {}),
      ...(view.resolvedWorkflowSources
        ? { resolvedWorkflowSources: view.resolvedWorkflowSources }
        : {}),
      workflowProperties: view.workflowProperties,
      executionRunRef: isChildView ? undefined : executionRunRef,
      // Never persisted (see WorkflowInstance.getActiveStepIndices), so this
      // is the only place a switch to a running workflow's addressed view can
      // learn which step(s) are actually executing right now — without it,
      // the client falls back to `[]` and terminal-deletion gating on the
      // just-switched-to workflow can't tell a live step's terminal from an
      // idle one.
      ...(boundInstance
        ? { activeStepIndices: boundInstance.getActiveStepIndices() }
        : {}),
      ...(servesLiveState ? { liveState } : {}),
      pendingRewind: workingFile._runtime?.pendingRewind,
      descriptorRevision: view.descriptorRevision,
      isSystemGenerated: view.isSystemGenerated,
      ...(view.definitionChangedOutside
        ? { definitionChangedOutside: view.definitionChangedOutside }
        : {}),
      ...(definitionRollback &&
      (workingFile.definitionRevision ?? 1) ===
        definitionRollback.restoredRevision &&
      view.descriptorRevision === definitionRollback.descriptorRevision
        ? {
            definitionRollback: {
              fromRevision: definitionRollback.fromRevision,
            },
          }
        : {}),
    };

    const announcedWorkflowId =
      boundWorkflowId ??
      (announceReplayBoundary
        ? this.host.registry.getViewedWorkflowId(clientId)
        : null);
    if (announcedWorkflowId) {
      this.announceBinding(send, announcedWorkflowId, requestId);
    }

    send(snapshot);
    const rowRun =
      shownRun ??
      (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
        ? runAddressOfView(address)
        : undefined);
    const previousRowRun = this.rowRuns.get(clientId);
    if (rowRun) {
      this.rowRuns.set(clientId, rowRun);
      this.watchChildRows(clientId, rowRun);
    } else {
      this.rowRuns.delete(clientId);
      this.host.externalRunWatch.unwatchChildRows?.(clientId);
    }
    if (
      previousRowRun &&
      (!rowRun || !WorkflowPaths.isSameRunAddress(previousRowRun, rowRun))
    )
      this.evictRowCaches(previousRowRun);
    noteMemoryActivity(
      `runView ${describeViewAddress(address)} client=${clientId.slice(0, 12)} historyEntries=${view.history?.orderedEntries?.length ?? 0}`
    );
    Log.debug(
      `[deliverRunView] client=${clientId.slice(0, 12)} address=${describeViewAddress(address)} snapshot sent`
    );
    if (runtimeWorkflowId && isLiveAddress && boundInstance) {
      // One message per completed attempt would cost the dashboard one full
      // output-row rebuild each; batching makes the whole replay one render.
      sendAsMessageBatch(send, (batchSend) =>
        boundInstance.replayBufferedOutputTo(
          new WorkflowTaggedSink(
            new PostMessageDashboardSink(batchSend),
            runtimeWorkflowId
          )
        )
      );
      // A reconnecting client starts with no headless steer targets or
      // approval cards; re-announce the ones still open on the live run.
      boundInstance.replayOpenHeadlessControlTargets(send);
      boundInstance.replayPendingHeadlessApprovals(send);
    }
    if (
      boundWorkflowId &&
      !skipTerminalReplay &&
      !boundWorkflowId.startsWith(CHILD_RUN_VIEW_WORKFLOW_ID_PREFIX)
    ) {
      this.host.replayTerminalSessionsTo(boundWorkflowId, send, clientId);
    }
  }

  async loadRunSummariesForClient(
    workflowKey: WorkflowKey,
    send: (message: unknown) => void,
    requestId: string
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    const historyManager = new OutputHistoryManager(workspaceRoot);
    const [runSummaries, descriptor] = await Promise.all([
      historyManager.getRunSummaries(workflowKey),
      this.host.lineageRepository.readDescriptor(workspaceRoot, workflowKey),
    ]);
    if (descriptor.importedFrom) {
      for (const summary of runSummaries) {
        summary.importedFrom = descriptor.importedFrom;
      }
    }
    const snapshot: RunSummariesLoadedMessage = {
      type: MESSAGE_TYPES.RUN_SUMMARIES_LOADED,
      requestId,
      workflowKey,
      descriptorRevision: descriptor.revision,
      lastModifiedAt: await getLineageLastModifiedAt(
        workspaceRoot,
        workflowKey,
        descriptor.lastModifiedAt
      ),
      runSummaries,
      executionRunRef: this.host.findExecutionRunRef(workflowKey),
    };
    send(snapshot);
  }

  async invalidateRunViewProperties(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void> {
    const targets = [
      ...this.host.registry.getViewAddressRegistry().entries(),
    ].filter(
      ([, address]) =>
        address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        address.workflowKey === workflowKey &&
        address.runRef === runRef
    );
    if (targets.length === 0 || !this.host.workspaceRoot) return;
    let workingFile: WorkingFile;
    try {
      const filePath = this.resolveAddressFilePath(this.host.workspaceRoot, {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      });
      workingFile = JSON.parse(
        await fs.promises.readFile(filePath, "utf-8")
      ) as WorkingFile;
    } catch (error) {
      Log.warn(
        `[WorkflowOrchestrator] Failed to read run file for properties invalidation: ${getErrorMessage(error)}`
      );
      return;
    }
    const { prompt, steps, finalStep, ...workflowProperties } = workingFile;
    void prompt;
    void steps;
    void finalStep;
    for (const [clientId] of targets) {
      this.host.registry.getViewMessageSinks().get(clientId)?.({
        type: MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE,
        workflowProperties,
      });
    }
  }

  /** Pushes a lineage's new name to every client viewing any of its addresses. */
  notifyLineageWorkflowName(
    workflowKey: WorkflowKey,
    workflowName: string
  ): void {
    for (const [clientId, address] of this.host.registry
      .getViewAddressRegistry()
      .entries()) {
      if (address?.workflowKey !== workflowKey) continue;
      this.host.registry.getViewMessageSinks().get(clientId)?.({
        type: MESSAGE_TYPES.WORKFLOW_NAME_UPDATED,
        workflowName,
      });
    }
  }

  async invalidateRunViewStepColor(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    indices: number[]
  ): Promise<void> {
    const targets = [
      ...this.host.registry.getViewAddressRegistry().entries(),
    ].filter(
      ([, address]) =>
        address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        address.workflowKey === workflowKey &&
        address.runRef === runRef
    );
    if (targets.length === 0 || !this.host.workspaceRoot) return;
    try {
      const filePath = this.resolveAddressFilePath(this.host.workspaceRoot, {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      });
      // A linked step's colour may come from its preset: read it expanded.
      const workingFile = expandStepPresetReferences(
        JSON.parse(await fs.promises.readFile(filePath, "utf-8")) as WorkingFile
      );
      const color = workingFile.steps?.[indices[0]]?.color ?? null;
      const definitionRevision = workingFile.definitionRevision;
      for (const [clientId] of targets) {
        this.host.registry.getViewMessageSinks().get(clientId)?.({
          type: MESSAGE_TYPES.STEP_COLOR_UPDATED,
          indices,
          color,
          ...(definitionRevision !== undefined ? { definitionRevision } : {}),
        });
      }
    } catch (error) {
      Log.warn(
        `[WorkflowOrchestrator] Failed to read run file for step color invalidation: ${getErrorMessage(error)}`
      );
    }
  }

  async invalidateRunViews(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    definitionRollback?: DefinitionRollbackInvalidation
  ): Promise<void> {
    await this.invalidateViewsForAddress(
      { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef },
      definitionRollback
    );
  }

  /**
   * The draft counterpart of `invalidateRunViews`. A draft-addressed write has
   * no RunRef to invalidate, but its viewers hold the same kind of snapshot and
   * go just as stale: "set start position" on a never-run lineage rewrites the
   * draft's step runtime and current index in place, and without this every
   * client — the acting one included — keeps rendering the pre-write statuses.
   */
  async invalidateDraftViews(workflowKey: WorkflowKey): Promise<void> {
    await this.invalidateViewsForAddress({
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
  }

  private async invalidateViewsForAddress(
    address: WorkflowViewAddress,
    definitionRollback?: DefinitionRollbackInvalidation
  ): Promise<void> {
    const targets: Array<{
      clientId: string;
      send: (message: unknown) => void;
    }> = [];
    for (const [
      clientId,
      viewed,
    ] of this.host.registry.getViewAddressRegistry()) {
      if (!sameViewAddress(viewed, address)) continue;
      const send = this.host.registry.getViewMessageSinks().get(clientId);
      if (send) targets.push({ clientId, send });
    }
    try {
      await this.publishRunViewToClients(address, targets, definitionRollback);
    } catch (error) {
      Log.warn(
        `[WorkflowOrchestrator] Failed to invalidate ${describeViewAddress(address)} view for ${targets.length} client(s): ${getErrorMessage(error)}`
      );
    }
  }

  async pushRunSummariesRefreshIfNotAlreadyViewing(
    workflowKey: WorkflowKey,
    send: (message: unknown) => void,
    refreshedClientIds: string[],
    clientId: string
  ): Promise<void> {
    if (refreshedClientIds.includes(clientId)) return;
    await this.loadRunSummariesForClient(
      workflowKey,
      send,
      `delete-refresh-${Date.now()}`
    );
  }

  private requireWorkspaceRoot(): string {
    if (!this.host.workspaceRoot) {
      throw new Error("No workspace folder is open");
    }
    return this.host.workspaceRoot;
  }
}
