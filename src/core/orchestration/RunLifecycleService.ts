import * as fs from "fs/promises";
import { WorkingFileManager } from "../WorkingFileManager";
import {
  assertRunHasWorkToContinue,
  RunContinuationService,
} from "./RunContinuationService";
import { OutputHistoryManager } from "./OutputHistoryManager";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import {
  ActiveDescendantDeleteError,
  HistoryTrashRepository,
  LiveLineageDeleteError,
  toHistoryTrashedMessage,
} from "./HistoryTrashRepository";
import {
  assertDefinitionRevision,
  assertDescriptorRevision,
} from "./RevisionPrecondition";
import { readDraftAtRevisions } from "./DraftRevisionPrecondition";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import type {
  RunnerHostIdentity,
  QueueState,
  RunRef,
  WorkflowKey,
  WorkflowRunAddress,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  IN_FLIGHT_EXECUTION_STATES,
  EXECUTION_STATES,
  type ExecutionState,
  HISTORY_TRASH_ENTRY_KINDS,
  type HarnessId,
  MESSAGE_TYPES,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_LOCK_LIVENESS,
  WORKFLOW_LOCK_LOCALITIES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  WORKTREE_EDIT_KINDS,
  type RunDefinitionDecision,
  NODE_ERROR_CODES,
  PREPARE_NEW_RUN_EXECUTING_ERROR,
} from "../../types/DashboardConstants";
import type { DefinitionRollbackInvalidation } from "./RunViewPublisher";
import { notifyUserFeedback, type UserFeedbackSink } from "../UserFeedbackSink";
import { buildDefinitionSnapshot } from "../WorkflowStepSanitizer";
import {
  describeViewAddress,
  requireLineageViewAddress,
  sameViewAddress,
} from "../../utils/WorkflowViewAddress";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import { isUnstartedRunFile } from "../../utils/StepStatusDerivation";
import { Log } from "../../utils/Log";
import {
  readWorkflowLockInspection,
  readWorkflowLockOwnershipInspection,
} from "../../utils/WorkflowLockInspector";
import {
  classifyRunTreeLock,
  RUN_TREE_LOCK_STATES,
  subWorkflowHoldsLineageError,
} from "./RunTreeLockState";
import { SUB_WORKFLOW_RUNNING_MESSAGE } from "./ChildRunDirectAction";
import { getPtyProcessManager } from "../harness/PtyProcessManager";
import { isExecutionOwnerState } from "./WorkflowInstanceRegistry";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";

/** Execution already reported its startup failure, so callers should not toast it again. */
export class RunDidNotPrepareError extends Error {
  constructor() {
    super("Run did not start; see the workflow status for details");
    this.name = "RunDidNotPrepareError";
  }
}

export interface RunLifecycleRegistryPort {
  getInstances(): Map<string, RunLifecycleInstancePort>;
  getRetiredInstances(): Map<string, RunLifecycleInstancePort>;
  getViewAddressRegistry(): Map<string, WorkflowViewAddress | null>;
  getViewMessageSinks(): Map<string, (message: unknown) => void>;
  getLineageExecutionOwners(): Map<
    WorkflowKey,
    { instanceId: string; promoted: boolean }
  >;
  getInstanceForClient(clientId: string): RunLifecycleInstancePort;
  setViewedWorkflowId(clientId: string, workflowId: string | null): void;
}

export interface RunLifecycleInstancePort {
  readonly id: string;
  getQueueState(): QueueState;
  getExecutionRunRef(): RunRef | undefined;
  ownsRunnerLock(): boolean;
  clearPendingRewind(): void;
  resyncWorkingFileFromDisk(): Promise<void>;
  beginPendingRewind(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    fromStepIndex: number,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number
  ): Promise<{ definitionRevision: number; descriptorRevision: number }>;
  closeRetainedTerminalsForFreshRun(): Promise<void>;
  executeSeededRun(
    seeded: {
      workingFilePath: string;
      sourceRunRef: RunRef;
      runRef: RunRef;
      runId: number;
      runDir: string;
      stagingRunDir: string;
      stagingWorkingFilePath: string;
      allocation: import("./WorkflowLineageRepository").AllocatedRun;
      startedAt: number;
    },
    workflowKey: WorkflowKey,
    harnessOverride?: HarnessId,
    onPrepared?: () => Promise<void>
  ): Promise<void>;
  executeContinuationAtRun(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    expectedDefinitionRevision: number,
    onPrepared?: () => Promise<void>
  ): Promise<void>;
  executeLoadedPromptFile(
    modeOverride?: HarnessId,
    continueFromCurrent?: boolean,
    preinitializedHistoryFilePath?: string,
    prePromotedFreshStart?: boolean,
    onPrepared?: () => Promise<void>
  ): Promise<void>;
  setDraftStartPosition(toIndex: number): Promise<void>;
}

export interface RunLifecycleViewPort {
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  loadRunViewForClient(
    address: WorkflowViewAddress,
    send: (message: unknown) => void,
    clientId: string
  ): Promise<void>;
  publishRunRevisionsToViewers(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void>;
  invalidateRunViews(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    definitionRollback?: DefinitionRollbackInvalidation
  ): Promise<void>;
  invalidateDraftViews(workflowKey: WorkflowKey): Promise<void>;
  pushRunSummariesRefreshIfNotAlreadyViewing(
    workflowKey: WorkflowKey,
    send: (message: unknown) => void,
    refreshedClientIds: string[],
    clientId: string
  ): Promise<void>;
}

export interface RunLifecycleServiceHost {
  readonly registry: RunLifecycleRegistryPort;
  readonly views: RunLifecycleViewPort;
  readonly panelClientId: string;
  readonly getWorkspaceRoot: () => string | undefined;
  readonly getLineageRepository: () => WorkflowLineageRepository;
  readonly getRunnerHostIdentity: () => RunnerHostIdentity;
  readonly getUserFeedbackSink: () => UserFeedbackSink;
  readonly getInstanceForClient: (clientId: string) => RunLifecycleInstancePort;
  readonly getStoredPanelSend: () => ((message: unknown) => void) | undefined;
  readonly assertNoPendingWorkflowExternalRoots: (
    clientId: string
  ) => Promise<void>;
  readonly buildWorkflowInstance: () => RunLifecycleInstancePort;
  readonly replayWorkflowStateTo: (
    workflowId: string,
    send: (message: unknown) => void,
    clientId: string
  ) => Promise<void>;
  readonly getExternalExecutionRunRef: (
    workflowKey: WorkflowKey
  ) => RunRef | undefined;
  readonly forgetRunActivity: (
    workflowKey: WorkflowKey,
    runRef?: RunRef
  ) => void;
}

export type SetStartPositionResult =
  | {
      kind: "seeded";
      runRef: RunRef;
      definitionRevision: number;
      descriptorRevision: number;
    }
  | {
      kind: typeof WORKTREE_EDIT_KINDS.REWIND;
      definitionRevision: number;
      descriptorRevision: number;
    };

export type DiscardContinuationResult =
  | { discarded: false; hasSuffixEdits: true }
  | {
      discarded: true;
      hasSuffixEdits: boolean;
      definitionRevision: number;
      descriptorRevision: number;
    };

export interface ExplicitContinuationValidation {
  workspaceRoot: string;
  activeInstance: RunLifecycleInstancePort | undefined;
  allowInterruptedRun: boolean;
  pendingRewindOnThisRun: boolean;
  targetState: ExecutionState;
}

/** Owns addressed run identity decisions and run lifecycle actions. */
export class RunLifecycleService {
  constructor(private readonly host: RunLifecycleServiceHost) {}

  async runAddressExists(
    address: Extract<WorkflowViewAddress, { kind: "run" }>
  ): Promise<boolean> {
    const workspaceRoot = this.host.getWorkspaceRoot();
    if (!workspaceRoot) return false;
    const summaries = await new OutputHistoryManager(
      workspaceRoot
    ).getRunSummaries(address.workflowKey);
    return summaries.some((summary) => summary.runRef === address.runRef);
  }

  async setStartPositionAtRun(
    address: WorkflowRunAddress,
    toIndex: number,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.host.panelClientId,
    options: { invalidateViews?: boolean } = {}
  ): Promise<SetStartPositionResult> {
    if (!Number.isInteger(toIndex) || toIndex < 0) {
      throw new Error("Start position must be a non-negative integer");
    }
    this.assertViewedRunAddress(address, clientId, "Set start position");
    const workspaceRoot = this.requireWorkspaceRoot();
    const activeForLineage = this.findActiveInstanceForLineage(
      address.workflowKey
    );
    if (
      activeForLineage &&
      activeForLineage.getExecutionRunRef() !== address.runRef
    ) {
      throw new Error("Another run in this workflow lineage is executing");
    }

    if (toIndex === 0) {
      if (activeForLineage) {
        throw new Error(
          "Cannot seed a new run while this workflow lineage is executing"
        );
      }
      // Already the fresh run this would seed: keep it rather than minting an
      // identical copy and stranding this one, never-executed, in history.
      const viewed = await this.readRunFile(workspaceRoot, address);
      if (isUnstartedRunFile(viewed)) {
        const descriptor = await this.host
          .getLineageRepository()
          .readDescriptor(workspaceRoot, address.workflowKey);
        if (options.invalidateViews !== false) {
          await this.host.views.invalidateRunViews(
            address.workflowKey,
            address.runRef
          );
        }
        return {
          kind: "seeded",
          runRef: address.runRef,
          definitionRevision: viewed.definitionRevision ?? 1,
          descriptorRevision: descriptor.revision,
        };
      }
      const seeded = await WorkingFileManager.seedNewRun(
        workspaceRoot,
        address.workflowKey,
        address.runRef,
        {},
        this.host.getLineageRepository(),
        {
          definitionRevision: expectedDefinitionRevision,
          descriptorRevision: expectedDescriptorRevision,
        }
      );
      const seededAddress: Extract<WorkflowViewAddress, { kind: "run" }> = {
        workflowKey: address.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: seeded.runRef,
      };
      if (options.invalidateViews !== false) {
        await this.switchClientToRunAddress(seededAddress, clientId);
        await this.host.views.invalidateRunViews(
          address.workflowKey,
          address.runRef
        );
      }
      return {
        kind: "seeded",
        runRef: seeded.runRef,
        definitionRevision: 1,
        descriptorRevision: seeded.allocation.reservationDescriptorRevision,
      };
    }

    const targetPath = WorkflowPaths.runFilePath(
      workspaceRoot,
      address.workflowKey,
      address.runRef
    );
    const target = await this.readRunFile(workspaceRoot, address);
    if (toIndex >= (target.steps?.length ?? 0)) {
      throw new Error(
        "Start position must leave at least one suffix step to run"
      );
    }
    const targetState =
      target._runtime?.executionState ?? EXECUTION_STATES.IDLE;
    if (IN_FLIGHT_EXECUTION_STATES.has(targetState)) {
      throw new Error(
        `Cannot set start position while in state ${targetState}`
      );
    }
    if (targetState === EXECUTION_STATES.PAUSED && !activeForLineage) {
      throw new Error(
        "Cannot rewind a paused run without its live execution owner"
      );
    }

    const loadedTarget = await this.findCurrentResidentInstanceForRun(
      address.workflowKey,
      address.runRef
    );
    const result = loadedTarget
      ? await loadedTarget.beginPendingRewind(
          address.workflowKey,
          address.runRef,
          toIndex,
          expectedDefinitionRevision,
          expectedDescriptorRevision
        )
      : await WorkingFileManager.beginPendingRewind(
          workspaceRoot,
          address.workflowKey,
          address.runRef,
          toIndex,
          expectedDefinitionRevision,
          expectedDescriptorRevision,
          this.host.getLineageRepository()
        );
    await this.commitPendingRewindRevision(
      address.workflowKey,
      address.runRef,
      result.definitionRevision,
      JSON.parse(await fs.readFile(targetPath, "utf8")) as WorkingFile
    );
    if (options.invalidateViews !== false) {
      // Revision publication must precede view invalidation. The view load can
      // trigger another addressed action as soon as it reaches the client.
      await this.host.views.publishRunRevisionsToViewers(
        address.workflowKey,
        address.runRef
      );
      await this.host.views.invalidateRunViews(
        address.workflowKey,
        address.runRef
      );
    }
    return { kind: WORKTREE_EDIT_KINDS.REWIND, ...result };
  }

  /**
   * "Set start position" on a lineage that has never executed. This is a draft
   * edit, not a run operation: the draft *is* the definition that the first
   * execution promotes, so the position is recorded on the draft itself
   * (`PromptQueue.setStartPosition`) and carried into run 1 by promotion.
   *
   * Deliberately not the shape `setStartPositionAtRun` uses. Seeding a run here
   * minted a throwaway run on every adjustment, so a user still deciding where
   * to start accumulated one dead, never-executed run per click — and landed on
   * a run whose header offered "Re-run" rather than simply running the workflow
   * they were still authoring.
   */
  async setStartPositionAtDraft(
    address: Extract<WorkflowViewAddress, { kind: "draft" }>,
    toIndex: number,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.host.panelClientId
  ): Promise<void> {
    if (!Number.isInteger(toIndex) || toIndex < 0) {
      throw new Error("Start position must be a non-negative integer");
    }
    const viewed = this.host.views.getViewAddress(clientId);
    if (
      !viewed ||
      viewed.kind !== WORKFLOW_VIEW_ADDRESS_KIND.DRAFT ||
      viewed.workflowKey !== address.workflowKey
    ) {
      throw new Error(
        "Set start position no longer targets this client's viewed draft"
      );
    }
    const workspaceRoot = this.requireWorkspaceRoot();
    if (this.findActiveInstanceForLineage(address.workflowKey)) {
      throw new Error(
        "Cannot set start position while this workflow lineage is executing"
      );
    }
    await readDraftAtRevisions(
      this.host.getLineageRepository(),
      workspaceRoot,
      address.workflowKey,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );

    // The client's own instance is the live owner of the draft it is viewing —
    // the same binding `executeDraftAtAddress` executes through — so the edit
    // must go through it rather than behind its back on disk, where the queue's
    // next runtime flush would overwrite it.
    const instance = this.findInstanceForClient(clientId);
    if (instance.getQueueState().workflowKey !== address.workflowKey) {
      throw new Error(
        "This client's workflow instance is not bound to the addressed draft"
      );
    }
    await instance.setDraftStartPosition(toIndex);
    await this.host.views.invalidateDraftViews(address.workflowKey);
  }

  /**
   * "New Run (Don't Start)": seed a fresh run from the addressed run's current
   * head, leave it IDLE, and switch the initiating client to it. The source is
   * whatever the context menu targeted — a workflow row's latest run, the
   * header's viewed run, or any run-panel row — so, unlike Re-run, it need not
   * be the client's viewed run and carries no revision precondition: nothing
   * is written to the source, and `seedNewRun` still refuses while a draft or
   * continuation is being prepared for the lineage.
   *
   * A source that is itself unstarted is reopened instead of copied, so
   * repeating the action never piles up empty runs.
   */
  async prepareNewRun(
    address: WorkflowRunAddress,
    clientId: string = this.host.panelClientId
  ): Promise<{ runRef: RunRef; reused: boolean }> {
    const workspaceRoot = this.requireWorkspaceRoot();
    if (this.findActiveInstanceForLineage(address.workflowKey)) {
      throw new Error(PREPARE_NEW_RUN_EXECUTING_ERROR);
    }
    const source = await this.readRunFile(workspaceRoot, address);
    if (isUnstartedRunFile(source)) {
      await this.switchClientToRunAddress(
        {
          workflowKey: address.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: address.runRef,
        },
        clientId
      );
      return { runRef: address.runRef, reused: true };
    }
    const seeded = await WorkingFileManager.seedNewRun(
      workspaceRoot,
      address.workflowKey,
      address.runRef,
      {},
      this.host.getLineageRepository()
    );
    await this.switchClientToRunAddress(
      {
        workflowKey: address.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: seeded.runRef,
      },
      clientId
    );
    // Other viewers of the source refresh their run lists to include the new run.
    await this.host.views.invalidateRunViews(
      address.workflowKey,
      address.runRef
    );
    return { runRef: seeded.runRef, reused: false };
  }

  private async readRunFile(
    workspaceRoot: string,
    address: WorkflowRunAddress
  ): Promise<WorkingFile> {
    return JSON.parse(
      await fs.readFile(
        WorkflowPaths.runFilePath(
          workspaceRoot,
          address.workflowKey,
          address.runRef
        ),
        "utf8"
      )
    ) as WorkingFile;
  }

  async seedAndExecuteAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.host.panelClientId
  ): Promise<{ runRef: RunRef }> {
    await this.host.assertNoPendingWorkflowExternalRoots(clientId);
    this.assertViewedRunAddress(address, clientId, "Re-run");
    const workspaceRoot = this.requireWorkspaceRoot();
    await this.assertNoDirectChildExecution(workspaceRoot, address.workflowKey);
    if (this.findExecutionRunRef(address.workflowKey)) {
      throw new Error(
        "Cannot seed a new run while this workflow lineage is executing"
      );
    }
    const seeded = await WorkingFileManager.seedNewRun(
      workspaceRoot,
      address.workflowKey,
      address.runRef,
      {},
      this.host.getLineageRepository(),
      {
        definitionRevision: expectedDefinitionRevision,
        descriptorRevision: expectedDescriptorRevision,
      },
      EXECUTION_STATES.RUNNING
    );
    await this.closeLineageTerminalsForFreshRun(address.workflowKey);
    const instance = this.host.buildWorkflowInstance();
    getPtyProcessManager()?.setPendingController(instance.id, clientId);
    let prepared = false;
    let resolvePrepared!: () => void;
    let rejectPrepared!: (error: unknown) => void;
    const preparedPromise = new Promise<void>((resolve, reject) => {
      resolvePrepared = resolve;
      rejectPrepared = reject;
    });
    void instance
      .executeSeededRun(seeded, address.workflowKey, undefined, async () => {
        await this.switchClientToPreparedExecution(instance, clientId);
        prepared = true;
        resolvePrepared();
      })
      .then(() => {
        if (!prepared) rejectPrepared(new RunDidNotPrepareError());
      })
      .catch((error) => {
        if (!prepared) rejectPrepared(error);
        Log.error(
          `[WorkflowOrchestrator] Failed to execute seeded run: ${getErrorMessage(error)}`
        );
      });
    await preparedPromise;
    return { runRef: seeded.runRef };
  }

  async switchClientToRunAddress(
    address: Extract<WorkflowViewAddress, { kind: "run" }>,
    clientId: string
  ): Promise<void> {
    const send =
      this.host.registry.getViewMessageSinks().get(clientId) ??
      (clientId === this.host.panelClientId
        ? this.host.getStoredPanelSend()
        : undefined);
    if (!send) {
      this.host.registry.getViewAddressRegistry().set(clientId, address);
      return;
    }
    const previousAddress =
      this.host.registry.getViewAddressRegistry().get(clientId) ?? null;
    try {
      await this.host.views.loadRunViewForClient(address, send, clientId);
    } catch (error) {
      Log.warn(
        `[WorkflowOrchestrator] Failed to switch ${clientId} to run ${address.runRef}: ${getErrorMessage(error)}`
      );
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        this.host.registry
          .getViewAddressRegistry()
          .set(clientId, previousAddress);
        return;
      }
      this.host.registry.getViewAddressRegistry().set(clientId, address);
    }
  }

  async closeLineageTerminalsForFreshRun(
    workflowKey: WorkflowKey
  ): Promise<void> {
    const residents = new Set([
      ...this.host.registry.getInstances().values(),
      ...this.host.registry.getRetiredInstances().values(),
    ]);
    await Promise.all(
      [...residents]
        .filter(
          (instance) => instance.getQueueState().workflowKey === workflowKey
        )
        .map((instance) => instance.closeRetainedTerminalsForFreshRun())
    );
  }

  async switchClientToPreparedExecution(
    instance: RunLifecycleInstancePort,
    clientId: string
  ): Promise<void> {
    const instances = this.host.registry.getInstances();
    const retiredInstances = this.host.registry.getRetiredInstances();
    if (!instances.has(instance.id) && !retiredInstances.has(instance.id)) {
      retiredInstances.set(instance.id, instance);
    }
    const workflowKey = instance.getQueueState().workflowKey;
    if (workflowKey) {
      this.host.registry.getLineageExecutionOwners().set(workflowKey, {
        instanceId: instance.id,
        promoted: false,
      });
    }
    const send =
      this.host.registry.getViewMessageSinks().get(clientId) ??
      (clientId === this.host.panelClientId
        ? this.host.getStoredPanelSend()
        : undefined);
    if (!send) {
      this.host.registry.setViewedWorkflowId(clientId, instance.id);
      return;
    }
    await this.host.replayWorkflowStateTo(instance.id, send, clientId);
  }

  async executeDraftAtAddress(
    address: Extract<WorkflowViewAddress, { kind: "draft" }>,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.host.panelClientId
  ): Promise<void> {
    await this.host.assertNoPendingWorkflowExternalRoots(clientId);
    const viewed = this.host.views.getViewAddress(clientId);
    if (
      !viewed ||
      viewed.kind !== WORKFLOW_VIEW_ADDRESS_KIND.DRAFT ||
      viewed.workflowKey !== address.workflowKey
    ) {
      throw new Error("Run no longer targets this client's viewed draft");
    }
    const workspaceRoot = this.requireWorkspaceRoot();
    await readDraftAtRevisions(
      this.host.getLineageRepository(),
      workspaceRoot,
      address.workflowKey,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const instance = this.findInstanceForClient(clientId);
    let prepared = false;
    let resolvePrepared!: () => void;
    let rejectPrepared!: (error: unknown) => void;
    const preparedPromise = new Promise<void>((resolve, reject) => {
      resolvePrepared = resolve;
      rejectPrepared = reject;
    });
    void instance
      .executeLoadedPromptFile(undefined, false, "", false, async () => {
        const state = instance.getQueueState();
        if (state.workflowKey && state.runRef) {
          await this.switchClientToRunAddress(
            {
              workflowKey: state.workflowKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
              runRef: state.runRef,
            },
            clientId
          );
        }
        prepared = true;
        resolvePrepared();
      })
      .then(() => {
        if (!prepared) rejectPrepared(new RunDidNotPrepareError());
      })
      .catch((error) => {
        if (!prepared) rejectPrepared(error);
        Log.error(
          `[WorkflowOrchestrator] Failed to execute draft: ${getErrorMessage(error)}`
        );
      });
    await preparedPromise;
  }

  async startNewRunInsteadAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    confirmEditedSuffix: boolean,
    clientId: string = this.host.panelClientId
  ): Promise<{ runRef: RunRef } | { hasSuffixEdits: true }> {
    this.assertViewedRunAddress(address, clientId, "Start new run instead");
    await this.assertNoDirectChildExecution(
      this.requireWorkspaceRoot(),
      address.workflowKey
    );
    if (this.findExecutionRunRef(address.workflowKey)) {
      throw new Error(
        "Cannot seed a new run while this workflow lineage is executing"
      );
    }
    const discarded = await this.discardContinuationAtRun(
      address,
      expectedDefinitionRevision,
      expectedDescriptorRevision,
      confirmEditedSuffix,
      clientId,
      false
    );
    if (!discarded.discarded) return { hasSuffixEdits: true };
    return this.seedAndExecuteAtRun(
      address,
      discarded.definitionRevision,
      discarded.descriptorRevision,
      clientId
    );
  }

  private async assertNoDirectChildExecution(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<void> {
    const inspection = await readWorkflowLockInspection(
      workspaceRoot,
      workflowKey
    );
    if (inspection.liveness !== WORKFLOW_LOCK_LIVENESS.ACTIVE) return;
    const refusal = await subWorkflowHoldsLineageError(
      workspaceRoot,
      inspection.lock
    );
    if (refusal) throw refusal;
  }

  static describeViewAddress(
    address: WorkflowViewAddress | null | undefined
  ): string {
    return describeViewAddress(address);
  }

  private assertViewedRunAddress(
    address: WorkflowRunAddress,
    clientId: string,
    action: string
  ): void {
    const viewed = this.host.views.getViewAddress(clientId);
    if (
      !viewed ||
      viewed.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN ||
      viewed.workflowKey !== address.workflowKey ||
      viewed.runRef !== address.runRef
    ) {
      throw new Error(
        `${action} no longer targets this client's viewed run ` +
          `(targeted: ${address.workflowKey}/${address.runRef}, ` +
          `viewing: ${RunLifecycleService.describeViewAddress(viewed)})`
      );
    }
  }

  async appendAndContinueAtRun(
    address: WorkflowRunAddress,
    tail: WorkflowStep[],
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.host.panelClientId
  ): Promise<{ definitionRevision: number; descriptorRevision: number }> {
    await this.host.assertNoPendingWorkflowExternalRoots(clientId);
    const {
      workspaceRoot,
      activeInstance,
      allowInterruptedRun,
      pendingRewindOnThisRun,
    } = await this.validateExplicitContinuationTarget(
      address,
      expectedDefinitionRevision,
      expectedDescriptorRevision,
      clientId
    );
    await this.settlePendingRewindForContinuation(
      workspaceRoot,
      address,
      pendingRewindOnThisRun,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const resident =
      activeInstance ??
      this.findResidentInstanceForRun(address.workflowKey, address.runRef);
    const appended = await RunContinuationService.appendStepsToRun(
      workspaceRoot,
      { workflowKey: address.workflowKey, runRef: address.runRef },
      tail,
      expectedDefinitionRevision,
      ConfigurationUtils.getGlobalMaxSteps(),
      this.host.getLineageRepository(),
      allowInterruptedRun
    );
    const instance = resident ?? this.host.buildWorkflowInstance();
    getPtyProcessManager()?.setPendingController(instance.id, clientId);
    await instance.executeContinuationAtRun(
      address.workflowKey,
      address.runRef,
      appended.definitionRevision,
      () => this.switchClientToPreparedExecution(instance, clientId)
    );
    await this.host.views.invalidateRunViews(
      address.workflowKey,
      address.runRef
    );
    return {
      definitionRevision: appended.definitionRevision,
      descriptorRevision: appended.descriptorRevision,
    };
  }

  async continueAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string = this.host.panelClientId
  ): Promise<void> {
    await this.host.assertNoPendingWorkflowExternalRoots(clientId);
    const {
      workspaceRoot,
      activeInstance,
      pendingRewindOnThisRun,
      targetState,
    } = await this.validateExplicitContinuationTarget(
      address,
      expectedDefinitionRevision,
      expectedDescriptorRevision,
      clientId
    );
    assertRunHasWorkToContinue(targetState, pendingRewindOnThisRun);
    await this.settlePendingRewindForContinuation(
      workspaceRoot,
      address,
      pendingRewindOnThisRun,
      expectedDefinitionRevision,
      expectedDescriptorRevision
    );
    const instance =
      activeInstance ??
      this.findResidentInstanceForRun(address.workflowKey, address.runRef) ??
      this.host.buildWorkflowInstance();
    getPtyProcessManager()?.setPendingController(instance.id, clientId);
    await instance.executeContinuationAtRun(
      address.workflowKey,
      address.runRef,
      expectedDefinitionRevision,
      () => this.switchClientToPreparedExecution(instance, clientId)
    );
    await this.host.views.invalidateRunViews(
      address.workflowKey,
      address.runRef
    );
  }

  /**
   * Make sure nothing still claims a pending continuation on a run that is
   * about to continue. A descriptor-backed rewind is committed; a run-file
   * flag the descriptor does not back (an orphan written back by a stale
   * instance) is cleared. Every resident instance bound to the run then drops
   * its in-memory copy, so none can rewrite the flag if the continuation fails
   * before the executing instance reloads.
   */
  private async settlePendingRewindForContinuation(
    workspaceRoot: string,
    address: WorkflowRunAddress,
    pendingRewindOnThisRun: boolean,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number
  ): Promise<void> {
    if (pendingRewindOnThisRun) {
      await WorkingFileManager.commitPendingRewind(
        workspaceRoot,
        address.workflowKey,
        address.runRef,
        expectedDefinitionRevision,
        expectedDescriptorRevision,
        this.host.getLineageRepository()
      );
    } else {
      await WorkingFileManager.clearOrphanedPendingRewind(
        workspaceRoot,
        address.workflowKey,
        address.runRef,
        this.host.getLineageRepository()
      );
    }
    for (const instance of this.findResidentInstancesForRun(
      address.workflowKey,
      address.runRef
    )) {
      instance.clearPendingRewind();
    }
  }

  async validateExplicitContinuationTarget(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    clientId: string
  ): Promise<ExplicitContinuationValidation> {
    this.assertViewedRunAddress(address, clientId, "Continuation");
    const workspaceRoot = this.requireWorkspaceRoot();
    const descriptor = await this.host
      .getLineageRepository()
      .readDescriptor(workspaceRoot, address.workflowKey);
    assertDescriptorRevision(expectedDescriptorRevision, descriptor.revision);
    const pendingRewindOnThisRun =
      descriptor.pendingEdit?.kind === WORKTREE_EDIT_KINDS.REWIND &&
      descriptor.pendingEdit.runRef === address.runRef;
    if (descriptor.pendingEdit && !pendingRewindOnThisRun) {
      throw new Error("This workflow has a draft or pending continuation");
    }

    const activeInstance = this.findActiveInstanceForLineage(
      address.workflowKey
    );
    if (
      activeInstance &&
      activeInstance.getExecutionRunRef() !== address.runRef
    ) {
      throw new Error("Another run in this workflow lineage is executing");
    }
    if (
      activeInstance &&
      activeInstance.getQueueState().status !== EXECUTION_STATES.PAUSED
    ) {
      throw new Error("Cannot continue while this run is actively executing");
    }

    const lockInspection = await readWorkflowLockOwnershipInspection(
      workspaceRoot,
      address.workflowKey,
      this.host.getRunnerHostIdentity(),
      {
        onIdentityDiagnostic: (diagnostic) =>
          Log.warn(
            `[WorkflowOrchestrator] continuation lock identity contradiction: ${JSON.stringify(diagnostic)}`
          ),
      }
    );
    const activeInspection =
      lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE
        ? lockInspection
        : undefined;
    const activeLock = activeInspection?.lock;
    const lockNamesTarget = activeLock?.runRef === address.runRef;
    // Q7 (design §7.2): a child continued directly holds this run's tree
    // lock over its idle run file; continuing the run would take it over.
    if (
      lockNamesTarget &&
      (await classifyRunTreeLock(workspaceRoot, address, activeLock)) ===
        RUN_TREE_LOCK_STATES.CHILDREN
    ) {
      throw new Error(SUB_WORKFLOW_RUNNING_MESSAGE);
    }
    if (activeLock && !activeInstance) {
      if (activeInspection.locality === WORKFLOW_LOCK_LOCALITIES.SELF) {
        const retainedResident = lockNamesTarget
          ? this.findResidentInstanceForRun(address.workflowKey, address.runRef)
          : undefined;
        if (!retainedResident?.ownsRunnerLock()) {
          Log.error(
            `[WorkflowOrchestrator] self-owned but untracked execution for ${address.workflowKey}/${activeLock.runRef}`
          );
          throw new Error(
            "Self-owned execution is not tracked by this process; refusing continuation"
          );
        }
      } else if (
        activeInspection.locality === WORKFLOW_LOCK_LOCALITIES.INDETERMINATE
      ) {
        throw new Error(
          "Cannot continue while execution ownership is indeterminate"
        );
      } else {
        throw new Error(
          lockNamesTarget
            ? "The requested run is executing in another process"
            : "Another run in this workflow lineage is executing"
        );
      }
    }
    if (activeLock && !lockNamesTarget) {
      throw new Error("Another run in this workflow lineage is executing");
    }

    const target = JSON.parse(
      await fs.readFile(
        WorkflowPaths.runFilePath(
          workspaceRoot,
          address.workflowKey,
          address.runRef
        ),
        "utf8"
      )
    ) as WorkingFile;
    assertDefinitionRevision(
      expectedDefinitionRevision,
      target.definitionRevision
    );
    const targetState =
      target._runtime?.executionState ?? EXECUTION_STATES.IDLE;
    const activeTarget =
      activeInstance?.getExecutionRunRef() === address.runRef;
    const interruptedRun =
      (targetState === EXECUTION_STATES.RUNNING ||
        targetState === EXECUTION_STATES.PAUSED) &&
      !activeTarget &&
      lockInspection.liveness !== WORKFLOW_LOCK_LIVENESS.ACTIVE;
    if (
      targetState === EXECUTION_STATES.PAUSING ||
      targetState === EXECUTION_STATES.CANCELLING ||
      ((targetState === EXECUTION_STATES.RUNNING ||
        targetState === EXECUTION_STATES.PAUSED) &&
        !activeTarget &&
        !interruptedRun)
    ) {
      throw new Error(`Cannot continue while run is in state ${targetState}`);
    }
    return {
      workspaceRoot,
      activeInstance,
      allowInterruptedRun: interruptedRun,
      pendingRewindOnThisRun,
      targetState,
    };
  }

  async discardContinuationAtRun(
    address: WorkflowRunAddress,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    confirmEditedSuffix: boolean = false,
    clientId: string = this.host.panelClientId,
    invalidate: boolean = true
  ): Promise<DiscardContinuationResult> {
    this.assertViewedRunAddress(address, clientId, "Discard continuation");
    const workspaceRoot = this.requireWorkspaceRoot();
    const result = await WorkingFileManager.discardPendingRewind(
      workspaceRoot,
      address.workflowKey,
      address.runRef,
      expectedDefinitionRevision,
      expectedDescriptorRevision,
      confirmEditedSuffix,
      this.host.getLineageRepository()
    );
    if (!result.discarded) return result;
    for (const instance of this.findResidentInstancesForRun(
      address.workflowKey,
      address.runRef
    )) {
      await instance.resyncWorkingFileFromDisk();
    }
    if (invalidate) {
      await this.host.views.invalidateRunViews(
        address.workflowKey,
        address.runRef,
        {
          fromRevision: expectedDefinitionRevision,
          restoredRevision: result.definitionRevision,
          descriptorRevision: result.descriptorRevision,
        }
      );
    }
    return result;
  }

  /**
   * The user's answer to a run or draft definition changed outside ctrlyoke
   * (`definitionChangedOutside` on the run view). Residents that only cache
   * the file adopt the answer; the executing owner rejects outside changes on
   * its own and picks up an accepted one at its next merge.
   */
  async resolveDefinitionChangeAtAddress(
    viewAddress: WorkflowViewAddress,
    decision: RunDefinitionDecision
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    const address = requireLineageViewAddress(viewAddress);
    const filePath =
      address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
        ? WorkflowPaths.runFilePath(
            workspaceRoot,
            address.workflowKey,
            address.runRef
          )
        : WorkflowPaths.draftFilePath(workspaceRoot, address.workflowKey);
    const resolved = await WorkingFileManager.resolveDefinitionChange(
      filePath,
      decision
    );
    if (address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      await this.host.views.invalidateDraftViews(address.workflowKey);
      return;
    }
    if (resolved) {
      for (const instance of this.findResidentInstancesForRun(
        address.workflowKey,
        address.runRef
      )) {
        await this.reconcileResidentWithRunFile(instance, address.runRef);
      }
    }
    await this.host.views.publishRunRevisionsToViewers(
      address.workflowKey,
      address.runRef
    );
    await this.host.views.invalidateRunViews(
      address.workflowKey,
      address.runRef
    );
  }

  async commitPendingRewindRevision(
    workflowKey: WorkflowKey,
    runRef: RunRef,
    definitionRevision: number,
    workingFile: WorkingFile
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    await new OutputHistoryManager(workspaceRoot).commitDefinitionRevision(
      WorkflowPaths.manifestPath(workspaceRoot, workflowKey, runRef),
      {
        definitionRevision,
        definition: buildDefinitionSnapshot(
          await this.host
            .getLineageRepository()
            .readWorkflowDisplayName(workspaceRoot, workflowKey),
          workingFile.steps ?? [],
          workingFile._runtime?.pendingRewind?.fromStepIndex,
          workingFile.finalStep,
          workingFile.worktree,
          workingFile.parallelGroups
        ),
      }
    );
  }

  async deleteRunAtAddress(
    address: WorkflowRunAddress,
    send: (message: unknown) => void,
    clientId: string = this.host.panelClientId
  ): Promise<void> {
    if (this.findExecutionRunRef(address.workflowKey) === address.runRef) {
      throw new Error("Cannot delete an executing run");
    }
    const workspaceRoot = this.requireWorkspaceRoot();
    const historyManager = new OutputHistoryManager(workspaceRoot);
    const deletedRunId = (
      await historyManager.getRunSummaries(address.workflowKey)
    ).find((summary) => summary.runRef === address.runRef)?.runId;
    const trash = new HistoryTrashRepository(workspaceRoot).begin(
      HISTORY_TRASH_ENTRY_KINDS.RUN,
      clientId
    );
    try {
      await historyManager.deleteRunByRef(
        address.workflowKey,
        address.runRef,
        trash
      );
    } catch (error) {
      if (trash.isEmpty) throw error;
      // The run is already safely in this batch. Search-index refresh failures
      // after the move must not turn a successful delete into an error toast.
      Log.warn(
        `[RunLifecycleService] post-delete work failed for ${address.workflowKey}/${address.runRef}: ${getErrorMessage(error)}`
      );
    }
    let remaining = await historyManager.getRunSummaries(address.workflowKey);
    let fallback = await this.getExistingLineageFallback(
      workspaceRoot,
      address.workflowKey,
      remaining
    );
    let kept = false;
    if (!fallback) {
      remaining = [];
      kept = !(await this.moveEmptiedLineageAndCommitOnFailure(
        trash,
        address.workflowKey,
        send
      ));
    }
    const trashed = await trash.commit();
    if (trashed) send(toHistoryTrashedMessage(trashed));
    this.host.forgetRunActivity(address.workflowKey, address.runRef);
    if (!fallback) {
      if (!kept) this.unloadLineageViewers(address.workflowKey, clientId, send);
      return;
    }
    const targets = [
      ...this.host.registry.getViewAddressRegistry().entries(),
    ].filter(([, candidate]) => candidate?.workflowKey === address.workflowKey);
    const displacedAViewer = targets.some(
      ([, currentAddress]) =>
        currentAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        currentAddress.runRef === address.runRef
    );
    try {
      await this.refreshRunViewsForLineages(
        [address.workflowKey],
        send,
        clientId,
        (currentAddress) =>
          currentAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
          currentAddress.runRef === address.runRef
            ? fallback
            : currentAddress
      );
    } catch (error) {
      Log.warn(
        `[RunLifecycleService] could not refresh views after deleting ${address.workflowKey}/${address.runRef}: ${getErrorMessage(error)}`
      );
    }
    if (displacedAViewer) {
      const fallbackSummary = remaining.find(
        (summary) =>
          fallback.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
          summary.runRef === fallback.runRef
      );
      const fallbackLabel = fallbackSummary
        ? `Run ${fallbackSummary.runId}`
        : "the draft";
      const message =
        deletedRunId !== undefined
          ? `Run ${deletedRunId} was deleted — you're now viewing ${fallbackLabel}.`
          : `That run was deleted — you're now viewing ${fallbackLabel}.`;
      this.notifyUserFeedback(message);
    }
  }

  async deleteAllRunsForLineage(
    workflowKey: WorkflowKey,
    send: (message: unknown) => void,
    clientId: string = this.host.panelClientId
  ): Promise<void> {
    const workspaceRoot = this.requireWorkspaceRoot();
    const historyManager = new OutputHistoryManager(workspaceRoot);
    const executionRunRef = this.findExecutionRunRef(workflowKey);
    const runRefs = await historyManager.getRunsForWorkflow(workflowKey);
    const trash = new HistoryTrashRepository(workspaceRoot).begin(
      HISTORY_TRASH_ENTRY_KINDS.LINEAGE_RUNS,
      clientId
    );
    for (const runRef of runRefs) {
      if (runRef === executionRunRef) continue;
      try {
        await historyManager.deleteRunByRef(workflowKey, runRef, trash);
      } catch (error) {
        Log.warn(
          `[WorkflowOrchestrator] deleteAllRunsForLineage: failed to delete ${workflowKey}/${runRef}:`,
          error
        );
      }
    }
    let remaining = await historyManager.getRunSummaries(workflowKey);
    let fallback = await this.getExistingLineageFallback(
      workspaceRoot,
      workflowKey,
      remaining
    );
    let kept = false;
    if (!fallback && executionRunRef === undefined) {
      kept = !(await this.moveEmptiedLineageAndCommitOnFailure(
        trash,
        workflowKey,
        send
      ));
      remaining = [];
    }
    const trashed = await trash.commit();
    if (trashed) send(toHistoryTrashedMessage(trashed));
    for (const item of trashed?.items ?? []) {
      if (item.wholeLineage) {
        this.host.forgetRunActivity(item.workflowKey);
      } else {
        for (const runRef of item.runRefs) {
          this.host.forgetRunActivity(item.workflowKey, runRef);
        }
      }
    }
    if (!fallback) {
      if (!kept) this.unloadLineageViewers(workflowKey, clientId, send);
      return;
    }
    try {
      await this.refreshRunViewsForLineages(
        [workflowKey],
        send,
        clientId,
        (currentAddress) =>
          currentAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
          currentAddress.runRef !== executionRunRef
            ? fallback
            : currentAddress
      );
    } catch (error) {
      Log.warn(
        `[RunLifecycleService] could not refresh views after deleting runs for ${workflowKey}: ${getErrorMessage(error)}`
      );
    }
  }

  /**
   * A lineage left with no runs and no draft goes to Recently deleted with
   * its hidden child lineages. A live descendant lineage, or a run with a live
   * or paused child run, keeps the (empty) lineage
   * instead: the runs already in the batch stay deleted and nothing else moves.
   */
  private async moveEmptiedLineage(
    trash: ReturnType<HistoryTrashRepository["begin"]>,
    workflowKey: WorkflowKey
  ): Promise<boolean> {
    try {
      await trash.moveLineageTree(
        workflowKey,
        (key) => this.findExecutionRunRef(key) !== undefined
      );
      return true;
    } catch (error) {
      if (
        !(error instanceof LiveLineageDeleteError) &&
        !(error instanceof ActiveDescendantDeleteError)
      ) {
        throw error;
      }
      Log.warn(
        `[RunLifecycleService] kept ${workflowKey}: ${getErrorMessage(error)}`
      );
      return false;
    }
  }

  private async moveEmptiedLineageAndCommitOnFailure(
    trash: ReturnType<HistoryTrashRepository["begin"]>,
    workflowKey: WorkflowKey,
    send: (message: unknown) => void
  ): Promise<boolean> {
    try {
      return await this.moveEmptiedLineage(trash, workflowKey);
    } catch (error) {
      const trashed = await trash.commit();
      if (trashed) send(toHistoryTrashedMessage(trashed));
      throw error;
    }
  }

  private async getExistingLineageFallback(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    remaining: Awaited<ReturnType<OutputHistoryManager["getRunSummaries"]>>
  ): Promise<WorkflowViewAddress | undefined> {
    try {
      await fs.access(WorkflowPaths.draftFilePath(workspaceRoot, workflowKey));
      return { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
    } catch {
      const newestRun = [...remaining].sort((left, right) =>
        right.runRef.localeCompare(left.runRef)
      )[0];
      return newestRun
        ? {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: newestRun.runRef,
          }
        : undefined;
    }
  }

  private unloadLineageViewers(
    workflowKey: WorkflowKey,
    clientId: string,
    send: (message: unknown) => void
  ): void {
    const registry = this.host.registry;
    for (const [viewerClientId, address] of registry
      .getViewAddressRegistry()
      .entries()) {
      if (address?.workflowKey !== workflowKey) continue;
      registry.setViewedWorkflowId(viewerClientId, null);
      registry.getViewAddressRegistry().set(viewerClientId, null);
      const targetSend =
        registry.getViewMessageSinks().get(viewerClientId) ??
        (viewerClientId === clientId ? send : undefined);
      targetSend?.({ type: MESSAGE_TYPES.WORKFLOW_UNLOADED });
    }
  }

  /** Reloads open views and drilled caches after a lineage's run set changes. */
  async refreshRunViewsForLineages(
    workflowKeys: readonly WorkflowKey[],
    send: (message: unknown) => void,
    clientId: string = this.host.panelClientId,
    resolveAddress?: (
      address: WorkflowViewAddress,
      latestRunRef?: RunRef
    ) => WorkflowViewAddress
  ): Promise<void> {
    const registry = this.host.registry.getViewAddressRegistry();
    for (const workflowKey of new Set(workflowKeys)) {
      const targets = [...registry.entries()].filter(
        ([, address]) => address?.workflowKey === workflowKey
      );
      const latestRunRef = resolveAddress
        ? (
            await new OutputHistoryManager(
              this.requireWorkspaceRoot()
            ).getRunSummaries(workflowKey)
          )[0]?.runRef
        : undefined;
      await Promise.all(
        targets.map(async ([targetClientId, currentAddress]) => {
          if (!currentAddress) return;
          // An inline projection is never reloaded as a run view: its stack
          // re-resolves against its base on its own (design §3). It moves only
          // when its base itself is replaced, which leaves the projection.
          const lineageAddress =
            currentAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
              ? currentAddress.base
              : currentAddress;
          const targetAddress = resolveAddress
            ? resolveAddress(lineageAddress, latestRunRef)
            : lineageAddress;
          if (
            currentAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE &&
            sameViewAddress(targetAddress, lineageAddress)
          ) {
            return;
          }
          const targetSend =
            targetClientId === clientId
              ? send
              : this.host.registry.getViewMessageSinks().get(targetClientId);
          if (!targetSend) return;
          await this.host.views.loadRunViewForClient(
            targetAddress,
            targetSend,
            targetClientId
          );
        })
      );
      await this.host.views.pushRunSummariesRefreshIfNotAlreadyViewing(
        workflowKey,
        send,
        targets.map(([targetClientId]) => targetClientId),
        clientId
      );
    }
  }

  findExecutionRunRef(workflowKey: WorkflowKey): RunRef | undefined {
    for (const instance of this.host.registry.getInstances().values()) {
      const state = instance.getQueueState();
      if (
        state.workflowKey === workflowKey &&
        isExecutionOwnerState(state.status)
      ) {
        return instance.getExecutionRunRef() ?? state.runRef;
      }
    }
    return this.host.getExternalExecutionRunRef(workflowKey);
  }

  findResidentInstanceForRun(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): RunLifecycleInstancePort | undefined {
    return this.findResidentInstancesForRun(workflowKey, runRef)[0];
  }

  /**
   * {@link findResidentInstanceForRun}, reconciled with the run file before it
   * is handed back to act on. Use this whenever the instance is about to
   * mutate or execute the run, never a bare lookup.
   */
  async findCurrentResidentInstanceForRun(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<RunLifecycleInstancePort | undefined> {
    const resident = this.findResidentInstanceForRun(workflowKey, runRef);
    if (resident) {
      await this.reconcileResidentWithRunFile(resident, runRef);
    }
    return resident;
  }

  /**
   * Bring a resident instance's queue up to date with `runRef`'s working file
   * unless this instance owns that run's execution. A resident that is not
   * executing (typically a retired one, kept after its run finished) is only
   * a cache of the file as this process last wrote it, and another process
   * sharing the state home (a shared-state dev host, the CLI) may have
   * appended to and run it since. Acting on that cache rejects appends as
   * revision conflicts and writes its stale `currentIndex` and totals back
   * over the other writer's progress. The executing owner (or the holder of
   * the runner lock) is the newest copy and is left alone.
   */
  async reconcileResidentWithRunFile(
    instance: RunLifecycleInstancePort,
    /**
     * The run: a top-level run's `RunRef`, or the full address of a child run
     * (a joined child's resident is a cache of the join of its root file and
     * its `run.json`, design §5.4, and goes stale the same way).
     */
    target: RunRef | RunAddress
  ): Promise<void> {
    const state = instance.getQueueState();
    const bound = WorkflowPaths.queueRunAddress(state);
    const executesRun =
      isExecutionOwnerState(state.status) &&
      (typeof target === "string"
        ? (instance.getExecutionRunRef() ?? state.runRef) === target
        : bound !== undefined && WorkflowPaths.isSameRunAddress(bound, target));
    if (executesRun || instance.ownsRunnerLock()) {
      return;
    }
    await instance.resyncWorkingFileFromDisk();
  }

  /**
   * {@link findCurrentResidentInstanceForRun} for a child run's address: the
   * resident bound to it, reconciled with its join before it is acted on.
   */
  async findCurrentResidentInstanceForRunAddress(
    address: RunAddress
  ): Promise<RunLifecycleInstancePort | undefined> {
    const resident = [
      ...this.host.registry.getInstances().values(),
      ...this.host.registry.getRetiredInstances().values(),
    ].find((instance) => {
      const bound = WorkflowPaths.queueRunAddress(instance.getQueueState());
      return (
        bound !== undefined && WorkflowPaths.isSameRunAddress(bound, address)
      );
    });
    if (resident) await this.reconcileResidentWithRunFile(resident, address);
    return resident;
  }

  /** Every live, then retired, instance whose queue is bound to this run. */
  private findResidentInstancesForRun(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): RunLifecycleInstancePort[] {
    return [
      ...this.host.registry.getInstances().values(),
      ...this.host.registry.getRetiredInstances().values(),
    ].filter((instance) => {
      const state = instance.getQueueState();
      return state.workflowKey === workflowKey && state.runRef === runRef;
    });
  }

  private findActiveInstanceForLineage(
    workflowKey: WorkflowKey
  ): RunLifecycleInstancePort | undefined {
    return [...this.host.registry.getInstances().values()].find((instance) => {
      const state = instance.getQueueState();
      return (
        state.workflowKey === workflowKey && isExecutionOwnerState(state.status)
      );
    });
  }

  private findInstanceForClient(clientId: string): RunLifecycleInstancePort {
    return this.host.getInstanceForClient(clientId);
  }

  private requireWorkspaceRoot(): string {
    const workspaceRoot = this.host.getWorkspaceRoot();
    if (!workspaceRoot) throw new Error("No workspace folder is open");
    return workspaceRoot;
  }

  private notifyUserFeedback(message: string): void {
    notifyUserFeedback(
      this.host.getUserFeedbackSink(),
      USER_FEEDBACK_SEVERITY.INFO,
      message
    );
  }
}
