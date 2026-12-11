import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import chalk from "chalk";
import { setup, suite, suiteSetup, suiteTeardown, teardown, test } from "mocha";
import {
  RUN_LOCK_ABSENT_GRACE_MS,
  RunWaitEvaluator,
  waitCommand,
  waitExitCode,
  waitForRun,
  type WaitForRunDependencies,
} from "../../cli/RunWaitCommand";
import {
  CLI_WAIT_ATTENTION_EXIT_CODE,
  CLI_WAIT_SETTLED_EXIT_CODE,
  CLI_WAIT_STEP_CHANGE_EXIT_CODE,
  CLI_WAIT_TIMEOUT_EXIT_CODE,
} from "../../cli/CliExitCode";
import type { CliWorkspaceBootstrap } from "../../cli/CliWorkspaceBootstrap";
import {
  RUN_LOCK_STATES,
  snapshotFromRunFile,
  type AwaitingInputState,
  type RunLockState,
  type RunSnapshot,
  type RunWatchFile,
  type WatchRunOptions,
} from "../../core/orchestration/RunStateWatcher";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import {
  EXECUTION_STATES,
  FAILURE_KINDS,
  PAUSE_REASON_CODES,
  PROMPT_TERMINAL_STATUS,
  RUN_END_REASON_KINDS,
  WAIT_EVENT_KINDS,
  WAIT_RETURN_REASONS,
  WAIT_UNTIL_MODES,
  type ExecutionState,
  type WaitUntilMode,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  RunWarning,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const READ_AT = 1_000_000;

function runFile(
  steps: Array<Record<string, unknown>>,
  executionState: ExecutionState = EXECUTION_STATES.RUNNING,
  runtime: Record<string, unknown> = {}
): RunWatchFile {
  return {
    harness: "claude-cli",
    steps: steps.map((_runtime) => ({ _runtime })),
    _runtime: { executionState, currentIndex: 0, ...runtime },
  } as RunWatchFile;
}

function snap(
  file: RunWatchFile,
  lock: RunLockState = RUN_LOCK_STATES.ACTIVE,
  readAt = READ_AT,
  awaitingInput?: AwaitingInputState
): RunSnapshot {
  return snapshotFromRunFile(file, lock, readAt, awaitingInput);
}

const running = (steps: Array<Record<string, unknown>> = [{ startedAt: 1 }]) =>
  snap(runFile(steps));

/** What a fresh `wait --until attention` sees after its baseline read. */
function afterAttentionBaseline(next: RunSnapshot) {
  const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.ATTENTION);
  assert.strictEqual(evaluator.observe(running()), undefined);
  return evaluator.observe(next);
}

suite("RunWaitCommand", () => {
  suite("RunWaitEvaluator", () => {
    test("settled: keeps waiting while the run is live", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED);
      assert.strictEqual(evaluator.observe(running()), undefined);
      assert.strictEqual(
        evaluator.observe(running([{ startedAt: 1, completedAt: 2 }, {}])),
        undefined
      );
    });

    for (const state of [
      EXECUTION_STATES.COMPLETED,
      EXECUTION_STATES.ERROR,
      EXECUTION_STATES.STOPPED,
      EXECUTION_STATES.PAUSED,
    ]) {
      test(`${state} settles at once, even with no runner lock`, () => {
        for (const until of Object.values(WAIT_UNTIL_MODES)) {
          const decision = new RunWaitEvaluator(until).observe(
            snap(runFile([{}], state), RUN_LOCK_STATES.ABSENT)
          );
          assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.SETTLED);
          assert.strictEqual(decision?.interrupted, false);
        }
      });
    }

    test("a stale lock on a running run is interrupted immediately", () => {
      const decision = new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED).observe(
        snap(runFile([{ startedAt: 1 }]), RUN_LOCK_STATES.STALE)
      );
      assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.SETTLED);
      assert.strictEqual(decision?.interrupted, true);
    });

    test("an absent lock only counts after the grace period", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED);
      const absent = (readAt: number) =>
        snap(runFile([{ startedAt: 1 }]), RUN_LOCK_STATES.ABSENT, readAt);
      assert.strictEqual(evaluator.observe(absent(READ_AT)), undefined);
      assert.strictEqual(
        evaluator.observe(absent(READ_AT + RUN_LOCK_ABSENT_GRACE_MS - 1)),
        undefined
      );
      assert.strictEqual(
        evaluator.observe(absent(READ_AT + RUN_LOCK_ABSENT_GRACE_MS))
          ?.interrupted,
        true
      );
    });

    test("a lock that comes back resets the grace period", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED);
      const at = (lock: RunLockState, readAt: number) =>
        snap(runFile([{ startedAt: 1 }]), lock, readAt);
      evaluator.observe(at(RUN_LOCK_STATES.ABSENT, READ_AT));
      evaluator.observe(at(RUN_LOCK_STATES.ACTIVE, READ_AT + 2000));
      assert.strictEqual(
        evaluator.observe(
          at(RUN_LOCK_STATES.ABSENT, READ_AT + RUN_LOCK_ABSENT_GRACE_MS + 1000)
        ),
        undefined
      );
    });

    test("step-change: the first snapshot is only a baseline", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.STEP_CHANGE);
      assert.strictEqual(evaluator.observe(running()), undefined);
      assert.strictEqual(evaluator.observe(running()), undefined);
      const decision = evaluator.observe(
        running([{ startedAt: 1, completedAt: 2 }, { startedAt: 3 }])
      );
      assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.STEP_CHANGE);
      assert.deepStrictEqual(decision?.events, [
        { kind: WAIT_EVENT_KINDS.STEP_ENDED, step: "0" },
        { kind: WAIT_EVENT_KINDS.STEP_STARTED, step: "1" },
      ]);
      assert.deepStrictEqual(decision?.event, {
        kind: WAIT_EVENT_KINDS.STEP_ENDED,
        step: "0",
      });
    });

    test("step-change: a parallel member starting is a change", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.STEP_CHANGE);
      evaluator.observe(running([{ startedAt: 1 }, {}]));
      assert.deepStrictEqual(
        evaluator.observe(running([{ startedAt: 1 }, { startedAt: 2 }]))?.event,
        { kind: WAIT_EVENT_KINDS.STEP_STARTED, step: "1" }
      );
    });

    test("step-change: settling returns as settled", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.STEP_CHANGE);
      evaluator.observe(running());
      const decision = evaluator.observe(
        snap(
          runFile(
            [{ startedAt: 1, completedAt: 2 }],
            EXECUTION_STATES.COMPLETED
          )
        )
      );
      assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.SETTLED);
    });

    test("attention: ignores healthy progress", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.ATTENTION);
      assert.strictEqual(evaluator.observe(running()), undefined);
      assert.strictEqual(
        evaluator.observe(
          running([{ startedAt: 1, completedAt: 2 }, { startedAt: 3 }])
        ),
        undefined
      );
    });

    test("attention: a failed step in a still-running run", () => {
      const decision = afterAttentionBaseline(
        running([
          { startedAt: 1 },
          {
            startedAt: 1,
            terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
            failureKind: FAILURE_KINDS.HARNESS_ERROR,
          },
        ])
      );
      assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.ATTENTION);
      assert.deepStrictEqual(decision?.event, {
        kind: WAIT_EVENT_KINDS.STEP_FAILED,
        step: "1",
      });
    });

    test("attention: a failed final-step pass", () => {
      const decision = afterAttentionBaseline(
        snap(
          runFile([{}], EXECUTION_STATES.RUNNING, {
            finalStep: {
              phase: "finalStep",
              loopCount: 2,
              status: "failed",
            },
          })
        )
      );
      assert.deepStrictEqual(decision?.event, {
        kind: WAIT_EVENT_KINDS.STEP_FAILED,
        step: "final:3",
      });
    });

    test("attention: a pause being requested, and a usage-guard pause", () => {
      assert.deepStrictEqual(
        afterAttentionBaseline(snap(runFile([{}], EXECUTION_STATES.PAUSING)))
          ?.event,
        { kind: WAIT_EVENT_KINDS.PAUSED }
      );
      assert.deepStrictEqual(
        afterAttentionBaseline(
          snap(
            runFile([{}], EXECUTION_STATES.RUNNING, {
              pauseReason: {
                code: PAUSE_REASON_CODES.USAGE_GUARD,
                message: "limit",
              },
            })
          )
        )?.event,
        { kind: WAIT_EVENT_KINDS.USAGE_GUARD_PAUSE }
      );
    });

    test("attention: a failure that predates wait is the baseline, a new one returns", () => {
      const failed = {
        startedAt: 1,
        terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
      };
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.ATTENTION);
      // Already failed when wait started: not news, on this read or the next.
      assert.strictEqual(evaluator.observe(running([failed])), undefined);
      assert.strictEqual(evaluator.observe(running([failed])), undefined);
      // A second lane failing afterwards is.
      const decision = evaluator.observe(running([failed, { ...failed }]));
      assert.deepStrictEqual(decision?.event, {
        kind: WAIT_EVENT_KINDS.STEP_FAILED,
        step: "1",
      });
    });

    test("attention: a retried step that fails again is a new failure", () => {
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.ATTENTION);
      const failedAt = (startedAt: number) =>
        running([{ startedAt, terminalStatus: PROMPT_TERMINAL_STATUS.FAILED }]);
      assert.strictEqual(evaluator.observe(failedAt(1)), undefined);
      assert.strictEqual(
        evaluator.observe(running([{ startedAt: 2 }])),
        undefined
      );
      assert.strictEqual(
        evaluator.observe(failedAt(2))?.event?.kind,
        WAIT_EVENT_KINDS.STEP_FAILED
      );
    });

    test("attention: a step that starts waiting for input returns, one already waiting does not", () => {
      const waiting = (since: number) =>
        snap(runFile([{ startedAt: 1 }]), RUN_LOCK_STATES.ACTIVE, READ_AT, {
          selector: "0",
          since,
        });
      const evaluator = new RunWaitEvaluator(WAIT_UNTIL_MODES.ATTENTION);
      assert.strictEqual(evaluator.observe(waiting(5)), undefined);
      assert.strictEqual(evaluator.observe(waiting(5)), undefined);
      assert.strictEqual(evaluator.observe(running()), undefined);
      // Waiting again later is a new wait.
      assert.deepStrictEqual(evaluator.observe(waiting(9))?.event, {
        kind: WAIT_EVENT_KINDS.AWAITING_INPUT,
        step: "0",
      });
    });

    test("attention: a run already paused when wait starts still settles at once", () => {
      const decision = new RunWaitEvaluator(WAIT_UNTIL_MODES.ATTENTION).observe(
        snap(runFile([{}], EXECUTION_STATES.PAUSED))
      );
      assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.SETTLED);
    });

    suite("--expect-start", () => {
      const EXPECT_MS = 30_000;
      const ended = (
        readAt: number,
        lock: RunLockState = RUN_LOCK_STATES.ABSENT
      ) =>
        snap(runFile([{ startedAt: 1 }], EXECUTION_STATES.ERROR), lock, readAt);

      test("a settled run is held until a runner takes it, then follows --until", () => {
        const evaluator = new RunWaitEvaluator(
          WAIT_UNTIL_MODES.STEP_CHANGE,
          EXPECT_MS
        );
        assert.strictEqual(evaluator.observe(ended(READ_AT)), undefined);
        assert.strictEqual(
          evaluator.observe(ended(READ_AT + 5_000)),
          undefined
        );
        // The lock is live but the run file still says error: not yet started.
        assert.strictEqual(
          evaluator.observe(ended(READ_AT + 6_000, RUN_LOCK_STATES.ACTIVE)),
          undefined
        );
        // Running now: this is the baseline for step-change.
        assert.strictEqual(
          evaluator.observe(
            snap(
              runFile([{ startedAt: 2 }]),
              RUN_LOCK_STATES.ACTIVE,
              READ_AT + 7_000
            )
          ),
          undefined
        );
        assert.strictEqual(
          evaluator.observe(
            snap(
              runFile([{ startedAt: 2, completedAt: 3 }, { startedAt: 4 }]),
              RUN_LOCK_STATES.ACTIVE,
              READ_AT + 8_000
            )
          )?.returnedOn,
          WAIT_RETURN_REASONS.STEP_CHANGE
        );
      });

      test("a failure left over from before the restart is not attention", () => {
        const evaluator = new RunWaitEvaluator(
          WAIT_UNTIL_MODES.ATTENTION,
          EXPECT_MS
        );
        assert.strictEqual(evaluator.observe(ended(READ_AT)), undefined);
        const stillFailed = snap(
          runFile(
            [{ startedAt: 1, terminalStatus: PROMPT_TERMINAL_STATUS.FAILED }],
            EXECUTION_STATES.RUNNING
          ),
          RUN_LOCK_STATES.ACTIVE,
          READ_AT + 1_000
        );
        assert.strictEqual(evaluator.observe(stillFailed), undefined);
      });

      test("a run that never starts settles when the time is up", () => {
        const evaluator = new RunWaitEvaluator(
          WAIT_UNTIL_MODES.SETTLED,
          EXPECT_MS
        );
        assert.strictEqual(evaluator.observe(ended(READ_AT)), undefined);
        assert.strictEqual(
          evaluator.observe(ended(READ_AT + EXPECT_MS - 1)),
          undefined
        );
        const decision = evaluator.observe(ended(READ_AT + EXPECT_MS));
        assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.SETTLED);
        assert.strictEqual(
          decision?.snapshot.executionState,
          EXECUTION_STATES.ERROR
        );
      });

      test("an idle run with no lock is held too, and a running one is not", () => {
        const idle = new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED, EXPECT_MS);
        assert.strictEqual(
          idle.observe(
            snap(runFile([{}], EXECUTION_STATES.IDLE), RUN_LOCK_STATES.ABSENT)
          ),
          undefined
        );
        const live = new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED, EXPECT_MS);
        assert.strictEqual(live.observe(running()), undefined);
        assert.strictEqual(
          live.observe(snap(runFile([{}], EXECUTION_STATES.COMPLETED)))
            ?.returnedOn,
          WAIT_RETURN_REASONS.SETTLED
        );
      });
    });

    test("attention: a run that settles returns as settled", () => {
      const decision = new RunWaitEvaluator(WAIT_UNTIL_MODES.ATTENTION).observe(
        snap(runFile([{}], EXECUTION_STATES.ERROR))
      );
      assert.strictEqual(decision?.returnedOn, WAIT_RETURN_REASONS.SETTLED);
    });
  });

  suite("waitForRun", () => {
    class FakeWorld {
      onSnapshot?: WatchRunOptions["onSnapshot"];
      onError?: WatchRunOptions["onError"];
      watcherDisposed = false;
      timerMs?: number;
      timerDisposed = false;
      fireTimer?: () => void;
      readonly dependencies: WaitForRunDependencies = {
        watch: (handlers) => {
          this.onSnapshot = handlers.onSnapshot;
          this.onError = handlers.onError;
          return { dispose: () => (this.watcherDisposed = true) };
        },
        setTimer: (callback, ms) => {
          this.timerMs = ms;
          this.fireTimer = callback;
          return { dispose: () => (this.timerDisposed = true) };
        },
      };
    }

    test("resolves on the first decision and stops watching", async () => {
      const world = new FakeWorld();
      const result = waitForRun(
        WAIT_UNTIL_MODES.SETTLED,
        60_000,
        world.dependencies
      );
      world.onSnapshot?.(running());
      world.onSnapshot?.(snap(runFile([{}], EXECUTION_STATES.COMPLETED)));
      const value = await result;
      assert.strictEqual(value.returnedOn, WAIT_RETURN_REASONS.SETTLED);
      assert.strictEqual(world.timerMs, 60_000);
      assert.ok(world.watcherDisposed && world.timerDisposed);
    });

    test("times out with the last snapshot seen", async () => {
      const world = new FakeWorld();
      const result = waitForRun(
        WAIT_UNTIL_MODES.SETTLED,
        5000,
        world.dependencies
      );
      world.onSnapshot?.(running());
      world.fireTimer?.();
      const value = await result;
      assert.strictEqual(value.returnedOn, WAIT_RETURN_REASONS.TIMEOUT);
      assert.strictEqual(value.lastSnapshot?.executionState, "running");
      assert.ok(world.watcherDisposed);
    });

    test("without a timeout no timer is set", async () => {
      const world = new FakeWorld();
      const result = waitForRun(
        WAIT_UNTIL_MODES.SETTLED,
        undefined,
        world.dependencies
      );
      assert.strictEqual(world.fireTimer, undefined);
      world.onSnapshot?.(snap(runFile([{}], EXECUTION_STATES.STOPPED)));
      await result;
    });

    test("a read error rejects instead of waiting out the timeout", async () => {
      const world = new FakeWorld();
      const result = waitForRun(
        WAIT_UNTIL_MODES.SETTLED,
        60_000,
        world.dependencies
      );
      world.onError?.("ENOENT: no such file");
      await assert.rejects(result, /ENOENT/);
      assert.ok(world.timerDisposed || world.timerMs === undefined);
    });

    test("an already-settled run decides on the first read", async () => {
      const world = new FakeWorld();
      const dependencies: WaitForRunDependencies = {
        watch: (handlers) => {
          handlers.onSnapshot(
            snap(
              runFile([{}], EXECUTION_STATES.COMPLETED),
              RUN_LOCK_STATES.ABSENT
            )
          );
          return { dispose: () => (world.watcherDisposed = true) };
        },
        setTimer: world.dependencies.setTimer,
      };
      const value = await waitForRun(
        WAIT_UNTIL_MODES.SETTLED,
        60_000,
        dependencies
      );
      assert.strictEqual(value.returnedOn, WAIT_RETURN_REASONS.SETTLED);
      assert.ok(world.watcherDisposed);
      assert.strictEqual(world.timerMs, undefined);
    });
  });

  suite("exit codes", () => {
    const settled = (state: ExecutionState) => ({
      returnedOn: WAIT_RETURN_REASONS.SETTLED,
      decision: new RunWaitEvaluator(WAIT_UNTIL_MODES.SETTLED).observe(
        snap(runFile([{}], state))
      ),
    });
    test("maps each outcome to its documented code", () => {
      assert.strictEqual(waitExitCode(settled(EXECUTION_STATES.COMPLETED)), 0);
      for (const state of [
        EXECUTION_STATES.ERROR,
        EXECUTION_STATES.STOPPED,
        EXECUTION_STATES.PAUSED,
      ]) {
        assert.strictEqual(
          waitExitCode(settled(state)),
          CLI_WAIT_SETTLED_EXIT_CODE
        );
      }
      assert.strictEqual(
        waitExitCode({ returnedOn: WAIT_RETURN_REASONS.STEP_CHANGE }),
        CLI_WAIT_STEP_CHANGE_EXIT_CODE
      );
      assert.strictEqual(
        waitExitCode({ returnedOn: WAIT_RETURN_REASONS.ATTENTION }),
        CLI_WAIT_ATTENTION_EXIT_CODE
      );
      assert.strictEqual(
        waitExitCode({ returnedOn: WAIT_RETURN_REASONS.TIMEOUT }),
        CLI_WAIT_TIMEOUT_EXIT_CODE
      );
      assert.deepStrictEqual(
        [7, 8, 9, 10],
        [
          CLI_WAIT_SETTLED_EXIT_CODE,
          CLI_WAIT_STEP_CHANGE_EXIT_CODE,
          CLI_WAIT_ATTENTION_EXIT_CODE,
          CLI_WAIT_TIMEOUT_EXIT_CODE,
        ]
      );
    });
  });

  suite("waitCommand", () => {
    const workflowKey = "wait-workflow-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    let root: string;
    let savedLevel: typeof chalk.level;

    suiteSetup(async () => {
      root = makeTempDir("ctrlyoke-wait-");
      await fs.mkdir(
        path.dirname(WorkflowPaths.runFilePath(root, workflowKey, runRef)),
        { recursive: true }
      );
      await fs.writeFile(
        WorkflowPaths.descriptorPath(root, workflowKey),
        JSON.stringify({
          schemaVersion: 1,
          workflowKey,
          workflowName: "Wait fixture",
          isFavorite: false,
          createdAt: 1,
          lastModifiedAt: 1,
          latestRunRef: runRef,
          nextRunId: 2,
          revision: 1,
        })
      );
    });
    suiteTeardown(() => removeTempDir(root));
    setup(() => {
      savedLevel = chalk.level;
      chalk.level = 0;
    });
    teardown(() => {
      chalk.level = savedLevel;
    });

    const workspace = (): CliWorkspaceBootstrap =>
      ({
        workspaceRoot: root,
        createLineageRepository: () => new WorkflowLineageRepository(),
        createOutputHistoryManager: () => ({
          getRunSummaries: async () => [{ runRef, workflowKey }],
        }),
      }) as unknown as CliWorkspaceBootstrap;

    async function run(
      until: WaitUntilMode | undefined,
      snapshots: RunSnapshot[],
      extra: {
        timeout?: number;
        json?: boolean;
        fireTimer?: boolean;
        expectStart?: number | true;
        readWarnings?: () => Promise<RunWarning[]>;
      } = {}
    ): Promise<{ out: string[]; code?: number }> {
      const out: string[] = [];
      let code: number | undefined;
      await waitCommand(
        {
          workflow: workflowKey,
          until,
          timeout: extra.timeout,
          expectStart: extra.expectStart,
          json: extra.json,
        },
        { writeOut: (line) => out.push(line), writeErr: () => undefined },
        {
          bootstrapCliWorkspace: async () => workspace(),
          readStoredQuotas: async () => ({}),
          readWarnings: extra.readWarnings ?? (async () => []),
          setExitCode: (value) => (code = value),
          now: (() => {
            let tick = 0;
            return () => 10_000 + 5_000 * tick++;
          })(),
          waitDependencies: () => ({
            watch: (handlers) => {
              for (const snapshot of snapshots) handlers.onSnapshot(snapshot);
              return { dispose: () => undefined };
            },
            setTimer: (callback) => {
              if (extra.fireTimer) callback();
              return { dispose: () => undefined };
            },
          }),
        }
      );
      return { out, code };
    }

    test("settled completed: one text line and exit 0", async () => {
      const result = await run(undefined, [
        snap(runFile([{}], EXECUTION_STATES.COMPLETED)),
      ]);
      assert.deepStrictEqual(result.out, [`Run ${runRef} completed.`]);
      assert.strictEqual(result.code, undefined);
    });

    test("settled with a failure prints the reason and next command, exit 7", async () => {
      const result = await run(WAIT_UNTIL_MODES.SETTLED, [
        snap(
          runFile(
            [
              {
                startedAt: 1,
                terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
                failureKind: FAILURE_KINDS.HARNESS_ERROR,
                failureMessage: "boom",
              },
            ],
            EXECUTION_STATES.ERROR
          )
        ),
      ]);
      assert.strictEqual(result.code, CLI_WAIT_SETTLED_EXIT_CODE);
      assert.match(result.out[0], /settled: error/);
      assert.match(
        result.out[1],
        /Ended: the harness reported an error at step 0/
      );
      assert.match(
        result.out[1],
        new RegExp(
          `Next: ctrlyoke continue --workflow ${workflowKey} --run ${runRef}`
        )
      );
    });

    test("a stale lock reports an interrupted run", async () => {
      const result = await run(undefined, [
        snap(runFile([{ startedAt: 1 }]), RUN_LOCK_STATES.STALE),
      ]);
      assert.strictEqual(result.code, CLI_WAIT_SETTLED_EXIT_CODE);
      assert.match(
        result.out[0],
        /was interrupted: its runner is no longer alive/
      );
      assert.match(result.out[1], /Ended: the run was interrupted/);
    });

    test("--json: settled document carries the end-of-run fields", async () => {
      const result = await run(
        undefined,
        [
          snap(
            runFile(
              [
                {
                  startedAt: 1,
                  terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
                  failureKind: FAILURE_KINDS.HARNESS_ERROR,
                  failureMessage: "boom",
                },
              ],
              EXECUTION_STATES.ERROR
            )
          ),
        ],
        { json: true }
      );
      const document = JSON.parse(result.out[0]);
      assert.deepStrictEqual(document, {
        schemaVersion: 1,
        success: true,
        command: "wait",
        workflowKey,
        runRef,
        until: "settled",
        returnedOn: "settled",
        status: "error",
        runnerAlive: true,
        currentStep: 0,
        waitedSeconds: 5,
        endReason: {
          kind: RUN_END_REASON_KINDS.HARNESS_ERROR,
          step: "0",
          message: "boom",
          resumable: true,
          nextCommand: `ctrlyoke continue --workflow ${workflowKey} --run ${runRef}`,
        },
        resumable: true,
        nextCommand: `ctrlyoke continue --workflow ${workflowKey} --run ${runRef}`,
        warnings: [],
      });
      assert.strictEqual(result.code, CLI_WAIT_SETTLED_EXIT_CODE);
    });

    test("step-change: reports the event and exits 8", async () => {
      const result = await run(
        WAIT_UNTIL_MODES.STEP_CHANGE,
        [
          running([{ startedAt: 1 }, {}]),
          running([{ startedAt: 1 }, { startedAt: 2 }]),
        ],
        { json: true }
      );
      const document = JSON.parse(result.out[0]);
      assert.strictEqual(document.returnedOn, "step-change");
      assert.deepStrictEqual(document.event, {
        kind: WAIT_EVENT_KINDS.STEP_STARTED,
        step: "1",
      });
      assert.strictEqual(document.status, "running");
      assert.strictEqual(document.endReason, undefined);
      assert.strictEqual(result.code, CLI_WAIT_STEP_CHANGE_EXIT_CODE);
    });

    test("attention: text names the failed step, exit 9", async () => {
      const result = await run(WAIT_UNTIL_MODES.ATTENTION, [
        running(),
        running([
          { startedAt: 1, terminalStatus: PROMPT_TERMINAL_STATUS.FAILED },
          { startedAt: 1 },
        ]),
      ]);
      assert.match(result.out[0], /needs attention: step-failed \(step 0\)/);
      assert.strictEqual(result.code, CLI_WAIT_ATTENTION_EXIT_CODE);
    });

    const warning: RunWarning = {
      kind: "finalStepQueueingRefused" as RunWarning["kind"],
      step: "final:2",
      message:
        "The second final-step pass called append_step, but it was refused.",
    };

    test("a completed run's warnings are in --json and printed after the line", async () => {
      const completed = [snap(runFile([{}], EXECUTION_STATES.COMPLETED))];
      const json = JSON.parse(
        (
          await run(undefined, completed, {
            json: true,
            readWarnings: async () => [warning],
          })
        ).out[0]
      );
      assert.deepStrictEqual(json.warnings, [warning]);

      const text = await run(undefined, completed, {
        readWarnings: async () => [warning],
      });
      assert.deepStrictEqual(text.out, [
        `Run ${runRef} completed.`,
        `⚠ Completed with warnings: ${warning.message}`,
      ]);
      assert.strictEqual(text.code, undefined);
    });

    test("a failed warnings read does not change the result, and other runs have none", async () => {
      const completed = await run(
        undefined,
        [snap(runFile([{}], EXECUTION_STATES.COMPLETED))],
        {
          json: true,
          readWarnings: async () => {
            throw new Error("unreadable");
          },
        }
      );
      assert.deepStrictEqual(JSON.parse(completed.out[0]).warnings, []);
      let reads = 0;
      const errored = await run(
        undefined,
        [snap(runFile([{}], EXECUTION_STATES.ERROR))],
        {
          json: true,
          readWarnings: async () => {
            reads++;
            return [warning];
          },
        }
      );
      assert.deepStrictEqual(JSON.parse(errored.out[0]).warnings, []);
      assert.strictEqual(reads, 0);
    });

    test("--expect-start with no value holds a settled run, then the run is picked up", async () => {
      // The fake clock is 5 s per read: the error snapshot is held, then a
      // running one arrives and the evaluator follows --until settled.
      const result = await run(
        undefined,
        [
          snap(runFile([{}], EXECUTION_STATES.ERROR), RUN_LOCK_STATES.ABSENT),
          running(),
          snap(runFile([{}], EXECUTION_STATES.COMPLETED)),
        ],
        { expectStart: true, json: true }
      );
      const document = JSON.parse(result.out[0]);
      assert.strictEqual(document.status, "completed");
      assert.strictEqual(result.code, undefined);
    });

    test("--expect-start on a run that never restarts settles as it stands", async () => {
      const stale = (readAt: number) =>
        snap(
          runFile([{}], EXECUTION_STATES.ERROR),
          RUN_LOCK_STATES.ABSENT,
          readAt
        );
      const result = await run(
        undefined,
        [stale(READ_AT), stale(READ_AT + 10_000), stale(READ_AT + 20_000)],
        { expectStart: 10, json: true }
      );
      assert.strictEqual(JSON.parse(result.out[0]).status, "error");
      assert.strictEqual(result.code, CLI_WAIT_SETTLED_EXIT_CODE);
    });

    test("timeout: reports the last state and exits 10", async () => {
      const result = await run(WAIT_UNTIL_MODES.SETTLED, [running()], {
        timeout: 30,
        fireTimer: true,
      });
      assert.match(
        result.out[0],
        /Timed out after \d+s; Run .* is still running/
      );
      assert.strictEqual(result.code, CLI_WAIT_TIMEOUT_EXIT_CODE);
    });

    test("timeout --json", async () => {
      const result = await run(undefined, [running()], {
        timeout: 30,
        fireTimer: true,
        json: true,
      });
      const document = JSON.parse(result.out[0]);
      assert.strictEqual(document.returnedOn, "timeout");
      assert.strictEqual(document.status, "running");
      assert.strictEqual(result.code, CLI_WAIT_TIMEOUT_EXIT_CODE);
    });

    test("a wait that returns leaves runner.json unchanged, and creates none when absent", async () => {
      const runFilePath = WorkflowPaths.runFilePath(root, workflowKey, runRef);
      const lockPath = WorkflowPaths.runnerLockPath(root, workflowKey);
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          steps: [{ _runtime: { startedAt: 1 } }],
          _runtime: {
            executionState: EXECUTION_STATES.COMPLETED,
            currentIndex: 0,
          },
        })
      );
      const waitOnce = async () => {
        const out: string[] = [];
        await waitCommand(
          { workflow: workflowKey, timeout: 30 },
          { writeOut: (line) => out.push(line), writeErr: () => undefined },
          {
            bootstrapCliWorkspace: async () => workspace(),
            readStoredQuotas: async () => ({}),
            readWarnings: async () => [],
            setExitCode: () => undefined,
          }
        );
        return out;
      };
      try {
        // No lock file: waiting must not create one.
        assert.match((await waitOnce())[0], /completed/);
        await assert.rejects(fs.stat(lockPath), { code: "ENOENT" });

        // A dead owner's lock: waiting must not reclaim, rewrite, or delete it.
        const staleLock = JSON.stringify({
          schemaVersion: 1,
          pid: 2_147_483_646,
          lastHeartbeat: 1,
          ownerToken: "not-the-waiters-token",
        });
        await fs.writeFile(lockPath, staleLock);
        const before = await fs.stat(lockPath);
        assert.match((await waitOnce())[0], /completed|interrupted/);
        assert.strictEqual(await fs.readFile(lockPath, "utf8"), staleLock);
        assert.strictEqual((await fs.stat(lockPath)).mtimeMs, before.mtimeMs);
      } finally {
        await fs.rm(lockPath, { force: true });
        await fs.rm(runFilePath, { force: true });
      }
    });

    test("an unknown workflow is a usage-style error", async () => {
      await assert.rejects(
        waitCommand(
          { workflow: "no-such-workflow" },
          { writeOut: () => undefined, writeErr: () => undefined },
          { bootstrapCliWorkspace: async () => workspace() }
        ),
        /not found/
      );
    });
  });
});
