import * as assert from "assert";
import { suite, test } from "mocha";
import {
  AwaitingInputRecorder,
  type AwaitingInputSink,
} from "../../core/orchestration/AwaitingInputRecorder";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";

class FakeSink implements AwaitingInputSink {
  target: OutputExecutionTarget | undefined = {
    kind: FINAL_STEP_PHASES.QUEUE,
    stepIndex: 1,
  };
  historyFilePath = "/run/events";
  writes: Array<{ target: OutputExecutionTarget; awaiting: boolean }> = [];

  resolveTarget(): OutputExecutionTarget | undefined {
    return this.target;
  }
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

suite("AwaitingInputRecorder", () => {
  test("writes each flip once and nothing for an unchanged value", () => {
    const sink = new FakeSink();
    const recorder = new AwaitingInputRecorder(sink);
    recorder.sync(false); // never waited: nothing to record
    recorder.sync(true);
    recorder.sync(true); // a second source firing, same value
    recorder.sync(false);
    recorder.sync(false);
    recorder.sync(true);
    assert.deepStrictEqual(
      sink.writes.map((write) => write.awaiting),
      [true, false, true]
    );
    assert.deepStrictEqual(sink.writes[0].target, {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 1,
    });
  });

  test("a wait with nowhere to write is retried on the next signal", () => {
    const sink = new FakeSink();
    sink.historyFilePath = "";
    const recorder = new AwaitingInputRecorder(sink);
    recorder.sync(true);
    assert.deepStrictEqual(sink.writes, []);
    sink.historyFilePath = "/run/events";
    recorder.sync(true);
    assert.strictEqual(sink.writes.length, 1);
  });

  test("stopping to wait is recorded for the step that was waiting", () => {
    const sink = new FakeSink();
    const recorder = new AwaitingInputRecorder(sink);
    recorder.sync(true); // lane at step 1 asks for input
    // By the time it stops, the host's current target is another step.
    sink.target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 };
    recorder.sync(false);
    assert.deepStrictEqual(
      sink.writes.map((write) => [write.target, write.awaiting]),
      [
        [{ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 }, true],
        [{ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 }, false],
      ]
    );
  });

  test("a stop with nowhere to write it forgets the old wait", () => {
    const sink = new FakeSink();
    const recorder = new AwaitingInputRecorder(sink);
    recorder.sync(true);
    sink.historyFilePath = ""; // the run's timeline is gone
    recorder.sync(false);
    sink.historyFilePath = "/run/events";
    sink.target = { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 };
    recorder.sync(true);
    assert.deepStrictEqual(
      sink.writes.map((write) => write.awaiting),
      [true, true]
    );
    assert.deepStrictEqual(sink.writes[1].target, {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 0,
    });
  });
});
