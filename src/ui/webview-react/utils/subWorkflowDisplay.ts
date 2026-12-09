import {
  EXECUTION_STATES,
  OUTPUT_HISTORY_KINDS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKTREE_MERGE_OUTCOMES,
  formatChildRunStepsLabel,
  isTerminalStepStatus,
  type HarnessId,
  type StepStatus,
  RESOLVED_WORKFLOW_SOURCE_STATES,
  type ResolvedWorkflowSourceState,
  FILE_WORKFLOW_TEXT,
} from "@root/types/DashboardConstants";
import {
  childAttemptKey,
  runtimeChildKey,
  settlementChildKey,
} from "@root/utils/ChildRunIdentity";
import { formatCostLabel, formatTokenCount } from "@root/utils/TokenFormatting";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import { formatClockDuration } from "./time";
import { pluralize } from "./string";
import {
  describeInlineWorkflowDefinition,
  formatInlineWorkflowStepCount,
  summarizeInlineWorkflowDefinition,
} from "@root/utils/InlineWorkflowSummary";
import {
  getExecutionStateBadgeIcon,
  getExecutionStateLabel,
  getExecutionStateTextClass,
  isExecutionBusy,
} from "./status";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import {
  getWorkflowStepText,
  isMultiStepInlineDefinition,
  isPromptStep,
  isSingleStepInlineDefinition,
  isSubWorkflowStep,
  type PromptStep,
  type SubWorkflowOutput,
  type SubWorkflowStep,
  type WorktreePresets,
} from "@root/types/CtrlYokeTypes";
import type { SubWorkflowRanWith } from "@root/types/SubWorkflowTypes";
import type { WorkflowStep } from "@store/workflowStore";
import {
  classifySubWorkflowWorktreeForDisplay,
  subWorkflowCreatesWorktree,
} from "@root/utils/WorktreeConfigShape";

export function fileSourceMarker(
  state: ResolvedWorkflowSourceState | undefined
): string | undefined {
  switch (state) {
    case RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED:
      return FILE_WORKFLOW_TEXT.CHANGED_MARKER;
    case RESOLVED_WORKFLOW_SOURCE_STATES.MISSING:
      return FILE_WORKFLOW_TEXT.MISSING_MARKER;
    default:
      return undefined;
  }
}

/** A file wrapper's current run-local body, using the inline queue counting rules. */
export function fileWorkflowSummary(
  step: SubWorkflowStep,
  state?: ResolvedWorkflowSourceState
): string | undefined {
  if (typeof step.workflow !== "string" || !step.resolvedWorkflow)
    return undefined;
  const summary = describeInlineWorkflowDefinition(
    step.resolvedWorkflow.definition
  );
  return [
    FILE_WORKFLOW_TEXT.RUNS(
      step.workflow,
      pluralize(summary.stepCount, "step")
    ),
    fileSourceMarker(state),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A lane's merge that did not land cleanly (D4e): a badge label and its reason. */
export interface SubWorkflowMergeWarning {
  label: string;
  reason: string;
}

/**
 * The warning for a settled child's merge result, or `undefined` for a clean
 * merge or no merge at all. A non-clean merge does not fail the step (D4e), so
 * this is the only place the row and the output area learn it went wrong.
 */
export function getSubWorkflowMergeWarning(
  worktree: SubWorkflowOutput["worktree"]
): SubWorkflowMergeWarning | undefined {
  switch (worktree?.mergeOutcome) {
    case WORKTREE_MERGE_OUTCOMES.CONFLICT: {
      const files = worktree.conflictFiles?.length
        ? ` ${SUB_WORKFLOW_DASHBOARD_LABELS.conflictFiles}: ${worktree.conflictFiles.join(", ")}`
        : "";
      return {
        label: SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflict,
        reason: `${SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflictReason}${files}`,
      };
    }
    case WORKTREE_MERGE_OUTCOMES.BLOCKED:
      return {
        label: SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlocked,
        reason: SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlockedReason,
      };
    case WORKTREE_MERGE_OUTCOMES.ABORT_FAILED:
      return {
        label: SUB_WORKFLOW_DASHBOARD_LABELS.mergeAbortFailed,
        reason: SUB_WORKFLOW_DASHBOARD_LABELS.mergeAbortFailedReason,
      };
    default:
      return undefined;
  }
}

/** The prompt step an inline definition wraps, or `undefined` for a file or an inline script. */
export function getInlinePromptStep(
  step: SubWorkflowStep
): PromptStep | undefined {
  return typeof step.workflow !== "string" &&
    isSingleStepInlineDefinition(step.workflow) &&
    isPromptStep(step.workflow)
    ? step.workflow
    : undefined;
}

/**
 * What each child of the shown run ran with, keyed by child selector
 * (`settlementChildKey` / `runtimeChildKey`).
 */
export interface SubWorkflowRanWithIndex {
  /** From each child's settlement; a continued child's latest one wins. */
  readonly settled: ReadonlyMap<string, SubWorkflowRanWith>;
  /** From each child's dashboard row: what its run file records now. */
  readonly live: ReadonlyMap<string, SubWorkflowRanWith>;
}

/**
 * Index what each child run ran with: its settlements (a continued child
 * settles once per execution; the latest wins) and its live dashboard rows.
 */
export function indexSubWorkflowRanWith(
  outputs: Iterable<SubWorkflowOutput>,
  childRunRows: Iterable<ChildRunRowData> = []
): SubWorkflowRanWithIndex {
  const settled = new Map<string, SubWorkflowRanWith>();
  for (const output of outputs) {
    // A step that failed before a child run existed has nothing to index.
    const key = settlementChildKey(output);
    if (key === undefined) continue;
    if (output.ranWith) settled.set(key, output.ranWith);
    else settled.delete(key);
  }
  const live = new Map<string, SubWorkflowRanWith>();
  for (const row of childRunRows) {
    if (row.ranWith)
      live.set(
        childAttemptKey(row.child.segment, row.child.attempt),
        row.ranWith
      );
  }
  return { settled, live };
}

/**
 * What an inline prompt child (a lane) records it ran with; `undefined`
 * before its child's prompt step starts, for a file child or an inline
 * script, and for a settlement written before the field existed.
 *
 * The child's live row answers whenever there is one: it is read from the
 * child's run file, so a running lane shows what it is running with. A
 * settlement answers only once the step is in a terminal status: a child
 * continued in place (D6) keeps its recorded `childRun`, so its earlier
 * settlement stays in the index while the continuation runs. `status` is the
 * displayed status where the caller derives one (the steps list and the chip
 * rail), else the step's recorded status.
 */
export function getRecordedLaneRanWith(
  step: WorkflowStep,
  recorded: SubWorkflowRanWithIndex | undefined,
  status: StepStatus | undefined = step.status
): SubWorkflowRanWith | undefined {
  if (!recorded || !isSubWorkflowStep(step) || !getInlinePromptStep(step)) {
    return undefined;
  }
  const childKey = runtimeChildKey(step._runtime);
  if (!childKey) return undefined;
  return (
    recorded.live.get(childKey) ??
    (isTerminalStepStatus(status) ? recorded.settled.get(childKey) : undefined)
  );
}

/**
 * The harness a step runs on, for every surface that colours or labels a step
 * by harness (the steps list, the chip rail and the output blocks), so a step
 * is painted the same on all three. A prompt step that has started reports the
 * harness its `_runtime` recorded; otherwise its own `harness` beats the
 * inherited one. An inline prompt child (a lane) reports the harness its
 * child run records (`recorded`, see `getRecordedLaneRanWith`), else what its
 * inner prompt step would run with (D13). A script, a file-referenced child or an inline script has no
 * harness of its own.
 */
export function resolveEffectiveStepHarness(
  step: WorkflowStep,
  inheritedHarness: HarnessId | undefined,
  recorded?: SubWorkflowRanWithIndex,
  status?: StepStatus
): HarnessId | undefined {
  if (isPromptStep(step)) {
    return (step._runtime?.harness ?? step.harness ?? inheritedHarness) as
      HarnessId | undefined;
  }
  const inlinePrompt = isSubWorkflowStep(step)
    ? getInlinePromptStep(step)
    : undefined;
  if (!inlinePrompt) return undefined;
  return (
    getRecordedLaneRanWith(step, recorded, status ?? step.status)?.harness ??
    inlinePrompt.harness ??
    inheritedHarness
  );
}

/** The authored inline child's worktree, resolved in its containing workflow. */
export function describeInlineWorktree(
  step: SubWorkflowStep,
  presets?: Readonly<WorktreePresets>
) {
  return typeof step.workflow === "string"
    ? undefined
    : classifySubWorkflowWorktreeForDisplay(step.workflow.worktree, presets);
}

/** True when an inline definition declares its own worktree (a lane). */
export function hasInlineWorktree(
  step: SubWorkflowStep,
  presets?: Readonly<WorktreePresets>
): boolean {
  return (
    typeof step.workflow !== "string" &&
    subWorkflowCreatesWorktree(describeInlineWorktree(step, presets)?.plan)
  );
}

/**
 * The branch a lane's definition names, known before its child starts: only a
 * named worktree (`{ mode: named, branch }` or the string shorthand) names one;
 * a managed worktree's branch exists only once the child creates it. A branch
 * still holding a `{{var}}` placeholder is not shown, because the child
 * substitutes it and the authored text is not the branch it will use.
 */
export function getInlineWorktreeDefinedBranch(
  step: SubWorkflowStep,
  presets?: Readonly<WorktreePresets>
): string | undefined {
  return typeof step.workflow === "string"
    ? undefined
    : describeInlineWorktree(step, presets)?.plan?.namedBranch;
}

/**
 * The most recent settlement recorded for a child run. A continued child
 * settles once per execution, and only the latest describes its merge.
 */
export function findLatestSubWorkflowSettlement(
  entries: readonly OrderedHistoryEntry[],
  childKey: string
): SubWorkflowOutput | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (
      entry.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW &&
      settlementChildKey(entry.subWorkflowOutput) === childKey
    ) {
      return entry.subWorkflowOutput;
    }
  }
  return undefined;
}

/**
 * The worktree lines a settled child reports: its branch, how the merge went
 * and the files that conflicted. The one place these strings are built, so the
 * settlement status row and the child summary row read the same.
 */
export function getSubWorkflowWorktreeParts(
  worktree: SubWorkflowOutput["worktree"]
): string[] {
  return [
    worktree?.branchName
      ? `${SUB_WORKFLOW_DASHBOARD_LABELS.branch}: ${worktree.branchName}`
      : undefined,
    worktree?.mergeOutcome
      ? `${SUB_WORKFLOW_DASHBOARD_LABELS.merge}: ${worktree.mergeOutcome}`
      : undefined,
    worktree?.conflictFiles?.length
      ? `${SUB_WORKFLOW_DASHBOARD_LABELS.conflictFiles}: ${worktree.conflictFiles.join(", ")}`
      : undefined,
  ].filter((value): value is string => value !== undefined);
}

/** What the single detail line under a child row's header says. */
export type ChildRunRowDetailKind = "current" | "failure" | "summary";

export interface ChildRunRowDisplay {
  /** Codicon class for the child's state. */
  statusIcon: string;
  /** Text colour for the state icon, matching the step-status colours. */
  statusColorClass: string;
  /** The state as a word, opening the status line ("Running"). */
  statusLabel: string;
  /** Steps run over step count, duration and tokens, in reading order. */
  meta: string[];
  /** Cost label, shown only when the user keeps cost estimates on. */
  cost?: string;
  /** The line under the status line: current step, failure or summary. */
  detail?: { kind: ChildRunRowDetailKind; text: string };
  worktree: string[];
  mergeWarning?: SubWorkflowMergeWarning;
  /** Whether the child is still executing (its summary line is not final). */
  isActive: boolean;
  failed: boolean;
}

function collapseToOneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Everything a child summary row prints, as plain strings. The row view and the
 * height estimator both read it so they size the same content. Fields the host
 * has not produced yet (a running child has no worktree outcome, failure or
 * summary line) are simply absent.
 */
/**
 * One child attempt's progress and usage, formatted: what its summary row and
 * its launching step's row both print. Absent fields have no value yet.
 */
export interface ChildRunStats {
  /** "2 / 5 steps". */
  steps: string;
  duration?: string;
  /** Token total, e.g. "88.2k", without a unit (each surface adds its own). */
  tokens?: string;
  /** Cost label; absent when the user hides cost estimates. */
  cost?: string;
}

export function getChildRunStats(
  data: ChildRunRowData,
  options: { showCostEstimates?: boolean } = {}
): ChildRunStats {
  const durationMs =
    data.activeExecutionMs ??
    (data.startedAt !== undefined && data.completedAt !== undefined
      ? data.completedAt - data.startedAt
      : undefined);
  const totals = data.tokenTotals;
  return {
    steps: formatChildRunStepsLabel(data.stepsRun, data.stepCount),
    duration:
      durationMs === undefined ? undefined : formatClockDuration(durationMs),
    tokens: (totals && formatTokenCount(totals.total)) || undefined,
    cost:
      options.showCostEstimates !== false && totals?.costUsd !== undefined
        ? formatCostLabel(totals.costUsd, totals.costPartial) || undefined
        : undefined,
  };
}

/** What a workflow step row's second line says the step runs. */
export interface SubWorkflowSubtitle {
  text: string;
  /** Prompt, script and path text is set in monospace; summaries are not. */
  monospace: boolean;
}

/**
 * A workflow step row's second line, under `title`: a file's summary (or its
 * path until the file is resolved), a full inline definition's step count, or
 * a single-step shorthand's own prompt or script. Absent when it would only
 * repeat the title.
 */
export function getSubWorkflowSubtitle(
  step: SubWorkflowStep,
  title: string,
  sourceState?: ResolvedWorkflowSourceState
): SubWorkflowSubtitle | undefined {
  if (typeof step.workflow === "string") {
    const summary = fileWorkflowSummary(step, sourceState);
    return summary
      ? { text: summary, monospace: false }
      : { text: step.workflow, monospace: true };
  }
  if (isMultiStepInlineDefinition(step.workflow)) {
    // An unnamed definition is already titled by its summary.
    return title === summarizeInlineWorkflowDefinition(step.workflow)
      ? undefined
      : {
          text: formatInlineWorkflowStepCount(step.workflow),
          monospace: false,
        };
  }
  const text = getWorkflowStepText(step);
  return text.trim() && text !== title ? { text, monospace: true } : undefined;
}

export function buildChildRunRowDisplay(
  data: ChildRunRowData,
  options: { showCostEstimates?: boolean } = {}
): ChildRunRowDisplay {
  const isActive = isExecutionBusy(data.executionState);
  const failed = data.executionState === EXECUTION_STATES.ERROR;
  const stats = getChildRunStats(data, options);
  const meta = [
    stats.steps,
    stats.duration,
    stats.tokens ? `${stats.tokens} tokens` : undefined,
  ].filter((value): value is string => value !== undefined);
  const cost = stats.cost;
  let detail: ChildRunRowDisplay["detail"];
  if (isActive) {
    if (data.currentStep) {
      detail = {
        kind: "current",
        text: collapseToOneLine(
          `${data.currentStep.label} · ${data.currentStep.status}`
        ),
      };
    }
  } else if (data.failureMessage) {
    detail = { kind: "failure", text: collapseToOneLine(data.failureMessage) };
  } else if (data.summaryLine) {
    detail = { kind: "summary", text: collapseToOneLine(data.summaryLine) };
  }
  return {
    statusIcon: getExecutionStateBadgeIcon(data.executionState),
    statusColorClass: getExecutionStateTextClass(data.executionState),
    statusLabel: getExecutionStateLabel(data.executionState),
    meta,
    cost,
    detail,
    worktree: getSubWorkflowWorktreeParts(data.worktree),
    mergeWarning: getSubWorkflowMergeWarning(data.worktree),
    isActive,
    failed,
  };
}
