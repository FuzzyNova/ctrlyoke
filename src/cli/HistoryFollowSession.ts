import type { Disposable } from "../core/HostPorts";
import {
  JsonlTail,
  ReadErrorTolerance,
  watchRun,
  type RunSnapshotSource,
  type WatchRunOptions,
} from "../core/orchestration/RunStateWatcher";
import { TimelineRecorder } from "../core/orchestration/TimelineRecorder";
import type { WorkflowTimelineEvent } from "../types/WorkflowTimelineTypes";
import { WAIT_UNTIL_MODES } from "../types/DashboardConstants";
import { NodeFileWatcherFactory } from "../platform/NodeFileWatcher";
import { getErrorMessage } from "../utils/ErrorUtils";
import { Log } from "../utils/Log";
import { RunWaitEvaluator, type WaitDecision } from "./RunWaitCommand";

/**
 * The transport half of `ctrlyoke history show --follow`: read `events.jsonl`
 * from where the recorded output ended, hand each new batch of timeline events
 * to a renderer, and stop when the run settles. Read-only. Settling is decided
 * by `RunWaitEvaluator` and snapshots come from `watchRun`, the same pair
 * `ctrlyoke wait` uses, so both commands agree on when a run is over.
 */

/** How long to wait, after a run settles, for the host's last events. */
export const FOLLOW_SETTLE_DRAIN_MS = 250;

/**
 * How many of the file's last lines the handoff looks through for a sequence
 * number, so one unreadable line at the end does not lose it.
 */
const HANDOFF_LOOKBACK_LINES = 8;

/** What one read of the followed timeline found. */
const PUMP_RESULTS = {
  READ: "read",
  IDLE: "idle",
  FAILED: "failed",
} as const;
type PumpResult = (typeof PUMP_RESULTS)[keyof typeof PUMP_RESULTS];

export interface HistoryFollowDependencies {
  /** Watches the run; the default is `watchRun` with real file watchers. */
  watch?: (
    source: RunSnapshotSource,
    handlers: Pick<WatchRunOptions, "onSnapshot" | "onError">
  ) => Disposable;
  /** Pause between the two reads that confirm nothing more was written. */
  settleDrainMs?: number;
  /** How long timeline reads may keep failing before the follow gives up. */
  readErrorToleranceMs?: number;
}

export interface HistoryFollowRunOptions {
  source: RunSnapshotSource;
  /** Called with each new batch of events, in file order. */
  onEvents(events: WorkflowTimelineEvent[]): void | Promise<void>;
  /** Ends the follow without a decision (Ctrl+C). */
  signal?: AbortSignal;
  dependencies?: HistoryFollowDependencies;
}

function defaultWatch(
  source: RunSnapshotSource,
  handlers: Pick<WatchRunOptions, "onSnapshot" | "onError">
): Disposable {
  return watchRun({
    ...source,
    ...handlers,
    fileWatcherFactory: new NodeFileWatcherFactory(),
  });
}

export class HistoryFollowSession {
  /**
   * The highest sequence rendered or handed off so far. Events at or below it
   * are never rendered, which is also what keeps a timeline rollback (a
   * truncate that appends the same sequences again) from printing twice.
   */
  private lastSequence: number | undefined;

  private constructor(
    private readonly tail: JsonlTail,
    /**
     * The last sequence number that was in the file when the session opened;
     * the recorded output must be read only up to it. `-1` when the file had
     * no events yet, `undefined` when none of its last lines could be read
     * (the follow still skips what it renders, by sequence).
     */
    readonly handoffSequence: number | undefined
  ) {
    this.lastSequence = handoffSequence;
  }

  /**
   * Take the handoff point. Call before reading the recorded output, which
   * then stops at `handoffSequence`; the session continues from the byte
   * after the line that carries it, so every event is rendered exactly once.
   */
  static async open(
    manifestPath: string,
    readChunk?: ConstructorParameters<typeof JsonlTail>[2]
  ): Promise<HistoryFollowSession> {
    const tail = new JsonlTail(
      TimelineRecorder.getEventsPathFromManifestPath(manifestPath),
      0,
      readChunk
    );
    const lastLines = await tail.skipToEnd(HANDOFF_LOOKBACK_LINES);
    if (lastLines.length === 0) return new HistoryFollowSession(tail, -1);
    let handoff: number | undefined;
    for (const line of lastLines) {
      try {
        const sequence = (JSON.parse(line) as { sequence?: unknown }).sequence;
        if (typeof sequence === "number") {
          handoff = Math.max(handoff ?? sequence, sequence);
        }
      } catch {
        // an unreadable line: the others still name the handoff
      }
    }
    return new HistoryFollowSession(tail, handoff);
  }

  /**
   * Render new events until the run settles, returning the decision that
   * ended it, or `undefined` when `signal` aborted first. Rejects when the run
   * cannot be read, or when reading its timeline keeps failing for longer than
   * `ReadErrorTolerance` allows. A timeline that shrinks (a rollback truncates
   * it and appends again) is read again from its first byte; the sequences
   * already rendered are skipped.
   */
  run(options: HistoryFollowRunOptions): Promise<WaitDecision | undefined> {
    const { source, signal } = options;
    const dependencies = options.dependencies ?? {};
    const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED);
    return new Promise((resolve, reject) => {
      let watcher: Disposable | undefined;
      let finished = false;
      // Snapshots arrive faster than rendering can finish; one pass at a time.
      let queue: Promise<void> = Promise.resolve();
      const finish = (settle: () => void): void => {
        if (finished) return;
        finished = true;
        watcher?.dispose();
        signal?.removeEventListener("abort", onAbort);
        settle();
      };
      const onAbort = (): void => finish(() => resolve(undefined));
      const tolerance = new ReadErrorTolerance(
        dependencies.readErrorToleranceMs
      );
      // `open` has already read the timeline once, so a failure from here on
      // is a read that stopped working, not a path that was never right.
      tolerance.succeeded();
      /** `read`/`idle`: whether lines arrived. `failed`: tolerated, try again. */
      const pump = async (): Promise<PumpResult> => {
        let read = false;
        let renderFailure: { error: unknown } | undefined;
        try {
          await this.tail.readNewLines(async (lines) => {
            // A Ctrl+C that lands mid-read must not print another event.
            if (finished) return false;
            read = true;
            const events = this.parse(lines);
            if (events.length === 0) return true;
            try {
              await options.onEvents(events);
            } catch (error) {
              renderFailure = { error };
              throw error;
            }
            return !finished;
          });
        } catch (error) {
          if (renderFailure) throw renderFailure.error;
          if (tolerance.failed()) throw error;
          return PUMP_RESULTS.FAILED;
        }
        tolerance.succeeded();
        return read ? PUMP_RESULTS.READ : PUMP_RESULTS.IDLE;
      };
      /** Read until two reads in a row find nothing new; false if one failed. */
      const drain = async (): Promise<boolean> => {
        for (;;) {
          const result = await pump();
          if (result === PUMP_RESULTS.FAILED) return false;
          if (result === PUMP_RESULTS.IDLE) return true;
        }
      };
      watcher = (dependencies.watch ?? defaultWatch)(source, {
        onSnapshot: (snapshot) => {
          queue = queue
            .then(async () => {
              if (finished) return;
              // A failed read is retried on the next snapshot; deciding on a
              // run whose events could not be read could lose its last ones.
              if ((await pump()) === PUMP_RESULTS.FAILED) return;
              const decision = evaluator.observe(snapshot);
              if (!decision) return;
              // The host writes its last events around the final run-file
              // write, so read again after a short pause.
              if (!(await drain())) return;
              await new Promise((done) =>
                setTimeout(
                  done,
                  dependencies.settleDrainMs ?? FOLLOW_SETTLE_DRAIN_MS
                )
              );
              if (finished || !(await drain())) return;
              finish(() => resolve(decision));
            })
            .catch((error) =>
              finish(() => reject(new Error(getErrorMessage(error))))
            );
        },
        onError: (message) => finish(() => reject(new Error(message))),
      });
      if (finished) watcher.dispose();
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private parse(lines: string[]): WorkflowTimelineEvent[] {
    const events: WorkflowTimelineEvent[] = [];
    for (const line of lines) {
      if (line.trim() === "") continue;
      let event: WorkflowTimelineEvent;
      try {
        event = JSON.parse(line) as WorkflowTimelineEvent;
      } catch (error) {
        Log.warn(
          `[HistoryFollow] Skipped an unreadable timeline line: ${getErrorMessage(error)}`
        );
        continue;
      }
      if (
        this.lastSequence !== undefined &&
        event.sequence <= this.lastSequence
      ) {
        continue;
      }
      this.lastSequence = event.sequence;
      events.push(event);
    }
    return events;
  }
}
