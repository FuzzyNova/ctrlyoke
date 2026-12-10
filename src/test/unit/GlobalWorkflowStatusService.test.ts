import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { RUNNER_IDS, EXECUTION_STATES } from "../../types/DashboardConstants";
import {
  GlobalWorkflowStatusService,
  MCP_GLOBAL_STATUS_WORDING,
} from "../../core/orchestration/GlobalWorkflowStatusService";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import type { ExecutionState } from "../../types/DashboardConstants";
import type { SubWorkflowStep, WorkingFile } from "../../types/CtrlYokeTypes";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
} from "../helpers/childRunTree";
import { LIVE_USAGE_SCHEMA_VERSION } from "../../utils/LiveUsageFile";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

/** A one-level inline wrapper whose body has `count` prompt steps. */
function wrapperOf(stepId: string, count = 1, nested: SubWorkflowStep[] = []) {
  return inlineWrapperStep(stepId, [
    ...Array.from({ length: count }, (_, index) => ({
      stepId: `${stepId}-body-${index}`,
      prompt: `${stepId} ${index}`,
    })),
    ...nested,
  ]);
}

/** A root run file with the fields every started run records. */
function rootFileOf(file: Partial<WorkingFile>): WorkingFile {
  return { startedAt: 1, definitionRevision: 1, ...file };
}

/**
 * Writes the root run file (anchored, with a manifest) and then each joined
 * child (design §8: only a child's `run.json` reports its status). Each
 * child names the wrapper its container holds.
 */
async function writeJoinedTree(
  stateRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef,
  rootFile: Partial<WorkingFile>,
  children: readonly {
    path: ChildRunPath;
    wrapper: SubWorkflowStep;
    state: ExecutionState;
    currentIndex?: number;
    runtimeById?: Record<string, Record<string, unknown>>;
    runtime?: Record<string, unknown>;
  }[]
): Promise<void> {
  const runFile = WorkflowPaths.runFilePath(stateRoot, workflowKey, runRef);
  await writeTrustedRunFile(runFile, rootFileOf(rootFile));
  await new TimelineRecorder().initializeRunAt(
    path.dirname(runFile),
    workflowKey,
    1,
    1,
    rootFile._runtime?.executionState ?? EXECUTION_STATES.COMPLETED
  );
  for (const child of children)
    await writeJoinedChildRunFixture({
      stateRoot,
      workflowKey,
      runRef,
      child: child.path,
      wrapper: child.wrapper,
      state: child.state,
      currentIndex: child.currentIndex,
      runtimeById: child.runtimeById,
      runtime: child.runtime,
    });
}

suite("GlobalWorkflowStatusService", () => {
  let root: string | undefined;

  teardown(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true });
    root = undefined;
  });

  test("keeps the MCP global_status error strings by default", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-global-status-"));
    for (const service of [
      new GlobalWorkflowStatusService(root),
      new GlobalWorkflowStatusService(
        root,
        undefined,
        MCP_GLOBAL_STATUS_WORDING
      ),
    ]) {
      await assert.rejects(
        service.getStatus({ runRef: "run-2026-01-01T00-00-00-000Z" as RunRef }),
        { message: "global_status: runRef requires workflowKey" }
      );
      await assert.rejects(
        service.getStatus({ workflowKey: "missing-workflow" as WorkflowKey }),
        (error: Error) =>
          error.message.startsWith(
            "global_status: no workflow 'missing-workflow' was found under "
          ) &&
          error.message.endsWith(
            "). Call global_status with no arguments to see the workflow keys that exist."
          )
      );
    }
  });

  test("uses the caller's wording for another surface", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-global-status-"));
    const service = new GlobalWorkflowStatusService(root, undefined, {
      surface: "status",
      runRequiresWorkflow: "--run requires --workflow",
      listWorkflowsHint: "List them first.",
      testRunLabel: (rootName, breadcrumb) => `${rootName}|${breadcrumb}`,
    });
    await assert.rejects(
      service.getStatus({ runRef: "run-2026-01-01T00-00-00-000Z" as RunRef }),
      { message: "status: --run requires --workflow" }
    );
    await assert.rejects(
      service.getStatus({ workflowKey: "missing-workflow" as WorkflowKey }),
      (error: Error) =>
        error.message.startsWith("status: no workflow 'missing-workflow'") &&
        error.message.endsWith("). List them first.")
    );
  });

  test("labels an executing test run with its root name and path breadcrumb", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-global-status-"));
    const repository = new WorkflowLineageRepository();
    const rootKey = (await repository.createLineage(root, "build", "Build"))
      .workflowKey;
    const test = await repository.resolveTestLineage(
      root,
      rootKey,
      "step-1/p2",
      {
        nameHint: "test-run",
        workflowName: "Test run",
      }
    );
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const runFile = WorkflowPaths.runFilePath(root, test.workflowKey, runRef);
    await fs.mkdir(path.dirname(runFile), { recursive: true });
    await fs.writeFile(
      runFile,
      JSON.stringify({
        startedAt: 1_000,
        steps: [{ prompt: "fixture" }],
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
      })
    );
    await repository.updateDescriptor(root, test.workflowKey, (d) => ({
      ...d,
      latestRunRef: runRef,
    }));

    const result = await new GlobalWorkflowStatusService(
      root,
      repository
    ).getStatus();

    assert.strictEqual(result.workflowCount, 1);
    assert.deepStrictEqual(result.workflows[0].testRunOf, {
      workflowKey: rootKey,
      inlinePath: "step-1/p2",
      label: "Test run of Build › step-1 › p2",
    });
  });

  test("reports the locked older run when latest run is completed", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-global-status-"));
    const workflowKey = "status-workflow-2026-01-01T00-00-00" as WorkflowKey;
    const olderRun = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const latestRun = "run-2026-01-02T00-00-00-000Z" as RunRef;
    await fs.mkdir(WorkflowPaths.lineageDir(root, workflowKey), {
      recursive: true,
    });
    await fs.writeFile(
      WorkflowPaths.descriptorPath(root, workflowKey),
      JSON.stringify({
        schemaVersion: 1,
        workflowKey,
        workflowName: "Status fixture",
        isFavorite: false,
        createdAt: 1,
        lastModifiedAt: 1,
        latestRunRef: latestRun,
        nextRunId: 3,
        revision: 1,
      })
    );
    for (const [runRef, executionState] of [
      [olderRun, EXECUTION_STATES.RUNNING],
      [latestRun, EXECUTION_STATES.COMPLETED],
    ] as const) {
      const runFilePath = WorkflowPaths.runFilePath(root, workflowKey, runRef);
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          startedAt: 1_000,
          harness: "codex-cli",
          steps: [{ prompt: "fixture" }],
          _runtime: { currentIndex: 0, executionState },
        })
      );
    }
    await fs.writeFile(
      WorkflowPaths.runnerLockPath(root, workflowKey),
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef: olderRun,
        runner: RUNNER_IDS.CLI,
        pid: process.pid,
        hostInstanceId: "test-host",
        executionInstanceId: "test-execution",
        ownerToken: "test-token",
        startedAt: 1_000,
        lastHeartbeat: Date.now(),
      })
    );

    const service = new GlobalWorkflowStatusService(root);
    const before = JSON.stringify(
      await service.getStatus({ workflowKey, runRef: olderRun })
    );
    assert.strictEqual(
      before,
      JSON.stringify({
        workspaceRoot: root,
        workflowCount: 1,
        workflows: [
          {
            workflowKey,
            runRef: olderRun,
            workflowName: "Status fixture",
            executionState: EXECUTION_STATES.RUNNING,
            harness: "codex-cli",
            model: null,
            currentStep: 1,
            finalStepPass: null,
            totalSteps: 1,
            completedSteps: 0,
            startedAt: 1000,
            lastModifiedAt: 1000,
            workingFile: WorkflowPaths.runFilePath(root, workflowKey, olderRun),
            runDirectory: WorkflowPaths.runDir(root, workflowKey, olderRun),
          },
        ],
        truncated: false,
        omittedCount: 0,
      })
    );
    await fs.mkdir(
      path.join(WorkflowPaths.runDir(root, workflowKey, olderRun), "children"),
      { recursive: true }
    );
    assert.strictEqual(
      JSON.stringify(
        await service.getStatus({ workflowKey, runRef: olderRun })
      ),
      before
    );
    const wrapper = wrapperOf("child");
    await writeJoinedTree(
      root,
      workflowKey,
      olderRun,
      {
        startedAt: 1_000,
        harness: "codex-cli",
        steps: [wrapper],
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
      },
      [
        {
          path: [{ segment: "child", attempt: 1 }],
          wrapper,
          state: EXECUTION_STATES.PAUSED,
          currentIndex: 0,
        },
      ]
    );
    const withChild = await service.getStatus({
      workflowKey,
      runRef: olderRun,
    });
    assert.deepStrictEqual(withChild.workflows[0].children, [
      {
        child: "child#1",
        stepName: "child",
        executionState: EXECUTION_STATES.PAUSED,
        currentStep: 1,
        totalSteps: 1,
      },
    ]);
    for (const selector of [{}, { workflowKey }]) {
      const result = await service.getStatus(selector);
      assert.strictEqual(result.workflowCount, 1);
      assert.strictEqual(result.workflows[0].runRef, olderRun);
      assert.strictEqual(
        result.workflows[0].executionState,
        EXECUTION_STATES.RUNNING
      );
      assert.strictEqual(result.note, undefined);
    }
  });

  test("requires root liveness for descendants and includes lock-registered idle children", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-global-status-"));
    const repository = new WorkflowLineageRepository();
    const { workflowKey } = await repository.createLineage(
      root,
      "status",
      "Status"
    );
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    await repository.updateDescriptor(root, workflowKey, (d) => ({
      ...d,
      latestRunRef: runRef,
    }));
    const runFile = WorkflowPaths.runFilePath(root, workflowKey, runRef);
    const running = [{ segment: "running", attempt: 1 }];
    const paused = [{ segment: "paused", attempt: 1 }];
    const idle = [{ segment: "idle", attempt: 1 }];
    const settled = [{ segment: "settled", attempt: 1 }];
    const childStates = [
      [running, EXECUTION_STATES.RUNNING],
      [paused, EXECUTION_STATES.PAUSED],
      [idle, EXECUTION_STATES.IDLE],
      [settled, EXECUTION_STATES.COMPLETED],
    ] as const;
    const wrappers = childStates.map(([child]) => wrapperOf(child[0].segment));
    const rootFile = (state: ExecutionState): Partial<WorkingFile> => ({
      steps: wrappers,
      _runtime: { executionState: state, currentIndex: 0 },
    });
    const writeRoot = (state: ExecutionState) =>
      writeTrustedRunFile(runFile, rootFileOf(rootFile(state)));
    await writeJoinedTree(
      root,
      workflowKey,
      runRef,
      rootFile(EXECUTION_STATES.RUNNING),
      childStates.map(([child, state], index) => ({
        path: child,
        wrapper: wrappers[index],
        state,
        ...(state === EXECUTION_STATES.IDLE ? { currentIndex: 0 } : {}),
      }))
    );
    const lockPath = WorkflowPaths.runnerLockPath(root, workflowKey);
    const writeLock = (heartbeat: number, pid = process.pid) =>
      fs.writeFile(
        lockPath,
        JSON.stringify({
          schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
          workflowKey,
          runRef,
          runner: RUNNER_IDS.CLI,
          pid,
          ownerToken: "status",
          startedAt: 1,
          lastHeartbeat: heartbeat,
          executingChildren: [
            running,
            idle,
            settled,
            [{ segment: "bad" }],
            [null],
          ],
        })
      );
    const service = new GlobalWorkflowStatusService(root, repository);
    const children = async () =>
      (await service.getStatus({ workflowKey, runRef })).workflows[0].children;
    await writeRoot(EXECUTION_STATES.RUNNING);
    assert.strictEqual(await children(), undefined);
    await writeLock(1);
    assert.strictEqual(await children(), undefined);
    await writeLock(Date.now(), 2147483647);
    assert.strictEqual(await children(), undefined);
    await writeRoot(EXECUTION_STATES.PAUSED);
    assert.deepStrictEqual(
      (await children())?.map((row) => row.child),
      ["paused#1"]
    );
    await writeRoot(EXECUTION_STATES.RUNNING);
    await writeLock(Date.now());
    const live = await children();
    assert.deepStrictEqual(live?.map((row) => row.child).sort(), [
      "idle#1",
      "paused#1",
      "running#1",
    ]);
    assert.strictEqual(
      live?.find((row) => row.child === "idle#1")?.executionState,
      EXECUTION_STATES.RUNNING
    );
    assert.strictEqual(
      live?.find((row) => row.child === "idle#1")?.currentStep,
      1
    );
  });

  test("global_status reports a child continued directly under its idle root, nested in the root's own state", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-global-status-"));
    const repository = new WorkflowLineageRepository();
    const { workflowKey } = await repository.createLineage(
      root,
      "direct",
      "Direct"
    );
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    await repository.updateDescriptor(root, workflowKey, (d) => ({
      ...d,
      latestRunRef: runRef,
    }));
    const child = [{ segment: "p1", attempt: 1 }];
    const wrapper = wrapperOf("p1", 2);
    await writeJoinedTree(
      root,
      workflowKey,
      runRef,
      {
        steps: [wrapper],
        _runtime: {
          executionState: EXECUTION_STATES.COMPLETED,
          currentIndex: 1,
        },
      },
      [
        {
          path: child,
          wrapper,
          state: EXECUTION_STATES.RUNNING,
          currentIndex: 1,
        },
      ]
    );
    const service = new GlobalWorkflowStatusService(root, repository);
    assert.strictEqual((await service.getStatus()).workflowCount, 0);

    const lockPath = WorkflowPaths.runnerLockPath(root, workflowKey);
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef,
        runner: RUNNER_IDS.VSCODE,
        pid: process.pid,
        hostInstanceId: "direct-host",
        executionInstanceId: "direct-host-lease",
        ownerToken: "direct",
        startedAt: 1,
        lastHeartbeat: Date.now(),
        executingChildren: [child],
      })
    );
    const status = await service.getStatus();
    assert.strictEqual(status.workflowCount, 1);
    const [row] = status.workflows;
    assert.strictEqual(row.runRef, runRef);
    assert.strictEqual(row.executionState, EXECUTION_STATES.COMPLETED);
    assert.deepStrictEqual(
      row.children?.map((entry) => [
        entry.child,
        entry.executionState,
        entry.currentStep,
      ]),
      [["p1#1", EXECUTION_STATES.RUNNING, 2]]
    );

    // A stale lock admits nothing.
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        ...JSON.parse(await fs.readFile(lockPath, "utf8")),
        lastHeartbeat: 1,
        pid: 2147483647,
      })
    );
    assert.strictEqual((await service.getStatus()).workflowCount, 0);
  });

  test("keeps a colliding step and its descendant in the status tree", async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-global-status-"));
    const repository = new WorkflowLineageRepository();
    const { workflowKey } = await repository.createLineage(
      root,
      "collision",
      "Collision"
    );
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    await repository.updateDescriptor(root, workflowKey, (d) => ({
      ...d,
      latestRunRef: runRef,
    }));
    const nested = wrapperOf("nested");
    const one = {
      ...wrapperOf("abcdef12-0000-0000-0000-000000000001", 1, [nested]),
      name: "One",
    };
    const two = {
      ...wrapperOf("abcdef12-0000-0000-0000-000000000002"),
      name: "Two",
    };
    const child = [{ segment: "abcdef120000", attempt: 1 }];
    const grandchild = [...child, { segment: "nested", attempt: 1 }];
    await writeJoinedTree(
      root,
      workflowKey,
      runRef,
      {
        steps: [one, two],
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.PAUSED },
      },
      [
        { path: child, wrapper: one, state: EXECUTION_STATES.PAUSED },
        { path: grandchild, wrapper: nested, state: EXECUTION_STATES.PAUSED },
      ]
    );
    const result = await new GlobalWorkflowStatusService(
      root,
      repository
    ).getStatus({ workflowKey, runRef });
    assert.strictEqual(
      result.workflows[0].children?.[0].stepName,
      "abcdef120000"
    );
    assert.strictEqual(
      result.workflows[0].children?.[0].children?.[0].child,
      "abcdef120000#1/nested#1"
    );
  });

  suite("progress", () => {
    const NOW = 10_000_000;
    const workflowKeyFor = (key: string) => key as WorkflowKey;

    /** Writes a live-usage.json holding one running-step reading. */
    async function writeLiveUsage(
      runDirectory: string,
      stepId: string,
      total: number,
      asOf: number
    ): Promise<void> {
      await fs.writeFile(
        path.join(runDirectory, "live-usage.json"),
        JSON.stringify({
          schemaVersion: LIVE_USAGE_SCHEMA_VERSION,
          steps: {
            [stepId]: {
              target: stepId,
              attemptIndex: 0,
              tokens: { prompt: 1, completion: 1, total },
              asOf,
            },
          },
        })
      );
    }

    /** Makes a run's timeline look last written at `at` (epoch ms). */
    async function touchEvents(runDirectory: string, at: number) {
      const eventsPath = path.join(runDirectory, "events.jsonl");
      await fs.appendFile(eventsPath, "");
      await fs.utimes(eventsPath, new Date(at), new Date(at));
    }

    async function setup() {
      root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-global-status-progress-")
      );
      const repository = new WorkflowLineageRepository();
      const { workflowKey } = await repository.createLineage(
        root,
        "lanes",
        "Lanes"
      );
      const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
      await repository.updateDescriptor(root, workflowKey, (d) => ({
        ...d,
        latestRunRef: runRef,
      }));
      const laneA = [{ segment: "lane-a", attempt: 1 }];
      const laneB = [{ segment: "lane-b", attempt: 1 }];
      const wrapperA = inlineWrapperStep(
        "lane-a",
        [
          { stepId: "lane-a-body-0", prompt: "a0" },
          { stepId: "lane-a-body-1", prompt: "a1" },
        ],
        { startedAt: NOW - 600_000, childRun: { attempt: 1 } }
      );
      const wrapperB = inlineWrapperStep(
        "lane-b",
        [
          { stepId: "lane-b-body-0", prompt: "b0" },
          { stepId: "lane-b-body-1", prompt: "b1" },
        ],
        { startedAt: NOW - 3_600_000, childRun: { attempt: 1 } }
      );
      const rootStep = {
        prompt: "root work",
        name: "Root work",
        _runtime: {
          stepId: "root-step",
          startedAt: NOW - 120_000,
          harness: "codex-cli" as const,
          model: "gpt-6",
        },
      };
      await writeJoinedTree(
        root,
        workflowKey,
        runRef,
        {
          harness: "codex-cli",
          model: "gpt-6",
          steps: [wrapperA, wrapperB, rootStep],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.RUNNING,
          },
        },
        [
          {
            path: laneA,
            wrapper: wrapperA,
            state: EXECUTION_STATES.RUNNING,
            currentIndex: 1,
            runtimeById: {
              "lane-a-body-0": {
                startedAt: 1,
                completedAt: 2,
                harness: "codex-cli",
                model: "gpt-6",
              },
              "lane-a-body-1": {
                startedAt: NOW - 60_000,
                harness: "claude-cli",
                model: "opus-5",
              },
            },
            runtime: {
              tokenTotals: { total: 1000, coverage: "complete" },
            },
          },
          {
            path: laneB,
            wrapper: wrapperB,
            state: EXECUTION_STATES.RUNNING,
            currentIndex: 0,
            runtimeById: {
              "lane-b-body-0": {
                startedAt: NOW - 3_000_000,
                harness: "codex-cli",
                model: "gpt-6",
              },
              "lane-b-body-1": {
                startedAt: NOW - 3_000_000,
                harness: "codex-cli",
                model: "gpt-6-mini",
              },
            },
          },
        ]
      );
      await fs.writeFile(
        WorkflowPaths.runnerLockPath(root, workflowKey),
        JSON.stringify({
          schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
          workflowKey,
          runRef,
          runner: RUNNER_IDS.CLI,
          pid: process.pid,
          ownerToken: "status",
          startedAt: 1,
          lastHeartbeat: Date.now(),
          executingChildren: [laneA, laneB],
        })
      );
      const runDirectory = WorkflowPaths.runDir(root, workflowKey, runRef);
      const dirOf = (child: typeof laneA) =>
        WorkflowPaths.childRunDir(root!, workflowKey, runRef, child);
      return {
        repository,
        workflowKey,
        runRef,
        runDirectory,
        laneADir: dirOf(laneA),
        laneBDir: dirOf(laneB),
      };
    }

    test("is off by default so MCP global_status keeps its shape", async () => {
      const fixture = await setup();
      const result = await new GlobalWorkflowStatusService(
        root!,
        fixture.repository
      ).getStatus({ workflowKey: fixture.workflowKey });
      const row = result.workflows[0];
      assert.strictEqual(row.runningSteps, undefined);
      assert.ok(row.children?.length);
      assert.ok(row.children.every((child) => child.progress === undefined));
    });

    test("reports each lane's harness, model, elapsed, tokens and last output", async () => {
      const fixture = await setup();
      await writeLiveUsage(
        fixture.laneADir,
        "lane-a-body-1",
        150,
        NOW - 30_000
      );
      await touchEvents(fixture.laneADir, NOW - 5_000);
      await touchEvents(fixture.laneBDir, NOW - 1_800_000);
      const service = new GlobalWorkflowStatusService(
        root!,
        fixture.repository,
        undefined,
        undefined,
        { includeProgress: true, now: () => NOW }
      );
      const row = (
        await service.getStatus({ workflowKey: fixture.workflowKey })
      ).workflows[0];
      const lane = (name: string) =>
        row.children?.find((child) => child.stepName === name)?.progress;
      assert.deepStrictEqual(lane("lane-a"), {
        harness: "claude-cli",
        model: "opus-5",
        elapsedSeconds: 600,
        attempts: 1,
        // The child's settled total plus the running step's live reading.
        tokens: 1150,
        lastOutputAt: NOW - 5_000,
        lastOutputAgoSeconds: 5,
      });
      // Two running steps on different models roll up as "mixed"; a lane
      // whose timeline went quiet half an hour ago says so.
      const quiet = lane("lane-b");
      assert.strictEqual(quiet?.harness, "codex-cli");
      assert.strictEqual(quiet?.model, "mixed");
      assert.strictEqual(quiet?.elapsedSeconds, 3600);
      assert.strictEqual(quiet?.lastOutputAgoSeconds, 1800);
      assert.strictEqual(quiet?.tokens, undefined);
    });

    test("reports the run's own running steps, with the live reading", async () => {
      const fixture = await setup();
      await writeLiveUsage(fixture.runDirectory, "root-step", 777, NOW - 2_000);
      const row = (
        await new GlobalWorkflowStatusService(
          root!,
          fixture.repository,
          undefined,
          undefined,
          { includeProgress: true, now: () => NOW }
        ).getStatus({ workflowKey: fixture.workflowKey })
      ).workflows[0];
      assert.deepStrictEqual(
        row.runningSteps?.map((step) => ({
          step: step.step,
          name: step.name,
          harness: step.harness,
          model: step.model,
          elapsedSeconds: step.elapsedSeconds,
          tokens: step.tokens,
        })),
        [
          {
            step: 3,
            name: "Root work",
            harness: "codex-cli",
            model: "gpt-6",
            elapsedSeconds: 120,
            tokens: 777,
          },
        ]
      );
      assert.ok(row.runningSteps?.[0].lastOutputAgoSeconds !== undefined);
      assert.strictEqual(workflowKeyFor(row.workflowKey), fixture.workflowKey);
    });
  });
});
