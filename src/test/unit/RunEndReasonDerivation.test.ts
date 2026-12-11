import * as assert from "assert";
import { suite, test } from "mocha";
import {
  deriveRunEndReason,
  deriveRunEndReasonFromRunFile,
  selectQueueRunEndFailure,
  type RunEndFailure,
} from "../../utils/RunEndReasonDerivation";
import {
  EXECUTION_STATES,
  FAILURE_KINDS,
  GUARDRAIL_STOP_CODES,
  HARNESS_IDS,
  PAUSE_REASON_CODES,
  PROMPT_TERMINAL_STATUS,
  RUN_CANCEL_CAUSES,
  RUN_END_REASON_KINDS,
  END_CONDITION_FAILURE_TEXT,
  STEP_STATUS,
  WORKTREE_FAILURE_TEXT,
} from "../../types/DashboardConstants";
import { WorktreeSetupError } from "../../core/orchestration/WorktreeManager";
import { worktreeDirectoryBlockers } from "../../utils/WorktreeUtils";
import type { HarnessQuotaSnapshot } from "../../types/UsageTypes";

const NOW = new Date(2026, 11, 10, 12, 0, 0, 0).getTime();
const RESUME = "ctrlyoke continue --workflow wf --run run-1";
const base = { workflowKey: "wf", runRef: "run-1", now: NOW };

function failed(overrides: Partial<RunEndFailure> = {}) {
  return {
    ...base,
    executionState: EXECUTION_STATES.ERROR,
    failure: { selector: "3", ...overrides },
  };
}

suite("RunEndReasonDerivation", () => {
  test("completed", () => {
    const reason = deriveRunEndReason({
      ...base,
      executionState: EXECUTION_STATES.COMPLETED,
    });
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.COMPLETED);
    assert.strictEqual(reason.resumable, false);
  });

  test("ordinary step failure is resumable and names the step", () => {
    const reason = deriveRunEndReason(failed({ message: "boom" }));
    assert.deepStrictEqual(reason, {
      kind: RUN_END_REASON_KINDS.STEP_FAILED,
      step: "3",
      message: "boom",
      resumable: true,
      nextCommand: RESUME,
    });
  });

  test("end-condition failure", () => {
    const reason = deriveRunEndReason(
      failed({
        message: "End condition failed after 2 retries.\n\nExpected: 0",
      })
    );
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.END_CONDITION_FAILED);
    assert.strictEqual(reason.resumable, true);
  });

  test("harness errors", () => {
    for (const kind of [
      FAILURE_KINDS.HARNESS_ERROR,
      FAILURE_KINDS.PROCESS_EXIT,
      FAILURE_KINDS.SESSION_REJECTED,
    ]) {
      assert.strictEqual(
        deriveRunEndReason(failed({ kind, message: "x" })).kind,
        RUN_END_REASON_KINDS.HARNESS_ERROR
      );
    }
  });

  test("harness not installed asks for an install, not a resume", () => {
    const reason = deriveRunEndReason(
      failed({
        kind: FAILURE_KINDS.HARNESS_NOT_INSTALLED,
        harnessId: HARNESS_IDS.CODEX_CLI,
      })
    );
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.HARNESS_NOT_FOUND);
    assert.strictEqual(reason.resumable, false);
    assert.match(reason.nextCommand, /codex-cli/);
    assert.ok(reason.nextCommand.endsWith(RESUME));
  });

  test("quota stop: reset time parsed from the error text", () => {
    const reason = deriveRunEndReason(
      failed({
        kind: FAILURE_KINDS.HARNESS_ERROR,
        harnessId: HARNESS_IDS.CODEX_CLI,
        message: "You've hit your usage limit. Try again at 7:17 PM.",
      })
    );
    assert.strictEqual(
      reason.kind,
      RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED
    );
    assert.strictEqual(reason.resumable, true);
    assert.strictEqual(
      reason.resumeAt,
      new Date(2026, 11, 10, 19, 17).toISOString()
    );
    assert.strictEqual(reason.nextCommand, RESUME);
  });

  test("quota stop: an exhausted stored window wins over the error text", () => {
    const resetAt = new Date(2026, 11, 11, 15, 47).getTime();
    const storedQuota: HarnessQuotaSnapshot = {
      harnessId: HARNESS_IDS.CODEX_CLI,
      source: "provider",
      staleAfterMs: 60_000,
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          percentUsed: 100,
          resetAt,
          unit: "percent",
          confidence: "provider",
        },
      ],
    } as unknown as HarnessQuotaSnapshot;
    const reason = deriveRunEndReason({
      ...failed({
        harnessId: HARNESS_IDS.CODEX_CLI,
        message: "You've hit your usage limit. Try again at 7:17 PM.",
      }),
      storedQuota,
    });
    assert.strictEqual(reason.resumeAt, new Date(resetAt).toISOString());
  });

  test("quota stop with an unknown harness still classifies", () => {
    const reason = deriveRunEndReason(
      failed({ message: "You've hit your usage limit." })
    );
    assert.strictEqual(
      reason.kind,
      RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED
    );
    assert.strictEqual(reason.resumeAt, undefined);
  });

  test("worktree collision and setup are not resumable", () => {
    const collision = deriveRunEndReason(
      failed({ message: "Managed worktree path collision: /tmp/wt" })
    );
    assert.strictEqual(collision.kind, RUN_END_REASON_KINDS.WORKTREE_COLLISION);
    assert.strictEqual(collision.resumable, false);
    assert.strictEqual(
      deriveRunEndReason(
        failed({
          message:
            'Managed branch collision: branch "x" exists without its ownership record.',
        })
      ).kind,
      RUN_END_REASON_KINDS.WORKTREE_COLLISION
    );
    const setup = deriveRunEndReason(
      failed({ message: "Worktree setup failed in /tmp/wt: git said no" })
    );
    assert.strictEqual(setup.kind, RUN_END_REASON_KINDS.WORKTREE_SETUP);
    assert.strictEqual(setup.resumable, false);
  });

  test("derives the worktree kinds from the producers' real messages", () => {
    const kindOf = (message: string) =>
      deriveRunEndReason(failed({ message })).kind;
    assert.strictEqual(
      kindOf(new WorktreeSetupError("/tmp/wt", new Error("boom")).message),
      RUN_END_REASON_KINDS.WORKTREE_SETUP
    );
    assert.strictEqual(
      kindOf(worktreeDirectoryBlockers.operation("/tmp/wt", "rebase")),
      RUN_END_REASON_KINDS.WORKTREE_SETUP
    );
    assert.strictEqual(
      kindOf(worktreeDirectoryBlockers.dirty("/tmp/wt", "main")),
      RUN_END_REASON_KINDS.WORKTREE_SETUP
    );
    assert.strictEqual(
      kindOf(worktreeDirectoryBlockers.pathCollision("/tmp/wt", "other", "b")),
      RUN_END_REASON_KINDS.WORKTREE_COLLISION
    );
    for (const text of [
      WORKTREE_FAILURE_TEXT.PATH_COLLISION,
      WORKTREE_FAILURE_TEXT.BRANCH_COLLISION,
    ]) {
      assert.strictEqual(
        kindOf(`${text}: /tmp/wt`),
        RUN_END_REASON_KINDS.WORKTREE_COLLISION
      );
    }
    assert.strictEqual(
      kindOf(`${WORKTREE_FAILURE_TEXT.PATH_NOT_AVAILABLE}: /tmp/wt`),
      RUN_END_REASON_KINDS.WORKTREE_SETUP
    );
  });

  test("guardrail stop", () => {
    const reason = deriveRunEndReason({
      ...base,
      executionState: EXECUTION_STATES.ERROR,
      stopReason: {
        code: GUARDRAIL_STOP_CODES.QUEUE_SIZE_LIMIT,
        threshold: 10,
        observed: 11,
        unit: "steps",
        message: "Queue limit reached",
      },
    });
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.GUARDRAIL);
    assert.strictEqual(reason.resumable, false);
    assert.strictEqual(reason.message, "Queue limit reached");
  });

  test("a usage-guard pause carries its resume time", () => {
    const reason = deriveRunEndReason({
      ...base,
      executionState: EXECUTION_STATES.PAUSED,
      pauseReason: {
        code: PAUSE_REASON_CODES.USAGE_GUARD,
        harnessId: "codex-cli",
        windowLabel: "5h",
        percentUsed: 95,
        threshold: 90,
        resumeAt: NOW + 60_000,
        message: "Paused",
      },
    });
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.PAUSED);
    assert.strictEqual(reason.resumeAt, new Date(NOW + 60_000).toISOString());
  });

  test("stopped and cancelled runs are interrupted; user cancel too", () => {
    for (const executionState of [
      EXECUTION_STATES.STOPPED,
      EXECUTION_STATES.CANCELLING,
    ]) {
      const reason = deriveRunEndReason({ ...base, executionState });
      assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.INTERRUPTED);
      assert.strictEqual(reason.resumable, true);
    }
    assert.strictEqual(
      deriveRunEndReason(failed({ kind: FAILURE_KINDS.USER_CANCELLED })).kind,
      RUN_END_REASON_KINDS.INTERRUPTED
    );
  });

  test("an errored run with no recorded failure is unknown", () => {
    const reason = deriveRunEndReason({
      ...base,
      executionState: EXECUTION_STATES.ERROR,
    });
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.UNKNOWN);
    assert.strictEqual(reason.resumable, false);
  });

  test("selectQueueRunEndFailure names queue and final-step selectors", () => {
    const queue = selectQueueRunEndFailure(
      {
        status: EXECUTION_STATES.ERROR,
        results: [
          { prompt: "a", status: STEP_STATUS.COMPLETED, timestamp: new Date() },
          {
            prompt: "b",
            status: STEP_STATUS.FAILED,
            timestamp: new Date(),
            error: "nope",
            failureKind: FAILURE_KINDS.HARNESS_ERROR,
          },
        ],
      },
      undefined,
      HARNESS_IDS.CODEX_CLI
    );
    assert.deepStrictEqual(queue, {
      selector: "1",
      kind: FAILURE_KINDS.HARNESS_ERROR,
      message: "nope",
      harnessId: HARNESS_IDS.CODEX_CLI,
    });
    const final = selectQueueRunEndFailure(
      { status: EXECUTION_STATES.ERROR, results: [] },
      {
        phase: "finalStep",
        loopCount: 1,
        status: STEP_STATUS.FAILED,
        failureMessage: "late",
      },
      undefined
    );
    assert.strictEqual(final?.selector, "final:2");
    assert.strictEqual(final?.message, "late");
  });

  test("queue failure uses the failing step's effective harness", () => {
    const failure = selectQueueRunEndFailure(
      {
        status: EXECUTION_STATES.ERROR,
        results: [
          { prompt: "a", status: STEP_STATUS.FAILED, timestamp: new Date() },
        ],
        steps: [{ prompt: "a", harness: HARNESS_IDS.CODEX_CLI }],
      },
      undefined,
      HARNESS_IDS.CLAUDE_CLI
    );
    assert.strictEqual(failure?.harnessId, HARNESS_IDS.CODEX_CLI);
  });

  test("final-step failure uses the final step's runtime, then authored, then run harness", () => {
    const failedPass = {
      phase: "finalStep" as const,
      loopCount: 0,
      status: STEP_STATUS.FAILED,
      failureMessage: "late",
    };
    const select = (finalStep?: {
      harness?: string;
      _runtime?: { harness?: string };
    }) =>
      selectQueueRunEndFailure(
        { status: EXECUTION_STATES.ERROR, results: [] },
        failedPass,
        HARNESS_IDS.CLAUDE_CLI,
        finalStep
      )?.harnessId;
    assert.strictEqual(
      select({
        harness: HARNESS_IDS.COPILOT_CLI,
        _runtime: { harness: HARNESS_IDS.CODEX_CLI },
      }),
      HARNESS_IDS.CODEX_CLI
    );
    assert.strictEqual(
      select({ harness: HARNESS_IDS.CODEX_CLI }),
      HARNESS_IDS.CODEX_CLI
    );
    assert.strictEqual(select({}), HARNESS_IDS.CLAUDE_CLI);
    assert.strictEqual(select(), HARNESS_IDS.CLAUDE_CLI);
  });

  test("a persisted final-step failure is recognized by the final step's own harness", () => {
    const runFile = (finalStep?: {
      harness?: string;
      _runtime?: { harness?: string };
    }) => ({
      harness: HARNESS_IDS.COPILOT_CLI,
      finalStep,
      _runtime: {
        executionState: EXECUTION_STATES.ERROR,
        finalStep: {
          phase: "finalStep" as const,
          loopCount: 0,
          status: STEP_STATUS.FAILED,
          failureMessage: "You've hit your usage limit. Try again at 11:59 PM.",
        },
      },
    });
    const derive = (finalStep?: {
      harness?: string;
      _runtime?: { harness?: string };
    }) => {
      const reads: string[] = [];
      const reason = deriveRunEndReasonFromRunFile(
        runFile(finalStep),
        {
          executionState: EXECUTION_STATES.ERROR,
          workflowKey: "wf",
          runRef: "run-1",
        },
        {
          now: NOW,
          storedQuota: (harnessId) => {
            reads.push(harnessId);
            return undefined;
          },
        }
      );
      return { kind: reason.kind, reads };
    };
    assert.deepStrictEqual(
      derive({ _runtime: { harness: HARNESS_IDS.CODEX_CLI } }),
      {
        kind: RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED,
        reads: [HARNESS_IDS.CODEX_CLI],
      }
    );
    assert.deepStrictEqual(derive({ harness: HARNESS_IDS.CODEX_CLI }), {
      kind: RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED,
      reads: [HARNESS_IDS.CODEX_CLI],
    });
    // Copilot's text is not a recognized usage limit.
    assert.deepStrictEqual(derive(undefined), {
      kind: RUN_END_REASON_KINDS.STEP_FAILED,
      reads: [HARNESS_IDS.COPILOT_CLI],
    });
  });

  test("derives from a persisted run file, preferring its own state", () => {
    const reason = deriveRunEndReasonFromRunFile(
      {
        harness: HARNESS_IDS.CLAUDE_CLI,
        _runtime: { executionState: EXECUTION_STATES.ERROR },
        steps: [
          { _runtime: { terminalStatus: PROMPT_TERMINAL_STATUS.COMPLETED } },
          {
            harness: HARNESS_IDS.CODEX_CLI,
            _runtime: {
              terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
              failureMessage:
                "You've hit your usage limit. Try again at 11:59 PM.",
            },
          },
        ],
      },
      {
        executionState: EXECUTION_STATES.STOPPED,
        workflowKey: "wf",
        runRef: "run-1",
      },
      { now: NOW }
    );
    assert.strictEqual(
      reason.kind,
      RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED
    );
    assert.strictEqual(reason.step, "1");
  });

  test("a host shutdown cancel is hostShutdown, and resumable", () => {
    const reason = deriveRunEndReason({
      ...base,
      executionState: EXECUTION_STATES.STOPPED,
      cancelCause: RUN_CANCEL_CAUSES.HOST_SHUTDOWN,
    });
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.HOST_SHUTDOWN);
    assert.strictEqual(reason.resumable, true);
    assert.strictEqual(reason.nextCommand, RESUME);
  });

  test("a cancelled step in a host-shutdown run is hostShutdown too", () => {
    const reason = deriveRunEndReason(
      failed({ kind: FAILURE_KINDS.USER_CANCELLED })
    );
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.INTERRUPTED);
    const shutdown = deriveRunEndReason({
      ...failed({ kind: FAILURE_KINDS.USER_CANCELLED }),
      cancelCause: RUN_CANCEL_CAUSES.HOST_SHUTDOWN,
    });
    assert.strictEqual(shutdown.kind, RUN_END_REASON_KINDS.HOST_SHUTDOWN);
  });

  test("a stopped run without a cancel cause stays interrupted", () => {
    const reason = deriveRunEndReason({
      ...base,
      executionState: EXECUTION_STATES.STOPPED,
    });
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.INTERRUPTED);
  });

  test("reads the cancel cause from a persisted run file", () => {
    const reason = deriveRunEndReasonFromRunFile(
      {
        _runtime: {
          executionState: EXECUTION_STATES.STOPPED,
          cancelCause: RUN_CANCEL_CAUSES.HOST_SHUTDOWN,
        },
      },
      {
        executionState: EXECUTION_STATES.STOPPED,
        workflowKey: "wf",
        runRef: "run-1",
      }
    );
    assert.strictEqual(reason.kind, RUN_END_REASON_KINDS.HOST_SHUTDOWN);
  });

  test("recognizes the end-condition messages the handler builds", () => {
    for (const message of [
      `${END_CONDITION_FAILURE_TEXT.PREFIX} after 3 retries.\n\nExpected: 0`,
      `${END_CONDITION_FAILURE_TEXT.VALIDATION_FAILED}\n\nExpected: 0`,
    ]) {
      const reason = deriveRunEndReason(failed({ message }));
      assert.strictEqual(
        reason.kind,
        RUN_END_REASON_KINDS.END_CONDITION_FAILED
      );
    }
  });
});
