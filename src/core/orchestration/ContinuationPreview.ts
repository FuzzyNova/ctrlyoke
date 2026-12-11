import * as path from "path";
import {
  EXECUTION_STATES,
  QUEUE_POSITION,
  STEP_STATUS,
  WORKFLOW_LOCK_LIVENESS,
  STEP_TYPES,
  WORKTREE_MODES,
  resolveQueueInsertIndex,
  type ExecutionState,
} from "../../types/DashboardConstants";
import {
  assertNever,
  getStepType,
  isPromptStep,
  isScriptStep,
  isSubWorkflowStep,
  getScriptStepLabelText,
  type RunnerHostIdentity,
  type RunRef,
  type WorkflowKey,
  type WorkflowStep,
  type WorkflowStepType,
  type WorkingFile,
} from "../../types/CtrlYokeTypes";
import type { HarnessQuotaSnapshot } from "../../types/UsageTypes";
import {
  isChildRunAddress,
  type RunAddress,
} from "../../types/SubWorkflowTypes";
import {
  childRunAddressOf,
  hasRecordedChildRun,
} from "../../utils/ChildRunIdentity";
import { formatChildRunSelector } from "../../utils/ChildRunSelector";
import { exhaustedQuotaResetAt } from "../../utils/RunEndReasonDerivation";
import {
  FINAL_STEP_CONTINUATION_OUTCOMES,
  getCancelledContinuationRewind,
  getFinalStepContinuationPlan,
  getTerminalFailureRetry,
  type FinalStepContinuationOutcome,
  type ParallelGroupBounds,
  type StepWithRuntimeStatus,
} from "../../utils/StepStatusDerivation";
import {
  inheritsParentExecutionRoot,
  resolveWorktreeForStart,
} from "../../utils/WorktreeResolution";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { readWorkflowLockOwnershipInspection } from "../../utils/WorkflowLockInspector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { RunContinuationService } from "./RunContinuationService";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import {
  MANAGED_WORKTREE_DISPOSITIONS,
  WorktreeManager,
  type ManagedWorktreeDisposition,
} from "./WorktreeManager";

/**
 * `continue --dry-run` / `append --dry-run`: what the next continuation would
 * run and what would stop it, decided without changing anything. Step
 * selection applies the same pure rules `PromptQueue` applies when it rewinds a
 * run (`getTerminalFailureRetry`, `getCancelledContinuationRewind`), and the
 * target check is `RunContinuationService.validateContinuationTarget` itself,
 * so the preview cannot drift from the real command. Nothing here takes the
 * runner lock, writes a run file or runs a mutating Git command.
 */

export const CONTINUE_PREVIEW_SCHEMA_VERSION = 1 as const;

/** Why a step runs on the next continuation. */
export const CONTINUE_STEP_REASONS = {
  /** Not started, or started and settled nothing yet. */
  PENDING: "pending",
  /** Cancelled by a stop; a workflow step with a child reattaches to it. */
  CANCELLED: "cancelled",
  /** Failed, and rewound to be retried. */
  FAILED: "failed",
  /** Started by a process that is gone. */
  INTERRUPTED: "interrupted",
  /** Added by `append`. */
  APPENDED: "appended",
} as const;
export type ContinueStepReason =
  (typeof CONTINUE_STEP_REASONS)[keyof typeof CONTINUE_STEP_REASONS];

export const CONTINUE_PROBLEM_KINDS = {
  RUNNER_LOCK_HELD: "runnerLockHeld",
  PENDING_EDIT: "pendingEdit",
  TARGET_REFUSED: "targetRefused",
  WORKTREE_PATH: "worktreePath",
  QUOTA_EXHAUSTED: "quotaExhausted",
  CHILD_UNAVAILABLE: "childUnavailable",
} as const;
export type ContinueProblemKind =
  (typeof CONTINUE_PROBLEM_KINDS)[keyof typeof CONTINUE_PROBLEM_KINDS];

export const CONTINUE_PREVIEW_COMMANDS = {
  CONTINUE: "continue",
  APPEND: "append",
} as const;
export type ContinuePreviewCommand =
  (typeof CONTINUE_PREVIEW_COMMANDS)[keyof typeof CONTINUE_PREVIEW_COMMANDS];

const MAX_CHILD_DEPTH = 8;
const LABEL_LENGTH = 60;

export interface ContinuePreviewStep {
  /** Zero-based queue index; appended steps are numbered after the queue. */
  index: number;
  kind: WorkflowStepType;
  label: string;
  reason: ContinueStepReason;
  harness?: string;
  /** The parallel group the step runs in, as queue indices. */
  parallelGroup?: { startIndex: number; endIndex: number };
  /** The recorded child run this step reattaches to. */
  child?: ContinuePreviewRun;
}

export interface ContinuePreviewWorktree {
  disposition: ManagedWorktreeDisposition;
  worktreePath?: string;
  branchName?: string;
  hasUncommittedChanges?: boolean;
  branchPresent?: boolean;
}

export interface ContinuePreviewRun {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  /** `--child` selector, absent for a top-level run. */
  child?: string;
  executionState: ExecutionState;
  /** The run-level harness steps fall back to. */
  harness: string;
  /** Steps that will run, in queue order. */
  steps: ContinuePreviewStep[];
  /** Enabled steps that keep their recorded result. */
  settledStepCount: number;
  finalStep?: { reason: ContinueStepReason; harness?: string };
  worktree?: ContinuePreviewWorktree;
}

export interface ContinuePreviewProblem {
  kind: ContinueProblemKind;
  /** A blocking problem makes the real command fail at once. */
  blocking: boolean;
  message: string;
  harness?: string;
  /** ISO time a quota window resets. */
  resumeAt?: string;
}

export interface ContinuePreview {
  schemaVersion: typeof CONTINUE_PREVIEW_SCHEMA_VERSION;
  dryRun: true;
  command: ContinuePreviewCommand;
  workflowKey: WorkflowKey;
  runRef: RunRef;
  run: ContinuePreviewRun;
  /** `append` only: the steps the file or prompt adds at the end of the queue. */
  appended?: ContinuePreviewStep[];
  problems: ContinuePreviewProblem[];
  /** True when no problem is blocking. */
  ok: boolean;
}

/** The slice of a run file the pure planner reads. */
export interface ContinuationPlanInput {
  executionState: ExecutionState;
  currentIndex: number;
  steps: ReadonlyArray<
    StepWithRuntimeStatus & {
      enabled?: boolean;
      _runtime?: StepWithRuntimeStatus["_runtime"] & {
        childRun?: unknown;
        childRunsByPass?: Record<string, unknown>;
      };
    }
  >;
  parallelGroups: readonly ParallelGroupBounds[];
  /** A child itself is continued: its cancelled step of any kind re-runs. */
  anyStepKind?: boolean;
  /** Which steps are workflow steps (the planner cannot see step bodies). */
  isWorkflowStep: (index: number) => boolean;
}

export interface PlannedStep {
  index: number;
  reason: ContinueStepReason;
}

/**
 * The steps the next continuation runs, and why. Pure: the same rewinds the
 * live queue applies, then every enabled step from the head on that has not
 * settled. A parallel group's members that already settled keep their result.
 */
export function planContinuationSteps(input: ContinuationPlanInput): {
  planned: PlannedStep[];
  settledStepCount: number;
} {
  const resets = new Map<number, ContinueStepReason>();
  let head = input.currentIndex;
  const status = (index: number) =>
    input.steps[index]?._runtime?.terminalStatus;

  if (input.executionState === EXECUTION_STATES.ERROR) {
    const retry = getTerminalFailureRetry({
      executionState: input.executionState,
      currentIndex: input.currentIndex,
      steps: input.steps,
      parallelGroups: input.parallelGroups,
    });
    if (retry) {
      head = retry.headIndex;
      for (const index of retry.resetIndices) {
        resets.set(
          index,
          status(index) === STEP_STATUS.FAILED
            ? CONTINUE_STEP_REASONS.FAILED
            : status(index) === STEP_STATUS.CANCELLED
              ? CONTINUE_STEP_REASONS.CANCELLED
              : CONTINUE_STEP_REASONS.PENDING
        );
      }
    }
  } else if (input.executionState === EXECUTION_STATES.STOPPED) {
    const rewind = getCancelledContinuationRewind(
      input,
      (index) =>
        status(index) === STEP_STATUS.CANCELLED &&
        (input.anyStepKind === true || input.isWorkflowStep(index))
    );
    if (rewind) {
      head = rewind.headIndex;
      for (const index of rewind.resetIndices) {
        resets.set(index, CONTINUE_STEP_REASONS.CANCELLED);
      }
    }
  }

  const planned: PlannedStep[] = [];
  let settledStepCount = 0;
  input.steps.forEach((step, index) => {
    if (step.enabled === false) return;
    const reset = resets.get(index);
    const settled =
      step._runtime?.terminalStatus !== undefined ||
      step._runtime?.completedAt !== undefined;
    if (reset === undefined && (index < head || settled)) {
      if (settled) settledStepCount += 1;
      return;
    }
    const interrupted =
      step._runtime?.startedAt !== undefined &&
      step._runtime.completedAt === undefined;
    planned.push({
      index,
      reason:
        reset ??
        (interrupted
          ? CONTINUE_STEP_REASONS.INTERRUPTED
          : CONTINUE_STEP_REASONS.PENDING),
    });
  });
  return { planned, settledStepCount };
}

export interface ContinuationPreviewDependencies {
  workspaceRoot: string;
  command: ContinuePreviewCommand;
  address: RunAddress;
  /** `append`: the parsed steps the command would add. */
  appendedSteps?: readonly WorkflowStep[];
  /** `append`: parallel groups among `appendedSteps`, in indices local to `appendedSteps`. */
  appendedParallelGroups?: readonly ParallelGroupBounds[];
  observer?: RunnerHostIdentity;
  defaultHarness: string;
  worktreeManager?: WorktreeManager;
  lineageRepository?: WorkflowLineageRepository;
  readQuota?: (harness: string) => Promise<HarnessQuotaSnapshot | undefined>;
  now?: () => number;
}

/** Build the preview. Read-only; see the module comment. */
export async function buildContinuationPreview(
  deps: ContinuationPreviewDependencies
): Promise<ContinuePreview> {
  const now = (deps.now ?? Date.now)();
  const lineageRepository =
    deps.lineageRepository ?? new WorkflowLineageRepository();
  const worktreeManager = deps.worktreeManager ?? new WorktreeManager();
  const problems: ContinuePreviewProblem[] = [];
  const action =
    deps.command === CONTINUE_PREVIEW_COMMANDS.APPEND
      ? ("append" as const)
      : ("continue" as const);

  await collectTargetProblems(deps, lineageRepository, action, problems);

  const hasAppendedSteps = (deps.appendedSteps?.length ?? 0) > 0;
  const { run, file: rootFile } = await previewRun(
    deps,
    deps.address,
    worktreeManager,
    problems,
    0,
    hasAppendedSteps
  );
  const existingSteps = rootFile.steps ?? [];
  const appendedInsertIndex = resolveQueueInsertIndex(
    QUEUE_POSITION.END,
    rootFile._runtime?.currentIndex ?? existingSteps.length,
    existingSteps.length,
    rootFile.parallelGroups
  );
  const appendedParallelGroups = deps.appendedParallelGroups ?? [];
  const appended = deps.appendedSteps
    ? deps.appendedSteps.map((step, offset) => {
        const described = describeStep(
          step,
          appendedInsertIndex + offset,
          CONTINUE_STEP_REASONS.APPENDED,
          run.harness
        );
        const group = appendedParallelGroups.find(
          (candidate) =>
            offset >= candidate.startIndex && offset <= candidate.endIndex
        );
        if (group) {
          described.parallelGroup = {
            startIndex: group.startIndex + appendedInsertIndex,
            endIndex: group.endIndex + appendedInsertIndex,
          };
        }
        return described;
      })
    : undefined;

  await collectQuotaProblems(
    deps,
    [
      ...iterateHarnesses(run),
      ...(appended ?? []).flatMap((step) =>
        step.harness ? [step.harness] : []
      ),
    ],
    now,
    problems
  );

  return {
    schemaVersion: CONTINUE_PREVIEW_SCHEMA_VERSION,
    dryRun: true,
    command: deps.command,
    workflowKey: deps.address.workflowKey,
    runRef: deps.address.runRef,
    run,
    ...(appended ? { appended } : {}),
    problems,
    ok: !problems.some((problem) => problem.blocking),
  };
}

/** The runner lock, a pending edit, and whatever else the real check refuses. */
async function collectTargetProblems(
  deps: ContinuationPreviewDependencies,
  lineageRepository: WorkflowLineageRepository,
  action: "append" | "continue",
  problems: ContinuePreviewProblem[]
): Promise<void> {
  const { workspaceRoot, address } = deps;
  const typed: ContinuePreviewProblem[] = [];
  const [lock, descriptor] = await Promise.all([
    readWorkflowLockOwnershipInspection(
      workspaceRoot,
      address.workflowKey,
      deps.observer
    ),
    lineageRepository.readDescriptor(workspaceRoot, address.workflowKey),
  ]);
  if (lock.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE) {
    typed.push({
      kind: CONTINUE_PROBLEM_KINDS.RUNNER_LOCK_HELD,
      blocking: true,
      message: `The runner lock is held by a live ${lock.lock.runner} process (pid ${lock.lock.pid}) executing run ${lock.lock.runRef}.`,
    });
  }
  if (descriptor.pendingEdit) {
    typed.push({
      kind: CONTINUE_PROBLEM_KINDS.PENDING_EDIT,
      blocking: true,
      message:
        "This workflow has a draft or pending continuation. Finish or discard it first.",
    });
  }
  try {
    await RunContinuationService.validateContinuationTarget(
      workspaceRoot,
      address,
      lineageRepository,
      action,
      false,
      deps.observer
    );
  } catch (error) {
    // The real command refuses with this message; name it unless one of the
    // typed problems above already explains the refusal.
    if (typed.length === 0) {
      typed.push({
        kind: CONTINUE_PROBLEM_KINDS.TARGET_REFUSED,
        blocking: true,
        message: getErrorMessage(error),
      });
    }
  }
  problems.push(...typed);
}

async function previewRun(
  deps: ContinuationPreviewDependencies,
  address: RunAddress,
  worktreeManager: WorktreeManager,
  problems: ContinuePreviewProblem[],
  depth: number,
  hasAppendedSteps: boolean
): Promise<{ run: ContinuePreviewRun; file: WorkingFile }> {
  const file = await RunContinuationService.readContinuationTarget(
    deps.workspaceRoot,
    address
  );
  const isChild = isChildRunAddress(address);
  const steps = file.steps ?? [];
  const { planned, settledStepCount } = planContinuationSteps({
    executionState: file._runtime?.executionState ?? EXECUTION_STATES.IDLE,
    currentIndex: file._runtime?.currentIndex ?? 0,
    steps,
    parallelGroups: file.parallelGroups ?? [],
    anyStepKind: isChild,
    isWorkflowStep: (index) =>
      steps[index] !== undefined &&
      isSubWorkflowStep(steps[index]) &&
      hasRecordedChildRun(steps[index]._runtime),
  });

  const runHarness = file.harness ?? deps.defaultHarness;
  const previewSteps: ContinuePreviewStep[] = [];
  for (const { index, reason } of planned) {
    const step = steps[index];
    const described = describeStep(step, index, reason, runHarness);
    const group = (file.parallelGroups ?? []).find(
      (candidate) =>
        index >= candidate.startIndex && index <= candidate.endIndex
    );
    if (group) {
      described.parallelGroup = {
        startIndex: group.startIndex,
        endIndex: group.endIndex,
      };
    }
    const childAddress = isSubWorkflowStep(step)
      ? childRunAddressOf(step._runtime, address)
      : undefined;
    if (childAddress && depth < MAX_CHILD_DEPTH) {
      try {
        const childPreview = await previewRun(
          deps,
          childAddress,
          worktreeManager,
          problems,
          depth + 1,
          false
        );
        described.child = childPreview.run;
      } catch (error) {
        problems.push({
          kind: CONTINUE_PROBLEM_KINDS.CHILD_UNAVAILABLE,
          blocking: false,
          message: `Child run ${formatChildRunSelector(childAddress.child ?? [])} of step ${index} cannot be read: ${getErrorMessage(error)}`,
        });
      }
    }
    previewSteps.push(described);
  }

  const queueWillRun = previewSteps.length > 0 || hasAppendedSteps;
  const run: ContinuePreviewRun = {
    workflowKey: address.workflowKey,
    runRef: address.runRef,
    ...(isChildRunAddress(address)
      ? { child: formatChildRunSelector(address.child) }
      : {}),
    executionState: file._runtime?.executionState ?? EXECUTION_STATES.IDLE,
    harness: runHarness,
    steps: previewSteps,
    settledStepCount,
    ...finalStepOf(file, queueWillRun, runHarness),
  };
  if (queueWillRun || run.finalStep) {
    const worktree = await previewWorktree(
      deps,
      file,
      address,
      isChild,
      worktreeManager,
      problems
    );
    if (worktree) run.worktree = worktree;
  }
  return { run, file };
}

function finalStepReason(
  outcome: FinalStepContinuationOutcome
): ContinueStepReason {
  switch (outcome) {
    case FINAL_STEP_CONTINUATION_OUTCOMES.PENDING:
      return CONTINUE_STEP_REASONS.PENDING;
    case FINAL_STEP_CONTINUATION_OUTCOMES.FAILED:
      return CONTINUE_STEP_REASONS.FAILED;
    case FINAL_STEP_CONTINUATION_OUTCOMES.CANCELLED:
      return CONTINUE_STEP_REASONS.CANCELLED;
    case FINAL_STEP_CONTINUATION_OUTCOMES.INTERRUPTED:
      return CONTINUE_STEP_REASONS.INTERRUPTED;
    default:
      return assertNever(outcome);
  }
}

/** Uses the same phase/settlement rules `prepareFinalStepContinuation` and the executor loop apply. */
function finalStepOf(
  file: WorkingFile,
  queueWillRun: boolean,
  defaultHarness: string
): { finalStep?: { reason: ContinueStepReason; harness?: string } } {
  const finalStep = file.finalStep;
  const plan = getFinalStepContinuationPlan({
    hasEnabledFinalStep: Boolean(finalStep && finalStep.enabled !== false),
    runtime: file._runtime?.finalStep,
    queueWillRun,
  });
  if (!plan.willRun || !finalStep || !plan.outcome) return {};
  const harness = stepHarness(finalStep, defaultHarness);
  return {
    finalStep: {
      reason: finalStepReason(plan.outcome),
      ...(harness ? { harness } : {}),
    },
  };
}

async function previewWorktree(
  deps: ContinuationPreviewDependencies,
  file: WorkingFile,
  address: RunAddress,
  isChild: boolean,
  worktreeManager: WorktreeManager,
  problems: ContinuePreviewProblem[]
): Promise<ContinuePreviewWorktree | undefined> {
  try {
    const identity = WorkflowPaths.runExecutionIdentity(address);
    const preview = await worktreeManager.previewManagedWorktreeForContinuation(
      {
        sourceCheckoutRoot: deps.workspaceRoot,
        workflowKey: identity.workflowKey,
        runRef: identity.runRef,
        ...(address.child ? { childPath: address.child } : {}),
      }
    );
    // Without a record, only a run that asks for a managed worktree creates one.
    if (
      preview.disposition === MANAGED_WORKTREE_DISPOSITIONS.CREATED &&
      !(await isManagedWorktreeConfigured(file, isChild, deps.workspaceRoot))
    ) {
      return undefined;
    }
    if (preview.problem) {
      problems.push({
        kind: CONTINUE_PROBLEM_KINDS.WORKTREE_PATH,
        blocking: true,
        message: preview.problem,
      });
    }
    const { problem: _problem, ...worktree } = preview;
    return worktree;
  } catch {
    // Not a Git workspace, or Git cannot answer: there is no worktree to preview.
    return undefined;
  }
}

async function isManagedWorktreeConfigured(
  file: WorkingFile,
  isChild: boolean,
  workspaceRoot: string
): Promise<boolean> {
  try {
    const inherits = inheritsParentExecutionRoot(file, isChild);
    const resolution = await resolveWorktreeForStart(
      inherits ? false : file.worktree,
      inherits ? false : ConfigurationUtils.getDefaultWorktree(),
      // The eligibility guard needs a root to find the repository; the CLI
      // continues with the workspace root as its one named root.
      [{ name: path.basename(workspaceRoot), fsPath: workspaceRoot }],
      file._runtime?.worktree,
      true
    );
    return resolution.config?.mode === WORKTREE_MODES.MANAGED;
  } catch {
    return false;
  }
}

async function collectQuotaProblems(
  deps: ContinuationPreviewDependencies,
  harnesses: readonly string[],
  now: number,
  problems: ContinuePreviewProblem[]
): Promise<void> {
  if (!deps.readQuota) return;
  for (const harness of new Set(harnesses)) {
    const resetAt = exhaustedQuotaResetAt(await deps.readQuota(harness), now);
    if (resetAt === undefined) continue;
    const resumeAt = new Date(resetAt).toISOString();
    problems.push({
      kind: CONTINUE_PROBLEM_KINDS.QUOTA_EXHAUSTED,
      blocking: true,
      message: `The ${harness} usage window is exhausted until ${resumeAt}.`,
      harness,
      resumeAt,
    });
  }
}

function* iterateHarnesses(run: ContinuePreviewRun): Generator<string> {
  for (const step of run.steps) {
    if (step.harness) yield step.harness;
    if (step.child) yield* iterateHarnesses(step.child);
  }
  if (run.finalStep?.harness) yield run.finalStep.harness;
}

function stepHarness(
  step: WorkflowStep,
  defaultHarness: string
): string | undefined {
  switch (getStepType(step)) {
    case STEP_TYPES.PROMPT:
      return (isPromptStep(step) ? step.harness : undefined) ?? defaultHarness;
    case STEP_TYPES.SCRIPT:
    case STEP_TYPES.WORKFLOW:
      return undefined;
  }
}

function stepLabelSource(step: WorkflowStep, kind: WorkflowStepType): unknown {
  switch (kind) {
    case STEP_TYPES.PROMPT:
      if (!isPromptStep(step)) return undefined;
      return step.prompt;
    case STEP_TYPES.SCRIPT:
      if (!isScriptStep(step)) return undefined;
      return getScriptStepLabelText(step);
    case STEP_TYPES.WORKFLOW:
      if (!isSubWorkflowStep(step)) return undefined;
      return step.workflow;
  }
}

function describeStep(
  step: WorkflowStep,
  index: number,
  reason: ContinueStepReason,
  defaultHarness: string
): ContinuePreviewStep {
  const kind = getStepType(step);
  const text = stepLabelSource(step, kind);
  const firstLine = (typeof text === "string" ? text : "")
    .split(/\r?\n/)
    .find((line) => line.trim().length > 0)
    ?.trim();
  const label =
    firstLine && firstLine.length > LABEL_LENGTH
      ? `${firstLine.slice(0, LABEL_LENGTH - 1)}…`
      : (firstLine ?? "");
  const harness = stepHarness(step, defaultHarness);
  return {
    index,
    kind,
    label,
    reason,
    ...(harness ? { harness } : {}),
  };
}
