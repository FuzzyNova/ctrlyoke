import {
  getSubWorkflowDisplayName,
  isSubWorkflowStep,
} from "@root/types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  STEP_KEY_FORMAT,
  PROMPT_TERMINAL_STATUS,
  STEP_STATUS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
} from "@root/types/DashboardConstants";
import type { SubWorkflowOutput } from "@root/types/CtrlYokeTypes";
import { runtimeChildKey } from "@root/utils/ChildRunIdentity";
import {
  isLevelOneParent,
  stepChildRunsParentOfView,
  type StepChildRunsMenuInput,
} from "@utils/stepChildRuns";
import { resolveSubWorkflowOpenTarget } from "@utils/subWorkflowOpenTarget";
import { getWorkflowStepDisplayText } from "@root/utils/InlineWorkflowSummary";
import { VAR_SUBSTITUTION_POLICY } from "@root/utils/VarSubstitutionPolicy";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  describeInlineWorktree,
  findLatestSubWorkflowSettlement,
  getInlineWorktreeDefinedBranch,
  getSubWorkflowMergeWarning,
  hasInlineWorktree,
  getChildRunStats,
  getSubWorkflowSubtitle,
} from "@utils/subWorkflowDisplay";
import { useMemo } from "react";
import type { ExecutionState, StepStatus } from "../types/messages";
import type { WorkflowStepComponentProps } from "../components/steps/WorkflowStepRow";

/** The child-run facts a workflow step's card shows (queue row or final step). */
export type SubWorkflowStepCardProps = Pick<
  WorkflowStepComponentProps,
  | "childRunsMenu"
  | "openTarget"
  | "childExecutionState"
  | "showFailureWarning"
  | "workflowTitle"
  | "workflowSubtitle"
  | "childRunStats"
  | "worktreeBadge"
  | "mergeWarning"
>;

/**
 * Everything a workflow step's card derives from its child run: the link,
 * the child's state, the lane badge and warnings, and the title. `name` is
 * the step's displayed (variable-substituted) name. Shared by the queue row
 * and the final-step card so the two cannot drift.
 */
export function useSubWorkflowStepCard(
  step: WorkflowStep | null | undefined,
  status: StepStatus | null | undefined,
  name: string | undefined,
  isFinalStep = false
): SubWorkflowStepCardProps {
  const presets = useSettingsStore(
    (state) => state.workflowProperties.worktreePresets
  );
  const subStep = step && isSubWorkflowStep(step) ? step : undefined;
  const childKey = runtimeChildKey(subStep?._runtime);
  const displayedAddress = useUiStore((state) => state.displayedViewAddress);
  const inlineFrames = useUiStore((state) => state.inlineFrames);
  const childRunRows = useUiStore((state) => state.childRunRows);
  const runCount = useUiStore((state) => state.runSummaries.length);
  const stepKey = isFinalStep
    ? STEP_KEY_FORMAT.FINAL_STEP
    : subStep?._runtime?.stepId;
  const sourceState = useUiStore((state) =>
    stepKey ? state.resolvedWorkflowSources[stepKey] : undefined
  );
  const childRunsMenu = useMemo((): StepChildRunsMenuInput | undefined => {
    const parent = stepChildRunsParentOfView(displayedAddress, inlineFrames);
    if (!subStep || !parent || !stepKey) return undefined;
    // The row's drill-in already opens the latest attempt, so the list is
    // offered only when it holds a choice: more than one attempt in this run,
    // or, at level 1, other runs of the lineage that may have launched this
    // step (a draft counts every run).
    const otherRunsPossible =
      isLevelOneParent(parent) &&
      ("runRef" in parent ? runCount > 1 : runCount > 0);
    const attempts = childRunRows.filter(
      (row) => row.stepId === stepKey
    ).length;
    if (attempts < 2 && !otherRunsPossible) return undefined;
    return {
      parent,
      stepKey,
      ...(attempts > 0 ? { thisRunCount: attempts } : {}),
      stepName: getSubWorkflowDisplayName(subStep),
    };
  }, [
    displayedAddress,
    inlineFrames,
    subStep,
    stepKey,
    runCount,
    childRunRows,
  ]);
  const openTarget = useMemo(
    () =>
      resolveSubWorkflowOpenTarget({
        step: subStep,
        status,
        segment: stepKey,
        viewed: displayedAddress,
        frames: inlineFrames,
      }),
    [subStep, status, stepKey, displayedAddress, inlineFrames]
  );
  // Rows arrive in attempt order, so the step's last row is its latest attempt.
  const latestChildRun = useMemo(() => {
    if (!stepKey) return undefined;
    const attempts = childRunRows.filter((row) => row.stepId === stepKey);
    return attempts[attempts.length - 1];
  }, [childRunRows, stepKey]);
  const showCostEstimates = useSettingsStore(
    (state) => state.fullGlobalSettings?.settings.ui.showCostEstimates !== false
  );
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  const childSettlement = useWorkflowStore((state) => {
    if (!childKey) return undefined;
    const entries =
      isViewingHistory && state.historyOutputs
        ? state.historyOutputs.orderedEntries
        : state.liveOrderedEntries;
    return findLatestSubWorkflowSettlement(entries, childKey);
  });
  if (!subStep) return {};
  // An inline definition is titled by the step's name, else its own name,
  // prompt or summary; a file reference by the name, else the Workflow label
  // (its path is the subtitle).
  const workflowTitle =
    typeof subStep.workflow !== "string"
      ? name?.trim()
        ? name
        : getWorkflowStepDisplayText(subStep)
      : name?.trim() || SUB_WORKFLOW_DASHBOARD_LABELS.workflow;
  const worktreeWarning = describeInlineWorktree(subStep, presets)?.warning;
  return {
    childRunsMenu,
    openTarget,
    childExecutionState: settledChildExecutionState(childSettlement),
    showFailureWarning:
      status === STEP_STATUS.COMPLETED && !!subStep._runtime?.failureMessage,
    workflowTitle,
    workflowSubtitle: getSubWorkflowSubtitle(
      subStep,
      workflowTitle,
      sourceState
    ),
    childRunStats: latestChildRun
      ? getChildRunStats(latestChildRun, { showCostEstimates })
      : undefined,
    worktreeBadge: worktreeWarning
      ? { warning: worktreeWarning }
      : hasInlineWorktree(subStep, presets)
        ? {
            branchName:
              childSettlement?.worktree?.branchName ??
              latestChildRun?.worktree?.branchName ??
              getInlineWorktreeDefinedBranch(subStep, presets),
          }
        : undefined,
    mergeWarning:
      status === STEP_STATUS.COMPLETED
        ? getSubWorkflowMergeWarning(childSettlement?.worktree)
        : undefined,
  };
}

/** The child's own state, from its settlement, once it is no longer tracked live. */
function settledChildExecutionState(
  settlement: SubWorkflowOutput | undefined
): ExecutionState | undefined {
  switch (settlement?.outcome.status) {
    case PROMPT_TERMINAL_STATUS.COMPLETED:
      return EXECUTION_STATES.COMPLETED;
    case PROMPT_TERMINAL_STATUS.FAILED:
      return EXECUTION_STATES.ERROR;
    case PROMPT_TERMINAL_STATUS.CANCELLED:
      return EXECUTION_STATES.STOPPED;
    default:
      return undefined;
  }
}

const EMPTY_WORKFLOW_VARS: Readonly<Record<string, string>> = {};

/** A step's name with the workflow's `{{vars}}` substituted, when the policy allows. */
export function useDisplayedStepName(
  step: WorkflowStep | null
): string | undefined {
  const storedVars = useSettingsStore((state) => state.workflowProperties.vars);
  if (!step || !VAR_SUBSTITUTION_POLICY["steps[].name"]) return step?.name;
  const vars = storedVars ?? EMPTY_WORKFLOW_VARS;
  return step.name?.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : match
  );
}
