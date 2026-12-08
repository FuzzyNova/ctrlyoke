import React from "react";
import { SUB_WORKFLOW_DASHBOARD_LABELS } from "@root/types/DashboardConstants";
import type {
  ChildRunStats,
  SubWorkflowMergeWarning,
  SubWorkflowSubtitle,
} from "@utils/subWorkflowDisplay";
import type { StepChildRunsMenuInput } from "@utils/stepChildRuns";
import { truncateNormalized } from "@utils/string";
import { ExecutionStateBadge } from "../shared/ExecutionStateBadge";
import { Icon } from "../shared/Icon";
import { InlineTestRunBadge } from "./InlineTestRunBadge";
import { LinkedPresetChip } from "./LinkedPresetChip";
import type { LinkedPresetInfo } from "@hooks/useLinkedPreset";
import { OverrideChip, StepMetaRow } from "./StepDetailRows";
import type { StepOverrideChip } from "./StepDetailRows";
import { StepChildRunsMenu } from "./StepChildRunsMenu";

/**
 * The body lines a workflow step shows under its title, shared by the queue
 * row and the final-step card. Everything that is not the title lives here,
 * below it, so a badge appearing (a merge conflict, a branch name) never
 * takes width from the title, as prompt steps keep their chips below theirs.
 */

const mutedTextClass = (isSelected: boolean) =>
  isSelected ? "text-list-active-fg" : "text-description-fg";

/** What the step runs: its prompt or script, its step count, or its file. */
export const SubWorkflowSubtitleLine: React.FC<{
  subtitle: SubWorkflowSubtitle | undefined;
  isSelected?: boolean;
}> = ({ subtitle, isSelected = false }) =>
  subtitle ? (
    <div
      className={`mt-0.5 text-xxs truncate ${subtitle.monospace ? "font-mono opacity-60" : "opacity-75"} ${mutedTextClass(isSelected)}`}
      title={subtitle.text}
      data-testid="workflow-step-subtitle"
    >
      {subtitle.monospace
        ? truncateNormalized(subtitle.text, 60)
        : subtitle.text}
    </div>
  ) : null;

/** The latest attempt's progress and usage: `2 / 5 steps · 3:40 · 88k tks · ≈$1.20`. */
export const SubWorkflowStatsRow: React.FC<{
  stats: ChildRunStats | undefined;
  isSelected?: boolean;
}> = ({ stats, isSelected = false }) =>
  stats ? (
    <StepMetaRow
      isSelected={isSelected}
      parts={[
        <span key="steps">{stats.steps}</span>,
        stats.duration ? (
          <span key="duration" title="Child run duration">
            {stats.duration}
          </span>
        ) : null,
        stats.tokens ? <span key="tokens">{stats.tokens} tks</span> : null,
        stats.cost ? <span key="cost">{stats.cost}</span> : null,
      ]}
    />
  ) : null;

const warningChipClass =
  "px-1 rounded-sm bg-warning-bg text-warning-fg shrink-0";

/**
 * The wrapping chip row: the child's state, the lane's worktree, the step
 * preset it is linked to, warnings, property overrides, then the Test run
 * badge and the Runs menu.
 */
export const SubWorkflowChipFooter: React.FC<{
  childExecutionState?: string;
  worktreeBadge?: { branchName?: string; warning?: string };
  linkedPreset?: LinkedPresetInfo;
  showFailureWarning?: boolean;
  mergeWarning?: SubWorkflowMergeWarning;
  overrides?: StepOverrideChip[];
  testRunBadge?: { crumbLabel: string; onOpen: () => void };
  childRunsMenu?: StepChildRunsMenuInput;
}> = ({
  childExecutionState,
  worktreeBadge,
  linkedPreset,
  showFailureWarning = false,
  mergeWarning,
  overrides,
  testRunBadge,
  childRunsMenu,
}) => {
  const hasContent =
    childExecutionState ||
    worktreeBadge ||
    linkedPreset ||
    showFailureWarning ||
    mergeWarning ||
    (overrides && overrides.length > 0) ||
    testRunBadge ||
    childRunsMenu;
  if (!hasContent) return null;
  return (
    <div
      className="mt-1 flex flex-wrap items-center gap-1 text-xxs"
      data-testid="workflow-step-chips"
    >
      {childExecutionState && (
        <ExecutionStateBadge state={childExecutionState} chipSized />
      )}
      {worktreeBadge && (
        // The full branch name: it truncates only when it alone is wider
        // than the row, and its tooltip always carries it.
        <span
          className="inline-flex max-w-full min-w-0 items-center gap-0.5 px-1 rounded-sm bg-badge-bg text-badge-fg opacity-75"
          title={
            worktreeBadge.warning ??
            (worktreeBadge.branchName
              ? `${SUB_WORKFLOW_DASHBOARD_LABELS.worktreeTitle}\n${SUB_WORKFLOW_DASHBOARD_LABELS.branch}: ${worktreeBadge.branchName}`
              : SUB_WORKFLOW_DASHBOARD_LABELS.worktreeTitle)
          }
          data-testid="workflow-step-worktree-badge"
        >
          <Icon name="worktree-compact" className="shrink-0" />
          <span className="min-w-0 truncate">
            {worktreeBadge.warning ??
              worktreeBadge.branchName ??
              SUB_WORKFLOW_DASHBOARD_LABELS.worktree}
          </span>
        </span>
      )}
      {linkedPreset && <LinkedPresetChip link={linkedPreset} />}
      {showFailureWarning && (
        <span
          className={warningChipClass}
          title={SUB_WORKFLOW_DASHBOARD_LABELS.warning}
        >
          {SUB_WORKFLOW_DASHBOARD_LABELS.warning}
        </span>
      )}
      {mergeWarning && (
        <span
          className={warningChipClass}
          title={mergeWarning.reason}
          aria-label={`${mergeWarning.label}: ${mergeWarning.reason}`}
        >
          {mergeWarning.label}
        </span>
      )}
      {overrides?.map((chip, i) => (
        <OverrideChip key={i} chip={chip} className="opacity-75" />
      ))}
      {testRunBadge && (
        <InlineTestRunBadge
          crumbLabel={testRunBadge.crumbLabel}
          onOpen={testRunBadge.onOpen}
        />
      )}
      {childRunsMenu && <StepChildRunsMenu menu={childRunsMenu} />}
    </div>
  );
};
