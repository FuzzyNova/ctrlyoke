import type { Disposable } from "../core/HostPorts";
import {
  JsonlTail,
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

export interface HistoryFollowDependencies {
  /** Watches the run; the default is `watchRun` with real file watchers. */
  watch?: (
    source: RunSnapshotSource,
    handlers: Pick<WatchRunOptions, "onSnapshot" | "onError">
  ) => Disposable;
  /** Pause between the two reads that confirm nothing more was written. */
  settleDrainMs?: number;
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
  private constructor(
    private readonly tail: JsonlTail,
    /**
     * The last sequence number that was in the file when the session opened;
     * the recorded output must be read only up to it. `-1` when the file had
     * no events yet, `undefined` when its last line could not be read.
     */
    readonly handoffSequence: number | undefined
  ) {}

  /**
   * Take the handoff point. Call before reading the recorded output, which
   * then stops at `handoffSequence`; the session continues from the byte
   * after the line that carries it, so every event is rendered exactly once.
   */
  static async open(manifestPath: string): Promise<HistoryFollowSession> {
    const tail = new JsonlTail(
      TimelineRecorder.getEventsPathFromManifestPath(manifestPath)
    );
    const lastLine = await tail.skipToEnd();
    if (lastLine === undefined) return new HistoryFollowSession(tail, -1);
    try {
      const sequence = (JSON.parse(lastLine) as { sequence?: unknown })
        .sequence;
      return new HistoryFollowSession(
        tail,
        typeof sequence === "number" ? sequence : undefined
      );
    } catch {
      return new HistoryFollowSession(tail, undefined);
    }
  }

  /**
   * Render new events until the run settles, returning the decision that
   * ended it, or `undefined` when `signal` aborted first. Rejects when the run
   * cannot be read or the timeline was replaced underneath the follow.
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
      const pump = async (): Promise<boolean> => {
        const { lines, restarted } = await this.tail.readNewLines();
        if (restarted) {
          throw new Error("The run's timeline was replaced while following");
        }
        const events = this.parse(lines);
        if (events.length > 0) await options.onEvents(events);
        return lines.length > 0;
      };
      watcher = (dependencies.watch ?? defaultWatch)(source, {
        onSnapshot: (snapshot) => {
          queue = queue
            .then(async () => {
              if (finished) return;
              await pump();
              const decision = evaluator.observe(snapshot);
              if (!decision) return;
              // The host writes its last events around the final run-file
              // write; read until two reads in a row find nothing new.
              while (await pump()) {
                /* keep draining */
              }
              await new Promise((done) =>
                setTimeout(
                  done,
                  dependencies.settleDrainMs ?? FOLLOW_SETTLE_DRAIN_MS
                )
              );
              while (await pump()) {
                /* keep draining */
              }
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
        this.handoffSequence !== undefined &&
        event.sequence <= this.handoffSequence
      ) {
        continue;
      }
      events.push(event);
    }
    return events;
  }
}
