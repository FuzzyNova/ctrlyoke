import {
  EXECUTION_STATES,
  PAUSE_REASON_CODES,
  RUN_END_REASON_KINDS,
  WAIT_EVENT_KINDS,
  WAIT_RETURN_REASONS,
  WAIT_UNTIL_MODES,
  type ExecutionState,
  type HarnessId,
  type WaitEventKind,
  type WaitReturnReason,
  type WaitUntilMode,
} from "../types/DashboardConstants";
import type { Disposable } from "../core/HostPorts";
import type { RunEndReason, RunRef, WorkflowKey } from "../types/CtrlYokeTypes";
import type { HarnessQuotaSnapshot } from "../types/UsageTypes";
import {
  RUN_LOCK_STATES,
  diffRunSnapshots,
  watchRun,
  type RunChange,
  type RunSnapshot,
  type WatchRunOptions,
} from "../core/orchestration/RunStateWatcher";
import { NodeFileWatcherFactory } from "../platform/NodeFileWatcher";
import { readStoredHarnessQuotaSnapshots } from "../core/harness/shared/usage/HarnessUsageService";
import { deriveRunEndReasonFromRunFile } from "../utils/RunEndReasonDerivation";
import { secretRedactionService } from "../utils/SecretRedactionService";
import {
  CLI_WAIT_ATTENTION_EXIT_CODE,
  CLI_WAIT_SETTLED_EXIT_CODE,
  CLI_WAIT_STEP_CHANGE_EXIT_CODE,
  CLI_WAIT_TIMEOUT_EXIT_CODE,
} from "./CliExitCode";
import { bootstrapCliWorkspace } from "./CliWorkspaceBootstrap";
import { resolveHistoryRun } from "./HistoryInspectionCommands";
import { CliTerminalFormatter } from "./CliTerminalFormatter";
import type { WaitOptions } from "./WaitCommandDefinitions";

/**
 * `ctrlyoke wait`: block until another process's run settles, changes step,
 * or needs attention. Read-only; see `RunStateWatcher`.
 */

/** How long a run must show no runner lock before it counts as interrupted. */
export const RUN_LOCK_ABSENT_GRACE_MS = 3000;

/** States a run stays in until something ends it. */
const ENDED_STATES: ReadonlySet<ExecutionState> = new Set([
  EXECUTION_STATES.COMPLETED,
  EXECUTION_STATES.ERROR,
  EXECUTION_STATES.STOPPED,
  EXECUTION_STATES.PAUSED,
]);

export interface WaitDecision {
  returnedOn: Exclude<WaitReturnReason, typeof WAIT_RETURN_REASONS.TIMEOUT>;
  snapshot: RunSnapshot;
  /** Settled with no live runner while the run file still said it was going. */
  interrupted: boolean;
  event?: RunChange;
  events?: RunChange[];
}

/**
 * Decides, snapshot by snapshot, whether `wait` has what it was asked for.
 * Stateful on purpose: step changes are edges between snapshots, and a missing
 * runner lock only counts after a grace period.
 */
export class RunWaitEvaluator {
  private previous: RunSnapshot | undefined;
  private lockGoneSince: number | undefined;

  constructor(private readonly until: WaitUntilMode) {}

  observe(snapshot: RunSnapshot): WaitDecision | undefined {
    const settled = this.settledDecision(snapshot);
    if (settled) return settled;

    const previous = this.previous;
    this.previous = snapshot;
    if (this.until === WAIT_UNTIL_MODES.ATTENTION) {
      const event = attentionEvent(snapshot);
      return event
        ? {
            returnedOn: WAIT_RETURN_REASONS.ATTENTION,
            snapshot,
            interrupted: false,
            event,
          }
        : undefined;
    }
    if (this.until === WAIT_UNTIL_MODES.STEP_CHANGE && previous) {
      const events = diffRunSnapshots(previous, snapshot);
      if (events.length > 0) {
        return {
          returnedOn: WAIT_RETURN_REASONS.STEP_CHANGE,
          snapshot,
          interrupted: false,
          event: events[0],
          events,
        };
      }
    }
    return undefined;
  }

  private settledDecision(snapshot: RunSnapshot): WaitDecision | undefined {
    if (ENDED_STATES.has(snapshot.executionState)) {
      return {
        returnedOn: WAIT_RETURN_REASONS.SETTLED,
        snapshot,
        interrupted: false,
      };
    }
    // Running, pausing, cancelling or never started: believed only while a
    // live runner lock names this run.
    if (snapshot.lock === RUN_LOCK_STATES.ACTIVE) {
      this.lockGoneSince = undefined;
      return undefined;
    }
    this.lockGoneSince ??= snapshot.readAt;
    const gone =
      snapshot.lock === RUN_LOCK_STATES.STALE ||
      snapshot.readAt - this.lockGoneSince >= RUN_LOCK_ABSENT_GRACE_MS;
    return gone
      ? {
          returnedOn: WAIT_RETURN_REASONS.SETTLED,
          snapshot,
          interrupted: true,
        }
      : undefined;
  }
}

/** The first thing in a still-running run that a supervisor should look at. */
export function attentionEvent(snapshot: RunSnapshot): RunChange | undefined {
  if (snapshot.pauseReason) {
    return {
      kind:
        snapshot.pauseReason.code === PAUSE_REASON_CODES.USAGE_GUARD
          ? WAIT_EVENT_KINDS.USAGE_GUARD_PAUSE
          : WAIT_EVENT_KINDS.PAUSED,
    };
  }
  if (snapshot.executionState === EXECUTION_STATES.PAUSING) {
    return { kind: WAIT_EVENT_KINDS.PAUSED };
  }
  const failed =
    snapshot.steps.find((step) => step.failed) ??
    (snapshot.final?.failed ? snapshot.final : undefined);
  return failed
    ? { kind: WAIT_EVENT_KINDS.STEP_FAILED, step: failed.selector }
    : undefined;
}

export interface WaitResult {
  returnedOn: WaitReturnReason;
  decision?: WaitDecision;
  /** The last snapshot seen, for a timeout. */
  lastSnapshot?: RunSnapshot;
}

export interface WaitForRunDependencies {
  watch(options: Pick<WatchRunOptions, "onSnapshot" | "onError">): Disposable;
  setTimer(callback: () => void, ms: number): Disposable;
}

/**
 * Resolves with the first decision, or on timeout. A read error (a missing run
 * file) rejects, so a typo'd run does not wait out the timeout.
 */
export function waitForRun(
  until: WaitUntilMode,
  timeoutMs: number | undefined,
  dependencies: WaitForRunDependencies
): Promise<WaitResult> {
  return new Promise<WaitResult>((resolve, reject) => {
    const evaluator = new RunWaitEvaluator(until);
    let lastSnapshot: RunSnapshot | undefined;
    let finished = false;
    let watcher: Disposable | undefined;
    let timer: Disposable | undefined;
    const finish = (settle: () => void): void => {
      if (finished) return;
      finished = true;
      watcher?.dispose();
      timer?.dispose();
      settle();
    };
    watcher = dependencies.watch({
      onSnapshot: (snapshot) => {
        lastSnapshot = snapshot;
        const decision = evaluator.observe(snapshot);
        if (decision) {
          finish(() =>
            resolve({ returnedOn: decision.returnedOn, decision, lastSnapshot })
          );
        }
      },
      onError: (message) => finish(() => reject(new Error(message))),
    });
    if (finished) watcher.dispose();
    if (timeoutMs !== undefined && !finished) {
      timer = dependencies.setTimer(
        () =>
          finish(() =>
            resolve({ returnedOn: WAIT_RETURN_REASONS.TIMEOUT, lastSnapshot })
          ),
        timeoutMs
      );
    }
  });
}

/** Exit code for a result; `0` only when the run completed. */
export function waitExitCode(result: WaitResult): number {
  switch (result.returnedOn) {
    case WAIT_RETURN_REASONS.SETTLED:
      return result.decision?.snapshot.executionState ===
        EXECUTION_STATES.COMPLETED
        ? 0
        : CLI_WAIT_SETTLED_EXIT_CODE;
    case WAIT_RETURN_REASONS.STEP_CHANGE:
      return CLI_WAIT_STEP_CHANGE_EXIT_CODE;
    case WAIT_RETURN_REASONS.ATTENTION:
      return CLI_WAIT_ATTENTION_EXIT_CODE;
    case WAIT_RETURN_REASONS.TIMEOUT:
      return CLI_WAIT_TIMEOUT_EXIT_CODE;
  }
}

/** The `--json` document `ctrlyoke wait` prints. */
export interface WaitDocument {
  schemaVersion: 1;
  success: true;
  command: "wait";
  workflowKey: string;
  runRef: string;
  until: WaitUntilMode;
  returnedOn: WaitReturnReason;
  /** The run's persisted execution state at the last read. */
  status: ExecutionState | null;
  /** Whether a live runner lock was held for the run at the last read. */
  runnerAlive: boolean | null;
  /** The run's current queue index (zero-based). */
  currentStep: number | null;
  waitedSeconds: number;
  event?: { kind: WaitEventKind; step?: string };
  events?: Array<{ kind: WaitEventKind; step?: string }>;
  endReason?: RunEndReason;
  resumable?: boolean;
  resumeAt?: string;
  nextCommand?: string;
}

export interface WaitCommandIo {
  writeOut(message: string): void;
  writeErr(message: string): void;
}

export interface WaitCommandDependencies {
  bootstrapCliWorkspace?: typeof bootstrapCliWorkspace;
  waitDependencies?: (source: {
    workspaceRoot: string;
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }) => WaitForRunDependencies;
  readStoredQuotas?: () => Promise<
    Partial<Record<HarnessId, HarnessQuotaSnapshot>>
  >;
  now?: () => number;
  /** Receives the exit code; the default sets `process.exitCode`. */
  setExitCode?: (code: number) => void;
}

function defaultWaitDependencies(source: {
  workspaceRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
}): WaitForRunDependencies {
  const fileWatcherFactory = new NodeFileWatcherFactory();
  return {
    watch: (handlers) =>
      watchRun({ ...source, ...handlers, fileWatcherFactory }),
    setTimer: (callback, ms) => {
      const handle = setTimeout(callback, ms);
      return { dispose: () => clearTimeout(handle) };
    },
  };
}

/** Build the document and, for a settled run, its end-of-run fields. */
export async function buildWaitDocument(input: {
  result: WaitResult;
  until: WaitUntilMode;
  workflowKey: string;
  runRef: string;
  waitedSeconds: number;
  readStoredQuotas: () => Promise<
    Partial<Record<HarnessId, HarnessQuotaSnapshot>>
  >;
}): Promise<WaitDocument> {
  const { result } = input;
  const snapshot = result.decision?.snapshot ?? result.lastSnapshot;
  const base: WaitDocument = {
    schemaVersion: 1,
    success: true,
    command: "wait",
    workflowKey: input.workflowKey,
    runRef: input.runRef,
    until: input.until,
    returnedOn: result.returnedOn,
    status: snapshot?.executionState ?? null,
    runnerAlive: snapshot ? snapshot.lock === RUN_LOCK_STATES.ACTIVE : null,
    currentStep: snapshot?.currentIndex ?? null,
    waitedSeconds: input.waitedSeconds,
    ...(result.decision?.event ? { event: result.decision.event } : {}),
    ...(result.decision?.events && result.decision.events.length > 1
      ? { events: result.decision.events }
      : {}),
  };
  if (result.returnedOn !== WAIT_RETURN_REASONS.SETTLED || !snapshot) {
    return base;
  }
  const quotas: Partial<Record<HarnessId, HarnessQuotaSnapshot>> =
    snapshot.executionState === EXECUTION_STATES.ERROR
      ? await input.readStoredQuotas().catch(() => ({}))
      : {};
  const endReason = deriveRunEndReasonFromRunFile(
    snapshot.file,
    {
      executionState: snapshot.executionState,
      workflowKey: input.workflowKey,
      runRef: input.runRef,
      stopReason: snapshot.stopReason,
    },
    { storedQuota: (harnessId) => quotas[harnessId as HarnessId] }
  );
  return {
    ...base,
    endReason,
    resumable: endReason.resumable,
    ...(endReason.resumeAt !== undefined
      ? { resumeAt: endReason.resumeAt }
      : {}),
    nextCommand: endReason.nextCommand,
  };
}

/** The one text line (two when a settled run did not complete). */
export function renderWaitText(
  document: WaitDocument,
  interrupted: boolean,
  writeLine: (line: string) => void
): void {
  const run = `Run ${document.runRef}`;
  const at = (step?: string): string => (step ? ` (step ${step})` : "");
  const event = document.event;
  switch (document.returnedOn) {
    case WAIT_RETURN_REASONS.SETTLED:
      if (document.status === EXECUTION_STATES.COMPLETED) {
        writeLine(`${run} completed.`);
        return;
      }
      writeLine(
        interrupted
          ? `${run} was interrupted: its runner is no longer alive (state was ${document.status}).`
          : `${run} settled: ${document.status}.`
      );
      if (
        document.endReason &&
        document.endReason.kind !== RUN_END_REASON_KINDS.COMPLETED
      ) {
        CliTerminalFormatter.renderRunEndReason(document.endReason, writeLine);
      }
      return;
    case WAIT_RETURN_REASONS.STEP_CHANGE:
      writeLine(
        `${run}: ${event?.kind ?? "step change"}${at(event?.step)}; the run is still ${document.status}.`
      );
      return;
    case WAIT_RETURN_REASONS.ATTENTION:
      writeLine(
        `${run} needs attention: ${event?.kind ?? "attention"}${at(event?.step)}; the run is still ${document.status}.`
      );
      return;
    case WAIT_RETURN_REASONS.TIMEOUT:
      writeLine(
        `Timed out after ${document.waitedSeconds}s; ${run} is still ${document.status ?? "unknown"}.`
      );
      return;
  }
}

export async function waitCommand(
  options: WaitOptions,
  io: WaitCommandIo,
  dependencies: WaitCommandDependencies = {}
): Promise<void> {
  const until = options.until ?? WAIT_UNTIL_MODES.SETTLED;
  const now = dependencies.now ?? Date.now;
  const workspace = await (
    dependencies.bootstrapCliWorkspace ?? bootstrapCliWorkspace
  )(options);
  const { workflowKey, runRef } = await resolveHistoryRun(
    workspace,
    io,
    options.workflow,
    options.run
  );
  const source = {
    workspaceRoot: workspace.workspaceRoot,
    workflowKey,
    runRef,
  };
  const startedAt = now();
  const result = await waitForRun(
    until,
    options.timeout === undefined ? undefined : options.timeout * 1000,
    (dependencies.waitDependencies ?? defaultWaitDependencies)(source)
  );
  const document = await buildWaitDocument({
    result,
    until,
    workflowKey,
    runRef,
    waitedSeconds: Math.round((now() - startedAt) / 1000),
    readStoredQuotas:
      dependencies.readStoredQuotas ?? readStoredHarnessQuotaSnapshots,
  });
  if (options.json) {
    io.writeOut(JSON.stringify(secretRedactionService.redactValue(document)));
  } else {
    renderWaitText(document, result.decision?.interrupted ?? false, (line) =>
      io.writeOut(secretRedactionService.redactText(line))
    );
  }
  const code = waitExitCode(result);
  if (code !== 0) {
    (dependencies.setExitCode ?? ((value) => (process.exitCode = value)))(code);
  }
}
