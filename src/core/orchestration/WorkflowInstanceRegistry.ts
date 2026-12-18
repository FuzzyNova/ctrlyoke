import { pathsEqual } from "../../utils/PathCasing";
import { RunTreeLockHosts } from "./RunTreeLockHost";
import { childPathKey } from "../../utils/ChildRunSelector";
import { isSameRunAddress } from "../../utils/WorkflowPaths";
import { isRunAddressWithin } from "../../utils/ChildRunIdentity";
import * as path from "path";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { foldDescendantAttention } from "../../utils/DescendantAttention";
import { InlineProjectionRegistry } from "./InlineProjectionRegistry";
import {
  ChildDefinitionTransaction,
  type ChildDefinitionCommitted,
} from "./ChildDefinitionTransaction";
import { HarnessCapabilityRegistry } from "../HarnessCapabilityRegistry";
import { HarnessIntegration } from "../HarnessIntegration";
import { IntegrationFactory } from "../IntegrationFactory";
import {
  WorkflowInstance,
  type WorkflowInstanceExecutionOptions,
} from "../WorkflowInstance";
import { SubWorkflowLauncher } from "./SubWorkflowLauncher";
import type {
  RunAddress,
  SubWorkflowInstance,
  SubWorkflowInstanceOptions,
} from "../../types/SubWorkflowTypes";
import type { PlatformAdapter } from "../../platform/PlatformAdapter";
import type {
  QueueState,
  PromptFile,
  RunnerHostIdentity,
  RunRef,
  WorkflowKey,
  WorkflowSummary,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import { workflowDisplayStep } from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  IN_FLIGHT_EXECUTION_STATES,
  TERMINAL_SESSION_STATUS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type ExecutionState,
  type HarnessId,
} from "../../types/DashboardConstants";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type { ActiveTerminalWorkflowRef } from "../../types/WebviewMessageTypes";
import type { HarnessUsageSnapshot } from "../../types/UsageTypes";
import type { UserFeedbackSink } from "../UserFeedbackSink";
import type { FileWatcherFactory } from "../HostPorts";
import type { DashboardHostActions } from "../HostPorts";
import type { UserInteractionPort } from "../../ui/UserInteractionPort";
import { getPtyProcessManager } from "../harness/PtyProcessManager";
import { Log } from "../../utils/Log";
import type { RunViewPublisherRegistryPort } from "./RunViewPublisher";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import type { RunLifecycleRegistryPort } from "./RunLifecycleService";

export interface LineageExecutionClaim {
  instanceId: string;
  promoted: boolean;
}

/**
 * Whether the run at `own` must adopt a commit: the root (its file holds every
 * definition of the tree), the committed run, or a run below it, whose
 * definition inherits from the committed one.
 */
export function adoptsCommittedDefinition(
  own: RunAddress,
  committed: Pick<ChildDefinitionCommitted, "address" | "root">
): boolean {
  return (
    isSameRunAddress(own, committed.root) ||
    isRunAddressWithin(own, committed.address)
  );
}

export function isExecutionOwnerState(status: QueueState["status"]): boolean {
  return ACTIVE_EXECUTION_STATES.has(status);
}

function isSpentExecutionOwnerState(status: QueueState["status"]): boolean {
  return (
    status === EXECUTION_STATES.COMPLETED ||
    status === EXECUTION_STATES.ERROR ||
    status === EXECUTION_STATES.STOPPED
  );
}

export function lineageAddressOf(
  state: QueueState | undefined
): WorkflowViewAddress | null {
  if (!state?.workflowKey) return null;
  return state.runRef
    ? {
        workflowKey: state.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: state.runRef,
      }
    : {
        workflowKey: state.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
}

export interface WorkflowInstanceRegistryBuildPort {
  readonly platform: PlatformAdapter;
  readonly dashboardSink: IDashboardSink;
  readonly dashboardBroadcast: WorkflowInstanceRegistryBroadcastPort;
  readonly integrationFactory: IntegrationFactory;
  readonly resolveDetectorIntegration: (
    harnessOverride?: HarnessId
  ) => HarnessIntegration;
  readonly propagateWorkflowNameToIntegrations: (
    name: string | undefined
  ) => void;
  readonly updateStatusBar: () => void;
  readonly currentWorkspaceFolderPath: string | undefined;
  readonly compatibilityRegistry: HarnessCapabilityRegistry;
  readonly userFeedbackSink: UserFeedbackSink;
  readonly getHarnessUsageSnapshots: () => HarnessUsageSnapshot[];
  readonly refreshHarnessUsage: (harnessId: HarnessId) => Promise<void>;
  readonly approveSecretGrantsForWorkflow: (
    workflow: PromptFile,
    workspaceRoot: string
  ) => Promise<void>;
  readonly runnerHostIdentity: RunnerHostIdentity;
  /** Host file watcher for each instance's working file; omitted → polling. */
  readonly fileWatcherFactory?: FileWatcherFactory;
  readonly dashboardHostActions?: DashboardHostActions;
}

export interface WorkflowInstanceRegistryBroadcastPort {
  readonly notifyWorkflowAdded: (
    summary: ReturnType<WorkflowInstance["getSummary"]>
  ) => void;
  readonly notifyWorkflowSummaryUpdated: (
    summary: ReturnType<WorkflowInstance["getSummary"]>
  ) => void;
  readonly notifyWorkflowDismissed: (workflowId: string) => void;
}

/** Narrow host services used by the instance registry and its lifecycle listener. */
export interface WorkflowInstanceRegistryHost extends WorkflowInstanceRegistryBuildPort {
  readonly panelClientId: string;
  readonly getStoredPanelSend: () => ((message: unknown) => void) | undefined;
  readonly replayWorkflowStateTo: (
    workflowId: string,
    send: (message: unknown) => void,
    clientId: string
  ) => Promise<void>;
  readonly approvePendingWorkflowExternalRootsForClient: (
    clientId: string,
    send?: (message: unknown) => void,
    port?: UserInteractionPort,
    promptUser?: boolean
  ) => Promise<string[]>;
  readonly emitWorkflowExternalRootsApprovalState: (
    clientId: string,
    workflowId: string,
    pendingRoots: string[],
    send: (message: unknown) => void
  ) => void;
  readonly saveState: () => Promise<void>;
  readonly ensureCoordinationWatchSession: (executionRoot: string) => void;
  readonly getActiveWorkflowId: () => string | null;
  readonly fireActiveQueueStateChanged: (state: QueueState | undefined) => void;
  readonly getActiveQueueState: () => QueueState | undefined;
  readonly getActiveTerminalWorkflowRefs: () => ActiveTerminalWorkflowRef[];
  readonly syncExecutingRunViews: (instance: WorkflowInstance) => void;
  /** Every instance state change, before a terminal state retires it. */
  readonly observeWorkflowActivity: (summary: WorkflowSummary) => void;
  /**
   * A child run's progress changed, so its parent's summary rows refresh.
   * `settled` is set once the child's execution is over or paused: a client
   * showing that child needs its fresh summary and warnings too.
   */
  readonly childProgress?: (child: ChildRunAddress, settled: boolean) => void;
  /**
   * A top-level run reached a terminal or paused state: every client showing
   * it needs its fresh summary (`endReason`, totals) and warnings pushed.
   */
  readonly runSummaryChanged?: (run: RunAddress) => void;
  /**
   * A running queue adopted root settings another writer committed (an
   * ancestor's edit, or another process's): viewers of `run` need its
   * workflow properties again.
   */
  readonly rootPropertiesAdopted?: (run: RunAddress) => void;
  /**
   * A resident instance's queue changed: inline projections open on its draft
   * (`runRef: null`) or run re-resolve against it (design §3).
   */
  readonly refreshInlineProjections?: (match: {
    workflowKey: WorkflowKey;
    runRef: RunRef | null;
  }) => void;
  /**
   * A client's view address was set or re-delivered (navigation, refresh or an
   * inline-projection move). Whatever hangs off the viewed definition, such as
   * the Test run badges of its wrapper rows, follows it here.
   */
  readonly viewAddressUpdated?: (
    clientId: string,
    address: WorkflowViewAddress
  ) => void;
  readonly viewAddressChanged?: (clientId: string) => void;
  /** A client navigated to a different instance or run address. */
  readonly acknowledgeWorkflowView: (
    workflowId: string | null,
    address: WorkflowViewAddress | null
  ) => void;
}

/** Owns workflow instances, retirement, lineage binding, and client viewers. */
export class WorkflowInstanceRegistry
  implements RunViewPublisherRegistryPort, RunLifecycleRegistryPort
{
  private readonly subWorkflowLauncher: SubWorkflowLauncher;
  private readonly instances = new Map<string, WorkflowInstance>();
  private readonly retiredInstances = new Map<string, WorkflowInstance>();
  private readonly retiredChildAttention = new Map<
    string,
    Map<string, typeof EXECUTION_STATES.ERROR>
  >();

  private rootRunKey(address: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }): string {
    return JSON.stringify([address.workflowKey, address.runRef]);
  }
  private readonly viewerRegistry = new Map<string, string | null>();
  private readonly viewAddressRegistry = new Map<
    string,
    WorkflowViewAddress | null
  >();
  private readonly viewMessageSinks = new Map<
    string,
    (message: unknown) => void
  >();
  private readonly lineageBindingClients = new Set<string>();
  /** Per-client inline-projection stacks; they move the client's view address. */
  private readonly inlineProjections = new InlineProjectionRegistry({
    getViewAddress: (clientId) =>
      this.viewAddressRegistry.get(clientId) ?? null,
    setViewAddress: (clientId, address) =>
      this.setViewAddress(clientId, address),
    getViewedWorkflowId: (clientId) => this.getViewedWorkflowId(clientId),
  });
  private readonly lineageExecutionOwners = new Map<
    WorkflowKey,
    LineageExecutionClaim
  >();
  private readonly externallyCreatedInstanceIds = new Set<string>();
  private readonly announcedExternalWorkflowIds = new Set<string>();
  /**
   * Sub-workflow children whose launcher still owns them (`done` has not
   * settled). The registry never retires or disposes these on its own: a D6
   * continuation emits the child's restored STOPPED/ERROR state while it
   * loads, and disposing it then orphans the continuation. Host shutdown
   * still disposes them.
   */
  private readonly launcherOwnedInstanceIds = new Set<string>();

  /**
   * This window's run tree locks: a joined child continued directly runs
   * under its root's lock through these (design §7.2). A root with a step in
   * flight here refuses such a continue (Q6).
   */
  readonly runTreeLockHosts = new RunTreeLockHosts((root) => {
    const status = this.findInstanceForRunAddress(root)?.getQueueState().status;
    return status !== undefined && IN_FLIGHT_EXECUTION_STATES.has(status);
  });

  constructor(
    private readonly host: WorkflowInstanceRegistryHost,
    private readonly instanceFactory: (
      ...args: ConstructorParameters<typeof WorkflowInstance>
    ) => WorkflowInstance = (...args) => new WorkflowInstance(...args)
  ) {
    this.viewerRegistry.set(this.host.panelClientId, null);
    this.subWorkflowLauncher = new SubWorkflowLauncher(
      (options) => this.createLauncherOwnedInstance(options),
      (instance) => this.releaseLauncherOwnedInstance(instance)
    );
    this.childDefinitionCommits = ChildDefinitionTransaction.onDidCommit(
      (committed) => this.adoptChildDefinitionCommit(committed)
    );
  }

  private readonly childDefinitionCommits: { dispose(): void };

  /**
   * A definition was committed into a root's run file (a joined child's, or
   * the root's own settings): the active root, the committed run and every
   * run below it in this state root adopt it before their watchers' next
   * event (design §5.4). Idle residents reconcile when next addressed;
   * reloading them here could adopt another process's RUNNING state.
   */
  private async adoptChildDefinitionCommit({
    stateRoot,
    address,
    root,
  }: ChildDefinitionCommitted): Promise<void> {
    const live = [
      ...this.instances.values(),
      ...this.retiredInstances.values(),
    ];
    await Promise.all(
      live
        .filter((instance) => {
          const own = instance.getRunAddress();
          const instanceRoot = instance.getStateRoot();
          return (
            instanceRoot !== undefined &&
            pathsEqual(instanceRoot, stateRoot) &&
            ACTIVE_EXECUTION_STATES.has(instance.getQueueState().status) &&
            own !== undefined &&
            adoptsCommittedDefinition(own, { address, root })
          );
        })
        .map((instance) => instance.adoptDiskDefinition())
    );
  }

  /** Stop listening for joined-child commits (host shutdown). */
  dispose(): void {
    this.childDefinitionCommits.dispose();
    this.runTreeLockHosts
      .dispose()
      .catch((error) =>
        Log.warn(
          "[WorkflowInstanceRegistry] failed to release the run tree locks:",
          error
        )
      );
  }

  /**
   * An instance for a run that is launched rather than opened by a client (a
   * sub-workflow child, or an inline workflow's Test run). Its own children
   * launch through the shared sub-workflow launcher, and the registry leaves
   * it alone until {@link releaseLauncherOwnedInstance}.
   */
  createLauncherOwnedInstance({
    ancestorPaths,
  }: SubWorkflowInstanceOptions): WorkflowInstance {
    const instance = this.createExternalWorkflowInstance({
      subWorkflowHost: this.subWorkflowLauncher,
      ancestorPaths,
    });
    this.launcherOwnedInstanceIds.add(instance.id);
    return instance;
  }

  /** A sub-workflow launcher still owns this instance; see `launcherOwnedInstanceIds`. */
  private isLauncherOwned(workflowId: string): boolean {
    return this.launcherOwnedInstanceIds.has(workflowId);
  }

  /**
   * An instance for a joined child the dashboard continues directly (design
   * §7.2). Owned like a launched child until {@link releaseLauncherOwnedInstance};
   * its ancestor paths come from the child's own launch record, not from a
   * launching parent.
   */
  createDirectChildContinueInstance(): WorkflowInstance {
    const instance = this.createExternalWorkflowInstance({
      subWorkflowHost: this.subWorkflowLauncher,
    });
    this.launcherOwnedInstanceIds.add(instance.id);
    return instance;
  }

  /**
   * The launcher is done with a child: retire it as any finished instance.
   * A child it leaves unfinished (IDLE after a failed launch, PAUSED after a
   * failed resume) is retired too when no client views it, as closing the
   * last viewer would have done had the launcher not owned it then; a viewed
   * one stays for its viewer. Retiring a PAUSED run disposes only the
   * instance: the pause stays on disk and the run stays continuable.
   */
  releaseLauncherOwnedInstance(child: SubWorkflowInstance): void {
    if (!this.launcherOwnedInstanceIds.delete(child.id)) return;
    const instance = this.instances.get(child.id);
    if (!instance || instance.isDisposed) return;
    const childRun = instance.getQueueState().childRun;
    const status = instance.getQueueState().status;
    const inFlight =
      isExecutionOwnerState(status) && status !== EXECUTION_STATES.PAUSED;
    if (
      isSpentExecutionOwnerState(status) ||
      (!inFlight && !this.isWorkflowViewedByAnyClient(instance.id))
    ) {
      this.retireWorkflow(instance.id);
    }
    // A retired child no longer asks for anything.
    if (childRun) this.foldDescendantAttention(childRun);
  }

  /**
   * Recompute what a root run's launcher-owned children want from the user and
   * publish it on the root's summary when it changed. Children are summarized
   * nowhere else, so this is the dashboard's only sign that one is waiting.
   */
  private foldDescendantAttention(childRun: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }): void {
    const root = this.findInstanceForRunAddress({
      workflowKey: childRun.workflowKey,
      runRef: childRun.runRef,
    });
    if (!root) return;
    const descendants = [...this.instances.values()]
      .filter((candidate) => {
        const address = candidate.getQueueState().childRun;
        return (
          address?.workflowKey === childRun.workflowKey &&
          address.runRef === childRun.runRef
        );
      })
      .map((candidate) => ({
        state: candidate.getQueueState().status,
        awaitingInput: candidate.isAwaitingInput,
      }));
    for (const state of this.retiredChildAttention
      .get(this.rootRunKey(childRun))
      ?.values() ?? []) {
      descendants.push({ state, awaitingInput: false });
    }
    const attention =
      root.getQueueState().status === EXECUTION_STATES.ERROR
        ? undefined
        : foldDescendantAttention(descendants);
    const previous = root.getSummary().descendantAttention;
    if (
      previous?.state === attention?.state &&
      previous?.awaitingInput === attention?.awaitingInput
    ) {
      return;
    }
    root.setDescendantAttention(attention);
    this.host.dashboardBroadcast.notifyWorkflowSummaryUpdated(
      root.getSummary()
    );
  }

  private get panelClientId(): string {
    return this.host.panelClientId;
  }

  getInstances(): Map<string, WorkflowInstance> {
    return this.instances;
  }

  getRetiredInstances(): Map<string, WorkflowInstance> {
    return this.retiredInstances;
  }

  getViewerRegistry(): Map<string, string | null> {
    return this.viewerRegistry;
  }

  getInlineProjectionRegistry(): InlineProjectionRegistry {
    return this.inlineProjections;
  }

  getViewAddressRegistry(): Map<string, WorkflowViewAddress | null> {
    return this.viewAddressRegistry;
  }

  getViewMessageSinks(): Map<string, (message: unknown) => void> {
    return this.viewMessageSinks;
  }

  getLineageBindingClients(): Set<string> {
    return this.lineageBindingClients;
  }

  getLineageExecutionOwners(): Map<WorkflowKey, LineageExecutionClaim> {
    return this.lineageExecutionOwners;
  }

  getExternallyCreatedInstanceIds(): Set<string> {
    return this.externallyCreatedInstanceIds;
  }

  getAnnouncedExternalWorkflowIds(): Set<string> {
    return this.announcedExternalWorkflowIds;
  }

  createExternalWorkflowInstance(
    executionOptions: WorkflowInstanceExecutionOptions = {
      subWorkflowHost: this.subWorkflowLauncher,
    }
  ): WorkflowInstance {
    const instance = this.buildWorkflowInstanceForHost(executionOptions);
    this.instances.set(instance.id, instance);
    this.externallyCreatedInstanceIds.add(instance.id);
    return instance;
  }

  async createWorkflow(
    filePath?: string
  ): Promise<WorkflowInstance | undefined> {
    const currentPanelId = this.getViewedWorkflowId(this.panelClientId);
    Log.debug(
      `[WorkflowOrchestrator] createWorkflow: filePath="${filePath ?? "(none)"}", currently viewed=${currentPanelId?.slice(0, 8) ?? "null"}, running=${this.instances.size}`
    );
    if (filePath) {
      const existing = [...this.instances.values()].find(
        (workflow) => workflow.filePath === filePath
      );
      if (existing) {
        const existingStatus = existing.getQueueState().status;
        if (isExecutionOwnerState(existingStatus)) {
          Log.info(
            `[WorkflowOrchestrator] createWorkflow: duplicate detected — existing inst:${existing.id.slice(0, 8)} is ${existingStatus}`
          );
          const panelSend = this.host.getStoredPanelSend() ?? (() => {});
          await this.host.replayWorkflowStateTo(
            existing.id,
            panelSend,
            this.host.panelClientId
          );
          return existing;
        }
      }
    }

    const retiredInstance = currentPanelId
      ? this.retiredInstances.get(currentPanelId)
      : null;
    const currentViewed = currentPanelId
      ? (this.instances.get(currentPanelId) ?? retiredInstance)
      : null;
    if (retiredInstance) {
      Log.debug(
        `[WorkflowOrchestrator] createWorkflow: disposing retired viewedInstance inst:${retiredInstance.id.slice(0, 8)}`
      );
      retiredInstance.dispose();
      this.retiredInstances.delete(currentPanelId!);
    } else if (currentViewed) {
      const viewedStatus = currentViewed.getQueueState().status;
      const isIdle =
        !isExecutionOwnerState(viewedStatus) &&
        !this.isLauncherOwned(currentViewed.id);
      if (isIdle) {
        Log.debug(
          `[WorkflowOrchestrator] createWorkflow: disposing idle viewedInstance inst:${currentViewed.id.slice(0, 8)}`
        );
        currentViewed.dispose();
        this.instances.delete(currentPanelId!);
      } else {
        Log.debug(
          `[WorkflowOrchestrator] createWorkflow: keeping running viewedInstance inst:${currentViewed.id.slice(0, 8)} in registry`
        );
      }
    }

    const instance = this.buildWorkflowInstanceForHost();
    this.setViewedWorkflowId(this.host.panelClientId, instance.id);
    this.instances.set(instance.id, instance);
    let pendingWorkflowExternalRoots: string[] = [];
    if (filePath) {
      await instance.loadPromptFile(filePath);
      pendingWorkflowExternalRoots =
        await this.host.approvePendingWorkflowExternalRootsForClient(
          this.host.panelClientId,
          undefined,
          undefined,
          false
        );
    }
    const panelSend = this.host.getStoredPanelSend();
    if (panelSend) {
      await this.host.replayWorkflowStateTo(
        instance.id,
        panelSend,
        this.host.panelClientId
      );
    }
    if (filePath && panelSend) {
      this.host.emitWorkflowExternalRootsApprovalState(
        this.host.panelClientId,
        instance.id,
        pendingWorkflowExternalRoots,
        panelSend
      );
    }
    return instance;
  }

  promoteInstanceToLive(instance: WorkflowInstance): boolean {
    this.instances.set(instance.id, instance);
    return this.retiredInstances.delete(instance.id);
  }

  retireWorkflow(workflowId: string): void {
    const instance = this.instances.get(workflowId);
    if (!instance) {
      Log.debug(
        `[WorkflowOrchestrator] retireWorkflow: inst:${workflowId.slice(0, 8)} not in registry (already retired?)`
      );
      return;
    }
    if (this.isLauncherOwned(workflowId)) {
      Log.debug(
        `[WorkflowOrchestrator] retireWorkflow: inst:${workflowId.slice(0, 8)} is owned by a sub-workflow launcher; retiring once it releases it`
      );
      return;
    }
    const childRun = instance.getQueueState().childRun;
    if (
      childRun &&
      instance.getQueueState().status === EXECUTION_STATES.ERROR
    ) {
      const key = this.rootRunKey(childRun);
      const retired = this.retiredChildAttention.get(key) ?? new Map();
      retired.set(childPathKey(childRun.child), EXECUTION_STATES.ERROR);
      this.retiredChildAttention.set(key, retired);
    }
    const retiredState = instance.getQueueState();
    if (!childRun && retiredState.workflowKey && retiredState.runRef) {
      this.retiredChildAttention.delete(
        this.rootRunKey({
          workflowKey: retiredState.workflowKey,
          runRef: retiredState.runRef,
        })
      );
    }
    const isViewed = this.isWorkflowViewedByAnyClient(workflowId);
    const ptyManager = getPtyProcessManager();
    const activePtySessions = ptyManager
      ? ptyManager
          .getSessionsForWorkflow(workflowId)
          .filter(
            (session) => session.status === TERMINAL_SESSION_STATUS.RUNNING
          )
      : [];
    const hasActivePty = activePtySessions.length > 0;
    Log.debug(
      `[WorkflowOrchestrator] retireWorkflow: inst:${workflowId.slice(0, 8)} name=\"${instance.getSummary().workflowName || "(empty)"}\" ` +
        `status=${instance.getQueueState().status}, isViewed=${isViewed}, hasActivePty=${hasActivePty}(${activePtySessions.length}), remaining=${this.instances.size - 1}`
    );
    this.instances.delete(workflowId);
    if (isViewed || hasActivePty) {
      this.retiredInstances.set(workflowId, instance);
    } else {
      instance.dispose();
      this.externallyCreatedInstanceIds.delete(workflowId);
      this.announcedExternalWorkflowIds.delete(workflowId);
    }
    this.host.dashboardBroadcast.notifyWorkflowDismissed(workflowId);
    void this.host.saveState();
  }

  /** Forget every retired child's attention; the registry is going away. */
  clearRetiredChildAttention(): void {
    this.retiredChildAttention.clear();
  }

  getWorkflow(workflowId: string): WorkflowInstance | undefined {
    return this.findInstance(workflowId);
  }

  getAllWorkflows(): WorkflowInstance[] {
    return [...this.instances.values()];
  }

  getAllRegisteredWorkflows(): WorkflowInstance[] {
    return [...this.instances.values(), ...this.retiredInstances.values()];
  }

  getActiveWorkflow(): WorkflowInstance | undefined {
    const id = this.getViewedWorkflowId(this.panelClientId);
    return id
      ? (this.instances.get(id) ?? this.retiredInstances.get(id))
      : undefined;
  }

  getActiveWorkflowId(): string | null {
    return this.getViewedWorkflowId(this.panelClientId);
  }

  findInstance(workflowId: string): WorkflowInstance | undefined {
    return (
      this.instances.get(workflowId) ?? this.retiredInstances.get(workflowId)
    );
  }

  getActiveInstance(): WorkflowInstance {
    const id = this.getViewedWorkflowId(this.panelClientId);
    if (id) {
      const instance = this.findInstance(id);
      if (instance) return instance;
    }
    const instance = this.buildWorkflowInstanceForHost();
    this.instances.set(instance.id, instance);
    this.setViewedWorkflowId(this.panelClientId, instance.id);
    return instance;
  }

  getInstanceForClient(clientId: string): WorkflowInstance {
    if (!this.viewerRegistry.has(clientId)) {
      Log.warn(
        `[WorkflowOrchestrator] getInstanceForClient: unregistered clientId "${clientId}" — falling back to active instance. This is likely a bug.`
      );
    }
    return this.getBoundInstance(clientId) ?? this.getActiveInstance();
  }

  getBoundInstance(clientId: string): WorkflowInstance | null {
    const id = this.getViewedWorkflowId(clientId);
    return id ? (this.findInstance(id) ?? null) : null;
  }

  findInstanceForRunAddress(address: RunAddress): WorkflowInstance | undefined {
    const matches = (instance: WorkflowInstance | undefined): boolean => {
      const candidate = instance?.getRunAddress();
      return candidate !== undefined && isSameRunAddress(candidate, address);
    };
    if (!address.child) {
      const instance = this.findInstanceForLineage(address.workflowKey);
      return matches(instance) ? instance : undefined;
    }
    return [...this.instances.values(), ...this.retiredInstances.values()].find(
      matches
    );
  }

  findInstanceForLineage(
    workflowKey: WorkflowKey
  ): WorkflowInstance | undefined {
    const matches = (instance: WorkflowInstance) =>
      instance.getQueueState().workflowKey === workflowKey;
    const live = [...this.instances.values()].filter(matches);
    const liveIds = new Set(live.map((instance) => instance.id));
    const retired = [...this.retiredInstances.values()].filter(
      (instance) => matches(instance) && !liveIds.has(instance.id)
    );
    const residents = [...live, ...retired];
    if (residents.length <= 1) return residents[0];
    const executing = residents.find((instance) =>
      isExecutionOwnerState(instance.getQueueState().status)
    );
    if (executing) return executing;
    const claim = this.lineageExecutionOwners.get(workflowKey);
    const prepared = residents.find((instance) => {
      if (!claim || instance.id !== claim.instanceId) return false;
      if (!claim.promoted) return true;
      return !isSpentExecutionOwnerState(instance.getQueueState().status);
    });
    if (prepared) return prepared;
    if (live.length > 0) return live[0];
    const activeTerminalOwnerIds = new Set(
      this.host
        .getActiveTerminalWorkflowRefs()
        .filter((ref) => ref.workflowKey === workflowKey)
        .map((ref) => ref.workflowId)
    );
    return (
      retired.find((instance) => activeTerminalOwnerIds.has(instance.id)) ??
      retired[0]
    );
  }

  registerNewInstance(clientId: string): WorkflowInstance {
    const instance = this.buildWorkflowInstanceForHost();
    this.instances.set(instance.id, instance);
    this.setViewedWorkflowId(clientId, instance.id);
    return instance;
  }

  getViewedWorkflowId(clientId: string): string | null {
    return this.viewerRegistry.get(clientId) ?? null;
  }

  setViewedWorkflowId(clientId: string, workflowId: string | null): void {
    const previous = this.viewerRegistry.get(clientId);
    this.viewerRegistry.set(clientId, workflowId);
    if (previous === workflowId) return;
    const adopted = workflowId ? this.findInstance(workflowId) : undefined;
    const address = lineageAddressOf(adopted?.getQueueState());
    this.updateViewAddress(clientId, address, workflowId, true);
    const previousInRetired = previous
      ? this.retiredInstances.has(previous)
      : false;
    const previousStillViewed = previous
      ? this.isWorkflowViewedByAnyClient(previous)
      : false;
    Log.debug(
      `[setViewedWorkflowId] clientId=${clientId.slice(0, 12)} ` +
        `prev=inst:${previous?.slice(0, 8) ?? "null"}(retired=${previousInRetired},stillViewed=${previousStillViewed}) ` +
        `inst:${workflowId?.slice(0, 8) ?? "null"}`
    );
    if (clientId === this.panelClientId && this.host) {
      this.host.fireActiveQueueStateChanged(this.host.getActiveQueueState());
    }
  }

  /**
   * Point a client at a run address. Navigation (a changed address) is
   * reported to the host; re-delivering the same address is a refresh.
   */
  setViewAddress(clientId: string, address: WorkflowViewAddress): void {
    this.updateViewAddress(clientId, address);
  }

  private updateViewAddress(
    clientId: string,
    address: WorkflowViewAddress | null,
    workflowId: string | null = null,
    acknowledgeUnchanged = false
  ): void {
    const previous = this.viewAddressRegistry.get(clientId);
    this.viewAddressRegistry.set(clientId, address);
    const sameAddress =
      (previous == null && address == null) ||
      sameViewAddress(previous, address);
    if (!sameAddress) this.host.viewAddressChanged?.(clientId);
    if (acknowledgeUnchanged || !sameAddress) {
      this.host.acknowledgeWorkflowView(workflowId, address);
    }
    if (address) this.host.viewAddressUpdated?.(clientId, address);
  }

  isWorkflowViewedByAnyClient(workflowId: string): boolean {
    for (const viewed of this.viewerRegistry.values()) {
      if (viewed === workflowId) return true;
    }
    return false;
  }

  registerClient(clientId: string, send?: (message: unknown) => void): void {
    if (!this.viewerRegistry.has(clientId))
      this.viewerRegistry.set(clientId, null);
    if (!this.viewAddressRegistry.has(clientId)) {
      this.viewAddressRegistry.set(clientId, null);
    }
    if (send) this.viewMessageSinks.set(clientId, send);
  }

  unregisterClient(clientId: string): void {
    const workflowId = this.getViewedWorkflowId(clientId);
    const ptyManager = getPtyProcessManager();
    const ptyCount =
      workflowId && ptyManager
        ? ptyManager.getSessionsForWorkflow(workflowId).length
        : 0;
    Log.debug(
      `[unregisterClient] clientId=${clientId.slice(0, 12)} ` +
        `was viewing inst:${workflowId?.slice(0, 8) ?? "null"} ` +
        `(retired=${workflowId ? this.retiredInstances.has(workflowId) : false}, activePty=${ptyCount})`
    );
    this.viewerRegistry.delete(clientId);
    this.viewAddressRegistry.delete(clientId);
    this.viewMessageSinks.delete(clientId);
    this.inlineProjections.dropClient(clientId);
    if (!workflowId || this.isLauncherOwned(workflowId)) return;
    if (
      this.retiredInstances.has(workflowId) &&
      !this.isWorkflowViewedByAnyClient(workflowId)
    ) {
      if (ptyCount > 0) {
        Log.debug(
          `[unregisterClient] keeping retired inst:${workflowId.slice(0, 8)} — ${ptyCount} active PTY session(s) still running`
        );
        return;
      }
      Log.debug(
        `[unregisterClient] disposing retired inst:${workflowId.slice(0, 8)} — no viewers, no active PTY sessions`
      );
      this.retiredInstances.get(workflowId)?.dispose();
      this.retiredInstances.delete(workflowId);
      return;
    }
    const instance = this.instances.get(workflowId);
    if (instance && !this.isWorkflowViewedByAnyClient(workflowId)) {
      const status = instance.getQueueState().status;
      const isIdle = !isExecutionOwnerState(status);
      if (isIdle) {
        instance.dispose();
        this.instances.delete(workflowId);
      }
    }
  }

  adoptInstanceLineageAddress(
    instance: WorkflowInstance,
    state: QueueState
  ): void {
    const address = lineageAddressOf(state);
    for (const [clientId, viewedInstanceId] of this.viewerRegistry) {
      if (viewedInstanceId !== instance.id) continue;
      if (
        address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        this.viewAddressRegistry.get(clientId)?.workflowKey ===
          address.workflowKey
      ) {
        continue;
      }
      this.updateViewAddress(clientId, address);
    }
  }

  buildWorkflowInstanceForHost(
    executionOptions: WorkflowInstanceExecutionOptions = {
      subWorkflowHost: this.subWorkflowLauncher,
    }
  ): WorkflowInstance {
    const host = this.host;
    const instance = this.instanceFactory(
      host.platform,
      host.dashboardSink,
      host.integrationFactory,
      (harnessOverride?: HarnessId) =>
        host.resolveDetectorIntegration(harnessOverride),
      (name: string | undefined) =>
        host.propagateWorkflowNameToIntegrations(name),
      () => host.updateStatusBar(),
      host.currentWorkspaceFolderPath,
      true,
      true,
      host.compatibilityRegistry,
      host.userFeedbackSink,
      () => host.getHarnessUsageSnapshots(),
      (harnessId) => host.refreshHarnessUsage(harnessId),
      (workflow, workspaceRoot) =>
        host.approveSecretGrantsForWorkflow(workflow, workspaceRoot),
      host.runnerHostIdentity,
      host.fileWatcherFactory,
      false,
      host.dashboardHostActions,
      { runTreeLockHosts: this.runTreeLockHosts, ...executionOptions }
    );
    Log.debug(
      `[WorkflowOrchestrator] buildWorkflowInstance: created inst:${instance.id.slice(0, 8)}`
    );
    instance.onAttentionChanged(() => {
      const childRun = instance.getQueueState().childRun;
      if (childRun) this.foldDescendantAttention(childRun);
    });
    instance.onDidStartExecutionCycle(() => {
      const state = instance.getQueueState();
      if (!state.childRun && state.workflowKey && state.runRef) {
        this.retiredChildAttention.delete(
          this.rootRunKey({
            workflowKey: state.workflowKey,
            runRef: state.runRef,
          })
        );
        // Re-fold so a cleared failure reaches the dashboard, not just memory.
        this.foldDescendantAttention({
          workflowKey: state.workflowKey,
          runRef: state.runRef,
        });
      }
    });
    instance.promptQueue.onDidMergeDiskRootProperties(() => {
      const run = instance.getRunAddress();
      if (run) host.rootPropertiesAdopted?.(run);
    });
    let lastLineageIdentity = "";
    let lastStatus: ExecutionState | undefined;
    instance.promptQueue.onDidChangeState((state) => {
      const previousStatus = lastStatus;
      lastStatus = state.status;
      host.ensureCoordinationWatchSession(instance.getExecutionRoot());
      if (host.getActiveWorkflowId() === instance.id) {
        host.fireActiveQueueStateChanged(state);
      }
      if (state.childRun) {
        // A sub-workflow child has no row of its own (§2.2): nothing is
        // announced for it, and what needs the user folds onto its root run.
        this.foldDescendantAttention(state.childRun);
        host.childProgress?.(
          state.childRun,
          isSpentExecutionOwnerState(state.status) ||
            state.status === EXECUTION_STATES.PAUSED
        );
        return;
      }
      if (
        state.workflowKey &&
        state.runRef &&
        isSpentExecutionOwnerState(state.status)
      ) {
        this.retiredChildAttention.delete(
          this.rootRunKey({
            workflowKey: state.workflowKey,
            runRef: state.runRef,
          })
        );
        instance.setDescendantAttention(undefined);
      }
      const summary = instance.getSummary();
      host.observeWorkflowActivity(summary);
      if (state.workflowKey) {
        host.refreshInlineProjections?.({
          workflowKey: state.workflowKey,
          runRef: state.runRef ?? null,
        });
      }
      const inRegistry = this.instances.has(instance.id);
      const lineageIdentity = `${state.workflowKey ?? ""}|${state.runRef ?? ""}`;
      if (lineageIdentity !== lastLineageIdentity) {
        lastLineageIdentity = lineageIdentity;
        this.adoptInstanceLineageAddress(instance, state);
      }
      Log.debug(
        `[onDidChangeState] inst:${instance.id.slice(0, 8)} state=${state.status} name="${summary.workflowName || "(empty)"}" ` +
          `inRegistry=${inRegistry} registrySize=${this.instances.size} ` +
          `fp=${summary.filePath ? path.basename(summary.filePath) : "?"} step=${workflowDisplayStep(summary)}/${summary.totalSteps}`
      );
      if (state.workflowKey && isExecutionOwnerState(state.status)) {
        const claim = this.lineageExecutionOwners.get(state.workflowKey);
        if (claim && claim.instanceId === instance.id && !claim.promoted) {
          this.lineageExecutionOwners.set(state.workflowKey, {
            ...claim,
            promoted: true,
          });
        }
      }
      const isExternallyCreated = this.externallyCreatedInstanceIds.has(
        instance.id
      );
      const needsExternalAnnounce =
        isExternallyCreated &&
        !this.announcedExternalWorkflowIds.has(instance.id);
      if (
        (state.status === EXECUTION_STATES.RUNNING ||
          state.status === EXECUTION_STATES.PAUSING ||
          state.status === EXECUTION_STATES.PAUSED) &&
        (!inRegistry || needsExternalAnnounce)
      ) {
        if (needsExternalAnnounce) {
          this.announcedExternalWorkflowIds.add(instance.id);
        }
        const wasRetired = this.promoteInstanceToLive(instance);
        Log.debug(
          `[onDidChangeState] registered inst:${instance.id.slice(0, 8)} in running registry on ${state.status} ` +
            `name="${summary.workflowName || "(empty)"}" (total: ${this.instances.size})` +
            (wasRetired ? " — removed stale retiredInstances entry" : "")
        );
        host.dashboardBroadcast.notifyWorkflowAdded(summary);
        const panelViewedId = this.getViewedWorkflowId(host.panelClientId);
        if (!isExternallyCreated && panelViewedId !== instance.id) {
          const panelViewed = panelViewedId
            ? this.findInstance(panelViewedId)
            : null;
          const panelSummary = panelViewed?.getSummary();
          const panelViewedIsBlank =
            !panelViewed ||
            (!panelSummary?.workingFilePath &&
              (panelSummary?.totalSteps ?? 0) === 0);
          if (panelViewedIsBlank) {
            this.setViewedWorkflowId(host.panelClientId, instance.id);
            Log.debug(
              `[onDidChangeState] auto-switched panel viewerRegistry to running inst:${instance.id.slice(0, 8)} (panel had blank placeholder)`
            );
          }
        }
      }
      host.dashboardBroadcast.notifyWorkflowSummaryUpdated(summary);
      if (
        state.status === EXECUTION_STATES.RUNNING ||
        state.status === EXECUTION_STATES.ERROR ||
        state.status === EXECUTION_STATES.STOPPED ||
        state.status === EXECUTION_STATES.COMPLETED
      ) {
        host.syncExecutingRunViews(instance);
      }
      if (
        state.workflowKey &&
        state.runRef &&
        state.status !== previousStatus &&
        (isSpentExecutionOwnerState(state.status) ||
          state.status === EXECUTION_STATES.PAUSED)
      ) {
        host.runSummaryChanged?.({
          workflowKey: state.workflowKey,
          runRef: state.runRef,
        });
      }
      if (
        inRegistry &&
        (state.status === EXECUTION_STATES.COMPLETED ||
          state.status === EXECUTION_STATES.ERROR ||
          state.status === EXECUTION_STATES.STOPPED)
      ) {
        Log.debug(
          `[onDidChangeState] inst:${instance.id.slice(0, 8)} terminal state ${state.status} — retiring immediately`
        );
        this.retireWorkflow(instance.id);
      }
    });
    return instance;
  }
}
