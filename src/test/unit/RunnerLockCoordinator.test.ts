import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { EXECUTION_STATES, RUNNER_IDS } from "../../types/DashboardConstants";
import type {
  QueueState,
  RunnerHostIdentity,
  WorkflowRunnerLock,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import { writeWorkflowStopRequest } from "../../utils/WorkflowStopRequest";
import {
  HeartbeatFailureReporter,
  RunnerLockCoordinator,
  type RunnerLockCoordinatorPort,
} from "../../core/orchestration/RunnerLockCoordinator";
import type { ExecutionLeaseHandle } from "../../core/orchestration/ExecutionRootLeaseManager";
import { Log } from "../../utils/Log";
import { HEARTBEAT_INTERVAL_MS } from "../../utils/LockSafetyPrimitives";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { readWorkflowLock } from "../../utils/WorkflowLockInspector";
import { readWorkflowStopRequest } from "../../utils/WorkflowStopRequest";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { SUB_WORKFLOW_RUNNING_MESSAGE } from "../../core/orchestration/ChildRunDirectAction";

class TestRunnerLockHost implements RunnerLockCoordinatorPort {
  readonly id = "test-instance";
  readonly runnerHostIdentity: RunnerHostIdentity = {
    runner: RUNNER_IDS.CLI,
    hostInstanceId: "test-host",
    pid: process.pid,
  };
  readonly queueState: QueueState;
  stopCalls = 0;
  readonly stoppedChildren: ChildRunPath[] = [];
  executionLease: ExecutionLeaseHandle | undefined;

  constructor(
    private readonly workspaceRoot: string,
    workflowKey: QueueState["workflowKey"],
    runRef: QueueState["runRef"]
  ) {
    this.queueState = {
      status: EXECUTION_STATES.STOPPED,
      stopped: true,
      totalPausedDuration: 0,
      currentIndex: 0,
      steps: [],
      parallelGroups: [],
      results: [],
      completedIndices: new Set<string>(),
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 0,
      workflowKey,
      runRef,
    };
  }

  /** Make this host a relocated child run, as a launcher-owned child's queue is. */
  setChildRun(address: ChildRunAddress): void {
    this.queueState.childRun = address;
  }

  getQueueState(): QueueState {
    return this.queueState;
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  async stop(): Promise<void> {
    this.stopCalls += 1;
  }

  /** What `stopChild` reports: false means the path named no live child. */
  stopChildResult = true;

  async stopChild(path: ChildRunPath): Promise<boolean> {
    this.stoppedChildren.push(path);
    return this.stopChildResult;
  }

  getExecutionLease(): ExecutionLeaseHandle | undefined {
    return this.executionLease;
  }
}

suite("RunnerLockCoordinator", () => {
  test("reclaims a stale runner.json instead of reporting a live owner", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-runner-lock-coordinator-")
    );
    try {
      const workflowKey = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "stale-lock"
      );
      const runRef = WorkflowPaths.formatRunRef(Date.now());
      const host = new TestRunnerLockHost(workspaceRoot, workflowKey, runRef);
      const staleLock: WorkflowRunnerLock = {
        schemaVersion: 2,
        workflowKey,
        runRef,
        runner: RUNNER_IDS.CLI,
        pid: 999999,
        hostInstanceId: "dead-host",
        executionInstanceId: "dead-instance",
        ownerToken: "stale-owner-token",
        startedAt: Date.now() - 60_000,
        lastHeartbeat: Date.now() - 60_000,
      };
      const lockPath = WorkflowPaths.runnerLockPath(workspaceRoot, workflowKey);
      await fs.mkdir(path.dirname(lockPath), { recursive: true });
      await fs.writeFile(lockPath, JSON.stringify(staleLock), "utf8");

      const coordinator = new RunnerLockCoordinator(host);
      await coordinator.ensureRunnerLock("working-file.json");

      assert.strictEqual(coordinator.ownsLock(), true);
      const acquired = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.ok(acquired);
      assert.notStrictEqual(acquired.ownerToken, staleLock.ownerToken);
      assert.strictEqual(
        acquired.hostInstanceId,
        host.runnerHostIdentity.hostInstanceId
      );

      await coordinator.releaseRunnerLock();
      assert.strictEqual(coordinator.ownsLock(), false);
      assert.strictEqual(
        await readWorkflowLock(workspaceRoot, workflowKey),
        null
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("a lineage reservation names its runRef and is released before the queue has a lineage", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-runner-lock-reserve-")
    );
    try {
      const workflowKey = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "reserved"
      );
      const runRef = WorkflowPaths.formatRunRef(Date.now());
      // A child launch reserves while its queue still has no lineage.
      const host = new TestRunnerLockHost(workspaceRoot, undefined, undefined);
      const coordinator = new RunnerLockCoordinator(host);
      await coordinator.reserveLineage(workspaceRoot, workflowKey, runRef);
      assert.strictEqual(coordinator.ownsLock(), true);
      assert.strictEqual(
        (await readWorkflowLock(workspaceRoot, workflowKey))?.runRef,
        runRef
      );
      // Promotion's own ensureRunnerLock keeps the reservation.
      await coordinator.ensureRunnerLock("working-file.json");
      await assert.rejects(
        coordinator.reserveLineage(workspaceRoot, workflowKey, runRef),
        /already holds/
      );

      await coordinator.releaseRunnerLock();
      assert.strictEqual(coordinator.ownsLock(), false);
      assert.strictEqual(
        await readWorkflowLock(workspaceRoot, workflowKey),
        null
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  suite("Q7: a new run of a lineage a direct continue holds", () => {
    let workspaceRoot = "";
    let workflowKey: WorkflowRunnerLock["workflowKey"];
    const heldRunRef = WorkflowPaths.formatRunRef(Date.parse("2026-12-01"));
    const childPath: ChildRunPath = [{ segment: "step-a", attempt: 1 }];

    setup(async () => {
      workspaceRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "cy-runner-lock-q7-")
      );
      workflowKey = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "q7"
      );
    });
    teardown(async () => {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    });

    async function writeHeldRoot(executionState: string): Promise<void> {
      const file = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        heldRunRef
      );
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(
        file,
        JSON.stringify({ steps: [], _runtime: { executionState } })
      );
    }

    /** A live lock another process holds on `heldRunRef`. */
    async function writeHolder(executingChildren?: ChildRunPath[]) {
      const lockPath = WorkflowPaths.runnerLockPath(workspaceRoot, workflowKey);
      await fs.mkdir(path.dirname(lockPath), { recursive: true });
      const lock: WorkflowRunnerLock = {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef: heldRunRef,
        runner: RUNNER_IDS.VSCODE,
        pid: process.pid,
        hostInstanceId: "another-host",
        executionInstanceId: "another-instance",
        ownerToken: "holder",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
        ...(executingChildren ? { executingChildren } : {}),
      };
      await fs.writeFile(lockPath, JSON.stringify(lock), "utf8");
    }

    function newRunCoordinator(): RunnerLockCoordinator {
      return new RunnerLockCoordinator(
        new TestRunnerLockHost(
          workspaceRoot,
          workflowKey,
          WorkflowPaths.formatRunRef(Date.parse("2026-12-02"))
        )
      );
    }

    test("is refused at once with the sub-workflow message, not the acquire timeout", async () => {
      await writeHeldRoot(EXECUTION_STATES.COMPLETED);
      await writeHolder([childPath]);
      const coordinator = newRunCoordinator();
      const started = Date.now();
      await assert.rejects(coordinator.ensureRunnerLock("run.json"), {
        message: SUB_WORKFLOW_RUNNING_MESSAGE,
      });
      assert.ok(Date.now() - started < 2_000, "refused before the timeout");
      assert.strictEqual(coordinator.ownsLock(), false);
      assert.strictEqual(
        (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
        "holder"
      );
    });

    test("a start that loses the race to a direct continue reports the same message", async () => {
      // The root itself holds the lock and runs: a start waits, as for any
      // hand-off, until a direct continue takes the tree over.
      await writeHeldRoot(EXECUTION_STATES.RUNNING);
      await writeHolder();
      const coordinator = newRunCoordinator();
      const started = Date.now();
      const acquiring = coordinator.ensureRunnerLock("run.json");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await writeHeldRoot(EXECUTION_STATES.COMPLETED);
      await writeHolder([childPath]);
      await assert.rejects(acquiring, {
        message: SUB_WORKFLOW_RUNNING_MESSAGE,
      });
      assert.ok(Date.now() - started < 4_000, "refused before the timeout");
      assert.strictEqual(coordinator.ownsLock(), false);
    });
  });

  suite("tree lease and member mode", () => {
    const childPath: ChildRunPath = [{ segment: "step-a", attempt: 1 }];
    let workspaceRoot = "";

    setup(async () => {
      workspaceRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "cy-runner-lock-tree-")
      );
    });
    teardown(async () => {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    });

    async function holdRoot() {
      const workflowKey = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "tree"
      );
      const runRef = WorkflowPaths.formatRunRef(Date.now());
      const host = new TestRunnerLockHost(workspaceRoot, workflowKey, runRef);
      const root = new RunnerLockCoordinator(host);
      assert.strictEqual(root.getTreeLease(), undefined);
      await root.ensureRunnerLock("working-file.json");
      return { workflowKey, runRef, host, root };
    }

    test("a root holder exposes its lease; a member registers, never acquires, and unregisters", async () => {
      const { workflowKey, runRef, root } = await holdRoot();
      const lease = root.getTreeLease();
      assert.ok(lease);
      assert.deepStrictEqual(
        { ...lease, ownerToken: "" },
        { workspaceRoot, workflowKey, runRef, ownerToken: "" }
      );
      const rootToken = (await readWorkflowLock(workspaceRoot, workflowKey))!
        .ownerToken;
      assert.strictEqual(lease.ownerToken, rootToken);

      const childHost = new TestRunnerLockHost(
        workspaceRoot,
        undefined,
        undefined
      );
      const member = new RunnerLockCoordinator(childHost, {
        lease,
        childPath,
      });
      assert.strictEqual(member.ownsLock(), false);
      assert.strictEqual(member.getTreeLease(), undefined);
      await member.ensureRunnerLock("child-working-file.json");
      assert.strictEqual(member.ownsLock(), true);
      assert.strictEqual(member.getTreeLease()?.ownerToken, rootToken);

      const registered = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.strictEqual(registered?.ownerToken, rootToken);
      assert.deepStrictEqual(registered?.executingChildren, [childPath]);

      await member.releaseRunnerLock();
      assert.strictEqual(member.ownsLock(), false);
      const afterRelease = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.strictEqual(afterRelease?.ownerToken, rootToken);
      assert.strictEqual(afterRelease?.executingChildren, undefined);
      await root.releaseRunnerLock();
    });

    test("a launcher-joined child registers its own run address, parallel members share the one lock, and each unregisters alone", async () => {
      const { workflowKey, runRef, root } = await holdRoot();
      const lease = root.getTreeLease()!;
      const rootToken = lease.ownerToken;
      const memberFor = (segment: string) => {
        const host = new TestRunnerLockHost(
          workspaceRoot,
          undefined,
          undefined
        );
        host.setChildRun({
          workflowKey,
          runRef,
          child: [{ segment, attempt: 1 }],
        });
        const member = new RunnerLockCoordinator(host);
        member.joinTree(lease);
        return member;
      };
      const first = memberFor("member-a");
      const second = memberFor("member-b");
      await Promise.all([
        first.ensureRunnerLock("a.json"),
        second.ensureRunnerLock("b.json"),
      ]);

      const held = await readWorkflowLock(workspaceRoot, workflowKey);
      // One lock, still the root's run and token, listing both children.
      assert.strictEqual(held?.ownerToken, rootToken);
      assert.strictEqual(held?.runRef, runRef);
      assert.deepStrictEqual(
        [...(held?.executingChildren ?? [])]
          .map((entry) => entry[0].segment)
          .sort(),
        ["member-a", "member-b"]
      );

      await first.releaseRunnerLock();
      const afterFirst = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.deepStrictEqual(
        afterFirst?.executingChildren?.map((entry) => entry[0].segment),
        ["member-b"]
      );
      await second.releaseRunnerLock();
      await root.releaseRunnerLock();
    });

    test("a joined child with no run address yet registers nothing", async () => {
      const { workflowKey, root } = await holdRoot();
      const member = new RunnerLockCoordinator(
        new TestRunnerLockHost(workspaceRoot, undefined, undefined)
      );
      member.joinTree(root.getTreeLease());
      await member.ensureRunnerLock("staged.json");
      assert.strictEqual(member.ownsLock(), false);
      const held = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.strictEqual(held?.executingChildren, undefined);
      await root.releaseRunnerLock();
    });

    test("a member whose root lock is gone refuses to execute", async () => {
      const { root } = await holdRoot();
      const lease = root.getTreeLease()!;
      await root.releaseRunnerLock();
      const member = new RunnerLockCoordinator(
        new TestRunnerLockHost(workspaceRoot, undefined, undefined),
        { lease, childPath }
      );
      await assert.rejects(member.ensureRunnerLock(), /no longer held/);
      assert.strictEqual(member.ownsLock(), false);
    });

    test("a member starts no stop polling and no lock heartbeat", async () => {
      const { root } = await holdRoot();
      const lease = root.getTreeLease()!;
      const calls: string[] = [];
      const original = WorkflowLockManager.updateHeartbeat;
      const originalSet = globalThis.setInterval;
      const delays: (number | undefined)[] = [];
      WorkflowLockManager.updateHeartbeat = async (...args) => {
        calls.push(String(args[2]));
      };
      globalThis.setInterval = ((cb: () => void, delay?: number) => {
        delays.push(delay);
        return originalSet(cb, delay);
      }) as unknown as typeof setInterval;
      try {
        const host = new TestRunnerLockHost(
          workspaceRoot,
          undefined,
          undefined
        );
        const member = new RunnerLockCoordinator(host, { lease, childPath });
        await member.ensureRunnerLock();
        member.startStopRequestPolling();
        member.startHeartbeat(workspaceRoot, lease.workflowKey);
        // No execution lease and no lock heartbeat: nothing to tick.
        assert.deepStrictEqual(
          delays.filter(
            (delay) => delay === 1_000 || delay === HEARTBEAT_INTERVAL_MS
          ),
          []
        );
        await member.releaseRunnerLock();
        assert.deepStrictEqual(calls, []);
      } finally {
        WorkflowLockManager.updateHeartbeat = original;
        globalThis.setInterval = originalSet;
        await root.releaseRunnerLock();
      }
    });

    test("a failed unregister keeps the membership so release can be retried, and a paused member leaves the list without ending its heartbeat", async () => {
      const { workflowKey, root } = await holdRoot();
      const lease = root.getTreeLease()!;
      const member = new RunnerLockCoordinator(
        new TestRunnerLockHost(workspaceRoot, undefined, undefined),
        { lease, childPath }
      );
      await member.ensureRunnerLock("child-working-file.json");
      const original = WorkflowLockManager.unregisterExecutingChild;
      let fail = true;
      WorkflowLockManager.unregisterExecutingChild = async (...args) => {
        if (fail) throw new Error("transient");
        return original.apply(WorkflowLockManager, args);
      };
      try {
        await assert.rejects(member.releaseRunnerLock(), /transient/);
        assert.strictEqual(member.ownsLock(), true);
        assert.deepStrictEqual(
          (await readWorkflowLock(workspaceRoot, workflowKey))
            ?.executingChildren,
          [childPath]
        );
        fail = false;
        await member.releaseRunnerLock();
        assert.strictEqual(member.ownsLock(), false);
        assert.strictEqual(
          (await readWorkflowLock(workspaceRoot, workflowKey))
            ?.executingChildren,
          undefined
        );

        // The cached membership was cleared, yet the constructor's
        // membership re-registers on the next ensure (a resumed child).
        await member.ensureRunnerLock("child-working-file.json");
        assert.deepStrictEqual(
          (await readWorkflowLock(workspaceRoot, workflowKey))
            ?.executingChildren,
          [childPath]
        );
        await member.unregisterMembership();
        assert.strictEqual(member.ownsLock(), false);
        assert.strictEqual(
          (await readWorkflowLock(workspaceRoot, workflowKey))
            ?.executingChildren,
          undefined
        );
        // Unregistering twice, or a root holder, is a no-op.
        await member.unregisterMembership();
        await root.unregisterMembership();
        assert.strictEqual(root.ownsLock(), true);
      } finally {
        WorkflowLockManager.unregisterExecutingChild = original;
        await root.releaseRunnerLock();
      }
    });

    test("a targeted stop naming no live or launching child is dropped, not left behind", async () => {
      const { workflowKey, host, root } = await holdRoot();
      const ownerToken = root.getTreeLease()!.ownerToken;
      host.stopChildResult = false;
      await writeWorkflowStopRequest(
        workspaceRoot,
        workflowKey,
        ownerToken,
        "gone",
        childPath
      );
      await root.pollStopRequest();
      assert.deepStrictEqual(host.stoppedChildren, [childPath]);
      assert.strictEqual(
        await readWorkflowStopRequest(workspaceRoot, workflowKey, ownerToken),
        undefined
      );
      await root.releaseRunnerLock();
    });

    test("a member ignores stop requests; the root routes a targeted one to stopChild and an untargeted one to stop", async () => {
      const { workflowKey, host, root } = await holdRoot();
      const ownerToken = root.getTreeLease()!.ownerToken;

      await writeWorkflowStopRequest(
        workspaceRoot,
        workflowKey,
        ownerToken,
        "targeted",
        childPath
      );
      const member = new RunnerLockCoordinator(
        new TestRunnerLockHost(workspaceRoot, undefined, undefined),
        { lease: root.getTreeLease()!, childPath }
      );
      await member.pollStopRequest();
      assert.deepStrictEqual(host.stoppedChildren, []);

      await root.pollStopRequest();
      assert.deepStrictEqual(host.stoppedChildren, [childPath]);
      assert.strictEqual(host.stopCalls, 0);
      assert.strictEqual(
        await readWorkflowStopRequest(workspaceRoot, workflowKey, ownerToken),
        undefined
      );

      await writeWorkflowStopRequest(
        workspaceRoot,
        workflowKey,
        ownerToken,
        "untargeted"
      );
      await root.pollStopRequest();
      assert.strictEqual(host.stopCalls, 1);
      assert.deepStrictEqual(host.stoppedChildren, [childPath]);
      await root.releaseRunnerLock();
    });
  });

  suite("heartbeat interval lifecycle", () => {
    interface FakeInterval {
      readonly callback: () => void;
      cleared: boolean;
    }

    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const originalUpdateHeartbeat = WorkflowLockManager.updateHeartbeat;
    let intervals: FakeInterval[] = [];
    let heartbeatCalls: string[] = [];
    let workspaceRoot = "";
    let coordinator: RunnerLockCoordinator;
    let workflowKey: QueueState["workflowKey"];
    let host: TestRunnerLockHost;

    const tickHeartbeats = () => {
      for (const interval of intervals) {
        if (!interval.cleared) interval.callback();
      }
    };

    setup(async () => {
      intervals = [];
      heartbeatCalls = [];
      // Only heartbeat intervals are faked; the file lock's own keep-alive
      // and stop-request polling still need real timers.
      globalThis.setInterval = ((callback: () => void, delay?: number) => {
        if (delay !== HEARTBEAT_INTERVAL_MS) {
          return originalSetInterval(callback, delay);
        }
        const interval: FakeInterval = { callback, cleared: false };
        intervals.push(interval);
        return interval;
      }) as unknown as typeof setInterval;
      globalThis.clearInterval = ((
        handle: FakeInterval | NodeJS.Timeout | undefined
      ) => {
        const fake = intervals.find((interval) => interval === handle);
        if (fake) {
          fake.cleared = true;
        } else {
          originalClearInterval(handle as NodeJS.Timeout | undefined);
        }
      }) as unknown as typeof clearInterval;
      WorkflowLockManager.updateHeartbeat = async (_root, _key, ownerToken) => {
        heartbeatCalls.push(ownerToken);
      };

      workspaceRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "cy-runner-lock-heartbeat-")
      );
      workflowKey = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "heartbeat"
      );
      host = new TestRunnerLockHost(
        workspaceRoot,
        workflowKey,
        WorkflowPaths.formatRunRef(Date.now())
      );
      coordinator = new RunnerLockCoordinator(host);
      await coordinator.ensureRunnerLock("working-file.json");
    });

    teardown(async () => {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      WorkflowLockManager.updateHeartbeat = originalUpdateHeartbeat;
      await coordinator.releaseRunnerLock();
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    });

    test("a second start replaces the running interval instead of leaking it", () => {
      coordinator.startHeartbeat(workspaceRoot, workflowKey!);
      coordinator.startHeartbeat(workspaceRoot, workflowKey!);
      tickHeartbeats();
      assert.strictEqual(heartbeatCalls.length, 1);

      coordinator.stopHeartbeat();
      heartbeatCalls = [];
      tickHeartbeats();
      assert.deepStrictEqual(heartbeatCalls, []);
    });

    test("releasing the runner lock stops its heartbeat", async () => {
      coordinator.startHeartbeat(workspaceRoot, workflowKey!);
      tickHeartbeats();
      assert.strictEqual(heartbeatCalls.length, 1);

      await coordinator.releaseRunnerLock();
      heartbeatCalls = [];
      tickHeartbeats();
      assert.deepStrictEqual(heartbeatCalls, []);
    });

    test("heartbeats a lease created after the interval starts", () => {
      let leaseHeartbeats = 0;
      coordinator.startHeartbeat(workspaceRoot, workflowKey!);
      tickHeartbeats();
      assert.strictEqual(leaseHeartbeats, 0);

      host.executionLease = {
        ownerToken: "lease-owner",
        mode: "shared-native",
        pid: process.pid,
        runner: RUNNER_IDS.CLI,
        instanceId: host.id,
        stateRoot: workspaceRoot,
        executionRoot: workspaceRoot,
        workflowKey: workflowKey!,
        runRef: host.queueState.runRef!,
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
        updateHeartbeat: async () => {
          leaseHeartbeats += 1;
        },
        release: async () => {},
      };
      tickHeartbeats();

      assert.strictEqual(leaseHeartbeats, 1);
    });
  });

  test("heartbeat failures are logged once per failure streak, not swallowed", async () => {
    const originalWarn = Log.warn;
    const originalInfo = Log.info;
    const warnings: string[] = [];
    const infos: string[] = [];
    Log.warn = (message: string) => {
      warnings.push(message);
    };
    Log.info = (message: string) => {
      infos.push(message);
    };
    try {
      const reporter = new HeartbeatFailureReporter("execution lease");
      const failure = Promise.reject(new Error("EPERM"));
      await reporter.track(failure);
      await reporter.track(Promise.reject(new Error("EPERM")));
      await reporter.track(Promise.reject(new Error("EPERM")));
      assert.strictEqual(warnings.length, 1);
      assert.match(warnings[0], /execution lease heartbeat failed/);

      await reporter.track(Promise.resolve());
      await reporter.track(Promise.resolve());
      assert.strictEqual(infos.length, 1);
      assert.match(infos[0], /recovered after 3 failed attempt/);

      await reporter.track(Promise.reject(new Error("EPERM")));
      assert.strictEqual(warnings.length, 2, "a new streak logs again");
    } finally {
      Log.warn = originalWarn;
      Log.info = originalInfo;
    }
  });
});
