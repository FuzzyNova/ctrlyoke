import * as assert from "assert";
import { waitForUsageGuardResumes } from "../../cli/CliUsageGuardWait";
import {
  EXECUTION_STATES,
  PAUSE_REASON_CODES,
} from "../../types/DashboardConstants";
import type { WorkflowPauseReason } from "../../types/CtrlYokeTypes";

suite("CLI usage guard wait", () => {
  const reason = (resumeAt?: number): WorkflowPauseReason => ({
    code: PAUSE_REASON_CODES.USAGE_GUARD,
    harnessId: "claude-cli",
    windowLabel: "window",
    percentUsed: 90,
    threshold: 90,
    message: "paused",
    resumeAt,
  });
  test("chunks long waits and resumes again after a second pause", async () => {
    let now = 0;
    let resumes = 0;
    const delays: number[] = [];
    const state = {
      status: EXECUTION_STATES.PAUSED as string,
      pauseReason: reason(2_147_483_657),
    };
    await waitForUsageGuardResumes({
      getState: () => state,
      signal: new AbortController().signal,
      announce: () => {},
      now: () => now,
      sleep: async (delay) => {
        delays.push(delay);
        now += delay;
      },
      resume: async () => {
        resumes++;
        if (resumes === 1) state.pauseReason = reason(now + 5);
        else state.status = EXECUTION_STATES.STOPPED;
      },
    });
    assert.deepStrictEqual(delays, [2_147_483_647, 10, 5]);
    assert.strictEqual(resumes, 2);
  });
  test("cancellation and a pause without a reset leave the run paused", async () => {
    const controller = new AbortController();
    const state = { status: EXECUTION_STATES.PAUSED, pauseReason: reason(10) };
    let resumes = 0;
    const options = {
      getState: () => state,
      signal: controller.signal,
      announce: () => {},
      now: () => 0,
      sleep: async () => {
        controller.abort();
      },
      resume: async () => {
        resumes++;
      },
    };
    await waitForUsageGuardResumes(options);
    assert.strictEqual(resumes, 0);
    state.pauseReason = reason();
    await waitForUsageGuardResumes({
      ...options,
      signal: new AbortController().signal,
    });
    assert.strictEqual(resumes, 0);
    assert.strictEqual(state.status, EXECUTION_STATES.PAUSED);
  });
});
