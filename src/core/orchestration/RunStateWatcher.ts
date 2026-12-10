import * as fs from "fs/promises";
import { StringDecoder } from "string_decoder";
import type { Disposable, FileWatcherFactory } from "../HostPorts";
import type {
  FinalStepRuntimeState,
  RunRef,
  WorkflowKey,
  WorkflowPauseReason,
  WorkflowStopReason,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HISTORY_SHOW_STEP_SELECTORS,
  PROMPT_TERMINAL_STATUS,
  RUN_WATCH_READ_ERROR_TOLERANCE_MS,
  STEP_STATUS,
  WAIT_EVENT_KINDS,
  WORKFLOW_RUNTIME_COMMANDS,
  WORKFLOW_LOCK_LIVENESS,
  type ExecutionState,
  type WaitEventKind,
} from "../../types/DashboardConstants";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { retryOnError } from "../../utils/RetryUtils";
import { splitCompleteLines } from "../../utils/TextLines";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import { formatFinalPassStepSelector } from "../../utils/RunWarningDerivation";
import { readWorkflowLockInspection } from "../../utils/WorkflowLockInspector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import type { RunFileEndFields } from "../../utils/RunEndReasonDerivation";

/**
 * Read-only observation of one run from outside the process that executes it:
 * the run file, `runner.json` and the timeline, the same three files
 * `ExternalRunWatchSession` watches for the dashboard. This module never takes
 * the runner lock and never writes. `ctrlyoke wait` is its first consumer;
 * `history show --follow` reuses it.
 *
 * File watching only says "look again". Every look is a full re-read of a
 * small file, and a slow poll runs beside the watchers, so a missed or
 * coalesced event (or a runner that died without touching a file) still
 * shows up on the next tick.
 */

/** Poll cadence behind the file watchers; also how often a dead lock is noticed. */
export const RUN_WATCH_POLL_INTERVAL_MS = 1000;
/** One re-read, shortly after, covers a writer caught mid-write. */
const RUN_FILE_READ_ATTEMPTS = 3;
const RUN_FILE_READ_RETRY_DELAY_MS = 50;

/** What `runner.json` says about the observed run. */
export const RUN_LOCK_STATES = {
  /** A live lock held for this run. */
  ACTIVE: "active",
  /** A lock for this run whose process or heartbeat is gone. */
  STALE: "stale",
  /** No lock, or a live lock that is held for a different run. */
  ABSENT: "absent",
} as const;
export type RunLockState =
  (typeof RUN_LOCK_STATES)[keyof typeof RUN_LOCK_STATES];

/** The slice of a persisted run file the watcher reads. */
export interface RunWatchFile extends RunFileEndFields {
  _runtime?: RunFileEndFields["_runtime"] & { currentIndex?: number };
  steps?: Array<
    NonNullable<RunFileEndFields["steps"]>[number] & {
      _runtime?: { startedAt?: number; completedAt?: number };
    }
  >;
}

/** One queue step's lifecycle, as far as `wait` cares. */
export interface RunStepMarker {
  /** `--step` text: the zero-based queue index. */
  selector: string;
  startedAt?: number;
  ended: boolean;
  failed: boolean;
}

/** The final step's latest pass. */
export interface RunFinalMarker {
  /** `--step` text: `final:N`. */
  selector: string;
  pass: number;
  startedAt?: number;
  ended: boolean;
  failed: boolean;
}

/** A step the executing host reported as waiting for input. */
export interface AwaitingInputState {
  /** `--step` text of the step or final pass that is waiting. */
  selector: string;
  /** Epoch ms of the event that reported it; identifies one wait. */
  since: number;
}

export interface RunSnapshot {
  /** Epoch ms of the read. */
  readAt: number;
  executionState: ExecutionState;
  file: RunWatchFile;
  currentIndex: number;
  steps: RunStepMarker[];
  final?: RunFinalMarker;
  pauseReason?: WorkflowPauseReason;
  stopReason?: WorkflowStopReason;
  lock: RunLockState;
  /** Set only while a live runner holds the run and reported a wait for input. */
  awaitingInput?: AwaitingInputState;
}

/** The pass number a final-step runtime is on (1-based). */
export function finalPassNumber(runtime: FinalStepRuntimeState): number {
  return runtime.phase === FINAL_STEP_PHASES.FINAL_STEP
    ? runtime.loopCount + 1
    : Math.max(runtime.loopCount, 1);
}

/** Project a parsed run file into a snapshot (pure; the lock is supplied). */
export function snapshotFromRunFile(
  file: RunWatchFile,
  lock: RunLockState,
  readAt: number,
  awaitingInput?: AwaitingInputState
): RunSnapshot {
  const steps: RunStepMarker[] = (file.steps ?? []).map((step, index) => {
    const runtime = step._runtime;
    return {
      selector: String(index),
      startedAt: runtime?.startedAt,
      ended:
        runtime?.completedAt !== undefined ||
        runtime?.terminalStatus !== undefined,
      failed: runtime?.terminalStatus === PROMPT_TERMINAL_STATUS.FAILED,
    };
  });
  const finalRuntime = file._runtime?.finalStep;
  const final = finalRuntime
    ? (() => {
        const pass = finalPassNumber(finalRuntime);
        return {
          selector: `${HISTORY_SHOW_STEP_SELECTORS.FINAL}:${pass}`,
          pass,
          startedAt: finalRuntime.startedAt,
          ended:
            finalRuntime.completedAt !== undefined ||
            finalRuntime.status === STEP_STATUS.COMPLETED ||
            finalRuntime.status === STEP_STATUS.FAILED,
          failed: finalRuntime.status === STEP_STATUS.FAILED,
        } satisfies RunFinalMarker;
      })()
    : undefined;
  return {
    readAt,
    executionState: file._runtime?.executionState ?? EXECUTION_STATES.IDLE,
    file,
    currentIndex: file._runtime?.currentIndex ?? 0,
    steps,
    ...(final ? { final } : {}),
    ...(file._runtime?.pauseReason
      ? { pauseReason: file._runtime.pauseReason }
      : {}),
    ...(file._runtime?.stopReason
      ? { stopReason: file._runtime.stopReason }
      : {}),
    lock,
    ...(awaitingInput && lock === RUN_LOCK_STATES.ACTIVE
      ? { awaitingInput }
      : {}),
  };
}

export interface RunSnapshotSource {
  workspaceRoot: string;
  workflowKey: WorkflowKey;
  runRef: RunRef;
}

export interface RunSnapshotReadDependencies {
  readFile?: (filePath: string) => Promise<string>;
  readLockState?: (source: RunSnapshotSource) => Promise<RunLockState>;
  /** The step the timeline says is waiting for input, if any. */
  readAwaitingInput?: () => Promise<AwaitingInputState | undefined>;
  now?: () => number;
}

/** Bytes read from `events.jsonl` per call. */
const EVENTS_TAIL_CHUNK_BYTES = 1024 * 1024;

export interface EventsChunk {
  data: Buffer;
  /** The file's size when read; smaller than the offset means it was replaced. */
  size: number;
}

export async function readEventsChunk(
  filePath: string,
  offset: number
): Promise<EventsChunk | undefined> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(filePath, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const { size } = await handle.stat();
    if (offset >= size) return { data: Buffer.alloc(0), size };
    const length = Math.min(EVENTS_TAIL_CHUNK_BYTES, size - offset);
    const data = Buffer.alloc(length);
    const { bytesRead } = await handle.read(data, 0, length, offset);
    return { data: data.subarray(0, bytesRead), size };
  } finally {
    await handle.close();
  }
}

/**
 * Reads the complete lines appended to a JSONL file since the last call, from
 * a byte offset. A half-written last line is held until its newline arrives,
 * so a reader never sees a torn record. Read-only; shared by the
 * waiting-for-input tail below and `history show --follow`.
 */
export class JsonlTail {
  private offsetBytes: number;
  private pending = "";
  private decoder = new StringDecoder("utf8");

  constructor(
    private readonly filePath: string,
    startOffset = 0,
    private readonly readChunk: (
      filePath: string,
      offset: number
    ) => Promise<EventsChunk | undefined> = readEventsChunk
  ) {
    this.offsetBytes = startOffset;
  }

  /**
   * The new complete lines. `restarted` is true when the file was replaced,
   * truncated or removed after something had been read: lines returned are
   * then from the start of the new content, and state derived from earlier
   * lines is stale.
   */
  async readNewLines(): Promise<{ lines: string[]; restarted: boolean }> {
    let lines: string[] = [];
    let restarted = false;
    for (;;) {
      const chunk = await this.readChunk(this.filePath, this.offsetBytes);
      if (!chunk) {
        restarted = this.reset() || restarted;
        return { lines: [], restarted };
      }
      if (chunk.size < this.offsetBytes) {
        // Replaced or truncated: start over.
        this.reset();
        restarted = true;
        lines = [];
        continue;
      }
      if (chunk.data.length === 0) break;
      this.offsetBytes += chunk.data.length;
      const split = splitCompleteLines(
        this.pending + this.decoder.write(chunk.data)
      );
      this.pending = split.remainder;
      lines.push(...split.lines);
    }
    return { lines, restarted };
  }

  /**
   * Move to the end of the complete lines already in the file without keeping
   * them, returning only the last one. Bounded by one chunk plus one line.
   */
  async skipToEnd(): Promise<string | undefined> {
    let last: string | undefined;
    for (;;) {
      const chunk = await this.readChunk(this.filePath, this.offsetBytes);
      if (!chunk || chunk.data.length === 0) return last;
      this.offsetBytes += chunk.data.length;
      const split = splitCompleteLines(
        this.pending + this.decoder.write(chunk.data)
      );
      this.pending = split.remainder;
      for (let index = split.lines.length - 1; index >= 0; index--) {
        if (split.lines[index].trim() !== "") {
          last = split.lines[index];
          break;
        }
      }
    }
  }

  /** Returns whether anything had been read. */
  private reset(): boolean {
    const hadState = this.offsetBytes > 0 || this.pending !== "";
    this.offsetBytes = 0;
    this.pending = "";
    this.decoder = new StringDecoder("utf8");
    return hadState;
  }
}

/**
 * Follows `events.jsonl` from the byte offset it last reached, keeping the
 * steps the host reported as waiting for input. The first refresh reads the
 * whole file once; later ones read only what was appended. Only lines that
 * name the two event types it cares about are parsed.
 */
export class AwaitingInputTail {
  private readonly tail: JsonlTail;
  private readonly waiting = new Map<string, number>();

  constructor(
    filePath: string,
    readChunk?: (
      filePath: string,
      offset: number
    ) => Promise<EventsChunk | undefined>
  ) {
    this.tail = new JsonlTail(filePath, 0, readChunk);
  }

  async refresh(): Promise<AwaitingInputState | undefined> {
    const { lines, restarted } = await this.tail.readNewLines();
    if (restarted) this.waiting.clear();
    this.consume(lines);
    let latest: AwaitingInputState | undefined;
    for (const [selector, since] of this.waiting) {
      if (!latest || since >= latest.since) latest = { selector, since };
    }
    return latest;
  }

  private consume(lines: string[]): void {
    for (const line of lines) {
      if (
        !line.includes(TIMELINE_EVENT_TYPES.AWAITING_INPUT_CHANGED) &&
        !line.includes(
          TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED
        )
      ) {
        continue;
      }
      let event: {
        eventType?: string;
        timestampMs?: number;
        target?: { kind?: string; stepIndex?: number; loopIndex?: number };
        payload?: { awaiting?: boolean; transition?: { command?: string } };
      };
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.eventType === TIMELINE_EVENT_TYPES.AWAITING_INPUT_CHANGED) {
        const target = event.target;
        const selector =
          target?.kind === FINAL_STEP_PHASES.FINAL_STEP
            ? formatFinalPassStepSelector(target.loopIndex ?? 0)
            : String(target?.stepIndex ?? 0);
        if (event.payload?.awaiting) {
          this.waiting.set(selector, event.timestampMs ?? 0);
        } else {
          this.waiting.delete(selector);
        }
      } else if (
        event.eventType ===
        TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED
      ) {
        // A new host (start or resume) begins with nothing waiting; a host that
        // died while waiting never wrote the matching "stopped waiting".
        const command = event.payload?.transition?.command;
        if (
          command === WORKFLOW_RUNTIME_COMMANDS.START_EXECUTION ||
          command === WORKFLOW_RUNTIME_COMMANDS.RESUME
        ) {
          this.waiting.clear();
        }
      }
    }
  }
}

/** Whether the run's lock is live, dead or missing. Never takes the lock. */
export async function readRunLockState(
  source: RunSnapshotSource
): Promise<RunLockState> {
  const inspection = await readWorkflowLockInspection(
    source.workspaceRoot,
    source.workflowKey
  );
  if (inspection.liveness === WORKFLOW_LOCK_LIVENESS.ABSENT) {
    return RUN_LOCK_STATES.ABSENT;
  }
  // A lock held for another run of the lineage does not run this one.
  if (inspection.lock.runRef !== source.runRef) return RUN_LOCK_STATES.ABSENT;
  return inspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE
    ? RUN_LOCK_STATES.ACTIVE
    : RUN_LOCK_STATES.STALE;
}

/**
 * Read the run once. A parse error usually means the writer was caught
 * mid-write, so it is retried briefly before it surfaces.
 */
export async function readRunSnapshot(
  source: RunSnapshotSource,
  dependencies: RunSnapshotReadDependencies = {}
): Promise<RunSnapshot> {
  const readFile =
    dependencies.readFile ?? ((filePath) => fs.readFile(filePath, "utf8"));
  const now = dependencies.now ?? Date.now;
  const filePath = WorkflowPaths.runFilePath(
    source.workspaceRoot,
    source.workflowKey,
    source.runRef
  );
  const file = await retryOnError(
    async () => JSON.parse(await readFile(filePath)) as RunWatchFile,
    {
      maxAttempts: RUN_FILE_READ_ATTEMPTS,
      initialDelayMs: RUN_FILE_READ_RETRY_DELAY_MS,
      shouldRetry: (error) => error instanceof SyntaxError,
    }
  );
  const lock = await (dependencies.readLockState ?? readRunLockState)(source);
  const awaitingInput = await dependencies.readAwaitingInput?.();
  return snapshotFromRunFile(file, lock, now(), awaitingInput);
}

/** A change between two snapshots of one run. */
export interface RunChange {
  kind: WaitEventKind;
  /** `--step` text of the step or final pass concerned. */
  step?: string;
}

/**
 * What started or ended between two snapshots: a queue step (which covers
 * every member of a parallel group and the wrapper step of a sub-workflow
 * lane) or a final-step pass. A step that restarted (a retry) counts as ended
 * and started again.
 */
export function diffRunSnapshots(
  previous: RunSnapshot,
  next: RunSnapshot
): RunChange[] {
  const changes: RunChange[] = [];
  const count = Math.max(previous.steps.length, next.steps.length);
  for (let index = 0; index < count; index++) {
    const before = previous.steps[index];
    const after = next.steps[index];
    if (!after) continue;
    const startedChanged = after.startedAt !== before?.startedAt;
    if (before?.startedAt !== undefined && startedChanged && !before.ended) {
      changes.push({
        kind: WAIT_EVENT_KINDS.STEP_ENDED,
        step: after.selector,
      });
    }
    if (after.startedAt !== undefined && startedChanged) {
      changes.push({
        kind: WAIT_EVENT_KINDS.STEP_STARTED,
        step: after.selector,
      });
    }
    if (after.ended && !(before?.ended ?? false)) {
      changes.push({ kind: WAIT_EVENT_KINDS.STEP_ENDED, step: after.selector });
    }
  }
  const before = previous.final;
  const after = next.final;
  if (after) {
    const samePass =
      before !== undefined &&
      before.pass === after.pass &&
      before.startedAt === after.startedAt;
    if (before && !samePass && !before.ended) {
      changes.push({
        kind: WAIT_EVENT_KINDS.FINAL_PASS_ENDED,
        step: before.selector,
      });
    }
    if (!samePass && after.startedAt !== undefined) {
      changes.push({
        kind: WAIT_EVENT_KINDS.FINAL_PASS_STARTED,
        step: after.selector,
      });
    }
    if (after.ended && !(samePass && before.ended)) {
      changes.push({
        kind: WAIT_EVENT_KINDS.FINAL_PASS_ENDED,
        step: after.selector,
      });
    }
  }
  return changes;
}

export interface WatchRunOptions extends RunSnapshotSource {
  /** Called with every fresh read, even when nothing changed. */
  onSnapshot(snapshot: RunSnapshot): void;
  /** Called when a read fails (for example the run file is missing). */
  onError?(message: string): void;
  fileWatcherFactory?: FileWatcherFactory;
  pollIntervalMs?: number;
  read?: (source: RunSnapshotSource) => Promise<RunSnapshot>;
  /**
   * How long reads may keep failing, after one succeeded, before `onError`
   * fires (default 30 s). A rename in flight or a locked file is not an error.
   */
  errorToleranceMs?: number;
  now?: () => number;
}

/**
 * Watch one run: re-read it whenever the run file, `runner.json` or the
 * timeline change, and on a steady poll. Reads never overlap; a change that
 * lands while a read is in flight triggers exactly one more read after it.
 * The first snapshot is delivered as soon as the first read finishes.
 *
 * A failed first read reports at once (a mistyped run should not wait). Once a
 * read has succeeded, failures are retried on the next poll, with the last
 * snapshot kept, and only reported after `errorToleranceMs` of them in a row.
 */
export function watchRun(options: WatchRunOptions): Disposable {
  const awaitingTail = new AwaitingInputTail(
    WorkflowPaths.eventsPath(
      options.workspaceRoot,
      options.workflowKey,
      options.runRef
    )
  );
  const read =
    options.read ??
    ((source) =>
      readRunSnapshot(source, {
        readAwaitingInput: () => awaitingTail.refresh(),
      }));
  const now = options.now ?? Date.now;
  const tolerance =
    options.errorToleranceMs ?? RUN_WATCH_READ_ERROR_TOLERANCE_MS;
  let hadGoodRead = false;
  let failingSince: number | undefined;
  const disposables: Disposable[] = [];
  let disposed = false;
  let reading = false;
  let dirty = false;

  const refresh = async (): Promise<void> => {
    if (disposed) return;
    if (reading) {
      dirty = true;
      return;
    }
    reading = true;
    try {
      do {
        dirty = false;
        try {
          const snapshot = await read(options);
          hadGoodRead = true;
          failingSince = undefined;
          if (!disposed) options.onSnapshot(snapshot);
        } catch (error) {
          failingSince ??= now();
          if (
            !disposed &&
            (!hadGoodRead || now() - failingSince >= tolerance)
          ) {
            options.onError?.(getErrorMessage(error));
          }
        }
      } while (dirty && !disposed);
    } finally {
      reading = false;
    }
  };

  const trigger = (): void => {
    void refresh();
  };
  if (options.fileWatcherFactory) {
    for (const target of [
      WorkflowPaths.runFilePath(
        options.workspaceRoot,
        options.workflowKey,
        options.runRef
      ),
      WorkflowPaths.runnerLockPath(options.workspaceRoot, options.workflowKey),
      WorkflowPaths.eventsPath(
        options.workspaceRoot,
        options.workflowKey,
        options.runRef
      ),
    ]) {
      const watcher = options.fileWatcherFactory.createForFile(target);
      disposables.push(
        watcher.onDidChange(trigger),
        watcher.onDidCreate(trigger),
        watcher.onDidDelete(trigger),
        watcher
      );
    }
  }
  const interval = setInterval(
    trigger,
    options.pollIntervalMs ?? RUN_WATCH_POLL_INTERVAL_MS
  );
  trigger();

  return {
    dispose(): void {
      disposed = true;
      clearInterval(interval);
      for (const disposable of disposables) disposable.dispose();
      disposables.length = 0;
    },
  };
}
