import { suite, test } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import type {
  QueueState,
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  WORKTREE_EDIT_KINDS,
  type HarnessId,
} from "../../types/DashboardConstants";
import {
  RunLifecycleService,
  RunDidNotPrepareError,
  type RunLifecycleInstancePort,
  type RunLifecycleRegistryPort,
  type RunLifecycleServiceHost,
  type RunLifecycleViewPort,
} from "../../core/orchestration/RunLifecycleService";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { HistoryTrashRepository } from "../../core/orchestration/HistoryTrashRepository";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { ChildLineageBusyError } from "../../core/orchestration/ChildLineageReservation";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import type { SubWorkflowParentLink } from "../../types/SubWorkflowTypes";
import type {
  UserFeedback,
  UserFeedbackSink,
} from "../../core/UserFeedbackSink";
import {
  CURRENT_SCHEMA_VERSIONS,
  NewerSchemaError,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

const workflowKey = "lifecycle-test" as WorkflowKey;
const runRef = "run-2026-09-17T00-00-00-000Z" as RunRef;

function queueState(
  status: QueueState["status"],
  targetRunRef: RunRef = runRef
): QueueState {
  return {
    status,
    stopped: false,
    totalPausedDuration: 0,
    currentIndex: 0,
    steps: [],
    parallelGroups: [],
    results: [],
    completedIndices: new Set(),
    totalExecutionTime: 0,
    queueExtensions: 0,
    workflowKey,
    runRef: targetRunRef,
    definitionRevision: 1,
  };
}

class FakeInstance implements RunLifecycleInstancePort {
  readonly id = "fake-instance";
  constructor(private readonly state: QueueState) {}

  getQueueState(): QueueState {
    return this.state;
  }

  getExecutionRunRef(): RunRef | undefined {
    return this.state.runRef;
  }

  ownsLock = false;

  ownsRunnerLock(): boolean {
    return this.ownsLock;
  }

  clearPendingRewind(): void {}

  resyncCount = 0;

  async resyncWorkingFileFromDisk(): Promise<void> {
    this.resyncCount++;
  }

  async beginPendingRewind(): Promise<{
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    return { definitionRevision: 1, descriptorRevision: 1 };
  }

  async closeRetainedTerminalsForFreshRun(): Promise<void> {}

  async executeSeededRun(
    _seeded: Parameters<RunLifecycleInstancePort["executeSeededRun"]>[0],
    _workflowKey: WorkflowKey,
    _harnessOverride?: HarnessId,
    _onPrepared?: () => Promise<void>
  ): Promise<void> {}

  async executeContinuationAtRun(
    _workflowKey: WorkflowKey,
    _runRef: RunRef,
    _expectedDefinitionRevision: number,
    _onPrepared?: () => Promise<void>
  ): Promise<void> {}

  async executeLoadedPromptFile(
    _modeOverride?: HarnessId,
    _continueFromCurrent?: boolean,
    _preinitializedHistoryFilePath?: string,
    _prePromotedFreshStart?: boolean,
    _onPrepared?: () => Promise<void>
  ): Promise<void> {}

  readonly draftStartPositions: number[] = [];

  async setDraftStartPosition(toIndex: number): Promise<void> {
    this.draftStartPositions.push(toIndex);
  }
}

class FakeRegistry implements RunLifecycleRegistryPort {
  readonly instances = new Map<string, RunLifecycleInstancePort>();
  readonly retiredInstances = new Map<string, RunLifecycleInstancePort>();
  readonly viewAddresses = new Map<string, WorkflowViewAddress | null>();
  readonly viewSinks = new Map<string, (message: unknown) => void>();
  readonly executionOwners = new Map<
    WorkflowKey,
    { instanceId: string; promoted: boolean }
  >();
  viewedInstance: RunLifecycleInstancePort | undefined;

  getInstances(): Map<string, RunLifecycleInstancePort> {
    return this.instances;
  }

  getRetiredInstances(): Map<string, RunLifecycleInstancePort> {
    return this.retiredInstances;
  }

  getViewAddressRegistry(): Map<string, WorkflowViewAddress | null> {
    return this.viewAddresses;
  }

  getViewMessageSinks(): Map<string, (message: unknown) => void> {
    return this.viewSinks;
  }

  getLineageExecutionOwners(): Map<
    WorkflowKey,
    { instanceId: string; promoted: boolean }
  > {
    return this.executionOwners;
  }

  getInstanceForClient(): RunLifecycleInstancePort {
    if (!this.viewedInstance) throw new Error("missing fake client instance");
    return this.viewedInstance;
  }

  setViewedWorkflowId(): void {}
}

class FakeViews implements RunLifecycleViewPort {
  address: WorkflowViewAddress | null = {
    workflowKey,
    kind: "run",
    runRef,
  };

  getViewAddress(): WorkflowViewAddress | null {
    return this.address;
  }

  readonly invalidatedDrafts: WorkflowKey[] = [];

  async loadRunViewForClient(): Promise<void> {}
  async publishRunRevisionsToViewers(): Promise<void> {}
  async invalidateRunViews(): Promise<void> {}
  async invalidateDraftViews(key: WorkflowKey): Promise<void> {
    this.invalidatedDrafts.push(key);
  }
  async pushRunSummariesRefreshIfNotAlreadyViewing(): Promise<void> {}
}

class FakeFeedbackSink implements UserFeedbackSink {
  notify(_message: UserFeedback): void {}
}

class FakeLineageRepository extends WorkflowLineageRepository {
  constructor(private readonly descriptor: WorkflowLineageDescriptor) {
    super();
  }

  override async readDescriptor(): Promise<WorkflowLineageDescriptor> {
    return this.descriptor;
  }
}

function descriptor(
  pendingEdit?: WorkflowLineageDescriptor["pendingEdit"]
): WorkflowLineageDescriptor {
  return {
    schemaVersion: 1,
    workflowKey,
    workflowName: "Lifecycle test",
    isFavorite: false,
    createdAt: 0,
    lastModifiedAt: 0,
    nextRunId: 2,
    revision: 1,
    ...(pendingEdit ? { pendingEdit } : {}),
  };
}

function createHost(
  registry: FakeRegistry,
  views: FakeViews,
  lineage: WorkflowLineageRepository
): RunLifecycleServiceHost {
  const instance = new FakeInstance(queueState(EXECUTION_STATES.IDLE));
  registry.viewedInstance = instance;
  return {
    registry,
    views,
    panelClientId: "panel",
    getWorkspaceRoot: () => "C:\\lifecycle-test",
    getLineageRepository: () => lineage,
    getRunnerHostIdentity: () => ({
      runner: "vscode",
      hostInstanceId: "test-host",
      pid: process.pid,
    }),
    getUserFeedbackSink: () => new FakeFeedbackSink(),
    getInstanceForClient: () => instance,
    getStoredPanelSend: () => undefined,
    assertNoPendingWorkflowExternalRoots: async () => undefined,
    buildWorkflowInstance: () => instance,
    replayWorkflowStateTo: async () => undefined,
    getExternalExecutionRunRef: () => undefined,
    forgetRunActivity: () => undefined,
  };
}

async function createDraftDefinition(
  workspaceRoot: string
): Promise<WorkflowKey> {
  const manager = new WorkingFileManager({
    getWorkingFilePath: () => undefined,
    getSteps: () => [{ prompt: "draft revision test" }],
    getCurrentIndex: () => 0,
    getStatus: () => EXECUTION_STATES.IDLE,
    getDefinitionRevision: () => 1,
    setDefinitionRevision: () => undefined,
    getWorkflowName: () => "Draft revision test",
    mergeDiskSteps: () => [],
    emitStateChange: () => undefined,
    getFinalStepRuntime: () => undefined,
    updateWorkflowProperty: () => undefined,
  });
  const created = await manager.createWorkingFile(
    "draft-revision-test",
    [{ prompt: "draft revision test" }],
    workspaceRoot,
    "Draft revision test"
  );
  return created.workflowKey;
}

function createDraftLifecycleService(
  workspaceRoot: string,
  key: WorkflowKey,
  descriptorRevision: number
): RunLifecycleService {
  const registry = new FakeRegistry();
  const views = new FakeViews();
  views.address = { workflowKey: key, kind: "draft" };
  const state = queueState(EXECUTION_STATES.IDLE);
  state.workflowKey = key;
  const instance = new FakeInstance(state);
  registry.viewedInstance = instance;
  const lineageDescriptor = descriptor();
  lineageDescriptor.workflowKey = key;
  lineageDescriptor.revision = descriptorRevision;
  const host = createHost(
    registry,
    views,
    new FakeLineageRepository(lineageDescriptor)
  );
  return new RunLifecycleService({
    ...host,
    getWorkspaceRoot: () => workspaceRoot,
    getInstanceForClient: () => instance,
  });
}

suite("RunLifecycleService continuation validation", () => {
  test("setStartPositionAtDraft rejects a stale descriptor before reading the draft", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-start-stale-descriptor-")
    );
    try {
      const key = await createDraftDefinition(workspace);
      await fs.rm(WorkflowPaths.draftFilePath(workspace, key));
      const service = createDraftLifecycleService(workspace, key, 2);

      await assert.rejects(
        service.setStartPositionAtDraft(
          { workflowKey: key, kind: "draft" },
          0,
          1,
          1,
          "panel"
        ),
        /Descriptor revision conflict: expected 1, found 2/
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("setStartPositionAtDraft rejects a stale definition revision", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-start-stale-definition-")
    );
    try {
      const key = await createDraftDefinition(workspace);
      const service = createDraftLifecycleService(workspace, key, 1);

      await assert.rejects(
        service.setStartPositionAtDraft(
          { workflowKey: key, kind: "draft" },
          0,
          2,
          1,
          "panel"
        ),
        /Definition revision conflict: expected 2, found 1/
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("executeDraftAtAddress rejects a stale descriptor before reading the draft", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-execute-stale-descriptor-")
    );
    try {
      const key = await createDraftDefinition(workspace);
      await fs.rm(WorkflowPaths.draftFilePath(workspace, key));
      const service = createDraftLifecycleService(workspace, key, 2);

      await assert.rejects(
        service.executeDraftAtAddress(
          { workflowKey: key, kind: "draft" },
          1,
          1,
          "panel"
        ),
        /Descriptor revision conflict: expected 1, found 2/
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("executeDraftAtAddress rejects a stale definition revision", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-execute-stale-definition-")
    );
    try {
      const key = await createDraftDefinition(workspace);
      const service = createDraftLifecycleService(workspace, key, 1);

      await assert.rejects(
        service.executeDraftAtAddress(
          { workflowKey: key, kind: "draft" },
          2,
          1,
          "panel"
        ),
        /Definition revision conflict: expected 2, found 1/
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("settles a draft start when execution finishes without preparation", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-no-prepare-")
    );
    try {
      const manager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "draft step" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Lifecycle test",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const created = await manager.createWorkingFile(
        "lifecycle-test",
        [{ prompt: "draft step" }],
        workspace,
        "Lifecycle test"
      );
      const registry = new FakeRegistry();
      const views = new FakeViews();
      views.address = { workflowKey: created.workflowKey, kind: "draft" };
      const instance = new FakeInstance(queueState(EXECUTION_STATES.IDLE));
      instance.executeLoadedPromptFile = async () => undefined;
      registry.viewedInstance = instance;
      const baseHost = createHost(
        registry,
        views,
        new WorkflowLineageRepository()
      );
      const host: RunLifecycleServiceHost = {
        ...baseHost,
        getWorkspaceRoot: () => workspace,
        getInstanceForClient: () => instance,
      };
      const service = new RunLifecycleService(host);

      await assert.rejects(
        service.executeDraftAtAddress(
          { workflowKey: created.workflowKey, kind: "draft" },
          1,
          1,
          "panel"
        ),
        RunDidNotPrepareError
      );
      await fs.stat(
        WorkflowPaths.draftFilePath(workspace, created.workflowKey)
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("switching to a missing run keeps the current client view address", async () => {
    const registry = new FakeRegistry();
    const currentAddress: WorkflowViewAddress = {
      workflowKey: "current-lineage" as WorkflowKey,
      kind: "draft",
    };
    registry.viewAddresses.set("panel", currentAddress);
    registry.viewSinks.set("panel", () => undefined);
    const views = new FakeViews();
    views.loadRunViewForClient = async () => {
      const error = new Error("missing run") as NodeJS.ErrnoException;
      error.code = "ENOENT";
      throw error;
    };
    const service = new RunLifecycleService(
      createHost(registry, views, new FakeLineageRepository(descriptor()))
    );

    await service.switchClientToRunAddress(
      { workflowKey, kind: "run", runRef },
      "panel"
    );

    assert.strictEqual(registry.viewAddresses.get("panel"), currentAddress);
  });

  test("rejects an address that is no longer the client's viewed run", async () => {
    const registry = new FakeRegistry();
    const views = new FakeViews();
    views.address = null;
    const service = new RunLifecycleService(
      createHost(registry, views, new FakeLineageRepository(descriptor()))
    );

    await assert.rejects(
      () =>
        service.validateExplicitContinuationTarget(
          { workflowKey, runRef },
          1,
          1,
          "panel"
        ),
      /Continuation no longer targets this client's viewed run/
    );
  });

  test("rejects a stale descriptor revision before reading run ownership", async () => {
    const registry = new FakeRegistry();
    const views = new FakeViews();
    const current = descriptor();
    current.revision = 2;
    const service = new RunLifecycleService(
      createHost(registry, views, new FakeLineageRepository(current))
    );

    await assert.rejects(
      () =>
        service.validateExplicitContinuationTarget(
          { workflowKey, runRef },
          1,
          1,
          "panel"
        ),
      /Descriptor revision conflict: expected 1, found 2/
    );
  });

  test("rejects a different pending continuation", async () => {
    const registry = new FakeRegistry();
    const views = new FakeViews();
    const pending = {
      kind: WORKTREE_EDIT_KINDS.REWIND,
      runRef: "run-other" as RunRef,
      fromStepIndex: 1,
      baseDefinitionRevision: 1,
    };
    const service = new RunLifecycleService(
      createHost(
        registry,
        views,
        new FakeLineageRepository(descriptor(pending))
      )
    );

    await assert.rejects(
      () =>
        service.validateExplicitContinuationTarget(
          { workflowKey, runRef },
          1,
          1,
          "panel"
        ),
      /This workflow has a draft or pending continuation/
    );
  });

  test("rejects when another resident run owns the lineage", async () => {
    const registry = new FakeRegistry();
    const views = new FakeViews();
    registry.instances.set(
      "other",
      new FakeInstance(
        queueState(EXECUTION_STATES.PAUSED, "run-other" as RunRef)
      )
    );
    const service = new RunLifecycleService(
      createHost(registry, views, new FakeLineageRepository(descriptor()))
    );

    await assert.rejects(
      () =>
        service.validateExplicitContinuationTarget(
          { workflowKey, runRef },
          1,
          1,
          "panel"
        ),
      /Another run in this workflow lineage is executing/
    );
  });
});

suite("RunLifecycleService resident reconciliation", () => {
  function createService(resident: FakeInstance): RunLifecycleService {
    const registry = new FakeRegistry();
    registry.retiredInstances.set(resident.id, resident);
    return new RunLifecycleService(
      createHost(
        registry,
        new FakeViews(),
        new FakeLineageRepository(descriptor())
      )
    );
  }

  test("resyncs a finished resident before handing it back", async () => {
    const resident = new FakeInstance(queueState(EXECUTION_STATES.COMPLETED));
    const service = createService(resident);

    const found = await service.findCurrentResidentInstanceForRun(
      workflowKey,
      runRef
    );

    assert.strictEqual(found, resident);
    assert.strictEqual(resident.resyncCount, 1);
  });

  test("trusts the run's execution owner and the runner-lock holder", async () => {
    const executing = new FakeInstance(queueState(EXECUTION_STATES.PAUSED));
    await createService(executing).findCurrentResidentInstanceForRun(
      workflowKey,
      runRef
    );
    const lockHolder = new FakeInstance(queueState(EXECUTION_STATES.COMPLETED));
    lockHolder.ownsLock = true;
    await createService(lockHolder).findCurrentResidentInstanceForRun(
      workflowKey,
      runRef
    );

    assert.strictEqual(executing.resyncCount, 0);
    assert.strictEqual(lockHolder.resyncCount, 0);
  });

  test("resyncs a resident executing a different run of the lineage", async () => {
    const resident = new FakeInstance(queueState(EXECUTION_STATES.COMPLETED));
    const service = createService(resident);
    const other = new FakeInstance(
      queueState(EXECUTION_STATES.RUNNING, "run-other" as RunRef)
    );

    await service.reconcileResidentWithRunFile(other, runRef);

    assert.strictEqual(other.resyncCount, 1);
  });
});

suite("RunLifecycleService delete schema guard", () => {
  test("surfaces a newer lineage schema without moving the run or reporting success", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-delete-newer-lineage-")
    );
    try {
      const lineage = new WorkflowLineageRepository();
      const created = await lineage.createLineage(
        workspace,
        "Lifecycle test",
        "Lifecycle test"
      );
      const startedAt = Date.UTC(2026, 0, 1);
      const targetRunRef = WorkflowPaths.formatRunRef(startedAt);
      await new TimelineRecorder().initializeRunAt(
        WorkflowPaths.runDir(workspace, created.workflowKey, targetRunRef),
        created.workflowKey,
        1,
        startedAt,
        EXECUTION_STATES.COMPLETED
      );
      await lineage.updateDescriptor(
        workspace,
        created.workflowKey,
        (current) => ({
          ...current,
          latestRunRef: targetRunRef,
        })
      );
      const descriptorPath = WorkflowPaths.descriptorPath(
        workspace,
        created.workflowKey
      );
      const currentDescriptor = await lineage.readDescriptor(
        workspace,
        created.workflowKey
      );
      await fs.writeFile(
        descriptorPath,
        JSON.stringify({
          ...currentDescriptor,
          schemaVersion:
            CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LINEAGE_DESCRIPTOR] + 1,
        })
      );

      const registry = new FakeRegistry();
      const views = new FakeViews();
      views.address = {
        workflowKey: created.workflowKey,
        kind: "run",
        runRef: targetRunRef,
      };
      const baseHost = createHost(registry, views, lineage);
      const service = new RunLifecycleService({
        ...baseHost,
        getWorkspaceRoot: () => workspace,
      });
      const sent: unknown[] = [];

      await assert.rejects(
        service.deleteRunAtAddress(
          { workflowKey: created.workflowKey, runRef: targetRunRef },
          (message) => sent.push(message),
          "panel"
        ),
        NewerSchemaError
      );
      await fs.access(
        WorkflowPaths.runDir(workspace, created.workflowKey, targetRunRef)
      );
      assert.deepStrictEqual(sent, []);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("RunLifecycleService last-run deletion", () => {
  test("commits the deleted run when moving its child lineage fails", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-trash-child-fail-")
    );
    const originalBegin = HistoryTrashRepository.prototype.begin;
    try {
      const lineages = new WorkflowLineageRepository();
      const parent = (
        await lineages.createLineage(workspace, "parent", "parent")
      ).workflowKey;
      const child = (
        await lineages.resolveChildLineage(workspace, parent, "a", {
          nameHint: "child",
          workflowName: "child",
        })
      ).workflowKey;
      const ref = WorkflowPaths.formatRunRef(Date.UTC(2026, 0, 1));
      await new TimelineRecorder().initializeRunAt(
        WorkflowPaths.runDir(workspace, parent, ref),
        parent,
        1,
        Date.UTC(2026, 0, 1),
        EXECUTION_STATES.COMPLETED
      );
      await lineages.updateDescriptor(workspace, parent, (d) => ({
        ...d,
        latestRunRef: ref,
      }));
      HistoryTrashRepository.prototype.begin = function (...args) {
        const batch = originalBegin.apply(this, args);
        const move = batch.moveLineageDir.bind(batch);
        batch.moveLineageDir = async (key) => {
          if (key === child) throw new Error("simulated EPERM");
          await move(key);
        };
        return batch;
      };
      const registry = new FakeRegistry();
      const sent: unknown[] = [];
      const service = new RunLifecycleService({
        ...createHost(registry, new FakeViews(), lineages),
        getWorkspaceRoot: () => workspace,
      });

      await assert.rejects(
        service.deleteRunAtAddress(
          { workflowKey: parent, runRef: ref },
          (message) => sent.push(message)
        ),
        /simulated EPERM/
      );

      const entries = await new HistoryTrashRepository(workspace).list(30);
      assert.strictEqual(entries.length, 1);
      assert.ok(entries[0].items.some((item) => item.runRefs.includes(ref)));
      assert.strictEqual(sent.length, 1, "the trashed message is sent");
      await fs.access(WorkflowPaths.lineageDir(workspace, parent));
      await fs.access(WorkflowPaths.lineageDir(workspace, child));
    } finally {
      HistoryTrashRepository.prototype.begin = originalBegin;
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("keeps viewers when a live child keeps the emptied lineage", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-kept-view-"));
    try {
      const lineages = new WorkflowLineageRepository();
      const parent = (
        await lineages.createLineage(workspace, "parent", "parent")
      ).workflowKey;
      const child = (
        await lineages.resolveChildLineage(workspace, parent, "a", {
          nameHint: "child",
          workflowName: "child",
        })
      ).workflowKey;
      const ref = WorkflowPaths.formatRunRef(Date.UTC(2026, 0, 1));
      await new TimelineRecorder().initializeRunAt(
        WorkflowPaths.runDir(workspace, parent, ref),
        parent,
        1,
        Date.UTC(2026, 0, 1),
        EXECUTION_STATES.COMPLETED
      );
      await lineages.updateDescriptor(workspace, parent, (d) => ({
        ...d,
        latestRunRef: ref,
      }));
      const registry = new FakeRegistry();
      registry.viewAddresses.set("panel", {
        workflowKey: parent,
        kind: "run",
        runRef: ref,
      });
      const views = new FakeViews();
      const base = createHost(registry, views, lineages);
      const service = new RunLifecycleService({
        ...base,
        getWorkspaceRoot: () => workspace,
        getExternalExecutionRunRef: (key) => (key === child ? ref : undefined),
      });
      await service.deleteRunAtAddress(
        { workflowKey: parent, runRef: ref },
        () => {},
        "panel"
      );
      assert.strictEqual(
        registry.viewAddresses.get("panel")?.workflowKey,
        parent
      );
      await fs.access(WorkflowPaths.lineageDir(workspace, parent));
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("a paused child run in a hidden lineage keeps the emptied lineage", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-kept-desc-"));
    try {
      const lineages = new WorkflowLineageRepository();
      const recorder = new TimelineRecorder();
      const parent = (
        await lineages.createLineage(workspace, "parent", "parent")
      ).workflowKey;
      const hidden = (
        await lineages.resolveChildLineage(workspace, parent, "a", {
          nameHint: "hidden",
          workflowName: "hidden",
        })
      ).workflowKey;
      const ref = WorkflowPaths.formatRunRef(Date.UTC(2026, 0, 1));
      await recorder.initializeRunAt(
        WorkflowPaths.runDir(workspace, parent, ref),
        parent,
        1,
        Date.UTC(2026, 0, 1),
        EXECUTION_STATES.COMPLETED
      );
      await lineages.updateDescriptor(workspace, parent, (d) => ({
        ...d,
        latestRunRef: ref,
      }));
      const hiddenRef = WorkflowPaths.formatRunRef(Date.UTC(2026, 0, 2));
      await recorder.initializeRunAt(
        WorkflowPaths.runDir(workspace, hidden, hiddenRef),
        hidden,
        1,
        Date.UTC(2026, 0, 2),
        EXECUTION_STATES.COMPLETED
      );
      await writeTrustedRunFile(
        WorkflowPaths.childRunFilePath(workspace, hidden, hiddenRef, [
          { segment: "step-a", attempt: 1 },
        ]),
        {
          steps: [{ type: "script", script: "echo x" }],
          definitionRevision: 1,
          _runtime: { executionState: EXECUTION_STATES.PAUSED },
        }
      );
      const registry = new FakeRegistry();
      const service = new RunLifecycleService({
        ...createHost(registry, new FakeViews(), lineages),
        getWorkspaceRoot: () => workspace,
      });

      await service.deleteRunAtAddress(
        { workflowKey: parent, runRef: ref },
        () => {}
      );

      await fs.access(WorkflowPaths.lineageDir(workspace, parent));
      await fs.access(WorkflowPaths.lineageDir(workspace, hidden));
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("RunLifecycleService append-and-continue of a child run", () => {
  test("a refused child claim leaves the run's steps unappended", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-append-child-claim-")
    );
    try {
      const lineages = new WorkflowLineageRepository();
      const recorder = new TimelineRecorder();
      const parent = (await lineages.createLineage(workspace, "p", "p"))
        .workflowKey;
      const child = (
        await lineages.resolveChildLineage(workspace, parent, "a", {
          nameHint: "child-a",
          workflowName: "child a",
        })
      ).workflowKey;
      const parentRun: SubWorkflowParentLink = {
        workflowKey: parent,
        runRef: WorkflowPaths.formatRunRef(Date.UTC(2026, 0, 1)),
        phase: FINAL_STEP_PHASES.QUEUE,
        stepId: "step-1",
      };
      const addChildRun = async (
        runId: number,
        state: QueueState["status"]
      ): Promise<RunRef> => {
        const startedAt = Date.UTC(2026, 0, 2) + runId * 1000;
        const ref = WorkflowPaths.formatRunRef(startedAt);
        await recorder.initializeRunAt(
          WorkflowPaths.runDir(workspace, child, ref),
          child,
          runId,
          startedAt,
          state,
          1,
          undefined,
          parentRun,
          { ancestorPaths: [] }
        );
        await writeTrustedRunFile(
          WorkflowPaths.runFilePath(workspace, child, ref),
          {
            steps: [{ type: "script", script: "echo x" }],
            definitionRevision: 1,
            _runtime: { executionState: state },
          },
          { launchContext: { ancestorPaths: [] } }
        );
        await lineages.updateDescriptor(workspace, child, (d) => ({
          ...d,
          latestRunRef: ref,
          nextRunId: runId + 1,
        }));
        return ref;
      };
      const older = await addChildRun(1, EXECUTION_STATES.STOPPED);
      // A paused newer run holds no lock but owns the lineage.
      await addChildRun(2, EXECUTION_STATES.PAUSED);
      const descriptorRevision = (
        await lineages.readDescriptor(workspace, child)
      ).revision;

      const registry = new FakeRegistry();
      const views = new FakeViews();
      views.address = { workflowKey: child, kind: "run", runRef: older };
      const instance = new FakeInstance(queueState(EXECUTION_STATES.IDLE));
      registry.viewedInstance = instance;
      let continued = 0;
      instance.executeContinuationAtRun = async () => {
        continued++;
      };
      const service = new RunLifecycleService({
        ...createHost(registry, views, lineages),
        getWorkspaceRoot: () => workspace,
        buildWorkflowInstance: () => instance,
      });

      await assert.rejects(
        service.appendAndContinueAtRun(
          { workflowKey: child, runRef: older },
          [{ prompt: "appended" }],
          1,
          descriptorRevision,
          "panel"
        ),
        ChildLineageBusyError
      );

      const file = JSON.parse(
        await fs.readFile(
          WorkflowPaths.runFilePath(workspace, child, older),
          "utf8"
        )
      );
      assert.strictEqual(file.steps.length, 1, "nothing was appended");
      assert.strictEqual(continued, 0);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});
