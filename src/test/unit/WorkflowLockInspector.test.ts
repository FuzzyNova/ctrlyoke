import * as assert from "assert";
import { suite, test } from "mocha";
import {
  RUNNER_IDS,
  WORKFLOW_LOCK_LIVENESS,
  WORKFLOW_LOCK_LOCALITIES,
  type RunnerId,
  type WorkflowLockLocality,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  RunnerHostIdentity,
  WorkflowKey,
  WorkflowRunnerLock,
} from "../../types/CtrlYokeTypes";
import {
  inspectWorkflowLockOwnership,
  isActiveLock,
  isExternalOwnedLock,
  isSelfOwnedLock,
  executingChildPaths,
  lockCovers,
  type WorkflowLockInspection,
} from "../../utils/WorkflowLockInspector";
import {
  isOwnerStale,
  parseReplacedHostInstanceId,
  REPLACED_HOST_INSTANCE_ID_ENV,
  takeReplacedHostInstanceId,
} from "../../utils/LockSafetyPrimitives";

const NOW = 100_000;

interface LockCase {
  name: string;
  lock: unknown;
  observer: RunnerHostIdentity;
  expected: {
    liveness: WorkflowLockInspection["liveness"];
    locality?: WorkflowLockLocality;
    diagnostic?: boolean;
  };
}

function makeObserver(
  runner: RunnerId = RUNNER_IDS.VSCODE,
  overrides: Partial<RunnerHostIdentity> = {}
): RunnerHostIdentity {
  return {
    runner,
    hostInstanceId: "observer-host",
    pid: 101,
    ...overrides,
  };
}

function makeLock(
  overrides: Partial<WorkflowRunnerLock> = {}
): WorkflowRunnerLock {
  return {
    schemaVersion: 2,
    workflowKey: "workflow-key" as WorkflowKey,
    runRef: "run-2026-08-28T00-00-00-000Z" as RunRef,
    runner: RUNNER_IDS.VSCODE,
    pid: 101,
    hostInstanceId: "observer-host",
    executionInstanceId: "execution-id",
    ownerToken: "owner-token",
    startedAt: NOW - 1_000,
    lastHeartbeat: NOW,
    ...overrides,
  };
}

function inspect(
  lock: unknown,
  observer: RunnerHostIdentity,
  onIdentityDiagnostic?: () => void
) {
  return inspectWorkflowLockOwnership(lock, observer, {
    now: () => NOW,
    isProcessAlive: (pid) => pid !== 999,
    onIdentityDiagnostic,
  });
}

suite("WorkflowLockInspector ownership classification", () => {
  test("without a replacement identity, same-process locks keep existing liveness", () => {
    assert.strictEqual(
      isOwnerStale(process.pid, NOW, NOW, () => true, "replaced-host"),
      false
    );
  });

  test("reads the replacement identity once and removes it from the environment", () => {
    const replacedHost = "6e4e49a1-671a-42d4-8f03-5309415ec948";
    const environment: NodeJS.ProcessEnv = {
      [REPLACED_HOST_INSTANCE_ID_ENV]: replacedHost,
    };
    assert.strictEqual(takeReplacedHostInstanceId(environment), replacedHost);
    assert.strictEqual(environment[REPLACED_HOST_INSTANCE_ID_ENV], undefined);
    environment[REPLACED_HOST_INSTANCE_ID_ENV] = "later-host";
    assert.strictEqual(takeReplacedHostInstanceId(environment), replacedHost);
    assert.strictEqual(
      environment[REPLACED_HOST_INSTANCE_ID_ENV],
      "later-host"
    );
  });

  test("treats malformed inherited host IDs as absent", () => {
    assert.strictEqual(parseReplacedHostInstanceId("not-a-host-id"), undefined);
    assert.strictEqual(parseReplacedHostInstanceId("  "), undefined);
  });

  test("only the matching old host and this PID is stale", () => {
    const replacedHost = "6e4e49a1-671a-42d4-8f03-5309415ec948";
    const observer = makeObserver(RUNNER_IDS.CLI, {
      hostInstanceId: "new-host",
      pid: process.pid,
    });
    const replaced = makeLock({
      runner: RUNNER_IDS.CLI,
      hostInstanceId: replacedHost,
      pid: process.pid,
    });
    assert.strictEqual(
      inspect(replaced, observer).liveness,
      WORKFLOW_LOCK_LIVENESS.STALE
    );
    assert.strictEqual(
      inspect({ ...replaced, hostInstanceId: "other-host" }, observer).liveness,
      WORKFLOW_LOCK_LIVENESS.ACTIVE
    );
    assert.strictEqual(
      inspect({ ...replaced, pid: process.pid + 1 }, observer).liveness,
      WORKFLOW_LOCK_LIVENESS.ACTIVE
    );
  });

  test("does not reclaim a lock written by a newer ctrlyoke", () => {
    const newer = {
      ...makeLock({
        pid: process.pid,
        hostInstanceId: "6e4e49a1-671a-42d4-8f03-5309415ec948",
      }),
      schemaVersion: 999,
    };
    assert.strictEqual(
      inspect(newer, makeObserver(RUNNER_IDS.CLI, { pid: process.pid }))
        .liveness,
      WORKFLOW_LOCK_LIVENESS.ACTIVE
    );
  });

  const cases: LockCase[] = [
    {
      name: "no file",
      lock: null,
      observer: makeObserver(),
      expected: { liveness: WORKFLOW_LOCK_LIVENESS.ABSENT },
    },
    {
      name: "unreadable or invalid file",
      lock: { not: "a runner lock" },
      observer: makeObserver(),
      expected: { liveness: WORKFLOW_LOCK_LIVENESS.ABSENT },
    },
    {
      name: "dead PID",
      lock: makeLock({ pid: 999 }),
      observer: makeObserver(),
      expected: { liveness: WORKFLOW_LOCK_LIVENESS.STALE },
    },
    {
      name: "expired heartbeat",
      lock: makeLock({ lastHeartbeat: NOW - 30_001 }),
      observer: makeObserver(),
      expected: { liveness: WORKFLOW_LOCK_LIVENESS.STALE },
    },
    {
      name: "same VS Code host and PID",
      lock: makeLock({ runner: RUNNER_IDS.VSCODE }),
      observer: makeObserver(RUNNER_IDS.VSCODE),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.SELF,
      },
    },
    {
      name: "same CLI host and PID",
      lock: makeLock({ runner: RUNNER_IDS.CLI }),
      observer: makeObserver(RUNNER_IDS.CLI),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.SELF,
      },
    },
    {
      name: "different live VS Code host and PID",
      lock: makeLock({
        runner: RUNNER_IDS.VSCODE,
        hostInstanceId: "sibling-vscode-host",
        pid: 202,
      }),
      observer: makeObserver(RUNNER_IDS.VSCODE),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.EXTERNAL,
      },
    },
    {
      name: "CLI lock observed by VS Code",
      lock: makeLock({
        runner: RUNNER_IDS.CLI,
        hostInstanceId: "cli-host",
        pid: 202,
      }),
      observer: makeObserver(RUNNER_IDS.VSCODE),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.EXTERNAL,
      },
    },
    {
      name: "VS Code lock observed by CLI",
      lock: makeLock({
        runner: RUNNER_IDS.VSCODE,
        hostInstanceId: "vscode-host",
        pid: 202,
      }),
      observer: makeObserver(RUNNER_IDS.CLI),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.EXTERNAL,
      },
    },
    {
      name: "server lock observed by VS Code",
      lock: makeLock({
        runner: RUNNER_IDS.SERVER,
        hostInstanceId: "server-host",
        pid: 202,
      }),
      observer: makeObserver(RUNNER_IDS.VSCODE),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.EXTERNAL,
      },
    },
    {
      name: "server lock observed by CLI",
      lock: makeLock({
        runner: RUNNER_IDS.SERVER,
        hostInstanceId: "server-host",
        pid: 202,
      }),
      observer: makeObserver(RUNNER_IDS.CLI),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.EXTERNAL,
      },
    },
    {
      name: "same server host and PID",
      lock: makeLock({ runner: RUNNER_IDS.SERVER }),
      observer: makeObserver(RUNNER_IDS.SERVER),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.SELF,
      },
    },
    {
      name: "unknown runner label",
      lock: { ...makeLock(), runner: "daemon" },
      observer: makeObserver(),
      expected: { liveness: WORKFLOW_LOCK_LIVENESS.ABSENT },
    },
    {
      name: "same host ID with a contradictory PID",
      lock: makeLock({ pid: 202 }),
      observer: makeObserver(),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.INDETERMINATE,
        diagnostic: true,
      },
    },
    {
      name: "different host IDs with the same PID",
      lock: makeLock({ hostInstanceId: "other-host" }),
      observer: makeObserver(),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.INDETERMINATE,
        diagnostic: true,
      },
    },
    {
      name: "legacy lock with observer PID",
      lock: makeLock({
        hostInstanceId: undefined,
        executionInstanceId: undefined,
      }),
      observer: makeObserver(),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.SELF,
      },
    },
    {
      name: "legacy live lock with a different PID",
      lock: makeLock({
        hostInstanceId: undefined,
        executionInstanceId: undefined,
        pid: 202,
      }),
      observer: makeObserver(),
      expected: {
        liveness: WORKFLOW_LOCK_LIVENESS.ACTIVE,
        locality: WORKFLOW_LOCK_LOCALITIES.INDETERMINATE,
        diagnostic: true,
      },
    },
  ];

  for (const lockCase of cases) {
    test(lockCase.name, () => {
      let diagnosticCount = 0;
      const result = inspect(
        lockCase.lock,
        lockCase.observer,
        () => diagnosticCount++
      );

      assert.strictEqual(result.liveness, lockCase.expected.liveness);
      if (result.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) {
        assert.strictEqual(result.locality, lockCase.expected.locality);
      }
      assert.strictEqual(
        diagnosticCount > 0,
        lockCase.expected.diagnostic ?? false
      );
    });
  }

  test("type guards identify active locality without policy flags", () => {
    const self = inspect(makeLock(), makeObserver());
    const external = inspect(
      makeLock({ hostInstanceId: "other-host", pid: 202 }),
      makeObserver()
    );
    const stale = inspect(makeLock({ pid: 999 }), makeObserver());

    assert.ok(isActiveLock(self));
    assert.ok(isSelfOwnedLock(self));
    assert.ok(!isExternalOwnedLock(self));
    assert.ok(isActiveLock(external));
    assert.ok(isExternalOwnedLock(external));
    assert.ok(!isSelfOwnedLock(external));
    assert.ok(!isActiveLock(stale));
  });

  test("a replacement owner token rejects the old inspection proof", () => {
    const observer = makeObserver();
    const firstLock = makeLock({ ownerToken: "first-owner" });
    const replacementLock = makeLock({ ownerToken: "replacement-owner" });
    const firstInspection = inspect(firstLock, observer);
    const replacementInspection = inspect(replacementLock, observer);

    assert.ok(isSelfOwnedLock(firstInspection));
    assert.ok(isSelfOwnedLock(replacementInspection));
    assert.notStrictEqual(
      firstInspection.lock.ownerToken,
      replacementInspection.lock.ownerToken
    );
    assert.strictEqual(
      replacementInspection.lock.ownerToken,
      replacementLock.ownerToken
    );
  });
});

suite("lockCovers", () => {
  const key = "wf" as WorkflowKey;
  const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
  const other = "run-2026-01-02T00-00-00-000Z" as RunRef;
  const child = [{ segment: "step-a", attempt: 1 }] as const;
  const lock = (
    executingChildren?: WorkflowRunnerLock["executingChildren"]
  ) => ({
    workflowKey: key,
    runRef,
    ...(executingChildren ? { executingChildren } : {}),
  });

  test("the root run is covered by a matching lock only", () => {
    assert.strictEqual(lockCovers(lock(), { workflowKey: key, runRef }), true);
    assert.strictEqual(
      lockCovers(lock(), { workflowKey: key, runRef: other }),
      false
    );
    assert.strictEqual(
      lockCovers(lock(), { workflowKey: "x" as WorkflowKey, runRef }),
      false
    );
  });

  test("a child is covered only when registered as executing", () => {
    const address = { workflowKey: key, runRef, child };
    assert.strictEqual(lockCovers(lock(), address), false);
    assert.strictEqual(lockCovers(lock([[...child]]), address), true);
    assert.strictEqual(
      lockCovers(lock([[{ segment: "step-a", attempt: 2 }]]), address),
      false
    );
    assert.strictEqual(
      lockCovers(lock([[{ segment: "bad/seg", attempt: 1 }]]), address),
      false
    );
    assert.strictEqual(
      lockCovers(lock([[...child]]), { ...address, runRef: other }),
      false
    );
  });
});

suite("WorkflowLockInspector executingChildren", () => {
  const observer = makeObserver();

  test("locks with and without the field are valid and keep it", () => {
    const plain = inspect(makeLock(), observer);
    assert.strictEqual(plain.liveness, WORKFLOW_LOCK_LIVENESS.ACTIVE);
    const children = [[{ segment: "step-a", attempt: 1 }]];
    const withChildren = inspect(
      makeLock({ executingChildren: children }),
      observer
    );
    assert.strictEqual(withChildren.liveness, WORKFLOW_LOCK_LIVENESS.ACTIVE);
    assert.deepStrictEqual(
      withChildren.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE &&
        withChildren.lock.executingChildren,
      children
    );
  });

  test("a non-array field leaves the lock live and reads as no executing children", () => {
    const bad = inspect(
      { ...makeLock(), executingChildren: "step-a#1" },
      observer
    );
    assert.strictEqual(bad.liveness, WORKFLOW_LOCK_LIVENESS.ACTIVE);
    assert.ok(bad.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE);
    const lock = bad.lock;
    assert.deepStrictEqual(executingChildPaths(lock), []);
    assert.strictEqual(
      lockCovers(lock, {
        workflowKey: lock.workflowKey,
        runRef: lock.runRef,
        child: [{ segment: "step-a", attempt: 1 }],
      }),
      false
    );
  });
});
