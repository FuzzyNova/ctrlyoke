import * as assert from "assert";
import { suite, test } from "mocha";
import {
  AwaitingInputRecorder,
  type AwaitingInputSink,
} from "../../core/orchestration/AwaitingInputRecorder";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";

class FakeSink implements AwaitingInputSink {
  historyFilePath = "/run/events";
  writes: Array<{ target: OutputExecutionTarget; awaiting: boolean }> = [];

  resolveHistoryFilePath(): string {
    return this.historyFilePath;
  }
  async append(
    _historyFilePath: string,
    target: OutputExecutionTarget,
    awaiting: boolean
  ): Promise<void> {
    this.writes.push({ target, awaiting });
  }
}

const Q1: OutputExecutionTarget = {
  kind: FINAL_STEP_PHASES.QUEUE,
  stepIndex: 1,
};
const Q2: OutputExecutionTarget = {
  kind: FINAL_STEP_PHASES.QUEUE,
  stepIndex: 2,
};
const FINAL0: OutputExecutionTarget = {
  kind: FINAL_STEP_PHASES.FINAL_STEP,
  loopIndex: 0,
};

suite("AwaitingInputRecorder", () => {
  test("writes each target flip once and nothing for unchanged targets", () => {
    const sink = new FakeSink();
    const recorder = new AwaitingInputRecorder(sink);
    recorder.sync([]); // never waited: nothing to record
    recorder.sync([Q1]);
    recorder.sync([Q1]); // a second source firing for the same target
    recorder.sync([]);
    recorder.sync([]);
    recorder.sync([Q1]);
    assert.deepStrictEqual(sink.writes, [
      { target: Q1, awaiting: true },
      { target: Q1, awaiting: false },
      { target: Q1, awaiting: true },
    ]);
  });

  test("tracks concurrent targets independently so each lane starts and stops against itself", () => {
    const sink = new FakeSink();
    const recorder = new AwaitingInputRecorder(sink);

    // Lane 1 waits on a hook, then lane 2 requests approval concurrently.
    recorder.sync([Q1]);
    recorder.sync([Q1, Q2]);
    // Lane 2 resolves while lane 1 is still waiting.
    recorder.sync([Q1]);
    // Lane 1 finishes waiting.
    recorder.sync([]);

    assert.deepStrictEqual(sink.writes, [
      { target: Q1, awaiting: true },
      { target: Q2, awaiting: true },
      { target: Q2, awaiting: false },
      { target: Q1, awaiting: false },
    ]);
  });

  test("a wait with nowhere to write is retried on the next signal", () => {
    const sink = new FakeSink();
    sink.historyFilePath = "";
    const recorder = new AwaitingInputRecorder(sink);
    recorder.sync([Q1]);
    assert.deepStrictEqual(sink.writes, []);
    sink.historyFilePath = "/run/events";
    recorder.sync([Q1]);
    assert.deepStrictEqual(sink.writes, [{ target: Q1, awaiting: true }]);
  });

  test("a stop with nowhere to write forgets the old wait", () => {
    const sink = new FakeSink();
    const recorder = new AwaitingInputRecorder(sink);
    recorder.sync([Q1]);
    sink.historyFilePath = ""; // the run's timeline is gone
    recorder.sync([]);
    sink.historyFilePath = "/run/events";
    recorder.sync([FINAL0]);
    assert.deepStrictEqual(sink.writes, [
      { target: Q1, awaiting: true },
      { target: FINAL0, awaiting: true },
    ]);
  });
});
