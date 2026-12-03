import { suite, test } from "mocha";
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
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import type {
  QueueState,
  RunRef,
  WorkflowKey,
  WorkflowSummary,
} from "../../types/CtrlYokeTypes";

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

suite("WorkflowInstanceRegistry", () => {
  test("reports changed view addresses once per navigation", () => {
    const host = new TestWorkflowInstanceRegistryHost();
    const changed: string[] = [];
    const registry = new WorkflowInstanceRegistry(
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
    const registry = new WorkflowInstanceRegistry(
      new TestWorkflowInstanceRegistryHost()
    );
    const instance = registry.createExternalWorkflowInstance();
    const options = (
      instance as unknown as {
        executionOptions: { subWorkflowHost?: unknown };
      }
    ).executionOptions;
    assert.ok(options.subWorkflowHost);
    assert.strictEqual(registry.getViewedWorkflowId("panel"), null);
    assert.strictEqual(registry.getInstances().get(instance.id), instance);
    instance.dispose();
  });

  test("keeps a client's viewer and address registries synchronized", () => {
    const registry = new WorkflowInstanceRegistry(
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
    const registry = new WorkflowInstanceRegistry(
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
    const registry = new WorkflowInstanceRegistry(host);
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
    const registry = new WorkflowInstanceRegistry(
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
    const registry = new WorkflowInstanceRegistry(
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
    const registry = new WorkflowInstanceRegistry(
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
    const registry = new WorkflowInstanceRegistry(host);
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
    const registry = new WorkflowInstanceRegistry(host);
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
      const registry = new WorkflowInstanceRegistry(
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
      const registry = new WorkflowInstanceRegistry(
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
      const registry = new WorkflowInstanceRegistry(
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

  suite("launcher-owned sub-workflow children", () => {
    const rootKey = "lineage-root" as WorkflowKey;
    const rootRun = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const childAddress: ChildRunAddress = {
      workflowKey: rootKey,
      runRef: rootRun,
      child: [{ segment: "3f9c2a1b7d4e", attempt: 1 }],
    };

    function build() {
      const host = new TestWorkflowInstanceRegistryHost();
      const added: string[] = [];
      const updated: WorkflowSummary[] = [];
      host.dashboardBroadcast.notifyWorkflowAdded = (summary) => {
        added.push(summary.id);
      };
      host.dashboardBroadcast.notifyWorkflowSummaryUpdated = (summary) => {
        updated.push(summary);
      };
      const registry = new WorkflowInstanceRegistry(host);
      const root = registry.createExternalWorkflowInstance();
      const rootState = root.promptQueue.getState.bind(root.promptQueue);
      root.promptQueue.getState = () => ({
        ...rootState(),
        workflowKey: rootKey,
        runRef: rootRun,
      });
      const child = registry.createLauncherOwnedInstance({
        concurrent: false,
        ancestorPaths: [],
      });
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

    test("retains a failed child until the root reaches a terminal state", () => {
      const { registry, root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.ERROR);
        registry.releaseLauncherOwnedInstance(child);
        assert.strictEqual(
          root.getSummary().descendantAttention?.state,
          EXECUTION_STATES.ERROR
        );
        const base = root.promptQueue.getState.bind(root.promptQueue);
        root.promptQueue.getState = () => ({
          ...base(),
          status: EXECUTION_STATES.ERROR,
        });
        root.promptQueue.setWorkflowName("root");
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
      } finally {
        child.dispose();
        root.dispose();
      }
    });

    test("approval requests refresh attention without a queue change", async () => {
      const { root, child, setChildStatus } = build();
      const controller = new AbortController();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        const internals = child as unknown as {
          dashboardSink: unknown;
          headlessApprovalPolicyService: import("../../core/HeadlessApprovalPolicyService").HeadlessApprovalPolicyService;
        };
        internals.dashboardSink = { updateHeadlessApprovalRequest: () => true };
        const pending = internals.headlessApprovalPolicyService.requestApproval(
          HEADLESS_APPROVAL_POLICIES.ASK,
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

    test("hook input and busy artifacts refresh attention", () => {
      const { root, child, setChildStatus } = build();
      try {
        setChildStatus(EXECUTION_STATES.RUNNING);
        let listener:
          | ((artifact: { workflowId: string; hookEvent: string }) => void)
          | undefined;
        const integration = new Proxy(
          {},
          {
            get: (_target, key) =>
              key === "onHookArtifact"
                ? (callback: typeof listener) => {
                    listener = callback;
                  }
                : () => undefined,
          }
        );
        (
          child as unknown as {
            configureExecutionIntegration: (value: unknown) => void;
          }
        ).configureExecutionIntegration(integration);
        listener?.({
          workflowId: child.id,
          hookEvent: DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT,
        });
        assert.strictEqual(
          root.getSummary().descendantAttention?.awaitingInput,
          true
        );
        listener?.({
          workflowId: child.id,
          hookEvent: HOOK_EVENT_NAMES.PRE_TOOL_USE,
        });
        assert.strictEqual(root.getSummary().descendantAttention, undefined);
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
