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
    const childPath = [{ segment: "child", attempt: 1 }];
    const childFile = WorkflowPaths.childRunFilePath(
      root,
      workflowKey,
      olderRun,
      childPath
    );
    await fs.mkdir(path.dirname(childFile), { recursive: true });
    await fs.writeFile(
      childFile,
      JSON.stringify({
        steps: [{ prompt: "work" }],
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.PAUSED },
      })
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
    await fs.mkdir(path.dirname(runFile), { recursive: true });
    const writeRoot = (state: string) =>
      fs.writeFile(
        runFile,
        JSON.stringify({
          steps: [{ prompt: "root" }],
          _runtime: { executionState: state, currentIndex: 0 },
        })
      );
    const running = [{ segment: "running", attempt: 1 }];
    const paused = [{ segment: "paused", attempt: 1 }];
    const idle = [{ segment: "idle", attempt: 1 }];
    const settled = [{ segment: "settled", attempt: 1 }];
    for (const [child, state] of [
      [running, EXECUTION_STATES.RUNNING],
      [paused, EXECUTION_STATES.PAUSED],
      [idle, EXECUTION_STATES.IDLE],
      [settled, EXECUTION_STATES.COMPLETED],
    ] as const) {
      const file = WorkflowPaths.childRunFilePath(
        root,
        workflowKey,
        runRef,
        child
      );
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(
        file,
        JSON.stringify({
          steps: [{ prompt: "child" }],
          _runtime: { executionState: state },
        })
      );
    }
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
    const runFile = WorkflowPaths.runFilePath(root, workflowKey, runRef);
    await fs.mkdir(path.dirname(runFile), { recursive: true });
    await fs.writeFile(
      runFile,
      JSON.stringify({
        steps: [{ prompt: "root" }],
        _runtime: {
          executionState: EXECUTION_STATES.COMPLETED,
          currentIndex: 1,
        },
      })
    );
    const child = [{ segment: "p1", attempt: 1 }];
    const childFile = WorkflowPaths.childRunFilePath(
      root,
      workflowKey,
      runRef,
      child
    );
    await fs.mkdir(path.dirname(childFile), { recursive: true });
    await fs.writeFile(
      childFile,
      JSON.stringify({
        steps: [{ prompt: "child" }, { prompt: "follow-up" }],
        _runtime: { executionState: EXECUTION_STATES.RUNNING, currentIndex: 1 },
      })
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
    const file = WorkflowPaths.runFilePath(root, workflowKey, runRef);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({
        steps: [
          {
            name: "One",
            _runtime: { stepId: "abcdef12-0000-0000-0000-000000000001" },
          },
          {
            name: "Two",
            _runtime: { stepId: "abcdef12-0000-0000-0000-000000000002" },
          },
        ],
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.PAUSED },
      })
    );
    const child = [{ segment: "abcdef120000", attempt: 1 }];
    const grandchild = [...child, { segment: "nested", attempt: 1 }];
    for (const address of [child, grandchild]) {
      const childFile = WorkflowPaths.childRunFilePath(
        root,
        workflowKey,
        runRef,
        address
      );
      await fs.mkdir(path.dirname(childFile), { recursive: true });
      await fs.writeFile(
        childFile,
        JSON.stringify({
          steps: [],
          _runtime: { executionState: EXECUTION_STATES.PAUSED },
        })
      );
    }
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
});
