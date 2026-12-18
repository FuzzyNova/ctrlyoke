import { suite, teardown, test } from "mocha";
import * as assert from "assert";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { WorkflowInstanceRegistry } from "../../core/orchestration/WorkflowInstanceRegistry";
import { WorkflowActivityTracker } from "../../core/orchestration/WorkflowActivityTracker";
import { TestWorkflowInstanceRegistryHost } from "../helpers/workflowInstanceRegistryHost";
import {
  EXECUTION_STATES,
  HEADLESS_APPROVAL_POLICIES,
  DERIVED_NOTIFICATION_EVENTS,
  HOOK_EVENT_NAMES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type { HookArtifact } from "../../core/notifications/NotificationEventFactory";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import type {
  QueueState,
  RunRef,
  WorkflowKey,
  WorkflowSummary,
} from "../../types/CtrlYokeTypes";

class TestWorkflowInstance extends WorkflowInstance {
  public override handleHookArtifact = super.handleHookArtifact;
  public override requestHeadlessApproval = super.requestHeadlessApproval;
  public override notifyExecutionCycleStarted = super
    .notifyExecutionCycleStarted;
}

function fakeInstance(
  id: string,
  workflowKey: string,
  status: QueueState["status"]
): WorkflowInstance {
  const instance = Object.create(
    WorkflowInstance.prototype
  ) as WorkflowInstance;
  Object.defineProperty(instance, "id", { value: id, writable: true });
  instance.getQueueState = () =>
    ({
      workflowKey: workflowKey as never,
      status,
      stopped: false,
      currentIndex: 0,
      steps: [],
      parallelGroups: [],
      results: [],
      completedIndices: new Set<string>(),
      totalPausedDuration: 0,
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 1,
    }) as QueueState;
  return instance;
}

/**
 * Every registry a case builds subscribes to `ChildDefinitionTransaction`
 * commits, a process-wide listener set, so each is disposed after its case.
 */
const builtRegistries: WorkflowInstanceRegistry[] = [];

class DisposedRegistry extends WorkflowInstanceRegistry {
  constructor(...args: ConstructorParameters<typeof WorkflowInstanceRegistry>) {
    super(...args);
    builtRegistries.push(this);
  }
}

suite("WorkflowInstanceRegistry", () => {
  teardown(() => {
    for (const registry of builtRegistries.splice(0)) registry.dispose();
  });

  test("reports changed view addresses once per navigation", () => {
    const host = new TestWorkflowInstanceRegistryHost();
    const changed: string[] = [];
    const registry = new DisposedRegistry(
      Object.assign(host, {
        viewAddressChanged: (clientId: string) => changed.push(clientId),
      })
    );
    const address = {
      workflowKey: "lineage-a" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-a" as RunRef,
    } as const;
    registry.setViewAddress("client-a", address);
    registry.setViewAddress("client-a", { ...address });
    registry.setViewAddress("client-a", {
      ...address,
      runRef: "run-b" as RunRef,
    });
    assert.deepStrictEqual(changed, ["client-a", "client-a"]);
  });

  test("passes its launcher to externally created instances without viewing them", () => {
    let hasLauncher = false;
    const registry = new DisposedRegistry(
      new TestWorkflowInstanceRegistryHost(),
      (...args) => {
        hasLauncher = !!args[18]?.subWorkflowHost;
        return new WorkflowInstance(...args);
      }
    );
    const instance = registry.createExternalWorkflowInstance();
    assert.ok(hasLauncher);
    assert.strictEqual(registry.getViewedWorkflowId("panel"), null);
    assert.strictEqual(registry.getInstances().get(instance.id), instance);
    instance.dispose();
  });

  test("keeps a client's viewer and address registries synchronized", () => {
    const registry = new DisposedRegistry(
      new TestWorkflowInstanceRegistryHost()
    );
    const instance = fakeInstance(
      "instance-a",
      "lineage-a",
      EXECUTION_STATES.IDLE
    );
    registry.getInstances().set(instance.id, instance);
    registry.registerClient("client-a");

    registry.setViewedWorkflowId("client-a", instance.id);
    assert.deepStrictEqual(
      registry.getViewedWorkflowId("client-a"),
      instance.id
    );
    assert.deepStrictEqual(registry.getViewAddressRegistry().get("client-a"), {
      workflowKey: "lineage-a",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });

    registry.setViewedWorkflowId("client-a", null);
    assert.strictEqual(registry.getViewedWorkflowId("client-a"), null);
    assert.strictEqual(registry.getViewAddressRegistry().get("client-a"), null);
  });

  test("keeps a cancelling instance registered after its last client leaves", () => {
    const registry = new DisposedRegistry(
      new TestWorkflowInstanceRegistryHost()
    );
    const instance = fakeInstance(
      "cancelling-instance",
      "lineage-a",
      EXECUTION_STATES.CANCELLING
    );
    let disposed = false;
    instance.dispose = () => {
      disposed = true;
    };
    registry.getInstances().set(instance.id, instance);
    registry.registerClient("client-a");
    registry.setViewedWorkflowId("client-a", instance.id);

    registry.unregisterClient("client-a");

    assert.strictEqual(registry.getInstances().get(instance.id), instance);
    assert.strictEqual(disposed, false);
  });

  test("reuses a cancelling instance when creating its workflow again", async () => {
    const host = new TestWorkflowInstanceRegistryHost();
    const registry = new DisposedRegistry(host);
    const instance = fakeInstance(
      "cancelling-instance",
      "lineage-a",
      EXECUTION_STATES.CANCELLING
    );
    Object.defineProperty(instance, "filePath", { value: "workflow.md" });
    let disposed = false;
    instance.dispose = () => {
      disposed = true;
    };
    registry.getInstances().set(instance.id, instance);

    const result = await registry.createWorkflow("workflow.md");

    assert.strictEqual(result, instance);
    assert.strictEqual(registry.getInstances().get(instance.id), instance);
    assert.strictEqual(disposed, false);
  });

  test("adopts the instance's new lineage identity for its bound clients", () => {
    const registry = new DisposedRegistry(
      new TestWorkflowInstanceRegistryHost()
    );
    const instance = fakeInstance(
      "instance-a",
      "lineage-a",
      EXECUTION_STATES.IDLE
    );
    registry.getInstances().set(instance.id, instance);
    registry.registerClient("client-a");
    registry.setViewedWorkflowId("client-a", instance.id);

    registry.adoptInstanceLineageAddress(instance, {
      workflowKey: "lineage-b" as never,
      runRef: "run-a" as never,
      status: EXECUTION_STATES.IDLE,
      stopped: false,
      currentIndex: 0,
      steps: [],
      parallelGroups: [],
      results: [],
      completedIndices: new Set<string>(),
      totalPausedDuration: 0,
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 1,
    } as QueueState);

    assert.deepStrictEqual(registry.getViewAddressRegistry().get("client-a"), {
      workflowKey: "lineage-b",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-a",
    });
  });

  test("chooses an executing resident over an idle or retired duplicate", () => {
    const registry = new DisposedRegistry(
      new TestWorkflowInstanceRegistryHost()
    );
    const live = fakeInstance(
      "live-instance",
      "lineage-a",
      EXECUTION_STATES.IDLE
    );
    const retired = fakeInstance(
      "retired-instance",
      "lineage-a",
      EXECUTION_STATES.RUNNING
    );
    registry.getInstances().set(live.id, live);
    registry.getRetiredInstances().set(retired.id, retired);

    assert.strictEqual(
      registry.findInstanceForLineage("lineage-a" as never),
      retired
    );
  });

  test("retiring and promoting an instance keep the registries disjoint", () => {
    const registry = new DisposedRegistry(
      new TestWorkflowInstanceRegistryHost()
    );
    const instance = fakeInstance(
      "instance-a",
      "lineage-a",
      EXECUTION_STATES.IDLE
    );
    registry.getRetiredInstances().set(instance.id, instance);

    assert.strictEqual(registry.promoteInstanceToLive(instance), true);
    assert.strictEqual(registry.getInstances().get(instance.id), instance);
    assert.strictEqual(registry.getRetiredInstances().has(instance.id), false);
  });
  test("reports a client's navigation, not a re-bind to the same view, for status bar acknowledgement", () => {
    const host = new TestWorkflowInstanceRegistryHost();
    const registry = new DisposedRegistry(host);
    const instance = fakeInstance(
      "instance-a",
      "lineage-a",
      EXECUTION_STATES.ERROR
    );
    registry.getInstances().set(instance.id, instance);
    registry.registerClient("client-a");

    registry.setViewedWorkflowId("client-a", instance.id);
    registry.setViewedWorkflowId("client-a", instance.id);
    assert.deepStrictEqual(host.acknowledged, [
      {
        workflowId: instance.id,
        address: {
          workflowKey: "lineage-a",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
      },
    ]);

    const runAddress = {
      workflowKey: "lineage-a" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1" as RunRef,
    } as const;
    registry.setViewAddress("client-a", runAddress);
    registry.setViewAddress("client-a", { ...runAddress });
    assert.strictEqual(host.acknowledged.length, 2);
    assert.deepStrictEqual(host.acknowledged[1], {
      workflowId: null,
      address: runAddress,
    });
    assert.deepStrictEqual(
      registry.getViewAddressRegistry().get("client-a"),
      runAddress
    );
  });

  test("acknowledges an opened history run adopted while loading a fresh instance", () => {
    const host = new TestWorkflowInstanceRegistryHost();
    const tracker = new WorkflowActivityTracker(() => {});
    host.acknowledgeWorkflowView = (workflowId, address) => {
      host.acknowledged.push({ workflowId, address });
      tracker.acknowledgeView(workflowId, address);
    };
    const registry = new DisposedRegistry(host);
    const failedAddress = {
      workflowKey: "failed-lineage" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "failed-run" as RunRef,
    } as const;
    tracker.observe({
      id: "failed-instance",
      workflowKey: failedAddress.workflowKey,
      runRef: failedAddress.runRef,
      workflowName: "Failed run",
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      totalSteps: 1,
    });
    tracker.observe({
      id: "failed-instance",
      workflowKey: failedAddress.workflowKey,
      runRef: failedAddress.runRef,
      workflowName: "Failed run",
      executionState: EXECUTION_STATES.ERROR,
      currentStep: 1,
      totalSteps: 1,
    });

    const historyAddress = {
      workflowKey: "history-lineage" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "history-run" as RunRef,
    } as const;
    let loadedState: QueueState = {
      workflowKey: undefined,
      runRef: undefined,
      status: EXECUTION_STATES.IDLE,
      stopped: false,
      currentIndex: 0,
      steps: [],
      parallelGroups: [],
      results: [],
      completedIndices: new Set<string>(),
      totalPausedDuration: 0,
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 1,
    } as QueueState;
    const instance = Object.create(
      WorkflowInstance.prototype
    ) as WorkflowInstance;
    Object.defineProperty(instance, "id", { value: "fresh-instance" });
    instance.getQueueState = () => loadedState;
    registry.getInstances().set(instance.id, instance);
    registry.registerClient("client-a");

    // loadFreshInstanceAndReplay binds the new instance before loadWorkingFile;
    // the load's state event then adopts its lineage/run address. deliverRunView
    // subsequently calls setViewAddress with that same address.
    registry.setViewedWorkflowId("client-a", instance.id);
    loadedState = {
      ...loadedState,
      workflowKey: historyAddress.workflowKey,
      runRef: historyAddress.runRef,
    };
    registry.adoptInstanceLineageAddress(instance, loadedState);
    registry.setViewAddress("client-a", historyAddress);

    assert.deepStrictEqual(
      tracker.buildSummary([]).unseenFailures,
      [
        {
          workflowId: "failed-instance",
          workflowName: "Failed run",
          workflowKey: failedAddress.workflowKey,
          runRef: failedAddress.runRef,
        },
      ],
      "viewing a different lineage's run must not clear the failure"
    );

    registry.adoptInstanceLineageAddress(instance, {
      ...loadedState,
      workflowKey: failedAddress.workflowKey,
      runRef: failedAddress.runRef,
    });
    registry.setViewAddress("client-a", failedAddress);

    assert.deepStrictEqual(tracker.buildSummary([]).unseenFailures, []);
    tracker.dispose();
  });

  suite("findInstanceForRunAddress", () => {
    const rootKey = "lineage-root" as WorkflowKey;
    const rootRun = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const otherRun = "run-2026-01-02T00-00-00-000Z" as RunRef;
    const childAddress: ChildRunAddress = {
      workflowKey: rootKey,
      runRef: rootRun,
      child: [{ segment: "3f9c2a1b7d4e", attempt: 1 }],
    };

    function rootInstance(): WorkflowInstance {
      const instance = fakeInstance("root", rootKey, EXECUTION_STATES.RUNNING);
      instance.getRunAddress = () => ({
        workflowKey: rootKey,
        runRef: rootRun,
      });
      return instance;
    }

    /** A launcher-owned child: its queue has no lineage key, only `childRun`. */
    function childInstance(address: ChildRunAddress): WorkflowInstance {
      const instance = fakeInstance(
        "child-" + address.child.map((entry) => entry.segment).join("/"),
        undefined as never,
        EXECUTION_STATES.RUNNING
      );
      instance.getRunAddress = () => address;
      return instance;
    }

    test("finds the lineage's instance for its own top-level address only", () => {
      const registry = new DisposedRegistry(
        new TestWorkflowInstanceRegistryHost()
      );
      const root = rootInstance();
      registry.getInstances().set(root.id, root);

      assert.strictEqual(
        registry.findInstanceForRunAddress({
          workflowKey: rootKey,
          runRef: rootRun,
        }),
        root
      );
      assert.strictEqual(
        registry.findInstanceForRunAddress({
          workflowKey: rootKey,
          runRef: otherRun,
        }),
        undefined,
        "another run of the lineage is not this instance's run"
      );
    });

    test("finds a child instance by its child address, never by its root's", () => {
      const registry = new DisposedRegistry(
        new TestWorkflowInstanceRegistryHost()
      );
      const root = rootInstance();
      const child = childInstance(childAddress);
      registry.getInstances().set(root.id, root);
      registry.getInstances().set(child.id, child);

      assert.strictEqual(
        registry.findInstanceForRunAddress(childAddress),
        child
      );
      assert.strictEqual(
        registry.findInstanceForRunAddress({
          workflowKey: rootKey,
          runRef: rootRun,
        }),
        root,
        "the root address still resolves to the root, not the child"
      );
      assert.strictEqual(
        registry.findInstanceForRunAddress({
          ...childAddress,
          child: [{ segment: "3f9c2a1b7d4e", attempt: 2 }],
        }),
        undefined,
        "a different attempt is a different run"
      );
    });

    test("a child instance does not claim its root's top-level address", () => {
      const registry = new DisposedRegistry(
        new TestWorkflowInstanceRegistryHost()
      );
      const child = childInstance(childAddress);
      registry.getInstances().set(child.id, child);

      assert.strictEqual(
        registry.findInstanceForRunAddress({
          workflowKey: rootKey,
          runRef: rootRun,
        }),
        undefined
      );
      assert.strictEqual(registry.findInstanceForLineage(rootKey), undefined);
    });
  });

  suite("live adoption of committed definitions", () => {
    const rootKey = "lineage-root" as WorkflowKey;
    const rootRun = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const root: RunAddress = { workflowKey: rootKey, runRef: rootRun };
    const child = (...segments: string[]): ChildRunAddress => ({
      ...root,
      child: segments.map((segment) => ({ segment, attempt: 1 })) as never,
    });
    const stateRoot = path.join(os.tmpdir(), "ctrlyoke-registry-adopt");

    test("a commit nudges the root, the committed run and every run below it, never a sibling", async () => {
      const registry = new DisposedRegistry(
        new TestWorkflowInstanceRegistryHost()
      );
      const nudged: string[] = [];
      const runs: Record<string, RunAddress> = {
        root,
        committed: child("aaaa"),
        grandchild: child("aaaa", "bbbb"),
        greatGrandchild: child("aaaa", "bbbb", "cccc"),
        sibling: child("dddd"),
        siblingsChild: child("dddd", "bbbb"),
        otherAttempt: {
          ...root,
          child: [{ segment: "aaaa", attempt: 2 }],
        },
      };
      for (const [id, address] of Object.entries(runs)) {
        const instance = fakeInstance(id, rootKey, EXECUTION_STATES.RUNNING);
        instance.getRunAddress = () => address;
        instance.getStateRoot = () => stateRoot;
        instance.adoptDiskDefinition = async () => {
          nudged.push(id);
        };
        registry.getInstances().set(id, instance);
      }

      await ChildDefinitionTransaction.notifyCommit({
        stateRoot,
        address: runs.committed,
        root,
      });
      assert.deepStrictEqual(nudged.sort(), [
        "committed",
        "grandchild",
        "greatGrandchild",
        "root",
      ]);

      nudged.length = 0;
      await ChildDefinitionTransaction.notifyCommit({
        stateRoot,
        address: root,
        root,
      });
      assert.deepStrictEqual(
        nudged.sort(),
        Object.keys(runs).sort(),
        "a root commit reaches the whole tree"
      );
    });

    test("relays a queue's adopted root settings to the host once per adopted edit", async () => {
      const adopted: RunAddress[] = [];
      const host = Object.assign(new TestWorkflowInstanceRegistryHost(), {
        rootPropertiesAdopted: (run: RunAddress) => adopted.push(run),
      });
      const registry = new DisposedRegistry(host);
      const instance = registry.createExternalWorkflowInstance();
      const address = child("aaaa");
      instance.getRunAddress = () => address;
      const dir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-registry-adopt-")
      );
      try {
        const workingFilePath = path.join(dir, "workflow.json");
        const steps = [{ prompt: "one" }];
        instance.promptQueue.loadPrompts(
          { model: "a", steps },
          workingFilePath
        );
        const write = (body: Record<string, unknown>) =>
          fs.writeFile(workingFilePath, JSON.stringify(body), "utf8");
        await write({ model: "b", steps, definitionRevision: 2 });
        await instance.promptQueue.mergeStepsFromDisk();
        await instance.promptQueue.mergeStepsFromDisk();
        assert.deepStrictEqual(adopted, [address]);

        await write({ model: "b", steps, definitionRevision: 3 });
        await instance.promptQueue.mergeStepsFromDisk();
        assert.deepStrictEqual(
          adopted,
          [address],
          "a newer revision that changes no setting is not an adopted edit"
        );
      } finally {
        instance.dispose();
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  });

  suite("launcher-owned sub-workflow children", () => {
    const rootKey = "lineage-root" as WorkflowKey;
    const rootRun = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const childAddress: ChildRunAddress = {
      workflowKey: rootKey,
      runRef: rootRun,
      child: [{ segment: "3f9c2a1b7d4e", attempt: 1 }],
    };

    function build(host = new TestWorkflowInstanceRegistryHost()) {
      const added: string[] = [];
      const updated: WorkflowSummary[] = [];
      host.dashboardBroadcast.notifyWorkflowAdded = (summary) => {
        added.push(summary.id);
      };
      host.dashboardBroadcast.notifyWorkflowSummaryUpdated = (summary) => {
        updated.push(summary);
      };
      const created: TestWorkflowInstance[] = [];
      const registry = new DisposedRegistry(host, (...args) => {
        const instance = new TestWorkflowInstance(...args);
        created.push(instance);
        return instance;
      });
      registry.createExternalWorkflowInstance();
      const root = created[0];
      const rootState = root.promptQueue.getState.bind(root.promptQueue);
      root.promptQueue.getState = () => ({
        ...rootState(),
        workflowKey: rootKey,
        runRef: rootRun,
      });
      registry.createLauncherOwnedInstance({
        concurrent: false,
        ancestorPaths: [],
      });
      const child = created[1];
      const setChildStatus = (status: QueueState["status"]) => {
        const base = child.promptQueue.getState.bind(child.promptQueue);
        child.promptQueue.getState = () => ({
          ...base(),
          status,
          childRun: childAddress,
        });
        // Any queue change publishes the state the handler reads.
        child.promptQueue.setWorkflowName("child");
      };
      return { registry, root, child, added, updated, setChildStatus };
    }

    test("announces no row for a child and folds its need onto the root's summary", () => {
      const { root, child, added, updated, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.PAUSED);
        assert.ok(!added.includes(child.id), "no WORKFLOW_ADDED for a child");
        assert.ok(
          !updated.some((summary) => summary.id === child.id),
          "no dropdown summary for a child"
        );
        const rootUpdate = updated.filter((summary) => summary.id === root.id);
        assert.deepStrictEqual(rootUpdate.at(-1)?.descendantAttention, {
          state: EXECUTION_STATES.PAUSED,
          awaitingInput: false,
        });
        assert.deepStrictEqual(root.getSummary().descendantAttention, {
          state: EXECUTION_STATES.PAUSED,
          awaitingInput: false,
        });

        // The need clears when the child settles quietly.
        setChildStatus(EXECUTION_STATES.COMPLETED);
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    function hookArtifact(
      workflowId: string,
      hookEvent: HookArtifact["hookEvent"]
    ): HookArtifact {
      return {
        runId: "run",
        timestamp: Date.now(),
        workflowId,
        workflowName: "child",
        promptIndex: 0,
        promptName: "step",
        hookEvent,
        nativeHookEvent: hookEvent,
        harnessId: "claude-cli",
        rawHookData: {},
      };
    }

    test("retains a failed child after it retires", () => {
      const { registry, root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.ERROR);
        registry.releaseLauncherOwnedInstance(child);
        assert.strictEqual(
          root.getSummary().descendantAttention?.state,
          EXECUTION_STATES.ERROR
        );
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("the fold itself shows nothing while the root is in error", () => {
      const { root, child, setChildStatus } = build();
      try {
        const base = root.promptQueue.getState.bind(root.promptQueue);
        root.promptQueue.getState = () => ({
          ...base(),
          status: EXECUTION_STATES.ERROR,
        });
        // A live paused child would otherwise show; the root's own error wins.
        setChildStatus(EXECUTION_STATES.PAUSED);
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("a retired failure is cleared, and the summary pushed, when the root starts its next cycle", () => {
      const { registry, root, child, updated, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.ERROR);
        registry.releaseLauncherOwnedInstance(child);
        assert.strictEqual(
          root.getSummary().descendantAttention?.state,
          EXECUTION_STATES.ERROR
        );
        updated.length = 0;

        root.notifyExecutionCycleStarted();

        assert.strictEqual(root.getSummary().descendantAttention, undefined);
        const push = updated.filter((summary) => summary.id === root.id).at(-1);
        assert.ok(push, "the root's summary was pushed");
        assert.strictEqual(push.descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    for (const [name, forget, observesSuccessor] of [
      [
        "retiring the root",
        (registry: WorkflowInstanceRegistry, root: WorkflowInstance) =>
          registry.retireWorkflow(root.id),
        true,
      ],
      [
        "disposing the registry",
        (registry: WorkflowInstanceRegistry) =>
          registry.clearRetiredChildAttention(),
        false,
      ],
    ] as const) {
      test(`${name} forgets its retired child failures`, () => {
        const { registry, root, child, setChildStatus } = build();
        const other = registry.createLauncherOwnedInstance({
          concurrent: false,
          ancestorPaths: [],
        });
        let successor: WorkflowInstance | undefined;
        try {
          setChildStatus(EXECUTION_STATES.ERROR);
          registry.releaseLauncherOwnedInstance(child);
          forget(registry, root);

          // A root at this address must not show the old failure: a retired
          // root's successor, or the surviving root once the registry clears.
          successor = registry.createExternalWorkflowInstance();
          const successorState = successor.promptQueue.getState.bind(
            successor.promptQueue
          );
          successor.promptQueue.getState = () => ({
            ...successorState(),
            workflowKey: childAddress.workflowKey,
            runRef: childAddress.runRef,
          });
          const base = other.promptQueue.getState.bind(other.promptQueue);
          other.promptQueue.getState = () => ({
            ...base(),
            status: EXECUTION_STATES.PAUSED,
            childRun: {
              ...childAddress,
              child: [{ segment: "aaaaaaaaaaaa", attempt: 1 }],
            },
          });
          other.promptQueue.setWorkflowName("other");

          assert.strictEqual(
            (observesSuccessor ? successor : root).getSummary()
              .descendantAttention?.state,
            EXECUTION_STATES.PAUSED,
            "only the live paused child counts"
          );
        } finally {
          other.dispose();
          successor?.dispose();
          child.dispose();
          root.dispose();
        }
      });
    }

    test("approval requests refresh attention without a queue change", async () => {
      const host = new TestWorkflowInstanceRegistryHost();
      host.dashboardBroadcast.updateHeadlessApprovalRequest = () => true;
      const built = build(host);
      const { root, child, setChildStatus } = built;
      const controller = new AbortController();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        const pending = child.requestHeadlessApproval(
          {
            policy: HEADLESS_APPROVAL_POLICIES.ASK,
            workflowId: child.id,
            controlSessionId: "control",
            stepIndex: 0,
            harnessId: "claude-cli",
            requestId: "request",
            toolName: "tool",
            inputSummary: "",
            timeoutMs: 10000,
          },
          controller.signal
        );
        assert.strictEqual(
          root.getSummary().descendantAttention?.awaitingInput,
          true
        );
        controller.abort();
        await pending;
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        controller.abort();
        child.dispose();
        root.dispose();
      }
    });

    test("an awaiting-input hook is cleared by userPromptSubmit", () => {
      const { root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        child.handleHookArtifact(
          hookArtifact(child.id, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT)
        );
        assert.strictEqual(
          root.getSummary().descendantAttention?.awaitingInput,
          true
        );
        child.handleHookArtifact(
          hookArtifact(child.id, HOOK_EVENT_NAMES.USER_PROMPT_SUBMIT)
        );
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("postToolUse clears awaiting input after approval", () => {
      const { root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        child.handleHookArtifact({
          ...hookArtifact(child.id, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT),
          timestamp: 200,
        });
        child.handleHookArtifact({
          ...hookArtifact(child.id, HOOK_EVENT_NAMES.POST_TOOL_USE),
          timestamp: 300,
        });
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("an older busy artifact cannot clear newer awaiting input", () => {
      const { root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        child.handleHookArtifact({
          ...hookArtifact(child.id, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT),
          timestamp: 200,
        });
        child.handleHookArtifact({
          ...hookArtifact(child.id, HOOK_EVENT_NAMES.PRE_TOOL_USE),
          timestamp: 100,
        });
        assert.strictEqual(
          root.getSummary().descendantAttention?.awaitingInput,
          true
        );
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("an awaiting-input hook is cleared by preToolUse", () => {
      const { root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        child.handleHookArtifact(
          hookArtifact(child.id, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT)
        );
        child.handleHookArtifact(
          hookArtifact(child.id, HOOK_EVENT_NAMES.PRE_TOOL_USE)
        );
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("a hook artifact for another workflow is ignored", () => {
      const { root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        child.handleHookArtifact(
          hookArtifact(
            "another-workflow",
            DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT
          )
        );
        assert.strictEqual(child.isAwaitingInput, false);
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("awaiting input ends when the child leaves RUNNING", () => {
      const { root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        child.handleHookArtifact(
          hookArtifact(child.id, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT)
        );
        assert.strictEqual(child.isAwaitingInput, true);

        setChildStatus(EXECUTION_STATES.PAUSED);

        assert.strictEqual(child.isAwaitingInput, false);
        assert.deepStrictEqual(root.getSummary().descendantAttention, {
          state: EXECUTION_STATES.PAUSED,
          awaitingInput: false,
        });
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("a running child asks for nothing", () => {
      const { root, child, updated, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
        assert.ok(!updated.some((summary) => summary.id === child.id));
      } finally {
        child.dispose();
        root.dispose();
      }
    });
  });
});
