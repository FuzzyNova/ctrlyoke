import {
  END_CONDITION_FAILURE_TEXT,
  EXECUTION_STATES,
  FAILURE_KINDS,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  HISTORY_SHOW_STEP_SELECTORS,
  PROMPT_TERMINAL_STATUS,
  RUN_CANCEL_CAUSES,
  RUN_END_REASON_KINDS,
  STEP_STATUS,
  WORKTREE_FAILURE_TEXT,
  type ExecutionState,
  type RunCancelCause,
  type FailureKind,
  type FailureSource,
  type RunEndReasonKind,
} from "../types/DashboardConstants";
import type {
  FinalStepRuntimeState,
  PromptResult,
  QueueState,
  RunEndReason,
  WorkflowPauseReason,
  WorkflowStopReason,
} from "../types/CtrlYokeTypes";
import type {
  HarnessQuotaSnapshot,
  HarnessUsageWindow,
} from "../types/UsageTypes";
import { escapeRegExp } from "./TextUtils";
import { classifyHarnessQuotaError } from "./HarnessQuotaErrorClassifier";
import {
  selectTerminalFailure,
  TERMINAL_FAILURE_KINDS,
} from "./TerminalFailure";

/**
 * Derives why a run ended from what the run already stores. Nothing here is
 * persisted: an old run answers the same way a new one does. A host shutdown
 * cancels the run and records `_runtime.cancelCause`; without it (older runs, or
 * a user stop) the run derives as `interrupted`.
 */

/** The step that made a run stop. */
export interface RunEndFailure {
  /** `--step` text: a zero-based queue index, or `final:N`. */
  selector: string;
  kind?: FailureKind;
  message?: string;
  source?: FailureSource;
  harnessId?: string;
}

export interface RunEndReasonInput {
  executionState: ExecutionState;
  workflowKey?: string;
  runRef?: string;
  stopReason?: WorkflowStopReason;
  pauseReason?: WorkflowPauseReason;
  /** `_runtime.cancelCause`: set when the host's shutdown cancelled the run. */
  cancelCause?: RunCancelCause;
  failure?: RunEndFailure;
  /** The failing harness's stored quota (`readStoredHarnessQuota`). */
  storedQuota?: HarnessQuotaSnapshot;
  now?: number;
}

/** Short user-facing label per kind, shared by the CLI text line and later hosts. */
export const RUN_END_REASON_LABELS: Record<RunEndReasonKind, string> = {
  [RUN_END_REASON_KINDS.COMPLETED]: "completed",
  [RUN_END_REASON_KINDS.STEP_FAILED]: "a step failed",
  [RUN_END_REASON_KINDS.END_CONDITION_FAILED]: "an end condition failed",
  [RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED]:
    "the harness usage limit was reached",
  [RUN_END_REASON_KINDS.HARNESS_ERROR]: "the harness reported an error",
  [RUN_END_REASON_KINDS.HARNESS_NOT_FOUND]: "the harness is not installed",
  [RUN_END_REASON_KINDS.WORKTREE_SETUP]: "worktree setup failed",
  [RUN_END_REASON_KINDS.WORKTREE_COLLISION]:
    "a worktree path or branch collided",
  [RUN_END_REASON_KINDS.INTERRUPTED]: "the run was interrupted",
  [RUN_END_REASON_KINDS.GUARDRAIL]: "an execution limit was reached",
  [RUN_END_REASON_KINDS.HOST_SHUTDOWN]: "the host shut down",
  [RUN_END_REASON_KINDS.PAUSED]: "the run is paused",
  [RUN_END_REASON_KINDS.UNKNOWN]: "the cause was not recorded",
};

const END_CONDITION_MESSAGE = new RegExp(
  `^(?:${escapeRegExp(END_CONDITION_FAILURE_TEXT.PREFIX)}|${escapeRegExp(
    END_CONDITION_FAILURE_TEXT.VALIDATION_FAILED.replace(/\.$/, "")
  )})`,
  "i"
);
const WORKTREE_COLLISION_MESSAGE = new RegExp(
  [
    escapeRegExp(WORKTREE_FAILURE_TEXT.PATH_COLLISION),
    escapeRegExp(WORKTREE_FAILURE_TEXT.BRANCH_COLLISION),
    escapeRegExp(WORKTREE_FAILURE_TEXT.NOW_HOLDS_BRANCH),
  ].join("|"),
  "i"
);
const WORKTREE_SETUP_MESSAGE = new RegExp(
  [
    escapeRegExp(WORKTREE_FAILURE_TEXT.SETUP_FAILED),
    escapeRegExp(WORKTREE_FAILURE_TEXT.PATH_NOT_AVAILABLE),
    `Directory ".*" (?:${escapeRegExp(WORKTREE_FAILURE_TEXT.HAS_GIT_OPERATION)}|${escapeRegExp(WORKTREE_FAILURE_TEXT.HAS_UNCOMMITTED_CHANGES)})`,
  ].join("|"),
  "i"
);
/** Fallback list when the failing harness is unknown. */
const QUOTA_HARNESSES = [HARNESS_IDS.CODEX_CLI, HARNESS_IDS.CLAUDE_CLI];

/**
 * An end reason plus the flat `resumable`, `resumeAt` (only when known) and
 * `nextCommand` fields that sit beside it in every JSON record that carries one.
 */
export function runEndReasonFields(endReason: RunEndReason) {
  return {
    endReason,
    resumable: endReason.resumable,
    ...(endReason.resumeAt !== undefined
      ? { resumeAt: endReason.resumeAt }
      : {}),
    nextCommand: endReason.nextCommand,
  };
}

export function continueCommand(
  workflowKey: string | undefined,
  runRef: string | undefined
): string {
  return `ctrlyoke continue --workflow ${workflowKey ?? "<key>"} --run ${runRef ?? "<ref>"}`;
}

export function deriveRunEndReason(input: RunEndReasonInput): RunEndReason {
  const resume = continueCommand(input.workflowKey, input.runRef);
  const now = input.now ?? Date.now();
  const reason = (
    kind: RunEndReasonKind,
    resumable: boolean,
    nextCommand: string,
    extra: Partial<RunEndReason> = {}
  ): RunEndReason => ({
    kind,
    ...(input.failure ? { step: input.failure.selector } : {}),
    ...extra,
    resumable,
    nextCommand,
  });

  if (input.executionState === EXECUTION_STATES.COMPLETED) {
    return {
      kind: RUN_END_REASON_KINDS.COMPLETED,
      resumable: false,
      nextCommand: "Nothing to resume; the run completed.",
    };
  }
  if (input.stopReason) {
    return {
      kind: RUN_END_REASON_KINDS.GUARDRAIL,
      resumable: false,
      message: input.stopReason.message,
      nextCommand: `Raise the limit that stopped the run, then run: ${resume}`,
    };
  }
  if (input.pauseReason) {
    const resumeAt = input.pauseReason.resumeAt ?? input.pauseReason.resetAt;
    return {
      kind: RUN_END_REASON_KINDS.PAUSED,
      resumable: true,
      message: input.pauseReason.message,
      ...(resumeAt !== undefined
        ? { resumeAt: new Date(resumeAt).toISOString() }
        : {}),
      nextCommand: resume,
    };
  }

  const failure = input.failure;
  if (failure) {
    const message = failure.message;
    const withMessage = message ? { message } : {};
    if (failure.kind === FAILURE_KINDS.HARNESS_NOT_INSTALLED) {
      return reason(
        RUN_END_REASON_KINDS.HARNESS_NOT_FOUND,
        false,
        `Install ${failure.harnessId ?? "the harness"} (see ctrlyoke validate --all-installed-harnesses), then run: ${resume}`,
        withMessage
      );
    }
    if (message && WORKTREE_COLLISION_MESSAGE.test(message)) {
      return reason(
        RUN_END_REASON_KINDS.WORKTREE_COLLISION,
        false,
        `Remove or rename the conflicting worktree directory or branch, then run: ${resume}`,
        withMessage
      );
    }
    if (message && WORKTREE_SETUP_MESSAGE.test(message)) {
      return reason(
        RUN_END_REASON_KINDS.WORKTREE_SETUP,
        false,
        `Fix the worktree problem named above, then run: ${resume}`,
        withMessage
      );
    }
    const quota = message
      ? classifyQuota(failure.harnessId, message, now)
      : undefined;
    if (quota) {
      const resetAt = preferStoredReset(input.storedQuota, quota.resetAt, now);
      return reason(
        RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED,
        true,
        resume,
        {
          ...withMessage,
          ...(resetAt !== undefined
            ? { resumeAt: new Date(resetAt).toISOString() }
            : {}),
        }
      );
    }
    if (failure.kind === FAILURE_KINDS.USER_CANCELLED) {
      return reason(
        interruptionKind(input.cancelCause),
        true,
        resume,
        withMessage
      );
    }
    if (message && END_CONDITION_MESSAGE.test(message)) {
      return reason(
        RUN_END_REASON_KINDS.END_CONDITION_FAILED,
        true,
        resume,
        withMessage
      );
    }
    if (
      failure.kind === FAILURE_KINDS.HARNESS_ERROR ||
      failure.kind === FAILURE_KINDS.PROCESS_EXIT ||
      failure.kind === FAILURE_KINDS.SESSION_REJECTED
    ) {
      return reason(
        RUN_END_REASON_KINDS.HARNESS_ERROR,
        true,
        resume,
        withMessage
      );
    }
    return reason(RUN_END_REASON_KINDS.STEP_FAILED, true, resume, withMessage);
  }

  if (input.executionState === EXECUTION_STATES.ERROR) {
    return {
      kind: RUN_END_REASON_KINDS.UNKNOWN,
      resumable: false,
      nextCommand: `The run errored without a recorded failing step; inspect it with: ctrlyoke history show --workflow ${input.workflowKey ?? "<key>"} --run ${input.runRef ?? "<ref>"}`,
    };
  }
  // Stopped, cancelling, idle or still marked running with no failure.
  return {
    kind: interruptionKind(input.cancelCause),
    resumable: true,
    nextCommand: resume,
  };
}

function interruptionKind(cancelCause: RunCancelCause | undefined) {
  return cancelCause === RUN_CANCEL_CAUSES.HOST_SHUTDOWN
    ? RUN_END_REASON_KINDS.HOST_SHUTDOWN
    : RUN_END_REASON_KINDS.INTERRUPTED;
}

function classifyQuota(
  harnessId: string | undefined,
  message: string,
  now: number
): { resetAt?: number } | undefined {
  const candidates = harnessId ? [harnessId] : QUOTA_HARNESSES;
  for (const candidate of candidates) {
    const result = classifyHarnessQuotaError(candidate, message, now);
    if (result.exhausted) return { resetAt: result.resetAt };
  }
  return undefined;
}

/**
 * The latest reset time among a stored quota's windows that are exhausted and
 * still ahead of `now`, or `undefined` when none is. A window already past its
 * reset is stale and does not count.
 */
export function exhaustedQuotaResetAt(
  stored: HarnessQuotaSnapshot | undefined,
  now: number
): number | undefined {
  const exhausted = (stored?.windows ?? []).filter(
    (window: HarnessUsageWindow) =>
      window.resetAt !== undefined &&
      window.resetAt > now &&
      ((window.percentUsed ?? 0) >= 100 ||
        (window.remaining !== undefined && window.remaining <= 0))
  );
  return exhausted.length > 0
    ? Math.max(...exhausted.map((window) => window.resetAt!))
    : undefined;
}

/**
 * The stored quota window's reset time when it reports the window exhausted
 * and the reset is still ahead; otherwise the time parsed from the error text.
 */
function preferStoredReset(
  stored: HarnessQuotaSnapshot | undefined,
  parsed: number | undefined,
  now: number
): number | undefined {
  return exhaustedQuotaResetAt(stored, now) ?? parsed;
}

/** The harness fields of a queue step or final step, live or persisted. */
export interface StepHarnessFields {
  harness?: string | null;
  /** Any step kind's runtime; only a prompt step's carries `harness`. */
  _runtime?: object;
}

/**
 * The harness a failed step ran on: its resolved runtime harness, then its
 * authored one, then the run's. A script step has neither, so it reports the
 * run's. Shared by the CLI's end record and `history runs`, for queue steps
 * and the final step alike.
 */
export function failingStepHarness(
  step: StepHarnessFields | undefined,
  runHarness: string | undefined
): string | undefined {
  const runtime = step?._runtime;
  const resolved =
    runtime && "harness" in runtime && typeof runtime.harness === "string"
      ? runtime.harness
      : undefined;
  return resolved ?? step?.harness ?? runHarness;
}

/** The failing step of a finished CLI run, from its queue state. */
export function selectQueueRunEndFailure(
  state: Pick<QueueState, "status" | "results"> &
    Partial<Pick<QueueState, "steps">>,
  finalStepRuntime: FinalStepRuntimeState | undefined,
  harnessId: string | undefined,
  finalStep?: StepHarnessFields
): RunEndFailure | undefined {
  const failure = selectTerminalFailure(state, finalStepRuntime);
  if (!failure) return undefined;
  if (failure.kind === TERMINAL_FAILURE_KINDS.QUEUE) {
    const result: Pick<PromptResult, "error" | "failureKind"> = failure.result;
    return {
      selector: String(failure.index),
      kind: result.failureKind,
      message: result.error,
      harnessId: failingStepHarness(state.steps?.[failure.index], harnessId),
    };
  }
  return {
    selector: finalSelector(failure.runtime),
    kind: failure.runtime.failureKind,
    message: failure.runtime.failureMessage,
    source: failure.runtime.failureSource,
    harnessId: failingStepHarness(finalStep, harnessId),
  };
}

function finalSelector(runtime: FinalStepRuntimeState): string {
  return `${HISTORY_SHOW_STEP_SELECTORS.FINAL}:${finalPassNumber(runtime)}`;
}

function finalPassNumber(runtime: FinalStepRuntimeState): number {
  return runtime.phase === FINAL_STEP_PHASES.FINAL_STEP
    ? runtime.loopCount + 1
    : Math.max(runtime.loopCount, 1);
}

/** The slice of a persisted run file this derivation reads. */
export interface RunFileEndFields {
  harness?: string;
  finalStep?: StepHarnessFields;
  _runtime?: {
    executionState?: ExecutionState;
    stopReason?: WorkflowStopReason;
    pauseReason?: WorkflowPauseReason;
    cancelCause?: RunCancelCause;
    finalStep?: FinalStepRuntimeState;
  };
  steps?: Array<{
    harness?: string;
    _runtime?: {
      harness?: string;
      terminalStatus?: string;
      failureKind?: FailureKind;
      failureMessage?: string;
      failureSource?: FailureSource;
    };
  }>;
}

/** Derive a run's end reason from its persisted run file (history rows). */
export function deriveRunEndReasonFromRunFile(
  runFile: RunFileEndFields,
  fallback: {
    executionState: ExecutionState;
    workflowKey: string;
    runRef: string;
    stopReason?: WorkflowStopReason;
  },
  extras: {
    storedQuota?: (harnessId: string) => HarnessQuotaSnapshot | undefined;
    now?: number;
  } = {}
): RunEndReason {
  const executionState =
    runFile._runtime?.executionState ?? fallback.executionState;
  let failure: RunEndFailure | undefined;
  if (executionState === EXECUTION_STATES.ERROR) {
    const finalStep = runFile._runtime?.finalStep;
    if (finalStep?.status === STEP_STATUS.FAILED) {
      failure = {
        selector: finalSelector(finalStep),
        kind: finalStep.failureKind,
        message: finalStep.failureMessage,
        source: finalStep.failureSource,
        harnessId: failingStepHarness(runFile.finalStep, runFile.harness),
      };
    } else {
      const steps = runFile.steps ?? [];
      for (let index = steps.length - 1; index >= 0; index--) {
        const runtime = steps[index]._runtime;
        if (runtime?.terminalStatus === PROMPT_TERMINAL_STATUS.FAILED) {
          failure = {
            selector: String(index),
            kind: runtime.failureKind,
            message: runtime.failureMessage,
            source: runtime.failureSource,
            harnessId: failingStepHarness(steps[index], runFile.harness),
          };
          break;
        }
      }
    }
  }
  return deriveRunEndReason({
    executionState,
    workflowKey: fallback.workflowKey,
    runRef: fallback.runRef,
    stopReason: runFile._runtime?.stopReason ?? fallback.stopReason,
    pauseReason: runFile._runtime?.pauseReason,
    cancelCause: runFile._runtime?.cancelCause,
    failure,
    storedQuota: failure?.harnessId
      ? extras.storedQuota?.(failure.harnessId)
      : undefined,
    now: extras.now,
  });
}
