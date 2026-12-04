import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { EXECUTION_STATES, RUNNER_IDS } from "../../types/DashboardConstants";
import type {
  RunnerHostIdentity,
  RunRef,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import {
  isTreeExecuting,
  RELATED_SUB_WORKFLOW_RUNNING_MESSAGE,
  RunTreeLockHosts,
  type RunTreeLockMember,
  type RunTreeMembership,
} from "../../core/orchestration/RunTreeLockHost";
import {
  classifyRunTreeLock,
  RUN_TREE_LOCK_STATES,
} from "../../core/orchestration/RunTreeLockState";
import {
  PARENT_RUN_RUNNING_MESSAGE,
  SUB_WORKFLOW_RUNNING_MESSAGE,
} from "../../core/orchestration/ChildRunDirectAction";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { readWorkflowLock } from "../../utils/WorkflowLockInspector";
import {
  readWorkflowStopRequest,
  writeWorkflowStopRequest,
} from "../../utils/WorkflowStopRequest";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { runAddressFilePath } from "../helpers/childRunTree";

const workflowKey = "tree-lock" as WorkflowKey;
const runRef = "run-2026-12-01T00-00-00-000Z" as RunRef;
const root = { workflowKey, runRef };
const identity: RunnerHostIdentity = {
  runner: RUNNER_IDS.VSCODE,
  hostInstanceId: "this-host",
  pid: process.pid,
};
const otherHost: RunnerHostIdentity = {
  runner: RUNNER_IDS.CLI,
  hostInstanceId: "another-host",
  pid: process.ppid,
};

type NonEmptyChildPath = ChildRunAddress["child"];
const childA: NonEmptyChildPath = [{ segment: "p1", attempt: 1 }];
const childB: NonEmptyChildPath = [{ segment: "p2", attempt: 1 }];
const grandchildOfA: NonEmptyChildPath = [
  ...childA,
  { segment: "p1", attempt: 2 },
];

/** A member that records what the host asked it to stop. */
class RecordingMember implements RunTreeLockMember {
  readonly runnerHostIdentity = identity;
  stops = 0;
  readonly stoppedChildren: ChildRunPath[] = [];

  async stop(): Promise<void> {
    this.stops++;
  }

  async stopChild(path: ChildRunPath): Promise<boolean> {
    this.stoppedChildren.push(path);
    return true;
  }
}

suite("RunTreeLockHost", () => {
  let workspace: string;
  let hosts: RunTreeLockHosts;
  let rootInFlight: boolean;
  const memberships: RunTreeMembership[] = [];

  async function writeRootState(state: string): Promise<void> {
    const file = WorkflowPaths.runFilePath(workspace, workflowKey, runRef);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ steps: [], _runtime: { executionState: state } })
    );
  }

  async function foreignLock(
    options: { runRef?: RunRef; executingChildren?: ChildRunPath[] } = {}
  ): Promise<string> {
    const ownerToken = "foreign-owner";
    await WorkflowLockManager.acquireLock(workspace, workflowKey, {
      schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
      workflowKey,
      runRef: options.runRef ?? runRef,
      runner: otherHost.runner,
      pid: otherHost.pid,
      hostInstanceId: otherHost.hostInstanceId,
      executionInstanceId: "foreign-instance",
      ownerToken,
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
      ...(options.executingChildren
        ? { executingChildren: options.executingChildren }
        : {}),
    });
    return ownerToken;
  }

  async function enter(
    child: ChildRunPath,
    member: RunTreeLockMember = new RecordingMember()
  ): Promise<RunTreeMembership> {
    const membership = await hosts.enter(workspace, { ...root, child }, member);
    memberships.push(membership);
    return membership;
  }

  setup(async () => {
    workspace = makeTempDir("ctrlyoke-run-tree-lock-");
    rootInFlight = false;
    hosts = new RunTreeLockHosts(() => rootInFlight);
    await writeRootState(EXECUTION_STATES.COMPLETED);
  });

  teardown(async () => {
    for (const membership of memberships.splice(0)) await membership.leave();
    await hosts.dispose();
    removeTempDir(workspace);
  });

  test("classification of a child address reads the root state under a foreign tree lease", async () => {
    await writeRootState(EXECUTION_STATES.STOPPED);
    await foreignLock({ executingChildren: [childA] });
    const child: ChildRunAddress = { ...root, child: childA };
    const file = runAddressFilePath(workspace, child);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ _runtime: { executionState: EXECUTION_STATES.RUNNING } })
    );
    const lock = await readWorkflowLock(workspace, workflowKey);
    assert.strictEqual(
      await classifyRunTreeLock(workspace, child, lock!),
      RUN_TREE_LOCK_STATES.CHILDREN
    );
    await writeRootState(EXECUTION_STATES.RUNNING);
    assert.strictEqual(
      await classifyRunTreeLock(workspace, child, lock!),
      RUN_TREE_LOCK_STATES.ROOT
    );
  });

  test("the first member acquires the root's lock, later ones join, and the last to leave releases it", async () => {
    const first = await enter(childA);
    let lock = await readWorkflowLock(workspace, workflowKey);
    assert.strictEqual(lock?.runRef, runRef, "the lock names the root run");
    assert.strictEqual(lock?.hostInstanceId, identity.hostInstanceId);
    assert.deepStrictEqual(lock?.executingChildren, [childA]);
    assert.strictEqual(first.lease.ownerToken, lock?.ownerToken);

    const second = await enter(childB);
    assert.strictEqual(second.lease.ownerToken, first.lease.ownerToken);
    lock = await readWorkflowLock(workspace, workflowKey);
    assert.deepStrictEqual(lock?.executingChildren, [childA, childB]);

    await first.leave();
    lock = await readWorkflowLock(workspace, workflowKey);
    assert.deepStrictEqual(lock?.executingChildren, [childB]);
    assert.deepStrictEqual(hosts.memberPaths(workspace, root), [childB]);

    await second.leave();
    await second.leave();
    assert.strictEqual(await readWorkflowLock(workspace, workflowKey), null);
    assert.deepStrictEqual(hosts.memberPaths(workspace, root), []);

    // A later continue acquires a fresh lock.
    const third = await enter(childA);
    assert.notStrictEqual(third.lease.ownerToken, first.lease.ownerToken);
    await third.leave();
    assert.strictEqual(await readWorkflowLock(workspace, workflowKey), null);
  });

  test("a member that is already running is refused", async () => {
    await enter(childA);
    await assert.rejects(enter(childA), /already running/);
    assert.deepStrictEqual(
      (await readWorkflowLock(workspace, workflowKey))?.executingChildren,
      [childA]
    );
  });

  test("a direct continue is refused while the root executes, in this process or another (Q6)", async () => {
    rootInFlight = true;
    await assert.rejects(enter(childA), {
      message: PARENT_RUN_RUNNING_MESSAGE,
    });
    assert.strictEqual(await readWorkflowLock(workspace, workflowKey), null);

    rootInFlight = false;
    await writeRootState(EXECUTION_STATES.RUNNING);
    const owner = await foreignLock({ executingChildren: [childB] });
    try {
      await assert.rejects(enter(childA), {
        message: PARENT_RUN_RUNNING_MESSAGE,
      });
      assert.strictEqual(
        (await readWorkflowLock(workspace, workflowKey))?.ownerToken,
        owner,
        "the root's lock is untouched"
      );
    } finally {
      await WorkflowLockManager.releaseLock(workspace, workflowKey, owner);
    }
  });

  test("another process's direct continue or another run of the lineage refuses the host", async () => {
    const owner = await foreignLock({ executingChildren: [childB] });
    try {
      await assert.rejects(enter(childA), {
        message: SUB_WORKFLOW_RUNNING_MESSAGE,
      });
    } finally {
      await WorkflowLockManager.releaseLock(workspace, workflowKey, owner);
    }
    const other = await foreignLock({
      runRef: "run-2026-12-02T00-00-00-000Z" as RunRef,
    });
    try {
      await assert.rejects(
        enter(childA),
        /Another run in this workflow lineage is executing/
      );
    } finally {
      await WorkflowLockManager.releaseLock(workspace, workflowKey, other);
    }
  });

  test("a member on the branch of a running one is refused, above or below it", async () => {
    await enter(childA);
    await assert.rejects(enter(grandchildOfA), {
      message: RELATED_SUB_WORKFLOW_RUNNING_MESSAGE,
    });
    // An unrelated sibling still joins the lease.
    await enter(childB);
    assert.deepStrictEqual(
      (await readWorkflowLock(workspace, workflowKey))?.executingChildren,
      [childA, childB]
    );
    for (const membership of memberships.splice(0)) await membership.leave();

    await enter(grandchildOfA);
    await assert.rejects(enter(childA), {
      message: RELATED_SUB_WORKFLOW_RUNNING_MESSAGE,
    });
    assert.deepStrictEqual(
      (await readWorkflowLock(workspace, workflowKey))?.executingChildren,
      [grandchildOfA]
    );
  });

  test("a stop naming an ancestor of a running member stops that member", async () => {
    const nested = new RecordingMember();
    const sibling = new RecordingMember();
    const membership = await enter(grandchildOfA, nested);
    await enter(childB, sibling);

    // In process, as the dashboard's Stop of the shown child.
    assert.strictEqual(
      await hosts.stopChild(workspace, { ...root, child: childA }),
      true
    );
    assert.deepStrictEqual([nested.stops, sibling.stops], [1, 0]);
    assert.deepStrictEqual(nested.stoppedChildren, []);

    // Across processes, as a targeted stop request.
    const { ownerToken } = membership.lease;
    await writeWorkflowStopRequest(
      workspace,
      workflowKey,
      ownerToken,
      "ancestor",
      childA
    );
    await hosts.pollStopRequests();
    assert.deepStrictEqual([nested.stops, sibling.stops], [2, 0]);
    assert.strictEqual(
      await readWorkflowStopRequest(workspace, workflowKey, ownerToken),
      undefined
    );
  });

  test("a failed run still releases the lock when its member leaves", async () => {
    const run = async () => {
      const membership = await enter(childA);
      try {
        throw new Error("the child failed to start");
      } finally {
        await membership.leave();
      }
    };
    await assert.rejects(run(), /failed to start/);
    assert.strictEqual(await readWorkflowLock(workspace, workflowKey), null);
  });

  test("a targeted stop request stops only the named member or its descendant; an untargeted one stops the tree", async () => {
    const a = new RecordingMember();
    const b = new RecordingMember();
    const membership = await enter(childA, a);
    await enter(childB, b);
    const { ownerToken } = membership.lease;

    await writeWorkflowStopRequest(
      workspace,
      workflowKey,
      ownerToken,
      "one",
      childA
    );
    await hosts.pollStopRequests();
    assert.deepStrictEqual([a.stops, b.stops], [1, 0]);
    assert.strictEqual(
      await readWorkflowStopRequest(workspace, workflowKey, ownerToken),
      undefined,
      "the request was consumed"
    );

    await writeWorkflowStopRequest(
      workspace,
      workflowKey,
      ownerToken,
      "descendant",
      grandchildOfA
    );
    await hosts.pollStopRequests();
    assert.deepStrictEqual(a.stoppedChildren, [[grandchildOfA[1]]]);
    assert.strictEqual(b.stoppedChildren.length, 0);

    await writeWorkflowStopRequest(workspace, workflowKey, ownerToken, "tree");
    await hosts.pollStopRequests();
    assert.deepStrictEqual([a.stops, b.stops], [2, 1]);

    // In process, a Stop of the child's address routes through its host.
    assert.strictEqual(
      await hosts.stopChild(workspace, { ...root, child: childB }),
      true
    );
    assert.strictEqual(b.stops, 2);
    assert.strictEqual(
      await hosts.stopChild(workspace, {
        ...root,
        child: [{ segment: "p9", attempt: 1 }],
      }),
      false
    );
  });

  test("isTreeExecuting counts this process's members and a foreign lock's executing children under an idle root", async () => {
    const childAddress = { ...root, child: childA };
    const sibling = { ...root, child: childB };
    const grandchild = { ...root, child: grandchildOfA };
    assert.strictEqual(
      await isTreeExecuting(workspace, root, { hosts }),
      false
    );

    const membership = await enter(childA);
    const options = { hosts, observer: identity };
    assert.strictEqual(await isTreeExecuting(workspace, root, options), true);
    assert.strictEqual(
      await isTreeExecuting(workspace, childAddress, options),
      true
    );
    assert.strictEqual(
      await isTreeExecuting(workspace, grandchild, options),
      true,
      "a descendant of a running child"
    );
    assert.strictEqual(
      await isTreeExecuting(workspace, sibling, options),
      false,
      "an unrelated sibling"
    );
    // The host's own lock is self-owned: without the hosts it proves nothing.
    assert.strictEqual(
      await isTreeExecuting(workspace, root, { observer: identity }),
      false
    );
    await membership.leave();

    const owner = await foreignLock({ executingChildren: [grandchildOfA] });
    try {
      assert.strictEqual(
        await classifyRunTreeLock(
          workspace,
          root,
          (await readWorkflowLock(workspace, workflowKey)) ?? undefined
        ),
        RUN_TREE_LOCK_STATES.CHILDREN
      );
      const foreign = { observer: identity };
      assert.strictEqual(await isTreeExecuting(workspace, root, foreign), true);
      assert.strictEqual(
        await isTreeExecuting(workspace, childAddress, foreign),
        true,
        "an ancestor of a running child"
      );
      assert.strictEqual(
        await isTreeExecuting(workspace, sibling, foreign),
        false
      );
    } finally {
      await WorkflowLockManager.releaseLock(workspace, workflowKey, owner);
    }
  });
});
