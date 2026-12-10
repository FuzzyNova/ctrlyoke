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
 * nothing, and a "stopped waiting" with nowhere to write it just forgets the
 * old "waiting" so the next wait is recorded.
 */
export class AwaitingInputRecorder {
  private recorded = false;

  constructor(private readonly sink: AwaitingInputSink) {}

  sync(awaiting: boolean): void {
    if (awaiting === this.recorded) return;
    const target = this.sink.resolveTarget();
    const historyFilePath = this.sink.resolveHistoryFilePath();
    if (!target || !historyFilePath) {
      if (!awaiting) this.recorded = false;
      return;
    }
    this.recorded = awaiting;
    void this.sink.append(historyFilePath, target, awaiting);
  }
}
