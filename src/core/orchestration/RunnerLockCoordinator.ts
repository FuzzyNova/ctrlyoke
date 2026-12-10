import type {
  QueueState,
  RunnerHostIdentity,
  RunRef,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunPath,
  RunnerTreeLease,
} from "../../types/SubWorkflowTypes";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import {
  deleteWorkflowStopRequest,
  readWorkflowStopRequest,
} from "../../utils/WorkflowStopRequest";
import { HEARTBEAT_INTERVAL_MS } from "../../utils/LockSafetyPrimitives";
import type { ExecutionLeaseHandle } from "./ExecutionRootLeaseManager";
import { subWorkflowHoldsLineageError } from "./RunTreeLockState";
import { finalizeRecoveredRunFiles } from "./OutputHistoryManager";
import { Log } from "../../utils/Log";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

export interface RunnerLockCoordinatorPort {
  readonly id: string;
  readonly runnerHostIdentity: RunnerHostIdentity;
  readonly getQueueState: () => QueueState;
  readonly getWorkspaceRoot: () => string | undefined;
  readonly stop: () => Promise<void>;
  readonly getExecutionLease: () => ExecutionLeaseHandle | undefined;
  /**
   * Stop one live child of this run, named by its path relative to the run
   * the lock names. Routed from a targeted stop request. The instance finds
   * its live (or still launching) child and recurses for the rest of the
   * path. Resolves false when the path names no live or launching child.
   */
  readonly stopChild: (path: ChildRunPath) => Promise<boolean>;
}

/**
 * Member mode: this coordinator belongs to a child run executing under the
 * root holder's lock. It registers on that lock instead of acquiring one.
 */
export interface RunnerLockMembership {
  readonly lease: RunnerTreeLease;
  /** The child's path relative to the lease's run. */
  readonly childPath: ChildRunPath;
}

/**
 * Heartbeats run on a timer with nobody awaiting them, so a failure would
 * otherwise vanish. A wedged lock fails every tick, so this logs once when a
 * failure streak starts and once when it ends, never per tick.
 */
export class HeartbeatFailureReporter {
  private failingSince: number | undefined;
  private failures = 0;

  constructor(private readonly label: string) {}

  async track(heartbeat: Promise<void>): Promise<void> {
    try {
      await heartbeat;
    } catch (error) {
      this.failures += 1;
      if (this.failingSince === undefined) {
        this.failingSince = Date.now();
        Log.warn(
          `${this.label} heartbeat failed; further failures are not logged until it recovers:`,
          error
        );
      }
      return;
    }
    if (this.failingSince !== undefined) {
      Log.info(
        `${this.label} heartbeat recovered after ${this.failures} failed attempt(s) over ${Date.now() - this.failingSince}ms`
      );
      this.failingSince = undefined;
      this.failures = 0;
    }
  }
}

/** Owns the per-lineage runner lock, heartbeat, and cross-process stop request. */
export class RunnerLockCoordinator {
  private currentLockOwnerToken: string | undefined;
  /**
   * Where the held lock lives. A launch reservation is taken before the
   * queue has a lineage, so release cannot read it off the queue.
   */
  private lockedLineage:
    | { workspaceRoot: string; workflowKey: WorkflowKey; runRef: RunRef }
    | undefined;
  private stopRequestPollInterval: ReturnType<typeof setInterval> | undefined;
  private stopRequestPollInFlight = false;
  private heartbeatInterval: ReturnType<typeof setInterval> | undefined;

  /** The membership handed in at construction; it survives a release. */
  private readonly fixedMembership: RunnerLockMembership | undefined;
  /** The membership currently registered, kept for release and cleared by it. */
  private membership: RunnerLockMembership | undefined;
  /** The root's lease a launcher handed us; the child path resolves lazily. */
  private joinedLease: RunnerTreeLease | undefined;

  constructor(
    private readonly port: RunnerLockCoordinatorPort,
    membership?: RunnerLockMembership
  ) {
    this.fixedMembership = membership;
  }

  /**
   * Execute under the root holder's lock instead of acquiring one. A launcher
   * calls this before the child loads; the child's path is read from its
   * queue's run address once it exists (a staged draft has none yet).
   */
  joinTree(lease: RunnerTreeLease | undefined): void {
    this.joinedLease = lease;
  }

  /**
   * The tree lease a launcher handed in has been released by its holder (a
   * direct continue's host, once the run settled): forget it and any
   * registration on it, so nothing later registers on a dead token. A
   * resume must join a fresh lease first.
   */
  leaveTree(): void {
    if (this.fixedMembership) return;
    this.joinedLease = undefined;
    if (this.membership) {
      this.membership = undefined;
      this.currentLockOwnerToken = undefined;
    }
  }

  /** Whether this coordinator is, or will be, a member of another run's tree lock. */
  isTreeMember(): boolean {
    return this.fixedMembership !== undefined || this.joinedLease !== undefined;
  }

  private resolveMembership(): RunnerLockMembership | undefined {
    if (this.fixedMembership) return this.fixedMembership;
    const child = this.port.getQueueState().childRun?.child;
    if (!this.joinedLease || !child) return undefined;
    return { lease: this.joinedLease, childPath: child };
  }

  ownsLock(): boolean {
    return this.currentLockOwnerToken !== undefined;
  }

  /** The lock this coordinator holds or is registered on, for children to join. */
  getTreeLease(): RunnerTreeLease | undefined {
    if (this.isTreeMember()) {
      return this.currentLockOwnerToken ? this.membership?.lease : undefined;
    }
    if (!this.currentLockOwnerToken || !this.lockedLineage) return undefined;
    return { ...this.lockedLineage, ownerToken: this.currentLockOwnerToken };
  }

  async ensureRunnerLock(workingFilePath?: string): Promise<void> {
    if (this.currentLockOwnerToken) return;
    if (this.isTreeMember()) {
      const membership = this.resolveMembership();
      // A joined child with no run address yet has nothing to register.
      if (!membership) return;
      const { lease, childPath } = membership;
      const registered = await WorkflowLockManager.registerExecutingChild(
        lease.workspaceRoot,
        lease.workflowKey,
        lease.ownerToken,
        childPath
      );
      if (!registered) {
        throw new Error(
          "The run tree's runner lock is no longer held; cannot execute this child run"
        );
      }
      this.membership = membership;
      this.currentLockOwnerToken = lease.ownerToken;
      return;
    }
    const state = this.port.getQueueState();
    const lockWorkspaceRoot = this.port.getWorkspaceRoot();
    if (
      !workingFilePath ||
      !state.workflowKey ||
      !state.runRef ||
      !lockWorkspaceRoot
    ) {
      return;
    }
    await this.acquire(lockWorkspaceRoot, state.workflowKey, state.runRef);
  }

  /**
   * Take the lineage's runner lock for a run that does not exist yet: a
   * child launch reserves its lineage before it writes a draft or promotes
   * `runRef`, which the promotion must then allocate exactly. Throws when a
   * live owner holds the lock, or this coordinator already holds one.
   */
  async reserveLineage(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void> {
    if (this.currentLockOwnerToken) {
      throw new Error("This instance already holds a runner lock");
    }
    await this.acquire(workspaceRoot, workflowKey, runRef);
  }

  private async acquire(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void> {
    const ownerToken = WorkflowLockManager.generateOwnerToken();
    const recoveredRunFiles = await WorkflowLockManager.acquireLock(
      workspaceRoot,
      workflowKey,
      {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef,
        runner: this.port.runnerHostIdentity.runner,
        pid: this.port.runnerHostIdentity.pid,
        hostInstanceId: this.port.runnerHostIdentity.hostInstanceId,
        executionInstanceId: this.port.id,
        ownerToken,
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
      },
      // Every top-level start (a run, Re-run, new run or Test run) comes
      // through here, so Q7 is refused once for all of them.
      {
        refuseLiveHolder: (holder) =>
          subWorkflowHoldsLineageError(workspaceRoot, holder),
      }
    );
    this.currentLockOwnerToken = ownerToken;
    this.lockedLineage = { workspaceRoot, workflowKey, runRef };
    this.startStopRequestPolling();
    await finalizeRecoveredRunFiles(workspaceRoot, recoveredRunFiles);
  }

  startStopRequestPolling(): void {
    this.stopStopRequestPolling();
    // The root holder polls for the whole tree.
    if (this.isTreeMember()) return;
    this.stopRequestPollInterval = setInterval(() => {
      void this.pollStopRequest();
    }, 1_000);
  }

  stopStopRequestPolling(): void {
    if (this.stopRequestPollInterval !== undefined) {
      clearInterval(this.stopRequestPollInterval);
      this.stopRequestPollInterval = undefined;
    }
  }

  async pollStopRequest(): Promise<void> {
    if (this.stopRequestPollInFlight || this.isTreeMember()) return;
    const state = this.port.getQueueState();
    const workspaceRoot = this.port.getWorkspaceRoot();
    const ownerToken = this.currentLockOwnerToken;
    if (!workspaceRoot || !state.workflowKey || !ownerToken) return;

    this.stopRequestPollInFlight = true;
    try {
      const request = await readWorkflowStopRequest(
        workspaceRoot,
        state.workflowKey,
        ownerToken
      );
      if (!request) return;

      Log.info(
        `[inst:${this.port.id.slice(0, 8)}] honoring stop request ${request.requestId}`
      );
      if (request.target) {
        const applied = await this.port.stopChild(request.target);
        if (!applied) {
          Log.info(
            `[inst:${this.port.id.slice(0, 8)}] stop request ${request.requestId} names no live or launching child; dropping it`
          );
        }
      } else {
        await this.port.stop();
      }
      await deleteWorkflowStopRequest(
        workspaceRoot,
        state.workflowKey,
        ownerToken
      );
    } catch (error) {
      Log.warn(
        `[inst:${this.port.id.slice(0, 8)}] failed to honor stop request:`,
        error
      );
    } finally {
      this.stopRequestPollInFlight = false;
    }
  }

  async releaseRunnerLock(): Promise<void> {
    if (this.isTreeMember()) {
      await this.unregisterMembership();
      this.stopHeartbeat();
      return;
    }
    const state = this.port.getQueueState();
    const lockWorkspaceRoot =
      this.lockedLineage?.workspaceRoot ?? this.port.getWorkspaceRoot();
    const workflowKey = this.lockedLineage?.workflowKey ?? state.workflowKey;
    const ownerToken = this.currentLockOwnerToken;
    if (!lockWorkspaceRoot || !workflowKey || !ownerToken) return;
    this.currentLockOwnerToken = undefined;
    this.lockedLineage = undefined;
    this.stopStopRequestPolling();
    // The interval captured the owner token, so it would otherwise keep
    // heartbeating a lock this coordinator no longer holds.
    this.stopHeartbeat();
    await WorkflowLockManager.releaseLock(
      lockWorkspaceRoot,
      workflowKey,
      ownerToken
    );
  }

  /**
   * Take a member off the root's executing list without ending its own
   * heartbeat (a paused child keeps its execution lease). The token and
   * membership are cleared only once the unregister was answered, so a
   * thrown failure leaves them for a retry. A no-op for a root holder or a
   * coordinator that is not registered.
   */
  async unregisterMembership(): Promise<void> {
    const membership = this.membership;
    if (!this.isTreeMember() || !this.currentLockOwnerToken || !membership) {
      return;
    }
    const { lease, childPath } = membership;
    await WorkflowLockManager.unregisterExecutingChild(
      lease.workspaceRoot,
      lease.workflowKey,
      lease.ownerToken,
      childPath
    );
    this.currentLockOwnerToken = undefined;
    this.membership = undefined;
  }

  startHeartbeat(workspaceRoot: string, workflowKey: WorkflowKey): void {
    // Startup can request this after lock acquisition and execution can
    // request it again after setup. Keep the original interval so there is
    // only one timer to clear when the reservation is released.
    if (this.heartbeatInterval !== undefined) return;
    // A member rides the root's heartbeat; it only keeps its own execution lease.
    const ownerToken = this.isTreeMember()
      ? undefined
      : this.currentLockOwnerToken;
    if (!ownerToken && !this.port.getExecutionLease()) {
      return;
    }
    const runnerLock = new HeartbeatFailureReporter(
      `[inst:${this.port.id.slice(0, 8)}] runner lock`
    );
    const executionLease = new HeartbeatFailureReporter(
      `[inst:${this.port.id.slice(0, 8)}] execution lease`
    );
    this.heartbeatInterval = setInterval(() => {
      if (ownerToken) {
        void runnerLock.track(
          WorkflowLockManager.updateHeartbeat(
            workspaceRoot,
            workflowKey,
            ownerToken
          )
        );
      }
      const lease = this.port.getExecutionLease();
      if (lease) {
        void executionLease.track(lease.updateHeartbeat());
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  stopHeartbeat(): void {
    if (this.heartbeatInterval !== undefined) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
  }
}
