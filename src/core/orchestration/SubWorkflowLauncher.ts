import type {
  ChildRunAddress,
  RunAddress,
  SubWorkflowCompletedChildRequest,
  SubWorkflowHandle,
  SubWorkflowHost,
  SubWorkflowInstance,
  SubWorkflowInstanceFactory,
  SubWorkflowLaunchRequest,
  SubWorkflowRanWith,
  SubWorkflowResult,
} from "../../types/SubWorkflowTypes";
import {
  readSubWorkflowRanWith,
  SUB_WORKFLOW_SOURCE_KINDS,
} from "../../types/SubWorkflowTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  PROMPT_TERMINAL_STATUS,
  SUB_WORKFLOW_CANCELLATION_SOURCES,
} from "../../types/DashboardConstants";
import {
  parseRunAddressFromWorkingFile,
  queueRunAddress,
  runAddressFilePath,
  runAddressManifestPath,
} from "../../utils/WorkflowPaths";
import { ChildRunStore } from "./ChildRunStore";
import { TimelineRecorder } from "./TimelineRecorder";
import { readRunLaunchContext } from "./RunLaunchContextReader";
import { Log } from "../../utils/Log";
import { WorkingFileManager } from "../WorkingFileManager";
import {
  hasExecutableSteps,
  isPromptStep,
  type WorkflowStep,
  type WorkingFile,
  type WorkingFileWorktreeRuntime,
} from "../../types/CtrlYokeTypes";
import { forwardSubWorkflowControl } from "./SubWorkflowControlRelay";
import { describeRunAddress } from "../../utils/ChildRunIdentity";

const LOG_SOURCE = "SubWorkflowLauncher";

/** A control the handle holds until the child's execution cycle starts. */
const HELD_CONTROLS = { PAUSE: "pause", STOP: "stop" } as const;
type HeldControl = (typeof HELD_CONTROLS)[keyof typeof HELD_CONTROLS];

/** What ended the launcher's wait on a child's run. */
const RUN_WAIT_OUTCOMES = {
  CYCLE_ENDED: "cycleEnded",
  SETTLED: "settled",
  DISPOSED: "disposed",
} as const;
type RunWaitOutcome =
  (typeof RUN_WAIT_OUTCOMES)[keyof typeof RUN_WAIT_OUTCOMES];

/**
 * Observes one child from the moment it is created, so neither a dispose
 * (host shutdown) nor the start of its first execution cycle can happen
 * before anyone is listening.
 */
class LaunchedChildWatch {
  readonly disposed: Promise<void>;
  private started = false;
  private startListener: (() => void) | undefined;
  private readonly subscriptions: Array<{ dispose(): void }> = [];

  constructor(instance: SubWorkflowInstance) {
    let markDisposed!: () => void;
    this.disposed = new Promise<void>((resolve) => {
      markDisposed = resolve;
    });
    this.subscriptions.push(
      instance.onDidDispose(() => markDisposed()),
      instance.onDidStartExecutionCycle(() => {
        if (this.started) return;
        this.started = true;
        const listener = this.startListener;
        this.startListener = undefined;
        listener?.();
      })
    );
  }

  /** The child has reached the point where stop and pause act on it. */
  get hasStarted(): boolean {
    return this.started;
  }

  /** Call `listener` once the first execution cycle starts. */
  onFirstStart(listener: () => void): void {
    this.startListener = listener;
  }

  dispose(): void {
    this.startListener = undefined;
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }
}

/**
 * Resolve once the instance's queue names a run (its draft is published when
 * execution starts; a child run is then addressed under its parent run), or
 * `undefined` if execution settles first.
 */
export async function waitForRunIdentity(
  instance: Pick<SubWorkflowInstance, "promptQueue">,
  execution: Promise<void>
): Promise<RunAddress | undefined> {
  const current = queueRunAddress(instance.promptQueue.getState());
  if (current) return current;

  return new Promise((resolve, reject) => {
    let settled = false;
    const subscription = instance.promptQueue.onDidChangeState((state) => {
      const address = queueRunAddress(state);
      if (address) {
        settled = true;
        subscription.dispose();
        resolve(address);
      }
    });
    execution.then(
      () => {
        if (settled) return;
        settled = true;
        subscription.dispose();
        resolve(undefined);
      },
      (error) => {
        if (settled) return;
        settled = true;
        subscription.dispose();
        reject(error);
      }
    );
    const afterSubscribe = queueRunAddress(instance.promptQueue.getState());
    if (!settled && afterSubscribe) {
      settled = true;
      subscription.dispose();
      resolve(afterSubscribe);
    }
  });
}

/**
 * Launches child runs without coupling execution to a particular host.
 *
 * The launcher owns each child it creates from creation until the handle's
 * `done` settles (or the launch fails), and then calls `releaseInstance`. A
 * host whose own lifecycle retires or disposes instances must leave an owned
 * child alone: a D6 continuation restores the child's STOPPED or ERROR state
 * while it loads, and disposing it then would settle `done` at once while its
 * execution carried on without a runner-lock heartbeat.
 */
export class SubWorkflowLauncher implements SubWorkflowHost {
  constructor(
    private readonly createInstance: SubWorkflowInstanceFactory,
    private readonly releaseInstance?: (instance: SubWorkflowInstance) => void,
    /**
     * Reads a settled child's run; tests hold or fail it. A run inside the
     * state root arrives with its address and goes through the store, since
     * a joined child has no run file at `workingFilePath` to open; any other
     * path is a plain run file.
     */
    private readonly readRunFile: (
      workingFilePath: string,
      run?: { stateRoot: string; address: RunAddress }
    ) => Promise<WorkingFile> = (workingFilePath, run) =>
      run
        ? ChildRunStore.readRunFileForDisplay(run.stateRoot, run.address)
        : WorkingFileManager.readWorkingFileFromDisk(workingFilePath)
  ) {}

  async readCompletedChild(
    request: SubWorkflowCompletedChildRequest
  ): Promise<SubWorkflowResult> {
    const completed: SubWorkflowResult = {
      status: PROMPT_TERMINAL_STATUS.COMPLETED,
    };
    let workingFilePath: string;
    try {
      // A recorded identity is read from disk, so its path may not build.
      workingFilePath = runAddressFilePath(request.stateRoot, request.address);
    } catch (error) {
      Log.warn(
        `[${LOG_SOURCE}] Could not locate the completed child's run file: ${errorMessage(error)}`
      );
      return completed;
    }
    return this.withRecordedRun(workingFilePath, completed, completed, {
      stateRoot: request.stateRoot,
      address: request.address,
    });
  }

  async launch(request: SubWorkflowLaunchRequest): Promise<SubWorkflowHandle> {
    // A continued child (D6) keeps the ancestor chain its own launch
    // recorded; only a fresh child takes the chain the parent computed now.
    const recordedContext = request.resumeChildRun
      ? await readRunLaunchContext(request.stateRoot, request.resumeChildRun)
      : undefined;
    const instance = this.createInstance({
      concurrent: request.concurrent,
      ancestorPaths:
        recordedContext?.ancestorPaths ?? request.ancestorPaths ?? [],
    });
    const watch = new LaunchedChildWatch(instance);
    let handedOver = false;
    try {
      const execution = await this.startChild(instance, request);
      if (!execution.ok) {
        await instance.releaseLaunchReservation?.();
        return this.createFailedToLoadHandle(instance, execution.message);
      }
      handedOver = true;
      return this.executionHandle(
        instance,
        execution.execution,
        execution.identity,
        watch,
        request.stateRoot
      );
    } finally {
      if (!handedOver) {
        watch.dispose();
        // Idempotent; covers a launch that threw past the release above.
        void instance.releaseLaunchReservation?.();
        this.releaseInstance?.(instance);
      }
    }
  }

  /**
   * Load (or bind) the child and start its execution, returning once its
   * run identity exists. A load failure is reported, not thrown.
   */
  private async startChild(
    instance: SubWorkflowInstance,
    request: SubWorkflowLaunchRequest
  ): Promise<
    | {
        ok: true;
        execution: Promise<void>;
        identity: RunAddress;
      }
    | { ok: false; message: string }
  > {
    const parentDefinition =
      request.source.kind === SUB_WORKFLOW_SOURCE_KINDS.INLINE
        ? request.source.parentDefinition
        : undefined;

    let loaded: boolean;
    try {
      if (request.resumeChildRun) {
        // The recorded attempt lives under this parent step's own segment,
        // so its path is the parent link: no manifest check is needed.
        const target = request.resumeChildRun;
        const recordedManifest = await new TimelineRecorder().readManifest(
          runAddressManifestPath(request.stateRoot, target)
        );
        // A joined child is bound at its root run file's revision (design
        // §7.1): the join carries the root's, and the manifest's is the
        // child's own timeline counter.
        const joined = await ChildRunStore.readJoined(
          request.stateRoot,
          target as ChildRunAddress
        ).catch(() => undefined);
        const execution = instance.executeContinuationAtAddress(
          target,
          joined && !joined.selfContained
            ? joined.rootRevision
            : recordedManifest.definitionRevision,
          undefined,
          {
            parentRun: request.parent,
            ...(request.treeLease ? { treeLease: request.treeLease } : {}),
            parentExecution: request.parentExecution,
            delegationChain: request.delegationChain,
            // The restored run applies its own recorded definition base and
            // trust identity once it loads; this is the fallback for a run
            // recorded without a launch context.
            ...(parentDefinition ? { parentDefinition } : {}),
          }
        );
        const identity = await waitForRunIdentity(instance, execution);
        if (!identity) {
          return {
            ok: false,
            message: "Sub-workflow continuation did not bind to a run identity",
          };
        }
        return { ok: true, execution, identity };
      }
      if (request.source.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
        loaded = await instance.loadPromptFile(
          request.source.resolvedPath,
          // A group preflight's parse; undefined parses the file here.
          request.source.parsed,
          {
            parentRun: request.parent,
            ...(request.treeLease ? { treeLease: request.treeLease } : {}),
            parentExecution: request.parentExecution,
            delegationChain: request.delegationChain,
            ...(request.launchContext
              ? { launchContext: request.launchContext }
              : {}),
          }
        );
      } else {
        const loadedPath = await instance.loadFromMemoryOrThrow(
          request.source.definition,
          request.source.displayName,
          {
            parentRun: request.parent,
            ...(request.treeLease ? { treeLease: request.treeLease } : {}),
            parentExecution: request.parentExecution,
            delegationChain: request.delegationChain,
            parentDefinition: request.source.parentDefinition,
            ...(request.launchContext
              ? { launchContext: request.launchContext }
              : {}),
            ...(request.source.definitionSeed && request.launchContext
              ? { definitionSeed: request.source.definitionSeed }
              : {}),
          }
        );
        loaded =
          Boolean(loadedPath) &&
          hasExecutableSteps(instance.promptQueue.getWorkflowFile());
      }
      if (!loaded) {
        return { ok: false, message: "Failed to load sub-workflow file" };
      }
      if (instance.promptQueue.getWorkflowFile().worktree) {
        await request.parentExecution.prepareWorktreeChild?.();
      }
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }

    // A real instance promotes its loaded draft when execution starts, so the
    // runRef may not exist until executeLoadedPromptFile has begun.
    const execution = instance.executeLoadedPromptFile();
    const identity = await waitForRunIdentity(instance, execution);
    if (!identity) {
      return {
        ok: false,
        message: "Sub-workflow did not create a run identity after starting",
      };
    }
    return { ok: true, execution, identity };
  }

  private executionHandle(
    instance: SubWorkflowInstance,
    execution: Promise<void>,
    identity: RunAddress,
    watch: LaunchedChildWatch,
    stateRoot: string
  ): SubWorkflowHandle {
    let parentStopped = false;
    // Once `done` has settled the child is no longer the parent's to control:
    // the parent's own stop, which follows a CANCELLED step, must not stop a
    // finished child again (that turns its STOPPED back into CANCELLING).
    let settled = false;
    // The handle exists from the child's run identity, but its execution
    // cycle starts later: a fresh child is still IDLE, a continued one is
    // still STOPPED or PAUSED while it rewinds and reopens its run. A stop
    // there takes the detector fallback and a pause is rejected, so the
    // handle holds either until the cycle starts and then replays it. A
    // stop supersedes a held pause; a cancelPause drops a held pause.
    let held: HeldControl | undefined;
    watch.onFirstStart(() => {
      const action = held;
      held = undefined;
      if (!action) return;
      // Not inside the child's own startup transition.
      queueMicrotask(() => {
        void forwardSubWorkflowControl(instance, action, LOG_SOURCE);
      });
    });

    let rejectResume: (error: unknown) => void = () => undefined;
    const resumeFailure = new Promise<never>((_, reject) => {
      rejectResume = reject;
    });
    resumeFailure.catch(() => undefined);
    const done = this.collectExecution(
      instance,
      execution,
      () =>
        parentStopped
          ? SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT
          : SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
      resumeFailure,
      watch
    )
      .catch((error): SubWorkflowResult => ({
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failureMessage: errorMessage(error),
      }))
      .then((result): SubWorkflowResult =>
        // A stop still held when the run settles: the child never started
        // the cycle the parent stopped, so it ended by that request.
        held === HELD_CONTROLS.STOP
          ? {
              status: PROMPT_TERMINAL_STATUS.CANCELLED,
              cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT,
              worktree: this.worktree(instance),
            }
          : result
      )
      .then(async (result) => {
        // Settled before the run-file read below: a parent stop or fail-fast
        // in that window must not stop the finished child again.
        settled = true;
        return this.withRecordedChildRun(instance, result, stateRoot);
      })
      .finally(() => {
        settled = true;
        watch.dispose();
        this.releaseInstance?.(instance);
      });
    return {
      address: identity,
      done,
      stopChild: async (path) => {
        if (settled) return false;
        return (await instance.stopChild?.(path)) ?? false;
      },
      pause: async () => {
        if (settled) return;
        if (!watch.hasStarted) {
          if (held !== HELD_CONTROLS.STOP) held = HELD_CONTROLS.PAUSE;
          return;
        }
        await instance.pause();
      },
      cancelPause: async () => {
        if (settled) return;
        if (!watch.hasStarted) {
          if (held === HELD_CONTROLS.PAUSE) held = undefined;
          return;
        }
        // A child that already reached its step boundary is PAUSED, where
        // cancelPause() is a no-op, so resuming the parent resumes it. Its
        // resume() runs the whole remaining cycle: start it without waiting,
        // or the parent commits its own RUNNING only once the child ends.
        // `done` settles on the resumed run, or on the resume's failure.
        if (
          instance.promptQueue.getState().status !== EXECUTION_STATES.PAUSED
        ) {
          await instance.cancelPause();
          return;
        }
        instance.resume().catch((error: unknown) => {
          Log.warn(
            `[${LOG_SOURCE}] Resuming sub-workflow ${describeRunAddress(identity)} failed: ${errorMessage(error)}`
          );
          rejectResume(error);
        });
      },
      stop: async () => {
        if (settled) return;
        parentStopped = true;
        if (!watch.hasStarted) {
          held = HELD_CONTROLS.STOP;
          return;
        }
        await instance.stop();
      },
    };
  }

  private async collectExecution(
    instance: SubWorkflowInstance,
    execution: Promise<void>,
    cancelledBy: () => SubWorkflowResult["cancelledBy"],
    resumeFailure: Promise<never>,
    watch: LaunchedChildWatch
  ): Promise<SubWorkflowResult> {
    const disposed = watch.disposed;
    // Host shutdown is not a child failure: CANCELLED stops the parent
    // whatever its onFail (D9), and the child run stays continuable (D6).
    // A child that had already settled keeps its own outcome.
    const cancelled = (): SubWorkflowResult => ({
      status: PROMPT_TERMINAL_STATUS.CANCELLED,
      cancelledBy: cancelledBy(),
      worktree: this.worktree(instance),
    });
    try {
      const cycleEnded = execution.then(() => RUN_WAIT_OUTCOMES.CYCLE_ENDED);
      cycleEnded.catch(() => undefined);
      let outcome: RunWaitOutcome = await Promise.race([
        cycleEnded,
        disposed.then(() => RUN_WAIT_OUTCOMES.DISPOSED),
      ]);
      // A cycle that ends with the run still active paused it at a step
      // boundary, or a resume has already begun the next cycle; either way
      // the run has not settled yet.
      if (
        outcome === RUN_WAIT_OUTCOMES.CYCLE_ENDED &&
        ACTIVE_EXECUTION_STATES.has(instance.promptQueue.getState().status)
      ) {
        outcome = await this.waitForSettledRun(
          instance,
          resumeFailure,
          disposed
        );
      }
      if (outcome === RUN_WAIT_OUTCOMES.DISPOSED) {
        // Before its cycle starts, a child still loading shows the state it
        // restored (a continued run is STOPPED or ERROR), not an outcome.
        const ownOutcome = watch.hasStarted
          ? this.settledResult(instance, cancelledBy)
          : undefined;
        await this.endDisposedExecution(instance, execution, watch, {
          stop: ownOutcome === undefined,
        });
        return ownOutcome ?? cancelled();
      }
    } catch (error) {
      return this.failedResult(instance, errorMessage(error));
    }

    try {
      return (
        this.settledResult(instance, cancelledBy) ??
        this.failedResult(
          instance,
          `Sub-workflow settled in unexpected state: ${instance.promptQueue.getState().status}`
        )
      );
    } catch (error) {
      return this.failedResult(instance, errorMessage(error));
    }
  }

  /**
   * After a dispose, end the child's execution and wait for it, so no
   * executor outlives its instance (whose dispose has already stopped the
   * runner-lock heartbeat). An in-flight cycle is stopped now; a cycle that
   * has not started yet is stopped as soon as it starts. A PAUSED child has
   * nothing in flight, and its pause survives the shutdown like any other
   * paused run's.
   */
  private async endDisposedExecution(
    instance: SubWorkflowInstance,
    execution: Promise<void>,
    watch: LaunchedChildWatch,
    options: { stop: boolean }
  ): Promise<void> {
    if (options.stop) {
      if (!watch.hasStarted) {
        // Supersedes any held control: a stop replaces a held pause.
        watch.onFirstStart(() => {
          queueMicrotask(() => {
            void forwardSubWorkflowControl(
              instance,
              HELD_CONTROLS.STOP,
              LOG_SOURCE
            );
          });
        });
      } else if (
        instance.promptQueue.getState().status !== EXECUTION_STATES.PAUSED
      ) {
        await forwardSubWorkflowControl(
          instance,
          HELD_CONTROLS.STOP,
          LOG_SOURCE
        );
      }
    }
    await execution.catch(() => undefined);
    await instance.whenExecutionSettled();
  }

  /** The outcome of a child in a terminal state; undefined otherwise. */
  private settledResult(
    instance: SubWorkflowInstance,
    cancelledBy: () => SubWorkflowResult["cancelledBy"]
  ): SubWorkflowResult | undefined {
    const state = instance.promptQueue.getState();
    switch (state.status) {
      case EXECUTION_STATES.COMPLETED:
        return {
          status: PROMPT_TERMINAL_STATUS.COMPLETED,
          worktree: this.worktree(instance),
        };
      case EXECUTION_STATES.STOPPED:
        return {
          status: PROMPT_TERMINAL_STATUS.CANCELLED,
          cancelledBy: cancelledBy(),
          worktree: this.worktree(instance),
        };
      case EXECUTION_STATES.ERROR:
        return this.failedResult(instance, this.failureMessage(instance));
      default:
        return undefined;
    }
  }

  /**
   * Wait until the child no longer owns an executor and its cycle has ended,
   * or until it is disposed first: a disposed child never leaves PAUSED, so
   * waiting on its state would never end.
   */
  private async waitForSettledRun(
    instance: SubWorkflowInstance,
    resumeFailure: Promise<never>,
    disposed: Promise<void>
  ): Promise<RunWaitOutcome> {
    const subscriptions: Array<{ dispose(): void }> = [];
    try {
      const outcome = await Promise.race([
        new Promise<RunWaitOutcome>((resolve) => {
          const check = () => {
            if (
              !ACTIVE_EXECUTION_STATES.has(
                instance.promptQueue.getState().status
              )
            ) {
              resolve(RUN_WAIT_OUTCOMES.SETTLED);
            }
          };
          subscriptions.push(instance.promptQueue.onDidChangeState(check));
          check();
        }),
        disposed.then(() => RUN_WAIT_OUTCOMES.DISPOSED),
        resumeFailure,
      ]);
      if (outcome === RUN_WAIT_OUTCOMES.DISPOSED) return outcome;
    } finally {
      for (const subscription of subscriptions) subscription.dispose();
    }
    const cycleSettled = instance
      .whenExecutionSettled()
      .then(() => RUN_WAIT_OUTCOMES.SETTLED);
    return Promise.race([
      cycleSettled,
      disposed.then(() => RUN_WAIT_OUTCOMES.DISPOSED),
    ]);
  }

  private createFailedToLoadHandle(
    instance: SubWorkflowInstance,
    message: string
  ): SubWorkflowHandle {
    const address = queueRunAddress(instance.promptQueue.getState());
    if (!address) {
      // A child run is published only when its execution starts, so a launch
      // that fails before then has no run: the step settles as a start
      // failure with no child, which the caller reports from this throw.
      throw new Error(message);
    }
    return {
      address,
      done: Promise.resolve({
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failedToStart: true,
        failureMessage: message,
        worktree: this.worktree(instance),
      }),
      pause: () => instance.pause(),
      cancelPause: () => instance.cancelPause(),
      stop: () => instance.stop(),
    };
  }

  private failedResult(
    instance: SubWorkflowInstance,
    message: string
  ): SubWorkflowResult {
    const state = instance.promptQueue.getState();
    const reachedRunning = state.steps.some(
      (step) => step._runtime?.startedAt !== undefined
    );
    return {
      status: PROMPT_TERMINAL_STATUS.FAILED,
      failedToStart: !reachedRunning,
      failureMessage: message,
      worktree: this.worktree(instance),
    };
  }

  private failureMessage(instance: SubWorkflowInstance): string {
    const failedStep = [...instance.promptQueue.getState().steps]
      .reverse()
      .find((step) => step._runtime?.failureMessage);
    if (failedStep?._runtime?.failureMessage) {
      return failedStep._runtime.failureMessage;
    }
    const failed = [...instance.promptQueue.getState().results]
      .reverse()
      .find((result) => result.status === PROMPT_TERMINAL_STATUS.FAILED);
    return (
      (failed &&
      "failureReason" in failed &&
      typeof failed.failureReason === "string"
        ? failed.failureReason
        : undefined) ?? "Sub-workflow failed"
    );
  }

  /**
   * `result` with what its child's run file records: the worktree and what
   * the child ran with. Worktree lifecycle metadata is disk-authoritative and
   * kept out of the queue's in-memory projection
   * (`WorkingFileManager.updateWorktreeRuntime`), so a child loaded from a
   * file never holds it in memory: read it from the run file once the run has
   * settled, and fall back to memory only when the file cannot be read.
   */
  private async withRecordedChildRun(
    instance: SubWorkflowInstance,
    result: SubWorkflowResult,
    stateRoot: string
  ): Promise<SubWorkflowResult> {
    const fallback = withRanWith(
      result,
      recordedRanWith(instance.promptQueue.getState().steps)
    );
    const workingFilePath = instance.promptQueue.getState().workingFilePath;
    if (!workingFilePath) return fallback;
    const address = parseRunAddressFromWorkingFile(stateRoot, workingFilePath);
    return this.withRecordedRun(
      workingFilePath,
      result,
      fallback,
      address ? { stateRoot, address } : undefined
    );
  }

  /**
   * `result` with the worktree and ran-with metadata the run file at
   * `workingFilePath` records; `fallback` (default `result`) when it cannot
   * be read. The single read behind every settlement, launched or reattached.
   */
  private async withRecordedRun(
    workingFilePath: string,
    result: SubWorkflowResult,
    fallback: SubWorkflowResult = result,
    run?: { stateRoot: string; address: RunAddress }
  ): Promise<SubWorkflowResult> {
    let runFile: WorkingFile;
    try {
      runFile = await this.readRunFile(workingFilePath, run);
    } catch (error) {
      Log.warn(
        `[${LOG_SOURCE}] Could not read the child's run file ${workingFilePath}: ${errorMessage(error)}`
      );
      return fallback;
    }
    const recorded = runFile._runtime?.worktree;
    return withRanWith(
      recorded ? { ...result, worktree: projectWorktree(recorded) } : result,
      // A run file with no started prompt step records nothing; what the
      // instance saw in memory is then the best account, as for a missing file.
      recordedRanWith(runFile.steps) ?? fallback.ranWith
    );
  }

  private worktree(
    instance: SubWorkflowInstance
  ): SubWorkflowResult["worktree"] {
    const worktree = instance.promptQueue.getWorkflowFile()._runtime?.worktree;
    return worktree ? projectWorktree(worktree) : undefined;
  }
}

/**
 * The harness and model of the last queue prompt step that started (its
 * `_runtime` records a start time or a harness): an inline lane's one step,
 * or a file child's latest. A final step is not consulted. The steps may come
 * from disk, so the pair goes through `readSubWorkflowRanWith`. That latest
 * step alone answers: when its harness is unknown (unrecorded, or not a
 * harness id) only its model is reported, never an earlier step's harness,
 * which the child did not end on.
 */
export function recordedRanWith(
  steps: readonly WorkflowStep[] | undefined
): SubWorkflowRanWith | undefined {
  for (let i = (steps?.length ?? 0) - 1; i >= 0; i--) {
    const step = steps![i];
    if (!isPromptStep(step)) continue;
    const runtime = step._runtime;
    if (runtime?.startedAt === undefined && !runtime?.harness) continue;
    return readSubWorkflowRanWith({
      harness: runtime.harness,
      model: runtime.model,
    });
  }
  return undefined;
}

function withRanWith(
  result: SubWorkflowResult,
  ranWith: SubWorkflowRanWith | undefined
): SubWorkflowResult {
  return ranWith ? { ...result, ranWith } : result;
}

/** The worktree fields a settled child reports (D12a). */
function projectWorktree(
  worktree: WorkingFileWorktreeRuntime
): NonNullable<SubWorkflowResult["worktree"]> {
  const {
    mode,
    branchName,
    baseCommit,
    finalBranchTip,
    changedFileCount,
    landingOutcome,
    mergeOutcome,
    conflictFiles,
  } = worktree;
  return {
    mode,
    branchName,
    baseCommit,
    finalBranchTip,
    changedFileCount,
    landingOutcome,
    mergeOutcome,
    conflictFiles,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
