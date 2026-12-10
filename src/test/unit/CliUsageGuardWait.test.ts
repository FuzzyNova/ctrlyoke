import * as assert from "assert";
import {
  quotaWaitFromEndReason,
  waitForUsageGuardResumes,
  type QuotaWaitPending,
} from "../../cli/CliUsageGuardWait";
import {
  EXECUTION_STATES,
  FAILURE_KINDS,
  HARNESS_IDS,
  PAUSE_REASON_CODES,
} from "../../types/DashboardConstants";
import { USAGE_GUARD_RESUME_MARGIN_MS } from "../../core/harness/shared/usage/UsageSelectionAssist";
import { deriveRunEndReason } from "../../utils/RunEndReasonDerivation";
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
  suite("--wait-for-quota", () => {
    const NOW = Date.parse("2026-12-10T12:00:00.000Z");
    const codexText = (time: string): string =>
      `You've hit your usage limit. Try again at ${time}.`;
    const endReason = (
      message: string,
      storedQuota?: Parameters<typeof deriveRunEndReason>[0]["storedQuota"]
    ) =>
      deriveRunEndReason({
        executionState: EXECUTION_STATES.ERROR,
        workflowKey: "wf",
        runRef: "run-1",
        failure: {
          selector: "2",
          kind: FAILURE_KINDS.HARNESS_ERROR,
          message,
          harnessId: HARNESS_IDS.CODEX_CLI,
        },
        storedQuota,
        now: NOW,
      });

    test("a Codex usage limit waits for the parsed reset plus the resume margin", () => {
      const pending = quotaWaitFromEndReason(
        endReason(codexText("2026-12-10T15:17:00Z"))
      );
      assert.strictEqual(
        pending?.resumeAt,
        Date.parse("2026-12-10T15:17:00Z") + USAGE_GUARD_RESUME_MARGIN_MS
      );
    });

    test("an exhausted stored window wins over the time in the error text", () => {
      const storedReset = Date.parse("2026-12-10T20:00:00Z");
      const pending = quotaWaitFromEndReason(
        endReason(codexText("2026-12-10T15:17:00Z"), {
          harnessId: HARNESS_IDS.CODEX_CLI,
          fetchedAt: NOW,
          windows: [
            { label: "weekly", percentUsed: 100, resetAt: storedReset },
          ],
        } as never)
      );
      assert.strictEqual(
        pending?.resumeAt,
        storedReset + USAGE_GUARD_RESUME_MARGIN_MS
      );
    });

    test("a quota error with no reset time, and any other failure, wait for nothing", () => {
      assert.strictEqual(
        quotaWaitFromEndReason(endReason("You've hit your usage limit.")),
        undefined
      );
      assert.strictEqual(
        quotaWaitFromEndReason(endReason("Something else broke")),
        undefined
      );
    });

    const quotaOptions = (pendings: Array<QuotaWaitPending | undefined>) => {
      let now = 0;
      let resumes = 0;
      const announced: QuotaWaitPending[] = [];
      const delays: number[] = [];
      const state = { status: EXECUTION_STATES.ERROR as string };
      const controller = new AbortController();
      return {
        controller,
        delays,
        announced,
        resumes: () => resumes,
        options: {
          getState: () => state,
          signal: controller.signal,
          announce: () => {},
          now: () => now,
          sleep: async (delay: number) => {
            delays.push(delay);
            now += delay;
          },
          resume: async () => {
            resumes++;
            // The resumed step fails again until the queue of results runs out.
            state.status =
              pendings.length > 0
                ? EXECUTION_STATES.ERROR
                : EXECUTION_STATES.COMPLETED;
          },
          quota: {
            find: async () => pendings.shift(),
            announce: (pending: QuotaWaitPending) => announced.push(pending),
          },
        },
      };
    };

    test("waits until the reset, resumes the run, and waits again for a later reset", async () => {
      const run = quotaOptions([
        { resumeAt: 1000, message: "limit" },
        { resumeAt: 3000 },
      ]);
      await waitForUsageGuardResumes(run.options);
      assert.deepStrictEqual(run.delays, [1000, 2000]);
      assert.strictEqual(run.resumes(), 2);
      assert.deepStrictEqual(
        run.announced.map((pending) => pending.resumeAt),
        [1000, 3000]
      );
    });

    test("a repeated or earlier reset time stops the loop instead of spinning", async () => {
      const run = quotaOptions([{ resumeAt: 1000 }, { resumeAt: 1000 }]);
      await waitForUsageGuardResumes(run.options);
      assert.strictEqual(run.resumes(), 1);
    });

    test("an error run with nothing to wait for is left alone", async () => {
      const run = quotaOptions([undefined]);
      await waitForUsageGuardResumes(run.options);
      assert.strictEqual(run.resumes(), 0);
    });

    test("without the option an error run is never resumed", async () => {
      const run = quotaOptions([{ resumeAt: 1000 }]);
      await waitForUsageGuardResumes({ ...run.options, quota: undefined });
      assert.strictEqual(run.resumes(), 0);
    });

    test("Ctrl+C while waiting leaves the run in error without resuming", async () => {
      const run = quotaOptions([{ resumeAt: 1000 }]);
      await waitForUsageGuardResumes({
        ...run.options,
        sleep: async () => {
          run.controller.abort();
        },
      });
      assert.strictEqual(run.resumes(), 0);
    });
  });
});
