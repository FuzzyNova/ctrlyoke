import React, { useCallback, useMemo } from "react";
import {
  SUB_WORKFLOW_DASHBOARD_LABELS,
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
import type { SubWorkflowChildRow } from "@utils/outputRows";
import { buildChildRunRowDisplay } from "@utils/subWorkflowDisplay";
import { childAddressBelow } from "@root/utils/ChildRunIdentity";
import { requestChildRunChanges } from "@utils/childRunChangesRequest";
import { createPromptChangeSummary } from "@utils/promptUndo";
import { Icon } from "../shared/Icon";
import { PromptChangesButton } from "../shared/PromptChangesButton";

const DETAIL_TONE_CLASS = {
  current: "text-foreground",
  failure: "text-error-fg",
  summary: "text-description-fg",
} as const;

export interface ChildRunRowViewProps {
  row: SubWorkflowChildRow;
}

/**
 * One child attempt of a workflow step in the parent's output: its name and
 * state, how far it got, what it cost, one line on how it went, and where its
 * worktree ended up. It is the step's output, replacing the settlement status
 * line, and it is live while the child runs.
 *
 * **Open →** names the attempt by directory address, built from the run on
 * screen plus the row's own relative path, and leaves resolving it to the host.
 * Everything else is resolved by `buildChildRunRowDisplay`, which the height
 * estimator reads too.
 */
export const ChildRunRowView: React.FC<ChildRunRowViewProps> = ({ row }) => {
  const { child } = row;
  const showCostEstimates = useSettingsStore(
    (state) => state.fullGlobalSettings?.settings.ui.showCostEstimates !== false
  );
  const displayedViewAddress = useUiStore((s) => s.displayedViewAddress);
  const inlineFrames = useUiStore((s) => s.inlineFrames);
  const display = buildChildRunRowDisplay(child, { showCostEstimates });

  // The attempt's directory address: the run on screen plus the row's own
  // relative path. Opening and its changes dialog name it the same way.
  const attemptAddress = useCallback(() => {
    const shown = shownRunAddressOfView(displayedViewAddress, inlineFrames);
    return shown ? childAddressBelow(shown, child.child) : undefined;
  }, [child.child, displayedViewAddress, inlineFrames]);

  const handleOpen = useCallback(() => {
    const run = attemptAddress();
    if (run) openChildRunAddress(getVsCodeApi(), run);
  }, [attemptAddress]);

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

  const attempt = child.child.attempt;
  const label = [
    row.stepLabel,
    row.showAttempt ? formatChildRunAttemptLabel(attempt) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className="mx-2 mb-1 rounded-sm border border-panel-border bg-sidebar-bg px-2 py-1.5 text-xs"
      data-testid="child-run-row"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Icon
          name={display.statusIcon}
          className={display.failed ? "text-error-fg" : undefined}
        />
        <span className="font-semibold text-foreground">{child.name}</span>
        <span className="text-description-fg">{label}</span>
        {display.meta.map((part, index) => (
          <React.Fragment key={part}>
            <span className="text-description-fg">{part}</span>
            {index === 0 && !!child.followUps && (
              <span className="text-description-fg">
                {formatChildRunFollowUpsLabel(child.followUps)}
              </span>
            )}
          </React.Fragment>
        ))}
        {display.cost && (
          <span className="text-description-fg">{display.cost}</span>
        )}
        <div className="ml-auto flex items-center gap-x-2">
          {changeSummary && (
            <PromptChangesButton
              summary={changeSummary}
              className="max-w-full gap-1 transition-colors text-link-fg hover:text-link-active-fg"
              title={changeSummary.title}
              ariaLabel={changeSummary.label}
              onClick={handleViewChanges}
            />
          )}
          {child.descendantCount > 0 && (
            <span className="text-description-fg">
              {formatChildRunNestedLabel(child.descendantCount)}
            </span>
          )}
          <button
            type="button"
            className="text-link-fg hover:text-link-active-fg hover:underline"
            title={SUB_WORKFLOW_DASHBOARD_LABELS.openChildTitle}
            onClick={handleOpen}
          >
            {SUB_WORKFLOW_DASHBOARD_LABELS.openChild}
          </button>
        </div>
      </div>
      {display.detail && (
        <div
          className={`mt-1 truncate ${DETAIL_TONE_CLASS[display.detail.kind]}`}
          title={display.detail.text}
        >
          {display.detail.text}
        </div>
      )}
      {display.worktree.length > 0 && (
        <div
          className={`mt-1 truncate ${display.mergeWarning ? "text-warning-fg" : "text-description-fg"}`}
          title={display.mergeWarning?.reason ?? display.worktree.join(" · ")}
        >
          {display.worktree.join(" · ")}
        </div>
      )}
      {child.attemptsTruncated && (
        <div className="mt-1 text-description-fg">
          {SUB_WORKFLOW_DASHBOARD_LABELS.earlierAttemptsOmitted}
        </div>
      )}
    </div>
  );
};
