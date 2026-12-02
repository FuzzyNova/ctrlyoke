import {
  getSubWorkflowDisplayName,
  isSubWorkflowStep,
} from "@root/types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  PROMPT_TERMINAL_STATUS,
  STEP_STATUS,
} from "@root/types/DashboardConstants";
import type { SubWorkflowOutput } from "@root/types/CtrlYokeTypes";
import { runtimeChildKey } from "@root/utils/ChildRunIdentity";
import { childRunLinkOf } from "@utils/childRunLink";
import { getWorkflowStepDisplayText } from "@root/utils/InlineWorkflowSummary";
import { VAR_SUBSTITUTION_POLICY } from "@root/utils/VarSubstitutionPolicy";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  findLatestSubWorkflowSettlement,
  getInlineWorktreeDefinedBranch,
  getSubWorkflowMergeWarning,
  hasInlineWorktree,
} from "@utils/subWorkflowDisplay";
import type { ExecutionState, StepStatus } from "../types/messages";
import type { WorkflowStepComponentProps } from "../components/steps/WorkflowStepRow";

/** The child-run facts a workflow step's card shows (queue row or final step). */
export type SubWorkflowStepCardProps = Pick<
  WorkflowStepComponentProps,
  | "workflowRun"
  | "childExecutionState"
  | "showFailureWarning"
  | "workflowIsInline"
  | "inlineWorkflowTitle"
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
  name: string | undefined
): SubWorkflowStepCardProps {
  const subStep = step && isSubWorkflowStep(step) ? step : undefined;
  const childWorkflowKey = subStep?._runtime?.childWorkflowKey;
  const childKey = runtimeChildKey(subStep?._runtime);
  const displayedAddress = useUiStore((state) => state.displayedViewAddress);
  const childLink = childRunLinkOf(subStep?._runtime, displayedAddress);
  const childWorkflow = useUiStore((state) =>
    childWorkflowKey
      ? state.loadedWorkflows.find(
          (workflow) => workflow.workflowKey === childWorkflowKey
        )
      : undefined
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
  const isInline = typeof subStep.workflow !== "string";
  return {
    workflowRun: childLink
      ? {
          ...childLink,
          workflowName:
            childWorkflow?.workflowName ?? getSubWorkflowDisplayName(subStep),
        }
      : undefined,
    childExecutionState:
      childWorkflow?.executionState ??
      settledChildExecutionState(childSettlement),
    showFailureWarning:
      status === STEP_STATUS.COMPLETED && !!subStep._runtime?.failureMessage,
    workflowIsInline: isInline,
    inlineWorkflowTitle: isInline
      ? name?.trim()
        ? name
        : getWorkflowStepDisplayText(subStep)
      : undefined,
    worktreeBadge: hasInlineWorktree(subStep)
      ? {
          branchName:
            childWorkflow?.worktree?.branchName ??
            childSettlement?.worktree?.branchName ??
            getInlineWorktreeDefinedBranch(subStep),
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
