import * as path from "path";
import { linkedPresetName } from "../types/StepPresetLinks";
import {
  getExecutionRuntime,
  getStepLifecycleRuntime,
  getScriptStepDisplayText,
} from "../types/CtrlYokeTypes";
import { relativePathEscapes } from "../utils/PathSecurity";

import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  STEP_STATUS,
  STEP_TYPES,
  CLI_VALIDATE_ERROR_CODES,
  type ExecutionMode,
  type ExecutionState,
  type FailureKind,
  type ConditionAction,
  type StepStatus,
  type StepType,
  type CliValidateStrictPolicy,
  type CliValidateTargetKind,
  type HarnessId,
  type WorktreeLandingOutcome,
  type WorktreeMergeOutcome,
  type WorktreeMode,
} from "../types/DashboardConstants";
import type {
  ConditionEvaluationSummary,
  FinalStepRuntimeState,
  PromptFile,
  PromptRuntimeMetadata,
  PromptResult,
  QueueState,
  RunEndReason,
  RunWarning,
  RunRef,
  SubWorkflowOutput,
  SubWorkflowRuntimeMetadata,
  WorkflowKey,
  WorkflowStep,
  WorkflowStopReason,
  WorkflowValidationWarning,
} from "../types/CtrlYokeTypes";
import type { ChildRunPath, ChildRunSegment } from "../types/SubWorkflowTypes";
import { runtimeChildKey, settlementChildKey } from "../utils/ChildRunIdentity";
import { parseChildRunSelector } from "../utils/ChildRunSelector";
import {
  childPathKey,
  formatChildRunSelector,
} from "../utils/ChildRunSelector";
import {
  assertNever,
  getFinalStepPassCount,
  getStepType,
  isScriptStep,
  isSubWorkflowStep,
} from "../types/CtrlYokeTypes";
import { queueTargetKey } from "../utils/OutputTargetKeys";
import {
  type RunAttemptProjection,
  type RunFileChangeProjection,
  type RunOutputProjection,
} from "../core/orchestration/RunOutputResolver";
import {
  TIMELINE_ATTEMPT_START_REASONS,
  TIMELINE_ATTEMPT_TERMINAL_STATES,
  type TimelineAttemptStartReason,
  type TimelineAttemptTerminalState,
} from "../types/WorkflowTimelineTypes";
import type { WorkflowExecutionPreview } from "../types/ExecutionPreviewTypes";
import type { CompatibilityDiagnostic } from "../types/CompatibilityTypes";
import { redactExecutionPreview } from "../types/PreviewRedactor";
import { secretRedactionService } from "../utils/SecretRedactionService";
import { selectTerminalFailure } from "./CliExitCode";
import type { HarnessQuotaSnapshot } from "../types/UsageTypes";
import {
  deriveRunEndReason,
  selectQueueRunEndFailure,
} from "../utils/RunEndReasonDerivation";
import {
  attributeSubWorkflowSettlements,
  type SubWorkflowSettlement,
} from "../core/orchestration/SubWorkflowSettlements";

/** Redact again at the standalone CLI serialization boundary. */
export function buildCliPreviewJsonResult(
  preview: WorkflowExecutionPreview
): WorkflowExecutionPreview {
  return secretRedactionService.redactValue(redactExecutionPreview(preview));
}

export const CLI_VALIDATE_JSON_SCHEMA_VERSION = 1 as const;

export interface CliValidationJsonHarness {
  harnessId: HarnessId;
  available: boolean;
  version: string | null;
}

export interface CliValidationJsonResult {
  schemaVersion: typeof CLI_VALIDATE_JSON_SCHEMA_VERSION;
  success: boolean;
  parsed: boolean;
  workflowFile: string;
  target: {
    kind: CliValidateTargetKind;
    harnesses: CliValidationJsonHarness[];
  } | null;
  strict: CliValidateStrictPolicy | null;
  consumerCount: number;
  diagnostics: CompatibilityDiagnostic[];
  /**
   * Non-blocking workflow findings. Separate from `diagnostics` because those
   * are per-harness compatibility results, while these hold for the workflow
   * whatever it runs on — and because `--strict` is defined over compatibility
   * codes only, these do not affect `success`, except the unfinished-step
   * findings (`EMPTY_STEP`, `UNRESOLVED_STEP_PRESET`, `EMPTY_INLINE_WORKFLOW`): those also fail the
   * result, with `errorCode: "unfinished-steps"`, because the workflow cannot run.
   */
  warnings: WorkflowValidationWarning[];
  error: string | null;
  errorCode:
    | (typeof CLI_VALIDATE_ERROR_CODES)[keyof typeof CLI_VALIDATE_ERROR_CODES]
    | null;
}

export interface CliValidationJsonResultInput {
  success: boolean;
  parsed: boolean;
  workflowFile: string;
  target?: CliValidationJsonResult["target"];
  strict?: CliValidateStrictPolicy;
  consumerCount?: number;
  diagnostics?: readonly CompatibilityDiagnostic[];
  warnings?: readonly WorkflowValidationWarning[];
  error?: string;
  errorCode?: CliValidationJsonResult["errorCode"];
}

export function buildCliValidationJsonResult(
  input: CliValidationJsonResultInput
): CliValidationJsonResult {
  return {
    schemaVersion: CLI_VALIDATE_JSON_SCHEMA_VERSION,
    success: input.success,
    parsed: input.parsed,
    workflowFile: input.workflowFile,
    target: input.target ?? null,
    strict: input.strict ?? null,
    consumerCount: input.consumerCount ?? 0,
    diagnostics: [...(input.diagnostics ?? [])],
    warnings: [...(input.warnings ?? [])],
    error: input.error ?? null,
    errorCode: input.errorCode ?? null,
  };
}

export interface CliJsonCondition {
  passed: boolean;
  skipped?: boolean;
  action: ConditionAction | null;
  script: string;
  actual: string;
  compareSource: ConditionEvaluationSummary["compareSource"] | null;
  operator: ConditionEvaluationSummary["operator"] | null;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number | null;
  error: string | null;
}

export interface CliJsonLastAttempt {
  number: number;
  startReason: TimelineAttemptStartReason;
  terminalState: TimelineAttemptTerminalState | null;
  reason: string | null;
}

export interface CliJsonFileChange {
  path: string;
  scope: "workspace" | "external";
  operations: RunFileChangeProjection["operations"];
}

export interface CliJsonScriptOutput {
  command: string;
  stdout: string | null;
  stderr: string | null;
  exitCode: number | null;
}

export interface CliJsonStepResult {
  index: number;
  name: string | null;
  /** The step preset the step is, or was, linked to. Absent for other steps. */
  preset?: string;
  parallelGroupId: string | null;
  type: StepType;
  enabled: boolean;
  harness: HarnessId | null;
  model: string | null;
  executionMode: ExecutionMode | null;
  status: StepStatus;
  success: boolean | null;
  attempts: number;
  lastAttempt: CliJsonLastAttempt | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  sessionId: string | null;
  preCondition: CliJsonCondition | null;
  filesChanged: CliJsonFileChange[];
  endCondition: CliJsonCondition | null;
  script?: CliJsonScriptOutput;
  failureKind: FailureKind | null;
  error: string | null;
}

export interface CliJsonSummary {
  total: number;
  completed: number;
  failed: number;
  skipped: number;
  noTurnStarted: number;
}

export interface CliJsonFinalPass {
  status: StepStatus | null;
  success: boolean | null;
  attempts: number;
  lastAttempt: CliJsonLastAttempt | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  sessionId: string | null;
  preCondition: CliJsonCondition | null;
  endCondition: CliJsonCondition | null;
  script?: CliJsonScriptOutput;
}

export interface CliJsonFinalStep {
  type: StepType;
  harness: HarnessId | null;
  model: string | null;
  executionMode: ExecutionMode | null;
  status: StepStatus | null;
  success: boolean | null;
  /** Final-step passes run so far (1-based count; 0 before the first). */
  passCount: number;
  attempts: number;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  filesChanged: CliJsonFileChange[];
  script?: CliJsonScriptOutput;
  failureKind: FailureKind | null;
  error: string | null;
  lastPass: CliJsonFinalPass | null;
}

export interface CliJsonError {
  step: number | "finalStep" | null;
  /** 1-based final-step pass that failed, matching `--step final:N`. */
  pass: number | null;
  message: string;
  attempt: number | null;
}

/**
 * A settled child's worktree, as `run --json` publishes it. Its own interface,
 * mapped field by field from the settlement, so a field later added to the
 * internal worktree record never reaches the public contract by accident.
 */
export interface CliJsonSubWorkflowWorktree {
  mode: WorktreeMode;
  branchName: string;
  baseCommit: string;
  finalBranchTip?: string;
  changedFileCount?: number;
  landingOutcome?: WorktreeLandingOutcome;
  /** Present only for a child with `merge: true` that reached its merge. */
  mergeOutcome?: WorktreeMergeOutcome;
  conflictFiles?: string[];
}

/**
 * Which child run an entry is. A child published under a run is its step's
 * segment and attempt there (`children/<child>/<attempt>/`). `child` is the
 * selector relative to the top-level run: a direct child is its bare segment,
 * a deeper one carries its ancestors' attempts (`abc123def456#1/p1`), so it
 * pastes into `--child` beside `attempt`.
 */
export interface CliJsonSubWorkflowRunIdentity {
  child: ChildRunSegment;
  attempt: number;
}

/**
 * Direct child runs launched by this workflow. Final-step links use pass.
 * `worktree` is the settled child's worktree metadata (branch, base, tip,
 * files changed, landing and merge result), present only once a child that
 * ran in a worktree has settled.
 */
export type CliJsonSubWorkflowRun = CliJsonSubWorkflowRunIdentity & {
  status: string | null;
  worktree?: CliJsonSubWorkflowWorktree;
  /** The child's own workflow steps' children, present only when it has any. */
  subWorkflowRuns?: CliJsonSubWorkflowRun[];
} & ({ stepId: string; pass?: never } | { pass: number; stepId?: never });

/**
 * One run's own steps and settlements, from which its direct child runs are
 * listed: the top-level run, or a child read from its run file and timeline.
 */
export interface CliSubWorkflowLevel {
  steps: readonly WorkflowStep[];
  settlements: readonly SubWorkflowSettlement[];
  finalStep?: WorkflowStep;
  finalStepRuntime?: FinalStepRuntimeState;
}

export interface CliJsonResult {
  /** Exact selector for an addressed child, pasteable beside --run. */
  child?: string;
  schemaVersion: 1;
  success: boolean;
  workflowFile: string | null;
  workflowKey: WorkflowKey | null;
  runRef: RunRef | null;
  harness: HarnessId | null;
  model: string | null;
  status: ExecutionState;
  stopReason: WorkflowStopReason | null;
  /** Why the run ended and what to do next; see `RunEndReason`. */
  endReason: RunEndReason;
  /** Mirrors `endReason.resumable`, for scripts that read one flag. */
  resumable: boolean;
  /** Mirrors `endReason.resumeAt`; present only when a reset time is known. */
  resumeAt?: string;
  /** Mirrors `endReason.nextCommand`. */
  nextCommand: string;
  /**
   * Things a run did that its author probably needs to know, such as a final
   * step whose last pass was refused when it tried to queue more work. A
   * warning never changes `success` or the exit code.
   */
  warnings: RunWarning[];
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  varNames: string[];
  summary: CliJsonSummary;
  steps: CliJsonStepResult[];
  finalStep: CliJsonFinalStep | null;
  subWorkflowRuns?: CliJsonSubWorkflowRun[];
  error: CliJsonError | null;
}

export interface CliJsonResultInput {
  child?: string;
  /** Addressed child's path under the root, for descendant result selectors. */
  childPath?: ChildRunPath;
  state?: QueueState;
  promptFile?: PromptFile;
  harness?: HarnessId;
  model?: string;
  workflowFileReference?: string;
  workspaceRoot: string;
  workflowKey?: WorkflowKey;
  runRef?: RunRef;
  outputProjection?: RunOutputProjection;
  finalStepRuntime?: FinalStepRuntimeState;
  /**
   * Every descendant run's level, keyed by `childPathKey` of its path under
   * the top-level run. Without an entry a child's own children are not listed.
   */
  subWorkflowLevels?: ReadonlyMap<string, CliSubWorkflowLevel>;
  error?: unknown;
  /**
   * The harness's stored quota, so a quota stop's `resumeAt` can prefer the
   * window's own reset time over the time quoted in the error text.
   */
  storedQuota?: HarnessQuotaSnapshot;
  /** Run warnings read from the run's timeline (`findRunWarnings`). */
  warnings?: readonly RunWarning[];
  /** Clock override for time-relative derivation; tests only. */
  now?: number;
}

/** The end reason of a finished run's queue state, for the JSON record and the text line. */
export function deriveCliRunEndReason(
  input: Pick<
    CliJsonResultInput,
    | "workflowKey"
    | "runRef"
    | "finalStepRuntime"
    | "harness"
    | "storedQuota"
    | "now"
  >,
  state: QueueState
): RunEndReason {
  return deriveRunEndReason({
    executionState: state.status,
    workflowKey: input.workflowKey ?? state.workflowKey ?? undefined,
    runRef: input.runRef ?? state.runRef ?? undefined,
    stopReason: state.stopReason,
    pauseReason: state.pauseReason,
    failure: selectQueueRunEndFailure(
      state,
      input.finalStepRuntime,
      input.harness
    ),
    storedQuota: input.storedQuota,
    now: input.now,
  });
}

/** Spread an end reason into the flat top-level fields of the result. */
function endReasonFields(endReason: RunEndReason) {
  return {
    endReason,
    resumable: endReason.resumable,
    ...(endReason.resumeAt !== undefined
      ? { resumeAt: endReason.resumeAt }
      : {}),
    nextCommand: endReason.nextCommand,
  };
}

/** Build the stable JSON v1 result without mutating queue or workflow state. */
export function buildCliJsonResult(input: CliJsonResultInput): CliJsonResult {
  const state = input.state;
  const promptFile = input.promptFile;
  const workflowKey = input.workflowKey ?? state?.workflowKey ?? null;
  const runRef = input.runRef ?? state?.runRef ?? null;
  const base = {
    ...(input.child !== undefined ? { child: input.child } : {}),
    schemaVersion: 1 as const,
    workflowFile: input.workflowFileReference ?? null,
    workflowKey,
    runRef,
    harness: input.harness ?? null,
    model: input.model ?? null,
    varNames: Object.keys(promptFile?.vars ?? {}),
  };

  if (!state || input.error !== undefined) {
    return secretRedactionService.redactValue({
      ...base,
      success: false,
      status: EXECUTION_STATES.ERROR,
      stopReason: null,
      ...endReasonFields(
        deriveRunEndReason({
          executionState: EXECUTION_STATES.ERROR,
          workflowKey: workflowKey ?? undefined,
          runRef: runRef ?? undefined,
          now: input.now,
        })
      ),
      warnings: [],
      startedAt: null,
      completedAt: null,
      durationMs: null,
      summary: emptySummary(),
      steps: [],
      finalStep: null,
      subWorkflowRuns: [],
      error: createSetupError(input.error),
    });
  }

  const steps = state.steps.map((step, index) =>
    buildStepResult(
      step,
      state.results[index],
      index,
      input,
      input.outputProjection?.targets.get(queueTargetKey(index))
    )
  );
  const finalStep = buildFinalStep(
    promptFile?.finalStep,
    input.finalStepRuntime,
    input.outputProjection?.finalStep,
    input
  );
  const subWorkflowRuns = buildSubWorkflowRuns(
    {
      steps: state.steps,
      settlements: input.outputProjection?.subWorkflowRuns ?? [],
      finalStep: promptFile?.finalStep,
      finalStepRuntime: input.finalStepRuntime,
    },
    input.childPath ?? [],
    input.subWorkflowLevels ?? new Map()
  );
  const startedAt = toIso(state.startTime);
  const completedAt = toIso(state.executionEndTime);

  return secretRedactionService.redactValue({
    ...base,
    success: state.status === EXECUTION_STATES.COMPLETED,
    status: state.status,
    stopReason: state.stopReason ?? null,
    ...endReasonFields(deriveCliRunEndReason(input, state)),
    warnings: [...(input.warnings ?? [])],
    startedAt,
    completedAt,
    durationMs: getDuration(state.startTime, state.executionEndTime),
    summary: buildSummary(state.steps, state.results),
    steps,
    finalStep,
    subWorkflowRuns,
    error: selectTopLevelError(state, steps, finalStep, input.finalStepRuntime),
  });
}

/**
 * One entry per direct child run: the latest current settlement for each
 * queue `stepId` or finalStep `pass` and child (`workflowKey` + `runRef`; its
 * status is the child's own outcome), then children whose address is in
 * `_runtime` but that have no current settlement, with `status: null`. A
 * continued child that is running again is one of those: its earlier
 * settlement predates the execution in progress.
 */
function buildSubWorkflowRuns(
  level: CliSubWorkflowLevel,
  ancestors: ChildRunPath,
  levels: ReadonlyMap<string, CliSubWorkflowLevel>
): CliJsonSubWorkflowRun[] {
  const { steps, settlements, finalStep, finalStepRuntime } = level;
  // Qualifies a direct child's identity relative to the top-level run and
  // lists the children of its own workflow steps.
  const nest = (
    identity: CliJsonSubWorkflowRunIdentity
  ): {
    identity: CliJsonSubWorkflowRunIdentity;
    nested: { subWorkflowRuns?: CliJsonSubWorkflowRun[] };
  } => {
    const entry = { segment: identity.child, attempt: identity.attempt };
    const childPath = [...ancestors, entry];
    const childLevel = levels.get(childPathKey(childPath));
    const nestedRuns = childLevel
      ? buildSubWorkflowRuns(childLevel, childPath, levels)
      : [];
    return {
      identity: {
        child: formatChildRunSelector([
          ...ancestors,
          { segment: entry.segment },
        ]),
        attempt: entry.attempt,
      },
      nested: nestedRuns.length ? { subWorkflowRuns: nestedRuns } : {},
    };
  };
  const children = new Map<string, CliJsonSubWorkflowRun>();
  const settledChildren = new Set<string>();
  for (const entry of attributeSubWorkflowSettlements(settlements, {
    steps,
    finalStep,
    finalStepRuntime,
  })) {
    const { output } = entry.settlement;
    // This list addresses child runs; a step that failed before one existed
    // has none to address (its failure is in the step's own result).
    const settled = settledChildIdentity(output);
    if (!settled) continue;
    const { identity, nested } = nest(settled);
    const child = settlementChildKey(output)!;
    const address = {
      ...identity,
      status: output.outcome.status,
      ...(output.worktree
        ? { worktree: toCliJsonSubWorkflowWorktree(output.worktree) }
        : {}),
      ...nested,
    };
    if (entry.kind === FINAL_STEP_PHASES.FINAL_STEP) {
      settledChildren.add(child);
      children.set(`final:${entry.passNumber}:${child}`, {
        pass: entry.passNumber,
        ...address,
      });
      continue;
    }
    // The result addresses a queue child by its parent's stepId.
    if (!entry.stepId) continue;
    settledChildren.add(child);
    children.set(`queue:${entry.stepId}:${child}`, {
      stepId: entry.stepId,
      ...address,
    });
  }
  for (const step of steps) {
    if (!isSubWorkflowStep(step)) continue;
    const runtime = step._runtime;
    if (!runtime?.stepId) continue;
    const recorded = recordedChildIdentity(runtime);
    if (!recorded) continue;
    const key = `queue:${runtime.stepId}:${recorded.key}`;
    if (!children.has(key) && !settledChildren.has(recorded.key)) {
      const { identity, nested } = nest(recorded.identity);
      children.set(key, {
        stepId: runtime.stepId,
        ...identity,
        status: null,
        ...nested,
      });
    }
  }
  // A child from an earlier pass is never reported under the current one:
  // the final step's child is in flight only while its pass is running and
  // it has no current settlement.
  const finalRuntime =
    finalStep && isSubWorkflowStep(finalStep) ? finalStep._runtime : undefined;
  if (
    finalRuntime &&
    finalStepRuntime?.phase === FINAL_STEP_PHASES.FINAL_STEP
  ) {
    const pass = getFinalStepPassCount(finalStepRuntime);
    const recorded = recordedChildIdentity(finalRuntime, pass);
    if (recorded && !settledChildren.has(recorded.key)) {
      const { identity, nested } = nest(recorded.identity);
      children.set(`final:${pass}:${recorded.key}`, {
        pass,
        ...identity,
        status: null,
        ...nested,
      });
    }
  }
  return [...children.values()];
}

/** The child a settlement names, or none when it failed before one existed. */
function settledChildIdentity(
  output: SubWorkflowOutput
): CliJsonSubWorkflowRunIdentity | undefined {
  return output.child
    ? { child: output.child.segment, attempt: output.child.attempt }
    : undefined;
}

/**
 * The child a step's runtime records: a queue step's `childRun`, the given
 * final-step pass's `childRunsByPass` entry. `key` matches
 * `settlementChildKey` of the settlement that child would record.
 */
function recordedChildIdentity(
  runtime: SubWorkflowRuntimeMetadata,
  pass?: number
): { key: string; identity: CliJsonSubWorkflowRunIdentity } | undefined {
  const key = runtimeChildKey(runtime, pass);
  const entry =
    key &&
    (pass === undefined ? runtime.childRun : runtime.childRunsByPass?.[pass])
      ? parseChildRunSelector(key)?.[0]
      : undefined;
  if (entry?.attempt !== undefined) {
    return {
      key: key!,
      identity: { child: entry.segment, attempt: entry.attempt },
    };
  }
  return undefined;
}

function toCliJsonSubWorkflowWorktree(
  worktree: NonNullable<SubWorkflowOutput["worktree"]>
): CliJsonSubWorkflowWorktree {
  return {
    mode: worktree.mode,
    branchName: worktree.branchName,
    baseCommit: worktree.baseCommit,
    ...(worktree.finalBranchTip !== undefined
      ? { finalBranchTip: worktree.finalBranchTip }
      : {}),
    ...(worktree.changedFileCount !== undefined
      ? { changedFileCount: worktree.changedFileCount }
      : {}),
    ...(worktree.landingOutcome !== undefined
      ? { landingOutcome: worktree.landingOutcome }
      : {}),
    ...(worktree.mergeOutcome !== undefined
      ? { mergeOutcome: worktree.mergeOutcome }
      : {}),
    ...(worktree.conflictFiles !== undefined
      ? { conflictFiles: [...worktree.conflictFiles] }
      : {}),
  };
}

function buildStepResult(
  step: WorkflowStep,
  result: PromptResult | undefined,
  index: number,
  input: CliJsonResultInput,
  projection: RunAttemptProjection | undefined
): CliJsonStepResult {
  const stepType = getCliStepType(step);
  const isScript = stepType === STEP_TYPES.SCRIPT;
  const enabled = step.enabled !== false;
  const status = result?.status ?? STEP_STATUS.PENDING;
  const runtime = getExecutionRuntime(step);
  const lifecycleRuntime = getStepLifecycleRuntime(step);
  const hasRun =
    projection?.attempts !== undefined
      ? projection.attempts > 0
      : runtime?.startedAt !== undefined ||
        status === STEP_STATUS.COMPLETED ||
        status === STEP_STATUS.FAILED ||
        status === STEP_STATUS.NO_TURN_STARTED;
  const metadata = getEffectiveMetadata(runtime, input, hasRun, isScript);
  const startedAt = toIso(lifecycleRuntime?.startedAt);
  const completedAt = toIso(lifecycleRuntime?.completedAt);
  const scriptOutput = projection?.scriptOutput;

  return {
    index,
    name: step.name ?? null,
    ...(linkedPresetName(step) ? { preset: linkedPresetName(step) } : {}),
    parallelGroupId:
      input.promptFile?.parallelGroups?.find(
        (group) => index >= group.startIndex && index <= group.endIndex
      )?.id ?? null,
    type: stepType,
    enabled,
    ...metadata,
    status,
    success: getStepSuccess(status, enabled),
    attempts:
      projection?.attempts ?? getFallbackAttempts(result, runtime, status),
    lastAttempt: projection
      ? projection.latestAttempt
        ? toLastAttempt(projection.latestAttempt)
        : null
      : getFallbackLastAttempt(result, runtime, status),
    startedAt,
    completedAt,
    durationMs: getDuration(
      lifecycleRuntime?.startedAt,
      lifecycleRuntime?.completedAt
    ),
    sessionId: isScript ? null : (runtime?.sessionId ?? null),
    preCondition: isScript ? null : toCondition(result?.preCondition),
    filesChanged: shapeFileChanges(
      projection?.filesChanged ?? [],
      input.workspaceRoot
    ),
    endCondition: isScript ? null : toCondition(result?.endCondition),
    ...(isScript
      ? {
          script: buildScriptOutput(
            isScriptStep(step) ? getScriptStepDisplayText(step) : "",
            scriptOutput?.stdout ?? result?.scriptOutput,
            scriptOutput?.stderr,
            scriptOutput?.exitCode
          ),
        }
      : {}),
    failureKind: runtime?.failureKind ?? null,
    error: getStepError(result, runtime),
  };
}

function getCliStepType(
  step: WorkflowStep
): (typeof STEP_TYPES)[keyof typeof STEP_TYPES] {
  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.SCRIPT:
      return STEP_TYPES.SCRIPT;
    case STEP_TYPES.PROMPT:
      return STEP_TYPES.PROMPT;
    case STEP_TYPES.WORKFLOW:
      return STEP_TYPES.WORKFLOW;
    default:
      return assertNever(stepType);
  }
}

function buildFinalStep(
  step: WorkflowStep | undefined,
  runtime: FinalStepRuntimeState | undefined,
  projection: NonNullable<RunOutputProjection["finalStep"]> | undefined,
  input: CliJsonResultInput
): CliJsonFinalStep | null {
  if (!step) {
    return null;
  }

  const stepType = getCliStepType(step);
  const isScript = stepType === STEP_TYPES.SCRIPT;
  const stepRuntime = getExecutionRuntime(step);
  const status = runtime?.status ?? null;
  const passCount = projection?.passCount ?? getFinalStepPassCount(runtime);
  const filesChanged = shapeFileChanges(
    projection?.filesChanged ?? [],
    input.workspaceRoot
  );
  const lastPass = projection?.latestPass
    ? buildFinalPass(step, runtime, projection.latestPass)
    : null;
  const hasRun = Boolean(
    projection?.attempts ||
    stepRuntime?.startedAt !== undefined ||
    status === STEP_STATUS.COMPLETED ||
    status === STEP_STATUS.FAILED
  );
  const metadata = getEffectiveMetadata(stepRuntime, input, hasRun, isScript);
  const latestScriptOutput = projection?.latestPass?.scriptOutput;

  return {
    type: stepType,
    ...metadata,
    status,
    success: getNullableStepSuccess(status),
    passCount,
    attempts: projection?.attempts ?? 0,
    startedAt: toIso(runtime?.startedAt ?? stepRuntime?.startedAt),
    completedAt: toIso(runtime?.completedAt ?? stepRuntime?.completedAt),
    durationMs: getDuration(
      runtime?.startedAt ?? stepRuntime?.startedAt,
      runtime?.completedAt ?? stepRuntime?.completedAt
    ),
    filesChanged,
    ...(isScript
      ? {
          script: buildScriptOutput(
            isScriptStep(step) ? getScriptStepDisplayText(step) : "",
            latestScriptOutput?.stdout,
            latestScriptOutput?.stderr,
            latestScriptOutput?.exitCode
          ),
        }
      : {}),
    failureKind: runtime?.failureKind ?? stepRuntime?.failureKind ?? null,
    error: runtime?.failureMessage ?? stepRuntime?.failureMessage ?? null,
    lastPass,
  };
}

function buildFinalPass(
  step: WorkflowStep,
  runtime: FinalStepRuntimeState | undefined,
  projection: RunAttemptProjection
): CliJsonFinalPass {
  const stepType = getCliStepType(step);
  const isScript = stepType === STEP_TYPES.SCRIPT;
  const stepRuntime = getExecutionRuntime(step);
  const status = runtime?.status ?? null;
  const scriptOutput = projection.scriptOutput;
  return {
    status,
    success: getNullableStepSuccess(status),
    attempts: projection.attempts,
    lastAttempt: projection.latestAttempt
      ? toLastAttempt(projection.latestAttempt)
      : null,
    startedAt: toIso(runtime?.startedAt ?? stepRuntime?.startedAt),
    completedAt: toIso(runtime?.completedAt ?? stepRuntime?.completedAt),
    durationMs: getDuration(
      runtime?.startedAt ?? stepRuntime?.startedAt,
      runtime?.completedAt ?? stepRuntime?.completedAt
    ),
    sessionId: isScript ? null : (stepRuntime?.sessionId ?? null),
    preCondition: isScript ? null : toCondition(runtime?.preCondition),
    endCondition: isScript ? null : toCondition(runtime?.endCondition),
    ...(isScript
      ? {
          script: buildScriptOutput(
            isScriptStep(step) ? getScriptStepDisplayText(step) : "",
            scriptOutput?.stdout,
            scriptOutput?.stderr,
            scriptOutput?.exitCode
          ),
        }
      : {}),
  };
}

function getEffectiveMetadata(
  runtime: PromptRuntimeMetadata | undefined,
  input: CliJsonResultInput,
  hasRun: boolean,
  isScript: boolean
): Pick<CliJsonStepResult, "harness" | "model" | "executionMode"> {
  return {
    harness: isScript
      ? null
      : (runtime?.harness ?? (hasRun ? (input.harness ?? null) : null)),
    model: isScript
      ? null
      : (runtime?.model ?? (hasRun ? (input.model ?? null) : null)),
    executionMode: runtime?.executionMode ?? null,
  };
}

function toLastAttempt(
  attempt: NonNullable<RunAttemptProjection["latestAttempt"]>
): CliJsonLastAttempt {
  return {
    number: attempt.number,
    startReason: attempt.startReason,
    terminalState: attempt.terminalState ?? null,
    reason: attempt.terminalReason ?? null,
  };
}

function toCondition(
  summary: ConditionEvaluationSummary | undefined
): CliJsonCondition | null {
  if (!summary) {
    return null;
  }
  return {
    passed: summary.passed,
    ...(summary.skipped ? { skipped: true } : {}),
    action: summary.action ?? null,
    script: summary.script,
    actual: summary.actual,
    compareSource: summary.compareSource ?? null,
    operator: summary.operator ?? null,
    stdout: summary.stdout,
    stderr: summary.stderr,
    exitCode: summary.exitCode ?? null,
    durationMs: summary.durationMs ?? null,
    error: summary.error ?? null,
  };
}

function buildScriptOutput(
  command: string,
  stdout: string | undefined,
  stderr: string | undefined,
  exitCode: number | undefined
): CliJsonScriptOutput {
  return {
    command,
    stdout: stdout ?? null,
    stderr: stderr ?? null,
    exitCode: exitCode ?? null,
  };
}

function shapeFileChanges(
  changes: readonly RunFileChangeProjection[],
  workspaceRoot: string
): CliJsonFileChange[] {
  const deduplicated = new Map<
    string,
    Set<RunFileChangeProjection["operations"][number]>
  >();
  for (const change of changes) {
    const shapedPath = shapeFilePath(change, workspaceRoot);
    const key = `${change.scope}:${shapedPath}`;
    const operations = deduplicated.get(key) ?? new Set();
    change.operations.forEach((operation) => operations.add(operation));
    deduplicated.set(key, operations);
  }
  return [...deduplicated].map(([key, operations]) => {
    const separator = key.indexOf(":");
    const scope = key.slice(0, separator) as CliJsonFileChange["scope"];
    return {
      path: key.slice(separator + 1),
      scope,
      operations: [...operations],
    };
  });
}

function shapeFilePath(
  change: RunFileChangeProjection,
  workspaceRoot: string
): string {
  if (change.scope === "external") {
    return change.path.replace(/\\/g, "/");
  }
  if (!path.isAbsolute(change.path)) {
    return change.path.replace(/\\/g, "/");
  }
  const relative = path.relative(workspaceRoot, change.path);
  return relative && !relativePathEscapes(relative)
    ? relative.replace(/\\/g, "/")
    : change.path.replace(/\\/g, "/");
}

function buildSummary(
  steps: readonly WorkflowStep[],
  results: readonly PromptResult[]
): CliJsonSummary {
  return {
    total: steps.length,
    completed: results.filter(
      (result) => result.status === STEP_STATUS.COMPLETED
    ).length,
    failed: results.filter((result) => result.status === STEP_STATUS.FAILED)
      .length,
    skipped: steps.filter(
      (step, index) =>
        step.enabled === false || results[index]?.status === STEP_STATUS.SKIPPED
    ).length,
    noTurnStarted: results.filter(
      (result) => result.status === STEP_STATUS.NO_TURN_STARTED
    ).length,
  };
}

function emptySummary(): CliJsonSummary {
  return { total: 0, completed: 0, failed: 0, skipped: 0, noTurnStarted: 0 };
}

function getStepSuccess(status: StepStatus, enabled: boolean): boolean | null {
  if (!enabled) {
    return null;
  }
  return getNullableStepSuccess(status);
}

function getNullableStepSuccess(status: StepStatus | null): boolean | null {
  if (status === STEP_STATUS.COMPLETED) {
    return true;
  }
  if (status === STEP_STATUS.FAILED) {
    return false;
  }
  return null;
}

function getFallbackAttempts(
  result: PromptResult | undefined,
  runtime: WorkflowStep["_runtime"],
  status: StepStatus
): number {
  if (
    status !== STEP_STATUS.COMPLETED &&
    status !== STEP_STATUS.FAILED &&
    runtime?.startedAt === undefined
  ) {
    return 0;
  }
  return (result?.retryCount ?? 0) + 1;
}

function getFallbackLastAttempt(
  result: PromptResult | undefined,
  runtime: WorkflowStep["_runtime"],
  status: StepStatus
): CliJsonLastAttempt | null {
  const attempts = getFallbackAttempts(result, runtime, status);
  if (attempts === 0) {
    return null;
  }
  return {
    number: attempts,
    startReason:
      attempts > 1
        ? TIMELINE_ATTEMPT_START_REASONS.RETRY
        : TIMELINE_ATTEMPT_START_REASONS.INITIAL,
    terminalState:
      status === STEP_STATUS.COMPLETED
        ? TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED
        : status === STEP_STATUS.FAILED
          ? TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED
          : null,
    reason: getStepError(result, runtime),
  };
}

function getStepError(
  result: PromptResult | undefined,
  runtime: WorkflowStep["_runtime"]
): string | null {
  return result?.error ?? runtime?.failureMessage ?? null;
}

function selectTopLevelError(
  state: QueueState,
  steps: readonly CliJsonStepResult[],
  finalStep: CliJsonFinalStep | null,
  finalStepRuntime: FinalStepRuntimeState | undefined
): CliJsonError | null {
  if (state.status === EXECUTION_STATES.ERROR && state.stopReason) {
    return {
      step: null,
      pass: null,
      message: state.stopReason.message,
      attempt: null,
    };
  }
  const terminalFailure = selectTerminalFailure(state, finalStepRuntime);
  if (terminalFailure?.kind === "queue") {
    const failedStep = steps[terminalFailure.index];
    return {
      step: failedStep.index,
      pass: null,
      message: failedStep.error ?? `Step ${failedStep.index} failed`,
      attempt: failedStep.lastAttempt?.number ?? null,
    };
  }
  if (terminalFailure?.kind === FINAL_STEP_PHASES.FINAL_STEP && finalStep) {
    return {
      step: FINAL_STEP_PHASES.FINAL_STEP,
      pass: finalStep.passCount > 0 ? finalStep.passCount : null,
      message: finalStep.error ?? "Final step failed",
      attempt: finalStep.lastPass?.lastAttempt?.number ?? null,
    };
  }
  if (state.status !== EXECUTION_STATES.ERROR) {
    return null;
  }
  const failedStep = steps.find((step) => step.error !== null);
  return {
    step: failedStep?.index ?? null,
    pass: null,
    message:
      state.stopReason?.message ??
      failedStep?.error ??
      "Workflow ended with an error",
    attempt: failedStep?.lastAttempt?.number ?? null,
  };
}

function createSetupError(error: unknown): CliJsonError {
  return {
    step: null,
    pass: null,
    message:
      error instanceof Error
        ? error.message
        : error === undefined
          ? "Unable to build CLI JSON result"
          : String(error),
    attempt: null,
  };
}

function toIso(timestamp: number | undefined): string | null {
  if (timestamp === undefined) {
    return null;
  }
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function getDuration(
  startedAt: number | undefined,
  completedAt: number | undefined
): number | null {
  return startedAt !== undefined && completedAt !== undefined
    ? completedAt - startedAt
    : null;
}
