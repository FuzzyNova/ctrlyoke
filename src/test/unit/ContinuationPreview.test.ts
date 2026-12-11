import * as assert from "assert";
import chalk from "chalk";
import { execFileSync } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, suiteSetup, suiteTeardown, teardown, test } from "mocha";
import {
  buildContinuationPreview,
  CONTINUE_PREVIEW_COMMANDS,
  CONTINUE_PROBLEM_KINDS,
  CONTINUE_STEP_REASONS,
  planContinuationSteps,
  type ContinuationPlanInput,
  type ContinuePreview,
} from "../../core/orchestration/ContinuationPreview";
import {
  MANAGED_WORKTREE_DISPOSITIONS,
  WorktreeManager,
} from "../../core/orchestration/WorktreeManager";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import { setGitTimeoutOverridesForTests } from "../../utils/GitUtils";
import { runContinueDryRun } from "../../cli/ContinueDryRunCommand";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  RUNNER_IDS,
  STEP_STATUS,
  STEP_TYPES,
  WORKTREE_MODES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import type { ParallelGroupTopology } from "../../core/ParallelGroupTopology";
import {
  FINAL_STEP_CONTINUATION_OUTCOMES,
  getFinalStepContinuationPlan,
} from "../../utils/StepStatusDerivation";
import type { HarnessQuotaSnapshot } from "../../types/UsageTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { childRunAddressOf } from "../../utils/ChildRunIdentity";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";

const WORKFLOW_KEY = "preview-2026-01-01T00-00-00" as WorkflowKey;
const RUN_REF = "run-2026-01-01T00-00-00-000Z" as RunRef;
const ADDRESS = { workflowKey: WORKFLOW_KEY, runRef: RUN_REF };

type Runtime = Record<string, unknown>;
const DONE: Runtime = {
  startedAt: 1,
  completedAt: 2,
  terminalStatus: STEP_STATUS.COMPLETED,
};
const FAILED: Runtime = {
  startedAt: 1,
  completedAt: 2,
  terminalStatus: STEP_STATUS.FAILED,
  terminalFailure: true,
};
const CANCELLED: Runtime = {
  startedAt: 1,
  completedAt: 2,
  terminalStatus: STEP_STATUS.CANCELLED,
};

function plan(
  executionState: ExecutionState,
  currentIndex: number,
  runtimes: Array<Runtime & { enabled?: boolean; workflow?: boolean }>,
  parallelGroups: ContinuationPlanInput["parallelGroups"] = []
) {
  return planContinuationSteps({
    executionState,
    currentIndex,
    steps: runtimes.map(({ enabled, workflow: _workflow, ...runtime }) => ({
      ...(enabled === undefined ? {} : { enabled }),
      _runtime: runtime,
    })),
    parallelGroups,
    isWorkflowStep: (index) => runtimes[index].workflow === true,
  });
}

suite("planContinuationSteps", () => {
  test("an errored run retries the failed step and keeps the completed ones", () => {
    const { planned, settledStepCount } = plan(EXECUTION_STATES.ERROR, 2, [
      DONE,
      FAILED,
      {},
      {},
      { enabled: false },
    ]);
    assert.deepStrictEqual(planned, [
      { index: 1, reason: CONTINUE_STEP_REASONS.FAILED },
      { index: 2, reason: CONTINUE_STEP_REASONS.PENDING },
      { index: 3, reason: CONTINUE_STEP_REASONS.PENDING },
    ]);
    assert.strictEqual(settledStepCount, 1);
  });

  test("a stopped parallel group re-runs only its cancelled workflow lane", () => {
    const { planned } = plan(
      EXECUTION_STATES.STOPPED,
      2,
      [DONE, DONE, { ...CANCELLED, workflow: true }, CANCELLED, {}],
      [{ startIndex: 1, endIndex: 3 }]
    );
    assert.deepStrictEqual(planned, [
      { index: 2, reason: CONTINUE_STEP_REASONS.CANCELLED },
      { index: 4, reason: CONTINUE_STEP_REASONS.PENDING },
    ]);
  });

  test("a cancelled prompt step stays settled and the run resumes after it", () => {
    const { planned } = plan(EXECUTION_STATES.STOPPED, 1, [CANCELLED, {}]);
    assert.deepStrictEqual(planned, [
      { index: 1, reason: CONTINUE_STEP_REASONS.PENDING },
    ]);
  });

  test("a step an exited process started but never settled is interrupted", () => {
    const { planned } = plan(EXECUTION_STATES.RUNNING, 1, [
      DONE,
      { startedAt: 5 },
      {},
    ]);
    assert.deepStrictEqual(planned, [
      { index: 1, reason: CONTINUE_STEP_REASONS.INTERRUPTED },
      { index: 2, reason: CONTINUE_STEP_REASONS.PENDING },
    ]);
  });
});

suite("getFinalStepContinuationPlan", () => {
  test("multi-pass run in queue phase still runs its next pass when no queue steps remain", () => {
    const result = getFinalStepContinuationPlan({
      hasEnabledFinalStep: true,
      runtime: {
        phase: FINAL_STEP_PHASES.QUEUE,
        loopCount: 1,
        status: STEP_STATUS.COMPLETED,
        startedAt: 1,
        completedAt: 2,
      },
      queueWillRun: false,
    });
    assert.deepStrictEqual(result, {
      willRun: true,
      outcome: FINAL_STEP_CONTINUATION_OUTCOMES.PENDING,
    });
  });

  test("settled final-step pass runs again only when queue work will run", () => {
    const settled = {
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 1,
      status: STEP_STATUS.COMPLETED,
      startedAt: 1,
      completedAt: 2,
    };
    assert.deepStrictEqual(
      getFinalStepContinuationPlan({
        hasEnabledFinalStep: true,
        runtime: settled,
        queueWillRun: false,
      }),
      { willRun: false }
    );
    assert.deepStrictEqual(
      getFinalStepContinuationPlan({
        hasEnabledFinalStep: true,
        runtime: settled,
        queueWillRun: true,
      }),
      {
        willRun: true,
        outcome: FINAL_STEP_CONTINUATION_OUTCOMES.PENDING,
      }
    );
  });

  test("skipped final-step pass behaves like a settled pass", () => {
    const skipped = {
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 0,
      status: STEP_STATUS.SKIPPED,
      startedAt: 1,
      completedAt: 2,
    };
    assert.deepStrictEqual(
      getFinalStepContinuationPlan({
        hasEnabledFinalStep: true,
        runtime: skipped,
        queueWillRun: false,
      }),
      { willRun: false }
    );
    assert.deepStrictEqual(
      getFinalStepContinuationPlan({
        hasEnabledFinalStep: true,
        runtime: skipped,
        queueWillRun: true,
      }),
      {
        willRun: true,
        outcome: FINAL_STEP_CONTINUATION_OUTCOMES.PENDING,
      }
    );
  });

  test("failed, cancelled, and interrupted passes report their retry outcome", () => {
    assert.deepStrictEqual(
      getFinalStepContinuationPlan({
        hasEnabledFinalStep: true,
        runtime: {
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: 2,
          status: STEP_STATUS.FAILED,
          startedAt: 1,
          completedAt: 2,
        },
        queueWillRun: false,
      }),
      {
        willRun: true,
        outcome: FINAL_STEP_CONTINUATION_OUTCOMES.FAILED,
      }
    );
    assert.deepStrictEqual(
      getFinalStepContinuationPlan({
        hasEnabledFinalStep: true,
        runtime: {
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: 2,
          status: STEP_STATUS.CANCELLED,
          startedAt: 1,
          completedAt: 2,
        },
        queueWillRun: false,
      }),
      {
        willRun: true,
        outcome: FINAL_STEP_CONTINUATION_OUTCOMES.CANCELLED,
      }
    );
    assert.deepStrictEqual(
      getFinalStepContinuationPlan({
        hasEnabledFinalStep: true,
        runtime: {
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: 2,
          status: STEP_STATUS.RUNNING,
          startedAt: 1,
        },
        queueWillRun: false,
      }),
      {
        willRun: true,
        outcome: FINAL_STEP_CONTINUATION_OUTCOMES.INTERRUPTED,
      }
    );
  });
});

suite("continuation preview", () => {
  let workspace: string;
  let restoreGitTimeouts: (() => void) | undefined;
  let previousChalkLevel: typeof chalk.level;
  const heldLocks: Array<{ ownerToken: string }> = [];

  suiteSetup(() => {
    restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
  });
  suiteTeardown(() => restoreGitTimeouts?.());

  setup(async () => {
    previousChalkLevel = chalk.level;
    chalk.level = 0;
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-preview-"));
  });

  teardown(async () => {
    chalk.level = previousChalkLevel;
    for (const lock of heldLocks.splice(0)) {
      await WorkflowLockManager.releaseLock(
        workspace,
        WORKFLOW_KEY,
        lock.ownerToken
      );
    }
    await fs
      .rm(workspace, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      })
      .catch(() => {});
  });

  async function seedRun(
    steps: WorkflowStep[],
    state: ExecutionState,
    currentIndex: number,
    extra: Partial<WorkingFile> = {},
    descriptorExtra: Record<string, unknown> = {}
  ): Promise<void> {
    await fs.mkdir(WorkflowPaths.lineageDir(workspace, WORKFLOW_KEY), {
      recursive: true,
    });
    await fs.writeFile(
      WorkflowPaths.descriptorPath(workspace, WORKFLOW_KEY),
      JSON.stringify({
        schemaVersion: 1,
        workflowKey: WORKFLOW_KEY,
        workflowName: "Preview",
        isFavorite: false,
        createdAt: 0,
        lastModifiedAt: 0,
        latestRunRef: RUN_REF,
        nextRunId: 2,
        revision: 1,
        ...descriptorExtra,
      }),
      "utf8"
    );
    await writeTrustedRunFile(
      WorkflowPaths.runFilePath(workspace, WORKFLOW_KEY, RUN_REF),
      {
        startedAt: 0,
        definitionRevision: 1,
        steps,
        _runtime: { currentIndex, executionState: state },
        ...extra,
      } as WorkingFile
    );
  }

  const prompt = (text: string, runtime?: Runtime): WorkflowStep =>
    ({
      prompt: text,
      ...(runtime ? { _runtime: runtime } : {}),
    }) as WorkflowStep;

  function preview(
    overrides: Partial<Parameters<typeof buildContinuationPreview>[0]> = {}
  ): Promise<ContinuePreview> {
    return buildContinuationPreview({
      workspaceRoot: workspace,
      command: CONTINUE_PREVIEW_COMMANDS.CONTINUE,
      address: ADDRESS,
      defaultHarness: HARNESS_IDS.CLAUDE_CLI,
      ...overrides,
    });
  }

  /** Every file under the lineage with its size and a content hash. */
  async function snapshotTree(): Promise<string[]> {
    const rows: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await fs.readdir(directory, {
        withFileTypes: true,
      })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else {
          const bytes = await fs.readFile(full);
          const stat = await fs.stat(full);
          rows.push(
            `${path.relative(workspace, full)}|${stat.mtimeMs}|${crypto
              .createHash("sha1")
              .update(bytes)
              .digest("hex")}`
          );
        }
      }
    };
    await walk(workspace);
    return rows.sort();
  }

  test("lists why each step runs and changes nothing on disk", async () => {
    await seedRun(
      [
        prompt("done step", DONE),
        prompt("the failing step", FAILED),
        prompt("still pending"),
      ],
      EXECUTION_STATES.ERROR,
      2
    );
    const before = await snapshotTree();
    const result = await preview();
    assert.deepStrictEqual(await snapshotTree(), before);
    assert.deepStrictEqual(
      result.run.steps.map(({ index, reason }) => [index, reason]),
      [
        [1, CONTINUE_STEP_REASONS.FAILED],
        [2, CONTINUE_STEP_REASONS.PENDING],
      ]
    );
    assert.strictEqual(result.run.settledStepCount, 1);
    assert.strictEqual(result.schemaVersion, 1);
    assert.strictEqual(result.ok, true);
    assert.deepStrictEqual(result.problems, []);
  });

  test("a parallel group lists its cancelled lane and the group bounds", async () => {
    await seedRun(
      [
        prompt("lane a", DONE),
        {
          type: "workflow",
          workflow: { steps: [{ prompt: "inner" }] },
          _runtime: { ...CANCELLED, childRun: { attempt: 1 } },
        } as WorkflowStep,
        prompt("lane c", CANCELLED),
        prompt("after"),
      ],
      EXECUTION_STATES.STOPPED,
      3,
      {
        parallelGroups: [
          { id: "g", startIndex: 0, endIndex: 2, failFast: false },
        ],
      }
    );
    const result = await preview();
    const lane = result.run.steps.find((step) => step.index === 1);
    assert.strictEqual(lane?.reason, CONTINUE_STEP_REASONS.CANCELLED);
    assert.deepStrictEqual(lane?.parallelGroup, { startIndex: 0, endIndex: 2 });
    assert.ok(!result.run.steps.some((step) => step.index === 2));
    assert.ok(result.run.steps.some((step) => step.index === 3));
  });

  test("a stopped child is previewed with its own steps", async () => {
    const wrapper = inlineWrapperStep(
      "wrapper",
      [
        { stepId: "c1", prompt: "child one" },
        { stepId: "c2", prompt: "child two" },
      ],
      { ...CANCELLED, childRun: { attempt: 1 } }
    );
    await writeRootRunFixture({
      stateRoot: workspace,
      workflowKey: WORKFLOW_KEY,
      runRef: RUN_REF,
      steps: [wrapper],
      state: EXECUTION_STATES.STOPPED,
    });
    await writeJoinedChildRunFixture({
      stateRoot: workspace,
      workflowKey: WORKFLOW_KEY,
      runRef: RUN_REF,
      child: childRunAddressOf(wrapper._runtime, ADDRESS)!.child!,
      wrapper,
      runtimeById: { c1: DONE },
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 1,
    });
    const result = await preview();
    const child = result.run.steps[0].child;
    assert.ok(child, JSON.stringify(result.problems));
    assert.deepStrictEqual(
      child.steps.map((step) => step.index),
      [1]
    );
    assert.strictEqual(result.run.steps[0].reason, "cancelled");
  });

  test("reports a live runner lock", async () => {
    await seedRun([prompt("a")], EXECUTION_STATES.STOPPED, 0);
    const lock = {
      schemaVersion: 2 as const,
      workflowKey: WORKFLOW_KEY,
      runRef: RUN_REF,
      runner: RUNNER_IDS.CLI,
      pid: process.pid,
      hostInstanceId: "other-host",
      executionInstanceId: "exec-1",
      ownerToken: "token-1",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    };
    await WorkflowLockManager.acquireLock(workspace, WORKFLOW_KEY, lock);
    heldLocks.push(lock);
    const result = await preview();
    assert.strictEqual(result.ok, false);
    assert.ok(
      result.problems.some(
        (problem) =>
          problem.kind === CONTINUE_PROBLEM_KINDS.RUNNER_LOCK_HELD &&
          problem.blocking
      )
    );
  });

  test("reports a lineage draft or pending edit", async () => {
    await seedRun(
      [prompt("a")],
      EXECUTION_STATES.STOPPED,
      0,
      {},
      {
        pendingEdit: { kind: "rewind", runRef: "run-other" },
      }
    );
    const result = await preview();
    assert.strictEqual(result.ok, false);
    assert.ok(
      result.problems.some(
        (problem) => problem.kind === CONTINUE_PROBLEM_KINDS.PENDING_EDIT
      )
    );
  });

  test("a completed run is refused with the real command's message", async () => {
    await seedRun([prompt("a", DONE)], EXECUTION_STATES.COMPLETED, 1);
    const result = await preview();
    assert.strictEqual(result.ok, false);
    assert.strictEqual(
      result.problems[0].kind,
      CONTINUE_PROBLEM_KINDS.TARGET_REFUSED
    );
  });

  test("appended step indices count disabled steps in the existing queue", async () => {
    await seedRun(
      [
        prompt("done step", DONE),
        { prompt: "disabled step", enabled: false } as WorkflowStep,
        prompt("pending step"),
      ],
      EXECUTION_STATES.STOPPED,
      2
    );
    const result = await preview({
      command: CONTINUE_PREVIEW_COMMANDS.APPEND,
      appendedSteps: [prompt("first appended"), prompt("second appended")],
    });
    assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
    assert.deepStrictEqual(
      result.run.steps.map((step) => step.index),
      [2]
    );
    assert.deepStrictEqual(
      result.appended?.map((step) => step.index),
      [3, 4]
    );
  });

  test("appended parallel groups are shifted by the queue length and attached to appended lanes", async () => {
    await seedRun(
      [
        prompt("done step", DONE),
        { prompt: "disabled step", enabled: false } as WorkflowStep,
      ],
      EXECUTION_STATES.COMPLETED,
      2
    );
    const result = await preview({
      command: CONTINUE_PREVIEW_COMMANDS.APPEND,
      appendedSteps: [prompt("lane a"), prompt("lane b"), prompt("after")],
      appendedParallelGroups: [{ startIndex: 0, endIndex: 1 }],
    });
    assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
    assert.deepStrictEqual(
      result.appended?.map((step) => ({
        index: step.index,
        parallelGroup: step.parallelGroup,
      })),
      [
        { index: 2, parallelGroup: { startIndex: 2, endIndex: 3 } },
        { index: 3, parallelGroup: { startIndex: 2, endIndex: 3 } },
        { index: 4, parallelGroup: undefined },
      ]
    );
  });

  test("multi-pass run whose pass 1 appended work still previews final step pass 2 when queue steps are settled", async () => {
    await seedRun(
      [prompt("step 1", DONE), prompt("step 2", CANCELLED)],
      EXECUTION_STATES.STOPPED,
      2,
      {
        finalStep: {
          prompt: "review pass",
          harness: HARNESS_IDS.CODEX_CLI,
        } as WorkflowStep,
        _runtime: {
          currentIndex: 2,
          executionState: EXECUTION_STATES.STOPPED,
          finalStep: {
            phase: FINAL_STEP_PHASES.QUEUE,
            loopCount: 1,
            status: STEP_STATUS.COMPLETED,
            startedAt: 1,
            completedAt: 2,
          },
        },
      }
    );
    const result = await preview();
    assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
    assert.deepStrictEqual(result.run.steps, []);
    assert.deepStrictEqual(result.run.finalStep, {
      reason: CONTINUE_STEP_REASONS.PENDING,
      harness: HARNESS_IDS.CODEX_CLI,
    });
  });

  test("appending to a completed run with a settled final step previews the next final-step pass", async () => {
    await seedRun([prompt("step 1", DONE)], EXECUTION_STATES.COMPLETED, 1, {
      finalStep: {
        prompt: "review pass",
        harness: HARNESS_IDS.CODEX_CLI,
      } as WorkflowStep,
      _runtime: {
        currentIndex: 1,
        executionState: EXECUTION_STATES.COMPLETED,
        finalStep: {
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: 0,
          status: STEP_STATUS.COMPLETED,
          startedAt: 1,
          completedAt: 2,
        },
      },
    });
    const result = await preview({
      command: CONTINUE_PREVIEW_COMMANDS.APPEND,
      appendedSteps: [prompt("follow-up")],
    });
    assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
    assert.deepStrictEqual(result.run.finalStep, {
      reason: CONTINUE_STEP_REASONS.PENDING,
      harness: HARNESS_IDS.CODEX_CLI,
    });
  });

  suite("quota", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    const snapshot = (
      harnessId: string,
      percentUsed: number,
      resetAt: number
    ) =>
      ({
        harnessId,
        source: "provider",
        staleAfterMs: 1,
        windows: [
          { id: "week", kind: "weekly", label: "Week", percentUsed, resetAt },
        ],
      }) as unknown as HarnessQuotaSnapshot;

    test("an exhausted window blocks a harness the next step uses", async () => {
      await seedRun([prompt("a")], EXECUTION_STATES.STOPPED, 0, {
        harness: HARNESS_IDS.CODEX_CLI,
      });
      const resetAt = now + 3_600_000;
      const result = await preview({
        now: () => now,
        readQuota: async (harness) =>
          snapshot(
            harness,
            harness === HARNESS_IDS.CODEX_CLI ? 100 : 5,
            resetAt
          ),
      });
      assert.strictEqual(result.ok, false);
      const problem = result.problems.find(
        (candidate) => candidate.kind === CONTINUE_PROBLEM_KINDS.QUOTA_EXHAUSTED
      );
      assert.strictEqual(problem?.harness, HARNESS_IDS.CODEX_CLI);
      assert.strictEqual(problem?.resumeAt, new Date(resetAt).toISOString());
    });

    test("a window already past its reset, or on another harness, does not", async () => {
      await seedRun([prompt("a")], EXECUTION_STATES.STOPPED, 0, {
        harness: HARNESS_IDS.CODEX_CLI,
      });
      const result = await preview({
        now: () => now,
        readQuota: async (harness) =>
          snapshot(
            harness,
            harness === HARNESS_IDS.CODEX_CLI ? 100 : 5,
            now - 1
          ),
      });
      assert.strictEqual(result.ok, true);
    });

    test("an exhausted window on the final step's harness blocks the preview", async () => {
      await seedRun([prompt("a")], EXECUTION_STATES.STOPPED, 0, {
        harness: HARNESS_IDS.CLAUDE_CLI,
        finalStep: {
          prompt: "verify everything",
          harness: HARNESS_IDS.CODEX_CLI,
        } as WorkflowStep,
      });
      const resetAt = now + 3_600_000;
      const result = await preview({
        now: () => now,
        readQuota: async (harness) =>
          snapshot(
            harness,
            harness === HARNESS_IDS.CODEX_CLI ? 100 : 5,
            resetAt
          ),
      });
      assert.strictEqual(result.ok, false);
      const problem = result.problems.find(
        (candidate) => candidate.kind === CONTINUE_PROBLEM_KINDS.QUOTA_EXHAUSTED
      );
      assert.strictEqual(problem?.harness, HARNESS_IDS.CODEX_CLI);
      assert.strictEqual(problem?.resumeAt, new Date(resetAt).toISOString());
    });

    test("a script final step does not trigger a harness quota check", async () => {
      await seedRun([prompt("a", DONE)], EXECUTION_STATES.STOPPED, 1, {
        harness: HARNESS_IDS.CODEX_CLI,
        finalStep: {
          type: STEP_TYPES.SCRIPT,
          script: "echo ok",
        } as WorkflowStep,
      });
      const resetAt = now + 3_600_000;
      const result = await preview({
        now: () => now,
        readQuota: async (harness) => snapshot(harness, 100, resetAt),
      });
      assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
    });
  });

  suite("managed worktrees", () => {
    let repository: string;
    let parent: string;

    function manager(): WorktreeManager {
      return new WorktreeManager({
        worktreeRoot: path.join(parent, "worktrees"),
        updateWorktreeRuntime: async () => {},
      });
    }

    function git(...args: string[]): string {
      return execFileSync("git", ["-C", repository, ...args], {
        encoding: "utf8",
      });
    }

    setup(async () => {
      parent = workspace;
      repository = path.join(parent, "repository");
      await fs.mkdir(repository);
      execFileSync("git", ["init", repository], { stdio: "ignore" });
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "ctrlyoke test");
      await fs.writeFile(path.join(repository, "README.md"), "base\n");
      git("add", "README.md");
      git("commit", "-m", "base");
      workspace = repository;
      await seedRun([prompt("a")], EXECUTION_STATES.STOPPED, 0);
    });

    teardown(() => {
      workspace = parent;
    });

    async function createManaged() {
      return manager().ensureManagedWorktree({
        sourceCheckoutRoot: repository,
        stateRoot: repository,
        namedWorkspaceRoots: [{ name: "repository", fsPath: repository }],
        workflowName: "Preview",
        ...ADDRESS,
      });
    }

    test("a present checkout is reused and its uncommitted changes are reported", async () => {
      const info = await createManaged();
      const clean = await preview({ worktreeManager: manager() });
      assert.strictEqual(
        clean.run.worktree?.disposition,
        MANAGED_WORKTREE_DISPOSITIONS.REUSED
      );
      assert.strictEqual(clean.run.worktree?.hasUncommittedChanges, false);

      await fs.writeFile(
        path.join(info.executionWorkspace.executionRoot, "partial.txt"),
        "work in progress\n"
      );
      const dirty = await preview({ worktreeManager: manager() });
      assert.strictEqual(dirty.run.worktree?.hasUncommittedChanges, true);
      assert.ok(
        (
          await fs.stat(
            path.join(info.executionWorkspace.executionRoot, "partial.txt")
          )
        ).isFile(),
        "the preview leaves the partial work alone"
      );
    });

    test("a removed checkout is recreated from its branch", async () => {
      const info = await createManaged();
      git(
        "worktree",
        "remove",
        "--force",
        info.executionWorkspace.executionRoot
      );
      const worktreesBefore = git("worktree", "list");
      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(
        result.run.worktree?.disposition,
        MANAGED_WORKTREE_DISPOSITIONS.RECREATED
      );
      assert.strictEqual(result.run.worktree?.branchPresent, true);
      assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
      assert.strictEqual(git("worktree", "list"), worktreesBefore);
      await assert.rejects(fs.stat(info.executionWorkspace.executionRoot));
    });

    test("a non-worktree directory at the managed path blocks the command", async () => {
      const info = await createManaged();
      const managedPath = info.executionWorkspace.executionRoot;
      git("worktree", "remove", "--force", managedPath);
      await fs.mkdir(managedPath, { recursive: true });
      await fs.writeFile(path.join(managedPath, "notes.txt"), "mine\n");
      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.problems.some(
          (problem) =>
            problem.kind === CONTINUE_PROBLEM_KINDS.WORKTREE_PATH &&
            problem.message.includes("notes.txt")
        )
      );
      assert.strictEqual(
        await fs.readFile(path.join(managedPath, "notes.txt"), "utf8"),
        "mine\n"
      );
    });

    test("leftover runtime files alone do not block, and are not cleaned by the preview", async () => {
      const info = await createManaged();
      const managedPath = info.executionWorkspace.executionRoot;
      git("worktree", "remove", "--force", managedPath);
      await fs.mkdir(path.join(managedPath, ".ctrlyoke", "temp"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(managedPath, ".ctrlyoke", "temp", "mcp.json"),
        "{}"
      );
      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
      assert.ok(
        (
          await fs.stat(path.join(managedPath, ".ctrlyoke", "temp", "mcp.json"))
        ).isFile()
      );
    });

    test("a managed-worktree run that never had a worktree reports created and changes nothing", async () => {
      await seedRun([prompt("a")], EXECUTION_STATES.STOPPED, 0, {
        worktree: { mode: WORKTREE_MODES.MANAGED },
      });
      const worktreesBefore = git("worktree", "list");
      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(
        result.run.worktree?.disposition,
        MANAGED_WORKTREE_DISPOSITIONS.CREATED
      );
      assert.strictEqual(result.ok, true, JSON.stringify(result.problems));
      assert.strictEqual(git("worktree", "list"), worktreesBefore);
    });

    test("a run with no record and no managed worktree setting reports none", async () => {
      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(result.run.worktree, undefined);
    });

    test("a branch checked out at an unexpected path blocks the preview instead of reporting reused", async () => {
      const info = await createManaged();
      await info.lease.release();
      const managedPath = info.executionWorkspace.executionRoot;
      const otherPath = path.join(parent, "elsewhere");
      git("worktree", "remove", "--force", managedPath);
      git("worktree", "add", otherPath, info.branchName);

      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(result.ok, false);
      assert.notStrictEqual(
        result.run.worktree?.disposition,
        MANAGED_WORKTREE_DISPOSITIONS.REUSED
      );
      assert.ok(
        result.problems.some(
          (problem) =>
            problem.kind === CONTINUE_PROBLEM_KINDS.WORKTREE_PATH &&
            problem.blocking &&
            /unexpected path/.test(problem.message)
        ),
        JSON.stringify(result.problems)
      );
    });

    test("a branch checked out in the source checkout blocks the preview instead of reporting reused", async () => {
      const info = await createManaged();
      await info.lease.release();
      const managedPath = info.executionWorkspace.executionRoot;
      git("worktree", "remove", "--force", managedPath);
      git("checkout", info.branchName);

      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(result.ok, false);
      assert.notStrictEqual(
        result.run.worktree?.disposition,
        MANAGED_WORKTREE_DISPOSITIONS.REUSED
      );
      assert.ok(
        result.problems.some(
          (problem) =>
            problem.kind === CONTINUE_PROBLEM_KINDS.WORKTREE_PATH &&
            problem.blocking &&
            /already checked out in the source checkout/.test(problem.message)
        ),
        JSON.stringify(result.problems)
      );
    });

    test("a removed recorded source checkout blocks the preview", async () => {
      const parentCheckout = path.join(parent, "parent-checkout");
      git("worktree", "add", "-b", "parent-branch", parentCheckout);
      const info = await manager().ensureManagedWorktree({
        sourceCheckoutRoot: parentCheckout,
        stateRoot: repository,
        namedWorkspaceRoots: [{ name: "repository", fsPath: parentCheckout }],
        workflowName: "Preview",
        ...ADDRESS,
      });
      await info.lease.release();
      git("worktree", "remove", "--force", parentCheckout);

      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.problems.some(
          (problem) =>
            problem.kind === CONTINUE_PROBLEM_KINDS.WORKTREE_PATH &&
            problem.blocking &&
            /no longer a checkout of this repository/.test(problem.message)
        ),
        JSON.stringify(result.problems)
      );
    });

    test("a newer-schema managed worktree record blocks the preview", async () => {
      const info = await createManaged();
      await info.lease.release();
      const recordPath = await manager().managedWorktreeRecordPath(
        repository,
        info.branchName
      );
      const record = JSON.parse(await fs.readFile(recordPath, "utf8"));
      await fs.writeFile(
        recordPath,
        JSON.stringify({ ...record, schemaVersion: 2 }, null, 2)
      );

      const result = await preview({ worktreeManager: manager() });
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.problems.some(
          (problem) =>
            problem.kind === CONTINUE_PROBLEM_KINDS.WORKTREE_PATH &&
            problem.blocking &&
            /newer version of ctrlyoke/.test(problem.message)
        ),
        JSON.stringify(result.problems)
      );
    });
  });

  suite("CLI output", () => {
    async function seedForCli(): Promise<void> {
      await writeRootRunFixture({
        stateRoot: workspace,
        workflowKey: WORKFLOW_KEY,
        runRef: RUN_REF,
        steps: [
          prompt("first", DONE),
          prompt("second", FAILED),
          prompt("third"),
        ],
        state: EXECUTION_STATES.ERROR,
      });
      const file = WorkflowPaths.runFilePath(workspace, WORKFLOW_KEY, RUN_REF);
      const parsed = JSON.parse(await fs.readFile(file, "utf8"));
      parsed._runtime.currentIndex = 2;
      await writeTrustedRunFile(file, parsed);
    }

    async function runCli(
      json: boolean,
      appended?: WorkflowStep[] | ParallelGroupTopology,
      readQuota: (
        harness: string
      ) => Promise<HarnessQuotaSnapshot | undefined> = async () => undefined
    ) {
      const lines: string[] = [];
      const exitCode = await runContinueDryRun({
        command: appended
          ? CONTINUE_PREVIEW_COMMANDS.APPEND
          : CONTINUE_PREVIEW_COMMANDS.CONTINUE,
        workspaceRoot: workspace,
        workflow: WORKFLOW_KEY,
        run: RUN_REF,
        json,
        defaultHarness: HARNESS_IDS.CLAUDE_CLI,
        observer: undefined,
        loadAppendedSteps: appended ? async () => appended : undefined,
        writeLine: (line) => lines.push(line),
        dependencies: { readQuota },
      });
      return { exitCode, lines };
    }

    test("--json prints one versioned envelope and exits 0", async () => {
      await seedForCli();
      const { exitCode, lines } = await runCli(true);
      assert.strictEqual(exitCode, 0);
      assert.strictEqual(lines.length, 1);
      const envelope = JSON.parse(lines[0]);
      assert.strictEqual(envelope.schemaVersion, 1);
      assert.strictEqual(envelope.dryRun, true);
      assert.strictEqual(envelope.command, "continue");
      assert.strictEqual(envelope.ok, true);
      assert.deepStrictEqual(
        envelope.run.steps.map((step: { reason: string }) => step.reason),
        ["failed", "pending"]
      );
    });

    test("text output lists steps, then preflight, and append lists the new steps", async () => {
      await seedForCli();
      const { exitCode, lines } = await runCli(false, [
        { prompt: "appended work" } as WorkflowStep,
      ]);
      assert.strictEqual(exitCode, 0);
      const text = lines.join("\n");
      assert.match(text, /^Dry run: append preview-2026-01-01T00-00-00\/run-/);
      assert.match(text, /Steps\n\s+1\s+failed, retried\s+prompt second/);
      assert.match(
        text,
        /Appended steps\n\s+3\s+appended\s+prompt appended work/
      );
      assert.match(text, /✓ Nothing blocks this command\./);
      assert.match(text, /Nothing was changed\./);
    });

    test("append CLI output marks appended parallel lanes with their shifted group bounds", async () => {
      await seedForCli();
      const tail: ParallelGroupTopology = {
        steps: [
          { prompt: "lane one" } as WorkflowStep,
          { prompt: "lane two" } as WorkflowStep,
        ],
        parallelGroups: [
          { id: "g-append", startIndex: 0, endIndex: 1, failFast: false },
        ],
      };
      const { exitCode, lines } = await runCli(false, tail);
      assert.strictEqual(exitCode, 0);
      const text = lines.join("\n");
      assert.match(
        text,
        /3\s+appended\s+prompt lane one claude-cli \[parallel 3–4\]/
      );
      assert.match(
        text,
        /4\s+appended\s+prompt lane two claude-cli \[parallel 3–4\]/
      );
    });

    test("a blocking problem exits with the usage code", async () => {
      await seedForCli();
      const { exitCode, lines } = await runCli(
        false,
        undefined,
        async (harness) =>
          ({
            harnessId: harness,
            source: "provider",
            staleAfterMs: 1,
            windows: [
              {
                id: "w",
                kind: "weekly",
                label: "w",
                percentUsed: 100,
                resetAt: Date.now() + 60_000,
              },
            ],
          }) as unknown as HarnessQuotaSnapshot
      );
      assert.strictEqual(exitCode, 2);
      const text = lines.join("\n");
      assert.match(text, /✗ The claude-cli usage window is exhausted/);
      assert.match(text, /✗ This command would fail at once/);
    });
  });
});
