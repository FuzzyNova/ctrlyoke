import { randomUUID } from "crypto";
import type {
  RunnerHostIdentity,
  RunRef,
  WorkflowKey,
  WorkflowRunnerLock,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunPath,
  RunAddress,
  RunnerTreeLease,
} from "../../types/SubWorkflowTypes";
import { childPathKey } from "../../utils/ChildRunSelector";
import { HEARTBEAT_INTERVAL_MS } from "../../utils/LockSafetyPrimitives";
import { Log } from "../../utils/Log";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import {
  executingChildPaths,
  isActiveLock,
  isSelfOwnedLock,
  lockCovers,
  readWorkflowLockInspection,
  readWorkflowLockOwnershipInspection,
} from "../../utils/WorkflowLockInspector";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import {
  deleteWorkflowStopRequest,
  readWorkflowStopRequest,
} from "../../utils/WorkflowStopRequest";
import {
  PARENT_RUN_RUNNING_MESSAGE,
  SUB_WORKFLOW_RUNNING_MESSAGE,
} from "./ChildRunDirectAction";
import { HeartbeatFailureReporter } from "./RunnerLockCoordinator";
import { finalizeRecoveredRunFiles } from "./OutputHistoryManager";
import {
  classifyRunTreeLock,
  RUN_TREE_LOCK_STATES,
  runFileInFlight,
  type RunTreeRoot,
} from "./RunTreeLockState";

/** A directly continued child run executing under a host's lease. */
export interface RunTreeLockMember {
  readonly runnerHostIdentity: RunnerHostIdentity;
  /** Stop this child run. */
  stop(): Promise<void>;
  /** Stop one live descendant, by its path relative to this child. */
  stopChild(path: ChildRunPath): Promise<boolean>;
}

/** One member's place on a host's lease; `leave` is idempotent. */
export interface RunTreeMembership {
  readonly lease: RunnerTreeLease;
  readonly childPath: ChildRunPath;
  leave(): Promise<void>;
}

/** Why a host refuses a member on the branch of one already running. */
export const RELATED_SUB_WORKFLOW_RUNNING_MESSAGE =
  "A sub-workflow run that contains this one, or runs inside it, is already running; wait for it to finish or stop it first";

/** Whether one path is the other, or one of its ancestors. */
function pathsRelated(a: ChildRunPath, b: ChildRunPath): boolean {
  const length = Math.min(a.length, b.length);
  return childPathKey(a.slice(0, length)) === childPathKey(b.slice(0, length));
}

/** Whether `a` is `b` or an ancestor of it, and how much of `b` is left. */
function relativePath(
  ancestor: ChildRunPath,
  path: ChildRunPath
): ChildRunPath | undefined {
  if (ancestor.length > path.length) return undefined;
  return childPathKey(path.slice(0, ancestor.length)) === childPathKey(ancestor)
    ? path.slice(ancestor.length)
    : undefined;
}

/**
 * Whether an executing child counts for `address`: every child counts for its
 * root; for a child address, the address itself, a descendant or an ancestor.
 */
function childRelatesTo(child: ChildRunPath, address: RunAddress): boolean {
  return !address.child || pathsRelated(child, address.child);
}

/**
 * The tree lock of one top-level run, held for children continued directly
 * under an idle root (design §7.2). The first member acquires the root's
 * runner lock with itself in `executingChildren`; later members join it; the
 * last one to leave releases it. The host heartbeats the lock and honors its
 * stop requests, as a root holder does for its own tree.
 */
export class RunTreeLockHost {
  private ownerToken: string | undefined;
  private readonly members = new Map<
    string,
    { readonly path: ChildRunPath; readonly member: RunTreeLockMember }
  >();
  private queue: Promise<unknown> = Promise.resolve();
  private heartbeatInterval: ReturnType<typeof setInterval> | undefined;
  private stopPollInterval: ReturnType<typeof setInterval> | undefined;
  private stopPollInFlight = false;
  private readonly executionInstanceId = randomUUID();
  private readonly heartbeatFailures: HeartbeatFailureReporter;

  constructor(
    readonly stateRoot: string,
    readonly root: RunTreeRoot,
    private readonly isResidentRootInFlight: (root: RunTreeRoot) => boolean,
    private readonly onReleased: (host: RunTreeLockHost) => void
  ) {
    this.heartbeatFailures = new HeartbeatFailureReporter(
      `[RunTreeLockHost ${root.workflowKey}/${root.runRef}] runner lock`
    );
  }

  /** Whether a member is executing. */
  hasMembers(): boolean {
    return this.members.size > 0;
  }

  /** The members' paths, relative to the root. */
  memberPaths(): ChildRunPath[] {
    return [...this.members.values()].map((entry) => entry.path);
  }

  /** The lease the members execute under, while the lock is held. */
  getLease(): RunnerTreeLease | undefined {
    return this.ownerToken
      ? {
          workspaceRoot: this.stateRoot,
          workflowKey: this.root.workflowKey,
          runRef: this.root.runRef,
          ownerToken: this.ownerToken,
        }
      : undefined;
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation, operation);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * Register `childPath` on the root's lock, acquiring it first when this
   * host holds none. Refused while the root executes (Q6) or another
   * process continues a child of the tree.
   */
  enter(
    childPath: ChildRunPath,
    member: RunTreeLockMember
  ): Promise<RunTreeMembership> {
    return this.serialize(async () => {
      const key = childPathKey(childPath);
      if (this.members.has(key)) {
        throw new Error("This sub-workflow run is already running");
      }
      // Two members on one branch would both drive the inner run: the outer
      // one re-enters it from its own step.
      if (this.memberPaths().some((path) => pathsRelated(path, childPath))) {
        throw new Error(RELATED_SUB_WORKFLOW_RUNNING_MESSAGE);
      }
      if (!this.ownerToken) {
        await this.acquire(childPath, member.runnerHostIdentity);
      } else {
        const registered = await WorkflowLockManager.registerExecutingChild(
          this.stateRoot,
          this.root.workflowKey,
          this.ownerToken,
          childPath
        );
        if (!registered) {
          throw new Error(
            "The run tree's runner lock is no longer held; cannot continue this sub-workflow run"
          );
        }
      }
      this.members.set(key, { path: childPath, member });
      const lease = this.getLease()!;
      let left: Promise<void> | undefined;
      return {
        lease,
        childPath,
        leave: () => (left ??= this.leave(key)),
      };
    });
  }

  private async acquire(
    childPath: ChildRunPath,
    identity: RunnerHostIdentity
  ): Promise<void> {
    if (this.isResidentRootInFlight(this.root)) {
      throw new Error(PARENT_RUN_RUNNING_MESSAGE);
    }
    const inspection = await readWorkflowLockInspection(
      this.stateRoot,
      this.root.workflowKey
    );
    const refusal = await this.refusalFor(
      isActiveLock(inspection) ? inspection.lock : undefined
    );
    if (refusal) throw refusal;
    const ownerToken = WorkflowLockManager.generateOwnerToken();
    const now = Date.now();
    const recoveredRunFiles = await WorkflowLockManager.acquireLock(
      this.stateRoot,
      this.root.workflowKey,
      {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey: this.root.workflowKey,
        runRef: this.root.runRef,
        runner: identity.runner,
        pid: identity.pid,
        hostInstanceId: identity.hostInstanceId,
        executionInstanceId: this.executionInstanceId,
        ownerToken,
        startedAt: now,
        lastHeartbeat: now,
        executingChildren: [childPath],
      },
      // A holder that took the lock after the check above is refused with
      // the same message, not the generic acquire timeout.
      { refuseLiveHolder: (holder) => this.refusalFor(holder) }
    );
    this.ownerToken = ownerToken;
    this.startTimers(ownerToken);
    await finalizeRecoveredRunFiles(this.stateRoot, recoveredRunFiles);
  }

  /** Why a live lock (or none) keeps this host from taking the tree. */
  private async refusalFor(
    lock: WorkflowRunnerLock | undefined
  ): Promise<Error | undefined> {
    switch (await classifyRunTreeLock(this.stateRoot, this.root, lock)) {
      case RUN_TREE_LOCK_STATES.OTHER_RUN:
        return new Error("Another run in this workflow lineage is executing");
      case RUN_TREE_LOCK_STATES.ROOT:
        return new Error(PARENT_RUN_RUNNING_MESSAGE);
      case RUN_TREE_LOCK_STATES.CHILDREN:
        return new Error(SUB_WORKFLOW_RUNNING_MESSAGE);
      default:
        return undefined;
    }
  }

  private leave(key: string): Promise<void> {
    return this.serialize(async () => {
      const entry = this.members.get(key);
      if (!entry) return;
      this.members.delete(key);
      const ownerToken = this.ownerToken;
      if (!ownerToken) return;
      if (this.members.size > 0) {
        await WorkflowLockManager.unregisterExecutingChild(
          this.stateRoot,
          this.root.workflowKey,
          ownerToken,
          entry.path
        );
        return;
      }
      await this.release(ownerToken);
    });
  }

  private async release(ownerToken: string): Promise<void> {
    this.ownerToken = undefined;
    this.stopTimers();
    try {
      await WorkflowLockManager.releaseLock(
        this.stateRoot,
        this.root.workflowKey,
        ownerToken
      );
    } finally {
      this.onReleased(this);
    }
  }

  private startTimers(ownerToken: string): void {
    this.stopTimers();
    this.heartbeatInterval = setInterval(() => {
      void this.heartbeatFailures.track(
        WorkflowLockManager.updateHeartbeat(
          this.stateRoot,
          this.root.workflowKey,
          ownerToken
        )
      );
    }, HEARTBEAT_INTERVAL_MS);
    this.stopPollInterval = setInterval(() => {
      void this.pollStopRequest();
    }, 1_000);
  }

  private stopTimers(): void {
    if (this.heartbeatInterval !== undefined) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    if (this.stopPollInterval !== undefined) {
      clearInterval(this.stopPollInterval);
      this.stopPollInterval = undefined;
    }
  }

  /**
   * Stop what `path` (relative to the root) names: every member at or below
   * it (stopping a run stops its children, and `isTreeExecuting` reports an
   * ancestor of a member as executing), or the live descendant of the member
   * above it. Resolves false when it names nothing that runs here.
   */
  async stopPath(path: ChildRunPath): Promise<boolean> {
    const stops: Promise<boolean>[] = [];
    for (const { path: memberPath, member } of [...this.members.values()]) {
      if (relativePath(path, memberPath) !== undefined) {
        stops.push(member.stop().then(() => true));
        continue;
      }
      const rest = relativePath(memberPath, path);
      if (rest !== undefined) stops.push(member.stopChild(rest));
    }
    return (await Promise.all(stops)).some(Boolean);
  }

  /** Stop every member: an untargeted stop request stops the tree. */
  async stopAll(): Promise<void> {
    await Promise.all(
      [...this.members.values()].map((entry) => entry.member.stop())
    );
  }

  /** Honor a stop request written for this host's lock. */
  async pollStopRequest(): Promise<void> {
    const ownerToken = this.ownerToken;
    if (this.stopPollInFlight || !ownerToken) return;
    this.stopPollInFlight = true;
    try {
      const request = await readWorkflowStopRequest(
        this.stateRoot,
        this.root.workflowKey,
        ownerToken
      );
      if (!request) return;
      Log.info(
        `[RunTreeLockHost ${this.root.workflowKey}/${this.root.runRef}] honoring stop request ${request.requestId}`
      );
      if (request.target) {
        if (!(await this.stopPath(request.target))) {
          Log.info(
            `[RunTreeLockHost] stop request ${request.requestId} names no live member; dropping it`
          );
        }
      } else {
        await this.stopAll();
      }
      await deleteWorkflowStopRequest(
        this.stateRoot,
        this.root.workflowKey,
        ownerToken
      );
    } catch (error) {
      Log.warn("[RunTreeLockHost] failed to honor stop request:", error);
    } finally {
      this.stopPollInFlight = false;
    }
  }

  /** Host shutdown: stop the timers and release the lock if still held. */
  async dispose(): Promise<void> {
    this.members.clear();
    const ownerToken = this.ownerToken;
    if (ownerToken) {
      await this.release(ownerToken).catch((error) =>
        Log.warn("[RunTreeLockHost] failed to release on dispose:", error)
      );
    }
    this.stopTimers();
  }
}

/**
 * Every {@link RunTreeLockHost} of one process, one per root run. VS Code's
 * `WorkflowInstanceRegistry` and the CLI's instance factory each construct
 * one and hand it to every instance they build.
 */
export class RunTreeLockHosts {
  private readonly hosts = new Map<string, RunTreeLockHost>();

  constructor(
    /** A resident instance of `root` has a step in flight in this process. */
    private readonly isResidentRootInFlight: (
      root: RunTreeRoot
    ) => boolean = () => false
  ) {}

  private static key(stateRoot: string, root: RunTreeRoot): string {
    return JSON.stringify([stateRoot, root.workflowKey, root.runRef]);
  }

  private find(
    stateRoot: string,
    root: RunTreeRoot
  ): RunTreeLockHost | undefined {
    return this.hosts.get(RunTreeLockHosts.key(stateRoot, root));
  }

  /** Enter the tree of `child`'s root as a member (see {@link RunTreeLockHost.enter}). */
  async enter(
    stateRoot: string,
    child: { workflowKey: WorkflowKey; runRef: RunRef; child: ChildRunPath },
    member: RunTreeLockMember
  ): Promise<RunTreeMembership> {
    const root = { workflowKey: child.workflowKey, runRef: child.runRef };
    const key = RunTreeLockHosts.key(stateRoot, root);
    let host = this.hosts.get(key);
    if (!host) {
      host = new RunTreeLockHost(
        stateRoot,
        root,
        this.isResidentRootInFlight,
        (released) => {
          if (this.hosts.get(key) === released && !released.hasMembers()) {
            this.hosts.delete(key);
          }
        }
      );
      this.hosts.set(key, host);
    }
    try {
      const membership = await host.enter(child.child, member);
      // An enter queued behind the last leave re-acquired on a host that
      // leave had already dropped from the map.
      if (!this.hosts.has(key)) this.hosts.set(key, host);
      return membership;
    } catch (error) {
      if (
        this.hosts.get(key) === host &&
        !host.hasMembers() &&
        !host.getLease()
      ) {
        this.hosts.delete(key);
      }
      throw error;
    }
  }

  /** The paths of `root`'s directly continued children in this process. */
  memberPaths(stateRoot: string, root: RunTreeRoot): ChildRunPath[] {
    return this.find(stateRoot, root)?.memberPaths() ?? [];
  }

  /** Whether this process runs a child of `address`'s tree that relates to it. */
  hasRelatedMember(stateRoot: string, address: RunAddress): boolean {
    return this.memberPaths(stateRoot, address).some((path) =>
      childRelatesTo(path, address)
    );
  }

  /** Stop a directly continued child, or a descendant of one, in this process. */
  async stopChild(
    stateRoot: string,
    address: { workflowKey: WorkflowKey; runRef: RunRef; child: ChildRunPath }
  ): Promise<boolean> {
    return (
      (await this.find(stateRoot, address)?.stopPath(address.child)) ?? false
    );
  }

  /** Honor every host's pending stop request now, without waiting for its poll. */
  async pollStopRequests(): Promise<void> {
    await Promise.all(
      [...this.hosts.values()].map((host) => host.pollStopRequest())
    );
  }

  /** Host shutdown. */
  async dispose(): Promise<void> {
    const hosts = [...this.hosts.values()];
    this.hosts.clear();
    await Promise.all(hosts.map((host) => host.dispose()));
  }
}

/**
 * Whether the tree of `address` is executing anything that relates to it
 * (design §7.3): a directly continued child in this process, a live lock that
 * lists a related child, or a live lock covering `address` whose run file
 * has a step in flight. A self-owned lock proves nothing on its own: this
 * process's executions are the caller's resident instances and `hosts`.
 */
export async function isTreeExecuting(
  stateRoot: string,
  address: RunAddress,
  options: {
    readonly hosts?: RunTreeLockHosts;
    readonly observer?: RunnerHostIdentity;
  } = {}
): Promise<boolean> {
  if (options.hosts?.hasRelatedMember(stateRoot, address)) return true;
  const inspection = await readWorkflowLockOwnershipInspection(
    stateRoot,
    address.workflowKey,
    options.observer
  );
  if (!isActiveLock(inspection) || isSelfOwnedLock(inspection)) return false;
  const lock = inspection.lock;
  if (
    lock.workflowKey !== address.workflowKey ||
    lock.runRef !== address.runRef
  ) {
    return false;
  }
  if (executingChildPaths(lock).some((path) => childRelatesTo(path, address))) {
    return true;
  }
  if (!lockCovers(lock, address)) return false;
  return runFileInFlight(stateRoot, address);
}
