import React from "react";
import {
  EXECUTION_STATES,
  getHarnessDisplayName,
  hasWorkflowStepProgress,
  workflowStepProgressAccessibleLabel,
  workflowStepProgressLabel,
} from "../../types/messages";
import { RunDuration, liveRunDuration } from "./RunDuration";
import type { WorkflowSummary } from "../../types/messages";
import { HarnessIcon } from "../shared/HarnessIcon";
import { ExecutionStateBadge } from "../shared/ExecutionStateBadge";
import {
  WorkflowRowLayout,
  RunIndicatorCell,
  RowActionRail,
  WorkflowRowTrailing,
  WORKFLOW_ROW_CONTAINER_CLASS,
  RowActionButton,
  ScheduleRowActionButton,
  composeRowAccessibleName,
  isCompactRow,
} from "./WorkflowRowLayout";
import {
  WorkflowTokenUsage,
  hasWorkflowTokenUsage,
  workflowTokenTotalsAccessibleLabel,
} from "./WorkflowTokenUsage";
import { type WorkflowRowTier } from "../../constants";
import type { WorkflowRunNavigationSummary } from "@root/types/CtrlYokeTypes";
import type { RecentWorkflow } from "../../store/uiStore";
import type { WorkflowContextMenuTarget } from "@hooks/useWorkflowContextMenu";
import { getContextMenuOpener, useLongPress } from "@hooks/useLongPress";
import { Icon } from "../shared/Icon";
import { workflowRunAddress } from "@utils/viewAddress";
import { applyPauseRequest } from "@utils/status";
import { useIsPauseRequested } from "@store/pauseRequestStore";
import {
  getExternalOwnerBadgeLabel,
  getExternalReadOnlyLabel,
} from "@utils/externalRunner";
import {
  INLINE_TEST_RUN_ICON,
  RUNNING_ROW_KIND_LABELS,
} from "@root/types/DashboardConstants";

/** A small labelled chip on the row's meta line. */
const RowMetaChip: React.FC<{
  title?: string;
  icon?: string;
  children: React.ReactNode;
}> = ({ title, icon, children }) => (
  <span
    className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm border border-btn-border bg-btn-bg px-1.5 py-0.5 text-xxs font-semibold text-btn-fg"
    title={title}
  >
    {icon && <Icon name={icon} />}
    {children}
  </span>
);

/**
 * What kind of row this is when it is not a top-level run of its own
 * workflow, for its chip and accessible name.
 */
function runningRowKind(
  workflow: WorkflowSummary,
  parentWorkflowName: string | undefined
): { label: string; title: string; icon?: string } | undefined {
  if (workflow.testRunOf) {
    return {
      label: RUNNING_ROW_KIND_LABELS.testRun,
      title: parentWorkflowName
        ? RUNNING_ROW_KIND_LABELS.testRunOf(parentWorkflowName)
        : RUNNING_ROW_KIND_LABELS.testRunOfUnknown,
      icon: INLINE_TEST_RUN_ICON,
    };
  }
  if (workflow.rootRun) {
    return {
      label: RUNNING_ROW_KIND_LABELS.subWorkflow,
      title: parentWorkflowName
        ? RUNNING_ROW_KIND_LABELS.subWorkflowOf(parentWorkflowName)
        : RUNNING_ROW_KIND_LABELS.subWorkflowOfUnknown,
    };
  }
  return undefined;
}

interface RunningWorkflowItemProps {
  workflow: WorkflowSummary;
  attentionBadge?: React.ReactNode;
  isCurrent: boolean;
  hasActiveTerminal: boolean;
  tier?: WorkflowRowTier;
  /**
   * Run-navigation summary for this lineage, resolved from the recent-workflow
   * entry it is hidden behind while running. A running lineage's earlier runs
   * are browsable like any other's.
   */
  runNav?: WorkflowRunNavigationSummary;
  lineage?: RecentWorkflow;
  /** The workflow a Test run tests, or a lone sub-workflow's root belongs to. */
  parentWorkflowName?: string;
  onDrillIntoRuns?: () => void;
  onOpenContextMenu?: (
    x: number,
    y: number,
    target: WorkflowContextMenuTarget,
    opener?: HTMLElement | null
  ) => void;
  onEditSchedule?: (
    target: WorkflowContextMenuTarget,
    opener: HTMLElement | null
  ) => void;
  onClick: () => void;
  onPause: () => void;
  onCancelPause: () => void;
  onResume: () => void;
  onStop: () => void;
}

/**
 * RunningWorkflowItem - Single entry in the running-workflows section.
 *
 * Shows:
 * - Workflow name (truncated)
 * - Optional terminal icon aligned with recent workflow rows
 * - Status badge ("RUNNING" / "PAUSED") aligned with recent workflow rows
 * - Elapsed timer: live ticking for RUNNING, frozen for PAUSED
 * - A "Test" chip on a Test run, which gets a row like a top-level run. A
 *   sub-workflow child normally has no row (it folds into its root run's; see
 *   `withoutFoldedChildRuns`); one continued on its own gets a chip instead.
 *
 * No dismiss button — workflows auto-retire when they finish.
 */
export const RunningWorkflowItem: React.FC<RunningWorkflowItemProps> = ({
  workflow,
  attentionBadge,
  isCurrent,
  hasActiveTerminal,
  tier = "stacked",
  runNav,
  lineage,
  parentWorkflowName,
  onDrillIntoRuns,
  onOpenContextMenu,
  onEditSchedule,
  onClick,
  onPause,
  onCancelPause,
  onResume,
  onStop,
}) => {
  const runAddress = workflowRunAddress(workflow);
  const kind = runningRowKind(workflow, parentWorkflowName);
  const isTestRun = workflow.testRunOf != null;
  // A lone sub-workflow has no run address of its own, so the row's controls
  // cannot reach it: no menu, schedule, or pause/stop.
  const isLoneChild = workflow.rootRun != null;
  // A clicked Pause shows as PAUSING until the extension's state update lands.
  const pauseRequested = useIsPauseRequested(runAddress);
  const executionState = applyPauseRequest(
    workflow.executionState,
    pauseRequested
  );
  const isRunning = executionState === EXECUTION_STATES.RUNNING;
  const isPausing = executionState === EXECUTION_STATES.PAUSING;
  const isPaused = executionState === EXECUTION_STATES.PAUSED;
  const showStepProgress = hasWorkflowStepProgress(workflow);
  const accessibleName = composeRowAccessibleName([
    workflow.workflowName,
    kind?.title,
    executionState,
    showStepProgress && workflowStepProgressAccessibleLabel(workflow),
    workflowTokenTotalsAccessibleLabel(workflow.tokenTotals),
    hasActiveTerminal && "terminal session is still running",
  ]);

  // A Test run is hidden from the recent list, so it has no `lineage` and the
  // menu addresses its run directly.
  const menuAddress = lineage?.address ?? runAddress;
  const menuTarget: WorkflowContextMenuTarget | null = menuAddress
    ? {
        address: menuAddress,
        workflowName: lineage?.workflowName ?? workflow.workflowName,
        scope: "lineage",
        isFavorite: lineage?.isFavorite,
        schedule: lineage?.schedule,
        scheduleNextRunAt: lineage?.scheduleNextRunAt,
        scheduleLastMissedAt: lineage?.scheduleLastMissedAt,
        scheduleOnOtherHost: lineage?.scheduleOnOtherHost,
        runDirectory: lineage?.runDirectory,
        isExecuting: true,
        isTestRun,
      }
    : null;

  const openContextMenu = (
    x: number,
    y: number,
    opener: HTMLElement | null = null
  ) => {
    if (menuTarget) onOpenContextMenu?.(x, y, menuTarget, opener);
  };
  const longPressHandlers = useLongPress(
    onOpenContextMenu ? openContextMenu : undefined
  );

  return (
    /* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the non-focusable row container owns right-click/long-press gestures; native child controls remain focusable */
    <div
      {...longPressHandlers}
      onContextMenu={(event) => {
        event.preventDefault();
        openContextMenu(
          event.clientX,
          event.clientY,
          getContextMenuOpener(event.currentTarget, event.target)
        );
      }}
      role="listitem"
      aria-label={accessibleName}
      // Padding comes from `.workflow-row`, shared with the recent rows
      // below, so the two regions' columns line up.
      className={`running-workflow-item ${WORKFLOW_ROW_CONTAINER_CLASS} group text-sm transition-colors ${
        isCurrent
          ? "bg-list-active-bg text-list-active-fg font-semibold cy-dropdown-row-selected"
          : "text-dropdown-fg hover:bg-list-hover-bg hover:text-list-hover-fg cy-dropdown-row"
      }`}
      title={workflow.filePath}
    >
      <WorkflowRowLayout
        tier={tier}
        onClick={onClick}
        // Deliberately excludes the run time — it ticks every second, and an
        // accessible name that changes on a timer re-announces the row.
        ariaLabel={accessibleName}
        harness={
          workflow.harness && (
            <HarnessIcon harnessId={workflow.harness} size={14} />
          )
        }
        harnessTitle={
          workflow.harness ? getHarnessDisplayName(workflow.harness) : undefined
        }
        label={<span className="text-sm">{workflow.workflowName}</span>}
        count={
          showStepProgress ? workflowStepProgressLabel(workflow) : undefined
        }
        // The live instance's own projection only — never the lineage's
        // last-persisted snapshot, which can still name a worktree this run
        // stopped using (e.g. the workflow was reconfigured to "none" and
        // resumed on main): a running row must show where this run is
        // actually executing right now, not history.
        worktree={workflow.worktree}
        glyph={
          hasActiveTerminal && (
            <Icon
              name="terminal"
              title="Terminal session is still running"
              aria-label="Terminal session is still running"
            />
          )
        }
        badge={
          <>
            <ExecutionStateBadge
              state={executionState}
              isNarrow={isCompactRow(tier)}
            />
            {attentionBadge}
          </>
        }
        usage={
          hasWorkflowTokenUsage(workflow.tokenTotals) ? (
            <WorkflowTokenUsage totals={workflow.tokenTotals} />
          ) : undefined
        }
        duration={<RunDuration {...liveRunDuration(workflow)} />}
        metaBadge={
          kind || workflow.externalOwner != null ? (
            <span className="inline-flex items-center gap-1">
              {kind && (
                <RowMetaChip title={kind.title} icon={kind.icon}>
                  {kind.label}
                </RowMetaChip>
              )}
              {workflow.externalOwner != null && (
                <RowMetaChip
                  title={getExternalReadOnlyLabel(workflow.externalOwner)}
                >
                  {getExternalOwnerBadgeLabel(workflow.externalOwner)}
                </RowMetaChip>
              )}
            </span>
          ) : undefined
        }
      />

      {/* Run indicator — same position as the recent rows', so a running
        lineage's earlier runs stay one click away. */}
      <RunIndicatorCell
        runNav={runNav}
        workflowName={workflow.workflowName}
        onDrill={onDrillIntoRuns}
      />

      <WorkflowRowTrailing>
        {/* Action buttons — pause/stop for locally-owned workflows only; an
          externally-owned row shows its ownership badge in the meta line
          instead (see WorkflowRowLayout's `metaBadge`) and has no local
          controls to offer here. */}
        <RowActionRail>
          {/* A Test run is started from its inline workflow, never on a
            schedule. */}
          {!isTestRun && !isLoneChild && (
            <ScheduleRowActionButton
              schedule={lineage?.schedule}
              scheduleNextRunAt={lineage?.scheduleNextRunAt}
              onOpen={(opener) => {
                if (menuTarget) onEditSchedule?.(menuTarget, opener);
              }}
            />
          )}
          {workflow.externalOwner == null &&
            !isLoneChild &&
            (isRunning || isPausing || isPaused) && (
              <>
                {isRunning ? (
                  <RowActionButton
                    icon="debug-pause"
                    title="Pause"
                    onClick={onPause}
                    toneClassName="text-description-fg hover:text-foreground"
                  />
                ) : isPausing ? (
                  <RowActionButton
                    icon="debug-continue"
                    title="Cancel pause"
                    onClick={onCancelPause}
                    toneClassName="text-description-fg hover:text-foreground"
                  />
                ) : (
                  <RowActionButton
                    icon="debug-continue"
                    title="Continue"
                    onClick={onResume}
                    toneClassName="text-description-fg hover:text-foreground"
                  />
                )}
                <RowActionButton
                  icon="debug-stop"
                  title="Stop"
                  onClick={onStop}
                  toneClassName="text-description-fg hover:text-error-fg"
                />
              </>
            )}
        </RowActionRail>
      </WorkflowRowTrailing>
    </div>
  );
};
