import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";

/**
 * Where an awaiting-input flip is written. `target` and `historyFilePath` are
 * undefined when nothing is executing or the run has no timeline yet.
 */
export interface AwaitingInputSink {
  resolveTarget(): OutputExecutionTarget | undefined;
  resolveHistoryFilePath(): string;
  append(
    historyFilePath: string,
    target: OutputExecutionTarget,
    awaiting: boolean
  ): Promise<void>;
}

/**
 * Persists changes of a host's in-memory "waiting for input" flag so other
 * processes (`ctrlyoke wait`) can see them. The executing host is the
 * timeline's only writer. A value equal to the last one written writes
 * nothing. "Stopped waiting" is written for the target "waiting" named, never
 * for whatever is current by then (in a parallel group the current step is
 * not the one that was waiting, and a late "stopped" would end the wait of the
 * next step). With nowhere to write it, the old "waiting" is just forgotten
 * so the next wait is recorded.
 */
export class AwaitingInputRecorder {
  private recorded = false;
  private recordedTarget: OutputExecutionTarget | undefined;

  constructor(private readonly sink: AwaitingInputSink) {}

  sync(awaiting: boolean): void {
    if (awaiting === this.recorded) return;
    const target = awaiting ? this.sink.resolveTarget() : this.recordedTarget;
    const historyFilePath = this.sink.resolveHistoryFilePath();
    if (!target || !historyFilePath) {
      if (!awaiting) {
        this.recorded = false;
        this.recordedTarget = undefined;
      }
      return;
    }
    this.recorded = awaiting;
    this.recordedTarget = awaiting ? target : undefined;
    void this.sink.append(historyFilePath, target, awaiting);
  }
}
