import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  IN_FLIGHT_EXECUTION_STATES,
  STEP_STATUS,
  type ExecutionState,
  type FinalStepPhase,
  type PromptTerminalStatus,
  type StepStatus,
} from "../types/DashboardConstants";

/**
 * Whether the queue position at `currentIndex` belongs to an executing step.
 * A running final step sits after the queue, so steps appended at that
 * position have not started until execution returns to the queue phase.
 */
export function hasInFlightStep(
  executionState: ExecutionState | undefined,
  finalStepPhase: FinalStepPhase | undefined
): boolean {
  return (
    executionState !== undefined &&
    IN_FLIGHT_EXECUTION_STATES.has(executionState) &&
    finalStepPhase !== FINAL_STEP_PHASES.FINAL_STEP
  );
}

/**
 * The only part of a step this derivation reads. Kept structurally minimal so
 * both the extension host (`WorkflowStep`) and the webview (the raw parsed
 * working-file JSON of a `RUN_VIEW_LOADED` snapshot) can pass their own shape
 * without a cast.
 */
export interface StepWithRuntimeStatus {
  _runtime?: {
    /** Identity only — never evidence of execution (see `hasStarted`). */
    stepId?: string;
    startedAt?: number;
    completedAt?: number;
    terminalStatus?: PromptTerminalStatus;
    terminalFailure?: boolean;
    rewoundFailure?: boolean;
  };
}

/** The run facts terminal-failure recovery reads. */
export interface TerminalFailureState {
  executionState: string | undefined;
  currentIndex: number | undefined;
  steps: readonly StepWithRuntimeStatus[];
  /** The queue result status of the step before the head, when known. */
  resultStatus?: string;
  parallelGroups?: readonly ParallelGroupBounds[];
}

/** Queue position a continuation will actually enter, including ERROR retry rewind. */
export function getContinuationQueueStart(state: TerminalFailureState): number {
  const retry = getTerminalFailureRetry(state);
  return retry?.headIndex ?? state.currentIndex ?? 0;
}

/** What continuing a settled ERROR run rewinds. */
export interface TerminalFailureRetry {
  /** Where the head moves: the failed step, or the failed group's start. */
  headIndex: number;
  /** The steps returned to pending: the failed step, or every member that did not succeed. */
  resetIndices: readonly number[];
  inParallelGroup: boolean;
}

/**
 * The rewind that continuation applies to a settled ERROR run's terminal queue
 * failure, or `undefined` when there is nothing to retry. Every host (the live
 * queue, offline run edits and the working-file writer) applies this one plan.
 */
export function getTerminalFailureRetry(
  state: TerminalFailureState
): TerminalFailureRetry | undefined {
  const group = getResumableTerminalFailedGroup(state);
  if (group) {
    const resetIndices: number[] = [];
    for (let index = group.startIndex; index <= group.endIndex; index += 1) {
      if (isGroupMemberRetried(state.steps[index])) resetIndices.push(index);
    }
    return { headIndex: group.startIndex, resetIndices, inParallelGroup: true };
  }
  const index = getResumableTerminalFailureIndex(state);
  return index === undefined
    ? undefined
    : { headIndex: index, resetIndices: [index], inParallelGroup: false };
}

/**
 * What continuing a STOPPED run rewinds: the cancelled steps that return to
 * pending and the queue index the run re-enters at.
 */
export interface CancelledContinuationRewind {
  headIndex: number;
  resetIndices: number[];
}

/**
 * The rewind that continuation applies to a stopped run's cancelled steps, or
 * `undefined` when nothing is rewound. `isRewound(index)` says whether the
 * step at `index` returns to pending: a cancelled workflow step with a
 * recorded child run, or any cancelled step when a child itself is continued.
 *
 * A parallel group is re-entered when the run stopped at its join (the step
 * before the head is its last member) or inside it; the group open at the head
 * is checked first, because it may start right after a joined group. Outside a
 * group only the step before the head can be rewound. The live queue and the
 * `continue --dry-run` preview both apply this one plan.
 */
export function getCancelledContinuationRewind(
  state: {
    currentIndex: number;
    steps: readonly unknown[];
    parallelGroups: readonly ParallelGroupBounds[];
  },
  isRewound: (index: number) => boolean
): CancelledContinuationRewind | undefined {
  const head = state.currentIndex;
  const index = head - 1;
  const joinedGroup = state.parallelGroups.find(
    (candidate) => candidate.endIndex === index
  );
  const openGroup = state.parallelGroups.find(
    (candidate) => head >= candidate.startIndex && head <= candidate.endIndex
  );
  for (const group of [openGroup, joinedGroup]) {
    if (!group) continue;
    const members: number[] = [];
    for (let member = group.startIndex; member <= group.endIndex; member++) {
      if (isRewound(member)) members.push(member);
    }
    if (members.length > 0) {
      return { headIndex: group.startIndex, resetIndices: members };
    }
  }
  if (
    state.steps[index] === undefined ||
    state.parallelGroups.some(
      (group) => index >= group.startIndex && index <= group.endIndex
    ) ||
    !isRewound(index)
  ) {
    return undefined;
  }
  return { headIndex: index, resetIndices: [index] };
}

/** Minimal final-step runtime shape needed by continuation planning. */
export interface FinalStepRuntimeLike {
  phase: FinalStepPhase;
  loopCount: number;
  status?: StepStatus;
  startedAt?: number;
  completedAt?: number;
}

/**
 * Whether `runtime` records a final-step pass that already settled (completed
 * or skipped in the `finalStep` phase). A multi-pass run sitting in the
 * `queue` phase after an earlier pass appended steps still has its next pass
 * ahead of it, even though `status`/`completedAt` carry the previous pass.
 */
export function isFinalStepPassSettled(
  runtime: FinalStepRuntimeLike | undefined
): boolean {
  return (
    runtime !== undefined &&
    runtime.phase === FINAL_STEP_PHASES.FINAL_STEP &&
    (runtime.status === STEP_STATUS.COMPLETED ||
      runtime.status === STEP_STATUS.SKIPPED)
  );
}

/**
 * Next persisted `finalStep` runtime after `prepareFinalStepContinuation`
 * advances a settled pass to `nextLoopIndex`, or `undefined` when nothing
 * changes. Shared by `PromptQueue.prepareFinalStepContinuation` and
 * `getFinalStepContinuationPlan`.
 */
export function advanceFinalStepRuntimeForContinuation<
  T extends FinalStepRuntimeLike,
>(runtime: T | undefined, nextLoopIndex: number): T | undefined {
  if (!runtime || nextLoopIndex <= runtime.loopCount) {
    return undefined;
  }
  return {
    ...runtime,
    phase: FINAL_STEP_PHASES.QUEUE,
    loopCount: nextLoopIndex,
    status: STEP_STATUS.COMPLETED,
  };
}

/** Why the final step runs on the next continuation. */
export const FINAL_STEP_CONTINUATION_OUTCOMES = {
  PENDING: "pending",
  FAILED: "failed",
  CANCELLED: "cancelled",
  INTERRUPTED: "interrupted",
} as const;
export type FinalStepContinuationOutcome =
  (typeof FINAL_STEP_CONTINUATION_OUTCOMES)[keyof typeof FINAL_STEP_CONTINUATION_OUTCOMES];

export interface FinalStepContinuationPlan {
  willRun: boolean;
  loopIndex?: number;
  outcome?: FinalStepContinuationOutcome;
}

/**
 * Whether the workflow's `finalStep` will run on the next continuation, at
 * which 0-based `loopIndex`, and why. Applies the same phase/settlement rules
 * as `WorkflowStartupPipeline.prepareFinalStepContinuation`,
 * `PromptQueue.prepareFinalStepContinuation`, and `WorkflowExecutor`'s loop.
 */
export function getFinalStepContinuationPlan(input: {
  hasEnabledFinalStep: boolean;
  runtime: FinalStepRuntimeLike | undefined;
  queueWillRun: boolean;
}): FinalStepContinuationPlan {
  if (!input.hasEnabledFinalStep) {
    return { willRun: false };
  }
  const { runtime, queueWillRun } = input;
  if (runtime && isFinalStepPassSettled(runtime)) {
    if (!queueWillRun) {
      return { willRun: false };
    }
    const advanced = advanceFinalStepRuntimeForContinuation(
      runtime,
      runtime.loopCount + 1
    );
    return {
      willRun: true,
      loopIndex: advanced?.loopCount ?? runtime.loopCount + 1,
      outcome: FINAL_STEP_CONTINUATION_OUTCOMES.PENDING,
    };
  }
  if (!runtime || runtime.phase === FINAL_STEP_PHASES.QUEUE) {
    return {
      willRun: true,
      loopIndex: runtime?.loopCount ?? 0,
      outcome: FINAL_STEP_CONTINUATION_OUTCOMES.PENDING,
    };
  }
  const outcome: FinalStepContinuationOutcome =
    runtime.status === STEP_STATUS.FAILED
      ? FINAL_STEP_CONTINUATION_OUTCOMES.FAILED
      : runtime.status === STEP_STATUS.CANCELLED
        ? FINAL_STEP_CONTINUATION_OUTCOMES.CANCELLED
        : runtime.startedAt !== undefined && runtime.completedAt === undefined
          ? FINAL_STEP_CONTINUATION_OUTCOMES.INTERRUPTED
          : FINAL_STEP_CONTINUATION_OUTCOMES.PENDING;
  return {
    willRun: true,
    loopIndex: runtime.loopCount,
    outcome,
  };
}

/** Steps whose attempt history must stay attached to their position. */
export interface ProtectedTerminalFailure {
  indices: readonly number[];
  inParallelGroup: boolean;
}

/**
 * The queue indices of a terminal failure that continuation will run again
 * and that already have recorded attempts: the failed step, or the failed
 * group's members that started. They may be edited or disabled but not
 * removed or moved. This holds both before continuation rewinds the run and
 * after (an edit rewinds it early), when the reset steps carry
 * `rewoundFailure`.
 */
export function getProtectedTerminalFailure(
  state: TerminalFailureState
): ProtectedTerminalFailure {
  const retry = getTerminalFailureRetry(state);
  if (retry) {
    return {
      indices: retry.resetIndices.filter((index) =>
        hasStarted(state.steps[index])
      ),
      inParallelGroup: retry.inParallelGroup,
    };
  }
  const head = state.currentIndex ?? -1;
  if (state.executionState !== EXECUTION_STATES.ERROR || head < 0) {
    return { indices: [], inParallelGroup: false };
  }
  const group = state.parallelGroups?.find(
    (candidate) => candidate.startIndex === head
  );
  if (group) {
    const rewound: number[] = [];
    for (let index = group.startIndex; index <= group.endIndex; index += 1) {
      if (state.steps[index]?._runtime?.rewoundFailure === true) {
        rewound.push(index);
      }
    }
    if (rewound.length > 0) {
      return { indices: rewound, inParallelGroup: true };
    }
  }
  return state.steps[head]?._runtime?.rewoundFailure === true
    ? { indices: [head], inParallelGroup: false }
    : { indices: [], inParallelGroup: false };
}

/**
 * Whether a reorder moves a protected failure. `newOrder` lists absolute step
 * indices in their new order for the range starting at `rangeStart`; every
 * protected index inside that range must keep its place.
 */
export function reorderMovesProtectedFailure(
  protectedIndices: readonly number[],
  rangeStart: number,
  newOrder: readonly number[]
): boolean {
  return protectedIndices.some(
    (index) =>
      newOrder.includes(index) && newOrder[index - rangeStart] !== index
  );
}

/** Queue index of the failed step that continuation will run again. */
function getResumableTerminalFailureIndex(state: {
  executionState: string | undefined;
  currentIndex: number | undefined;
  steps: readonly (StepWithRuntimeStatus & {
    _runtime?: StepWithRuntimeStatus["_runtime"] & {
      terminalFailure?: boolean;
    };
  })[];
  resultStatus?: string;
}): number | undefined {
  const index = (state.currentIndex ?? 0) - 1;
  const step = state.steps[index];
  return state.executionState === EXECUTION_STATES.ERROR &&
    (state.resultStatus === undefined ||
      state.resultStatus === STEP_STATUS.FAILED) &&
    index >= 0 &&
    step?._runtime?.terminalStatus === STEP_STATUS.FAILED &&
    step._runtime.terminalFailure !== false
    ? index
    : undefined;
}

/** The bounds of a parallel group, as far as failure recovery reads them. */
export interface ParallelGroupBounds {
  startIndex: number;
  endIndex: number;
}

/**
 * The parallel group whose terminal member failure ended a settled ERROR run.
 * A group's join moves the head past the whole group, so the step just before
 * the head can be a member that succeeded; continuation must go back to the
 * group's start rather than to that one step.
 */
export function getResumableTerminalFailedGroup<
  G extends ParallelGroupBounds,
>(state: {
  executionState: string | undefined;
  currentIndex: number | undefined;
  steps: readonly StepWithRuntimeStatus[];
  parallelGroups?: readonly G[];
}): G | undefined {
  if (state.executionState !== EXECUTION_STATES.ERROR) return undefined;
  const lastIndex = (state.currentIndex ?? 0) - 1;
  const group = state.parallelGroups?.find(
    (candidate) => candidate.endIndex === lastIndex
  );
  if (!group) return undefined;
  const failed = state.steps
    .slice(group.startIndex, group.endIndex + 1)
    .some(
      (step) =>
        step?._runtime?.terminalStatus === STEP_STATUS.FAILED &&
        step._runtime.terminalFailure !== false
    );
  return failed ? group : undefined;
}

/**
 * Whether a member runs again when its failed group is retried: every member
 * that did not succeed (failed, cancelled when a sibling stopped the run, or
 * never settled). Completed, skipped and no-turn members stay settled.
 */
export function isGroupMemberRetried(
  step: StepWithRuntimeStatus | undefined
): boolean {
  const status = step?._runtime?.terminalStatus;
  return (
    step?._runtime?.completedAt === undefined ||
    status === STEP_STATUS.FAILED ||
    status === STEP_STATUS.CANCELLED
  );
}

export function terminalFailureMutationMessage(
  action: "remove" | "reorder",
  inParallelGroup = false
): string {
  const operation = action === "remove" ? "remove" : "move";
  const suggestion =
    action === "remove"
      ? "disable it to skip it on continue"
      : "edit or disable it instead";
  return inParallelGroup
    ? `Cannot ${operation} a failed parallel group member because it has recorded history and must keep its place in the group; ${suggestion}.`
    : `Cannot ${operation} the failed step because it has recorded history and must stay first among pending steps; ${suggestion}.`;
}

/**
 * A step has entered execution once dispatch claimed it (`startedAt`) or it
 * reached a terminal state (`completedAt`, which a skip also sets). The mere
 * presence of `_runtime` is not evidence: it also carries the step's identity
 * (`stepId`), which every persisted step has — including every step of a
 * freshly seeded, never-executed run.
 */
export function hasStarted(step: StepWithRuntimeStatus | undefined): boolean {
  return (
    step?._runtime?.startedAt !== undefined ||
    step?._runtime?.completedAt !== undefined
  );
}

/**
 * {@link hasStarted}, plus the live `status` the dashboard keeps for a step.
 * A running dashboard learns a step's progress from status pushes, which do
 * not carry `startedAt`/`completedAt`; those reach `_runtime` only when a run
 * view reloads. Any status beyond `pending` means the step has been claimed.
 */
export function hasStartedLive(
  step: (StepWithRuntimeStatus & { status?: StepStatus }) | undefined
): boolean {
  return (
    hasStarted(step) ||
    (step?.status !== undefined && step.status !== STEP_STATUS.PENDING)
  );
}

/** Whether a step can be run as queued work on a completed child. */
export function isQueuedChildWork(
  step: StepWithRuntimeStatus & { enabled?: boolean; status?: StepStatus }
): boolean {
  return (
    step.enabled !== false &&
    !hasStartedLive(step) &&
    step._runtime?.terminalStatus === undefined
  );
}

/**
 * The runtime facts that decide whether a run has executed anything. A plain
 * shape so the extension host can pass a run's working file and the webview
 * its store state.
 */
export interface RunStartState {
  executionState: string | undefined;
  currentIndex: number | undefined;
  finalStepStatus: string | null | undefined;
  steps: readonly StepWithRuntimeStatus[];
}

/**
 * A run is unstarted when it sits IDLE on step 0 and neither a queue step nor
 * the final step has any execution evidence — the state `seedNewRun` leaves a
 * run in when it is prepared without being executed ("New Run (Don't Start)",
 * or "Set start position" on the first step). Its natural next action is Run,
 * and preparing another run from it should reopen it rather than mint a copy.
 */
export function isUnstartedRun(state: RunStartState): boolean {
  return (
    (state.executionState ?? EXECUTION_STATES.IDLE) === EXECUTION_STATES.IDLE &&
    (state.currentIndex ?? 0) === 0 &&
    (state.finalStepStatus ?? null) === null &&
    !state.steps.some(hasStarted)
  );
}

/** `isUnstartedRun` for a persisted run working file. */
export function isUnstartedRunFile(workingFile: {
  steps?: readonly StepWithRuntimeStatus[];
  _runtime?: {
    executionState?: string;
    currentIndex?: number;
    finalStep?: { status?: string };
  };
}): boolean {
  return isUnstartedRun({
    executionState: workingFile._runtime?.executionState,
    currentIndex: workingFile._runtime?.currentIndex,
    finalStepStatus: workingFile._runtime?.finalStep?.status,
    steps: workingFile.steps ?? [],
  });
}

/**
 * Derive each step's display status from its **own** persisted `_runtime`,
 * never from its position relative to `currentIndex`.
 *
 * `PromptQueue.commitStepOutcomeAndAdvance` advances `currentIndex` past a step
 * even when that step's outcome is a terminal failure that stops the workflow,
 * so a positional rule ("i < currentIndex → completed") mislabels the step that
 * actually failed as COMPLETED. That in turn fools the dashboard's
 * `useStepStatus` stale-failure guard — which only suppresses painting the
 * error badge on `currentIndex` when the *previous* step's recorded status is
 * already FAILED — into painting the error badge on the next, never-executed
 * step instead.
 *
 * `inFlightStatus` exists because the two call sites paint the in-flight step
 * differently: the live external-run push reports it as RUNNING, while the
 * addressed run-view snapshot reports it as SENT.
 *
 * `startedAt` is the executor's dispatch claim, so it — not `currentIndex` —
 * is what identifies an in-flight step. During a parallel group `currentIndex`
 * stays pinned at the group's `startIndex` until the join, so every member
 * after the first would otherwise read as PENDING while a worker is executing
 * it.
 *
 * A step is only painted in flight while the run is in an
 * `IN_FLIGHT_EXECUTION_STATES` state. Pause lets the current step finish, so
 * a PAUSING run still has that step executing. Once PAUSED, the step has
 * settled with `completedAt` and the next step is PENDING.
 */
export function deriveStepStatusesFromRuntime(
  steps: readonly StepWithRuntimeStatus[],
  currentIndex: number,
  executionState: string | undefined,
  inFlightStatus: StepStatus = STEP_STATUS.RUNNING,
  finalStepPhase?: FinalStepPhase
): StepStatus[] {
  return steps.map((step, index) => {
    const stepRuntime = step._runtime;
    if (stepRuntime?.completedAt !== undefined) {
      return stepRuntime.terminalStatus ?? STEP_STATUS.COMPLETED;
    }
    if (!IN_FLIGHT_EXECUTION_STATES.has(executionState as ExecutionState)) {
      return STEP_STATUS.PENDING;
    }
    if (
      stepRuntime?.startedAt !== undefined ||
      (index === currentIndex &&
        hasInFlightStep(
          executionState as ExecutionState | undefined,
          finalStepPhase
        ))
    ) {
      return inFlightStatus;
    }
    return STEP_STATUS.PENDING;
  });
}
