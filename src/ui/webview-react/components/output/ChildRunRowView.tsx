import React, { useCallback, useMemo } from "react";
import {
  EXECUTION_STATES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  STEP_TYPES,
  formatChildRunAttemptLabel,
  formatChildRunFollowUpsLabel,
  formatChildRunNestedLabel,
} from "@root/types/DashboardConstants";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import {
  openChildRunAddress,
  shownRunAddressOfView,
} from "@utils/inlineAddressNavigation";
import type {
  SubWorkflowChildRow,
  SubWorkflowHeaderRow,
} from "@utils/outputRows";
import { buildChildRunRowDisplay } from "@utils/subWorkflowDisplay";
import { childAddressBelow } from "@root/utils/ChildRunIdentity";
import type { ChildRunPathEntry } from "@root/types/SubWorkflowTypes";
import { requestChildRunChanges } from "@utils/childRunChangesRequest";
import { createPromptChangeSummary } from "@utils/promptUndo";
import { STEP_KIND_ICONS, isExecutionBusy } from "@utils/status";
import { STEP_HEADING_STATES } from "@utils/outputAccessibility";
import { getHarnessDisplayName, getHarnessShortName } from "@/types/messages";
import { getHarnessModelDisplayName } from "@root/utils/ModelConstants";
import { Icon } from "../shared/Icon";
import { DrillInButton } from "../shared/DrillInButton";
import { PromptChangesButton } from "../shared/PromptChangesButton";
import { OutputVisibilityButton } from "./OutputVisibilityButton";
import { StepHeaderLayout } from "./StepHeaderLayout";
import { OUTPUT_STEP_LEAD_BLOCK_BASE } from "./outputStyles";

/**
 * The attempt's directory address: the run on screen plus the row's own
 * relative path. Opening it and its changes dialog name it the same way, and
 * resolving it is left to the host.
 */
function useChildAttemptAddress(child: ChildRunPathEntry) {
  const displayedViewAddress = useUiStore((s) => s.displayedViewAddress);
  const inlineFrames = useUiStore((s) => s.inlineFrames);
  return useCallback(() => {
    const shown = shownRunAddressOfView(displayedViewAddress, inlineFrames);
    return shown ? childAddressBelow(shown, child) : undefined;
  }, [child, displayedViewAddress, inlineFrames]);
}

/** Opens the attempt in place of its parent. */
function useOpenChildAttempt(child: ChildRunPathEntry) {
  const attemptAddress = useChildAttemptAddress(child);
  return useCallback(() => {
    const run = attemptAddress();
    if (run) openChildRunAddress(getVsCodeApi(), run);
  }, [attemptAddress]);
}

/**
 * The labelled twin of the header's drill-in chevron, beside Hide on the
 * "Live output" / "Latest output" label, where there is room to name it.
 */
export const OpenChildRunButton: React.FC<{
  child: ChildRunPathEntry;
  childName: string;
  className?: string;
}> = ({ child, childName, className }) => (
  <OutputVisibilityButton
    className={className}
    title={SUB_WORKFLOW_DASHBOARD_LABELS.openChildTitle}
    aria-label={`${SUB_WORKFLOW_DASHBOARD_LABELS.openRun}: ${childName}`}
    onClick={useOpenChildAttempt(child)}
  >
    {SUB_WORKFLOW_DASHBOARD_LABELS.openRun}
  </OutputVisibilityButton>
);

export interface SubWorkflowHeaderRowViewProps {
  row: SubWorkflowHeaderRow;
  stepLabelContent?: React.ReactNode;
  stepNameContent?: React.ReactNode;
  isStickyCopy?: boolean;
}

/**
 * A workflow step's header for one child attempt: the step header every other
 * step gets, with the attempt's change viewer and the drill-in chevron as its
 * actions. Its summary follows in `ChildRunRowView`.
 */
export const SubWorkflowHeaderRowView: React.FC<
  SubWorkflowHeaderRowViewProps
> = ({ row, stepLabelContent, stepNameContent, isStickyCopy }) => {
  const { child } = row;
  const attemptAddress = useChildAttemptAddress(child.child);

  const handleOpen = useOpenChildAttempt(child.child);

  const openChildChangesDialog = useUiStore((s) => s.openChildChangesDialog);
  const changeCount = child.changeCount;
  const changeSummary = useMemo(
    () =>
      changeCount && changeCount.total > 0
        ? createPromptChangeSummary(
            changeCount.total,
            changeCount.total - changeCount.undone,
            changeCount.undone,
            0
          )
        : undefined,
    [changeCount]
  );
  const handleViewChanges = useCallback(() => {
    const run = attemptAddress();
    if (run) {
      openChildChangesDialog(run, requestChildRunChanges(run), child.name);
    }
  }, [attemptAddress, child.name, openChildChangesDialog]);

  // What the child's latest prompt step runs with, like a prompt step's
  // header names its harness and model.
  const harnessId = child.ranWith?.harness;
  const modelId = child.ranWith?.model;
  const isActive = isExecutionBusy(child.executionState);
  const headingState = isActive
    ? STEP_HEADING_STATES.RUNNING
    : child.executionState === EXECUTION_STATES.ERROR
      ? STEP_HEADING_STATES.FAILED
      : child.executionState === EXECUTION_STATES.COMPLETED
        ? STEP_HEADING_STATES.FINISHED
        : STEP_HEADING_STATES.STOPPED;

  return (
    <StepHeaderLayout
      target={row.target}
      attemptKey={row.showAttempt ? row.attemptKey : undefined}
      presentAttemptKeys={row.showAttempt ? row.presentAttemptKeys : undefined}
      narrowLayout={row.narrowLayout}
      icon={STEP_KIND_ICONS[STEP_TYPES.WORKFLOW]}
      label={row.stepLabel}
      labelContent={stepLabelContent}
      name={row.stepName}
      nameContent={stepNameContent}
      executionBadge={
        row.showAttempt
          ? formatChildRunAttemptLabel(child.child.attempt)
          : undefined
      }
      isLive={isActive}
      harnessShortName={harnessId ? getHarnessShortName(harnessId) : undefined}
      harnessDisplayName={
        harnessId ? getHarnessDisplayName(harnessId) : undefined
      }
      modelLabel={
        harnessId && modelId
          ? getHarnessModelDisplayName(harnessId, modelId)
          : modelId
      }
      headingState={headingState}
      isStickyCopy={isStickyCopy}
      changesButton={
        changeSummary && (
          <PromptChangesButton
            summary={changeSummary}
            compact={row.narrowLayout}
            className="gap-1 text-link-fg hover:text-link-active-fg transition-colors"
            title={changeSummary.title}
            ariaLabel={changeSummary.label}
            onClick={handleViewChanges}
          />
        )
      }
      trailingAction={
        <DrillInButton
          className="w-5"
          label={SUB_WORKFLOW_DASHBOARD_LABELS.openRun}
          title={SUB_WORKFLOW_DASHBOARD_LABELS.openChildTitle}
          data-testid="child-run-open-button"
          onClick={handleOpen}
        />
      }
    />
  );
};

export interface ChildRunRowViewProps {
  row: SubWorkflowChildRow;
}

/**
 * One child attempt of a workflow step under its header, in the block a
 * prompt or command takes under a step header: a status line (state, steps,
 * duration, tokens, cost) and where its worktree ended up. It replaces the
 * settlement status line and is live while the child runs; the child's latest
 * output follows it as rows of their own (`SubWorkflowLatestLabelRow` and the
 * rows under it). Its first line is what the pinned step header keeps.
 *
 * Everything is resolved by `buildChildRunRowDisplay`, which the height
 * estimator reads too.
 */
export const ChildRunRowView: React.FC<ChildRunRowViewProps> = ({ row }) => {
  const { child } = row;
  const showCostEstimates = useSettingsStore(
    (state) => state.fullGlobalSettings?.settings.ui.showCostEstimates !== false
  );
  const display = buildChildRunRowDisplay(child, { showCostEstimates });
  const statusParts = [
    ...display.meta.slice(0, 1),
    ...(child.followUps ? [formatChildRunFollowUpsLabel(child.followUps)] : []),
    ...display.meta.slice(1),
    ...(display.cost ? [display.cost] : []),
    ...(child.descendantCount > 0
      ? [formatChildRunNestedLabel(child.descendantCount)]
      : []),
  ];

  return (
    <div
      className={`${OUTPUT_STEP_LEAD_BLOCK_BASE} border-l-output-command-border`}
      data-testid="child-run-row"
    >
      <div className="flex flex-wrap items-center gap-x-1.5">
        <Icon
          name={display.statusIcon}
          className={`shrink-0 ${display.statusColorClass}`}
        />
        <span className={`font-semibold ${display.statusColorClass}`}>
          {display.statusLabel}
        </span>
        {statusParts.map((part) => (
          <React.Fragment key={part}>
            <span className="text-description-fg" aria-hidden="true">
              ·
            </span>
            <span className="text-description-fg">{part}</span>
          </React.Fragment>
        ))}
      </div>
      {display.worktree.length > 0 && (
        <div
          className={`truncate ${display.mergeWarning ? "text-warning-fg" : "text-description-fg"}`}
          title={display.mergeWarning?.reason ?? display.worktree.join(" · ")}
        >
          {display.worktree.join(" · ")}
        </div>
      )}
      {child.attemptsTruncated && (
        <div className="text-description-fg">
          {SUB_WORKFLOW_DASHBOARD_LABELS.earlierAttemptsOmitted}
        </div>
      )}
    </div>
  );
};
