import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import {
  outputTargetKey,
  type OutputTargetKey,
} from "../../utils/OutputTargetKeys";

/**
 * Where an awaiting-input flip is written. `historyFilePath` is empty when
 * nothing is executing or the run has no timeline yet.
 */
export interface AwaitingInputSink {
  resolveHistoryFilePath(): string;
  append(
    historyFilePath: string,
    target: OutputExecutionTarget,
    awaiting: boolean
  ): Promise<void>;
}

/**
 * Persists changes of a host's in-memory "waiting for input" state per attempt
 * target so other processes (`ctrlyoke wait`) can see each waiting lane
 * independently. The executing host is the timeline's only writer.
 *
 * Unchanged targets write nothing. Each "stopped waiting" event is written
 * against the exact target that had been recorded as waiting, never against
 * whichever step happens to be current by then (so parallel lanes waiting on a
 * hook and an approval at the same time each record their own start and stop).
 * With nowhere to write a stop, the old wait is forgotten so a later wait is
 * still recorded.
 */
export class AwaitingInputRecorder {
  private readonly recordedTargets = new Map<
    OutputTargetKey,
    OutputExecutionTarget
  >();

  constructor(private readonly sink: AwaitingInputSink) {}

  sync(awaitingTargets: readonly OutputExecutionTarget[]): void {
    const nextTargets = new Map<OutputTargetKey, OutputExecutionTarget>();
    for (const target of awaitingTargets) {
      nextTargets.set(outputTargetKey(target), target);
    }

    const historyFilePath = this.sink.resolveHistoryFilePath();

    for (const [key, recordedTarget] of [...this.recordedTargets.entries()]) {
      if (nextTargets.has(key)) continue;
      this.recordedTargets.delete(key);
      if (historyFilePath) {
        void this.sink.append(historyFilePath, recordedTarget, false);
      }
    }

    if (!historyFilePath) {
      return;
    }

    for (const [key, target] of nextTargets) {
      if (this.recordedTargets.has(key)) continue;
      this.recordedTargets.set(key, target);
      void this.sink.append(historyFilePath, target, true);
    }
  }
}
