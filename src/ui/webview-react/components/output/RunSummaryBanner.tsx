import React, { useCallback, useEffect, useState } from "react";
import { ExecutionStateBadge } from "@components/shared/ExecutionStateBadge";
import {
  MESSAGE_TYPES,
  EXECUTION_STATES,
  WORKTREE_BRANCH_STATES,
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_LANDING_OUTCOMES,
  WORKTREE_MODES,
  DASHBOARD_HOST_CAPABILITIES,
} from "@root/types/DashboardConstants";
import {
  WorkflowTokenUsage,
  hasWorkflowTokenUsage,
} from "@components/workflow/WorkflowTokenUsage";
import {
  RunDuration,
  type RunDurationValue,
} from "@components/workflow/RunDuration";
import { formatDuration } from "@utils/time";
import { writeClipboardText } from "@utils/clipboard";
import type { ExecutionState } from "@root/types/DashboardConstants";
import { RUN_IMPORT_SOURCE_KINDS } from "@root/types/RunBundleTypes";
import type {
  WorktreeRunProjection,
  WorkflowViewAddress,
  WorkflowTokenTotals,
  WorkflowStopReason,
  WorkflowPauseReason,
  WorkspaceWorktreeOwnership,
  RunEndReason,
} from "@root/types/CtrlYokeTypes";
import {
  formatRelativeWorktreePath,
  formatWorktreeOutcome,
  type WorktreeOutcomeSeverity,
} from "@root/utils/formatWorktreeOutcome";
import { RUN_END_REASON_LABELS } from "@root/utils/RunEndReasonDerivation";
import { sendMessage } from "@messaging/sendMessage";
import { worktreeSwitchNotice } from "@root/utils/WorktreeSwitchNotice";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { Icon } from "../shared/Icon";
import { PinToggleButton } from "../shared/PinToggleButton";
import { LiveDot } from "../shared/LiveDot";
import {
  ImportedOriginBadge,
  importedOriginAccessibleName,
} from "../shared/ImportedOriginBadge";
import type { WorkflowLineageDescriptor } from "@root/types/CtrlYokeTypes";

/** Bordered pill styling shared by the worktree row's action buttons, so two adjacent buttons never read as one run-together label. */
const WORKTREE_BUTTON_CLASS =
  "rounded-sm border border-widget-border px-1.5 py-0.5 text-xs leading-none text-link-fg hover:bg-list-hover-bg focus:outline-hidden whitespace-nowrap";

const OUTCOME_TONE: Record<
  WorktreeOutcomeSeverity,
  { icon: string; className: string }
> = {
  success: { icon: "codicon-check", className: "text-indicator-success" },
  warning: { icon: "codicon-warning", className: "text-warning-fg" },
  error: { icon: "codicon-error", className: "text-indicator-error" },
};

/** The run identity/status data the banner displays — sourced from whichever run is currently displayed, live or historical. */
export interface RunBannerData {
  runId: number;
  startedAt: number;
  executionState: ExecutionState;
  stopReason?: WorkflowStopReason;
  pauseReason?: WorkflowPauseReason;
  /** Why the run ended and how to resume it; derived on the extension side. */
  endReason?: RunEndReason;
  tokenTotals?: WorkflowTokenTotals;
  /** The run's active time; ticking while it is the live run. */
  duration?: RunDurationValue;
  /** Persisted projection from the displayed run's `_runtime.worktree`. */
  worktree?: WorktreeRunProjection;
  address?: Extract<WorkflowViewAddress, { kind: "run" }>;
  importedFrom?: WorkflowLineageDescriptor["importedFrom"];
}

/**
 * Managed runs lose filesystem undo when their directory goes away, not when they
 * settle — a `keep: true` run settles with its checkout still present and stays
 * undoable. Mirrors the backend guard in `UndoRedoCoordinator`.
 */
export function isManagedWorktreeUndoUnavailable(
  worktree: WorktreeRunProjection | undefined
): boolean {
  return (
    worktree?.mode === WORKTREE_MODES.MANAGED &&
    worktree.directoryState !== WORKTREE_DIRECTORY_STATES.PRESENT
  );
}

function formatDirectoryState(worktree: WorktreeRunProjection): string {
  switch (worktree.directoryState) {
    case WORKTREE_DIRECTORY_STATES.REMOVED:
      return " (removed)";
    case WORKTREE_DIRECTORY_STATES.MISSING:
      return " (missing)";
    case WORKTREE_DIRECTORY_STATES.REMOVE_FAILED:
      return " (removal failed)";
    default:
      return "";
  }
}

export interface RunSummaryBannerProps extends RunBannerData {
  /** Fixed to the top of the scroll container instead of scrolling with content. */
  isPinned: boolean;
  onTogglePinned: () => void;
  /** True while browsing history and a different run is executing live. */
  showBackToLive: boolean;
  onBackToLive?: () => void;
  /** Root element, measured by the pane to offset sticky content below it. */
  containerRef?: React.Ref<HTMLDivElement>;
}

export const WorkspaceWorktreeOwnershipBanner: React.FC<{
  ownership: WorkspaceWorktreeOwnership;
}> = ({ ownership }) => (
  <div className="flex items-center gap-1 px-3 py-1.5 text-(length:--cy-output-font-size-sm) text-description-fg bg-editor-bg border-b border-widget-border">
    <Icon name="worktree-compact" />
    <span>
      This is branch <code className="font-mono">{ownership.branchName}</code>,
      owned by <code className="font-mono">{ownership.sourceCheckoutRoot}</code>
    </span>
  </div>
);

/**
 * Always-visible run identity strip at the top of the output pane — run
 * number, start date, execution state, and (when available) the run's
 * token/cost totals. Replaces the header's cramped centered usage display
 * (see OutputSectionHeader) and the history-only banner it grew out of:
 * this one renders for live runs too, not just while browsing history.
 */
export const RunSummaryBanner: React.FC<RunSummaryBannerProps> = ({
  runId,
  startedAt,
  executionState,
  stopReason,
  pauseReason,
  endReason,
  tokenTotals,
  duration,
  worktree,
  address,
  importedFrom,
  isPinned,
  onTogglePinned,
  showBackToLive,
  onBackToLive,
  containerRef,
}) => {
  const worktreeOutcome = worktree
    ? formatWorktreeOutcome(worktree)
    : undefined;
  const switchNotice = worktreeSwitchNotice(worktree);
  const [copiedBranch, setCopiedBranch] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const canOpenWorktree = useUiStore((state) =>
    state.hostCapabilities.includes(
      DASHBOARD_HOST_CAPABILITIES.openFolderWindow
    )
  );
  const canOpenGitDiff = useUiStore((state) =>
    state.hostCapabilities.includes(DASHBOARD_HOST_CAPABILITIES.openGitDiff)
  );
  const branchName = worktree?.branchName;

  const handleCopyBranch = useCallback(async () => {
    if (!branchName) return;
    try {
      await writeClipboardText(branchName);
    } catch {
      return;
    }
    setCopiedBranch(true);
    window.setTimeout(() => setCopiedBranch(false), 1200);
  }, [branchName]);

  const handleCopyPath = useCallback(async () => {
    if (!worktree?.worktreePath) return;
    try {
      await writeClipboardText(worktree.worktreePath);
    } catch {
      return;
    }
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1200);
  }, [worktree?.worktreePath]);

  const hasDiffButton = Boolean(worktree?.baseCommit && branchName);
  const hasOpenButton = Boolean(
    canOpenWorktree &&
    worktree?.baseCommit &&
    branchName &&
    worktree.directoryState === WORKTREE_DIRECTORY_STATES.PRESENT
  );
  const hasMergeButton = Boolean(
    address &&
    worktree?.baseCommit &&
    branchName &&
    worktree.mode === WORKTREE_MODES.MANAGED &&
    worktree.branchState === WORKTREE_BRANCH_STATES.PRESENT &&
    worktree.landingOutcome === WORKTREE_LANDING_OUTCOMES.LANDED
  );
  const hasWorktreeButtons =
    hasDiffButton || hasOpenButton || hasMergeButton || !canOpenWorktree;

  return (
    <div
      ref={containerRef}
      className={`flex flex-col gap-1 px-3 py-1.5 text-(length:--cy-output-font-size-sm) text-description-fg bg-editor-bg border-b border-widget-border shrink-0 ${
        isPinned ? "sticky top-0 z-header" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2 min-w-0">
        <span className="flex items-center gap-2 min-w-0">
          <span className="truncate min-w-0" data-testid="run-id-banner">
            Run {runId} &middot; {new Date(startedAt).toLocaleString()}
            {duration && (
              <>
                {" "}
                &middot; <RunDuration {...duration} />
              </>
            )}
          </span>
          <ExecutionStateBadge
            state={executionState}
            labelOverride={stopReason ? "Limit stop" : undefined}
            titleOverride={stopReason?.message}
          />
          {importedFrom?.kind === RUN_IMPORT_SOURCE_KINDS.RUN_BUNDLE && (
            <ImportedOriginBadge
              kind={RUN_IMPORT_SOURCE_KINDS.RUN_BUNDLE}
              description={importedOriginAccessibleName(importedFrom)}
            />
          )}
        </span>
        <span className="flex items-center gap-2 shrink-0">
          {hasWorkflowTokenUsage(tokenTotals) && (
            <WorkflowTokenUsage totals={tokenTotals} />
          )}
          {showBackToLive && onBackToLive && (
            <button
              type="button"
              onClick={onBackToLive}
              className="text-link-fg hover:underline focus:outline-hidden"
            >
              Back to Live <LiveDot className="align-middle" />
            </button>
          )}
          <PinToggleButton
            pinned={isPinned}
            onToggle={onTogglePinned}
            pinTooltip="Pin to top of output"
            unpinTooltip="Unpin (scrolls with output)"
            ariaLabel="Pin run summary"
          />
        </span>
      </div>
      {executionState === EXECUTION_STATES.PAUSED && pauseReason && (
        <PauseReason reason={pauseReason} />
      )}
      {stopReason && (
        <div
          className="text-warning-fg"
          data-testid="run-stop-reason"
          role="status"
        >
          {stopReason.message}
        </div>
      )}
      {endReason && isEndedWithoutCompleting(executionState) && (
        <EndReasonNotice reason={endReason} />
      )}
      {worktree && (
        <div className="flex min-w-0 flex-col gap-1 rounded-sm border border-widget-border px-2 py-1.5">
          {/* Worktree identity + merge/landing outcome — outcome wraps to its
              own row on narrow widths rather than truncating alongside it. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span
              className="min-w-0 truncate font-semibold text-foreground"
              title={`Worktree: ${worktree.worktreePath}`}
            >
              Worktree: {formatRelativeWorktreePath(worktree)}
              {formatDirectoryState(worktree)}
            </span>
            {worktreeOutcome && (
              <span
                className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap ${OUTCOME_TONE[worktreeOutcome.severity].className}`}
                title={worktreeOutcome.text}
              >
                <Icon
                  name={OUTCOME_TONE[worktreeOutcome.severity].icon}
                  className="text-xs"
                />
                {worktreeOutcome.text}
              </span>
            )}
          </div>

          {/* Branch name (what you copy for `git merge <branch>`) + actions,
              floated right as bordered buttons so two actions never read as
              one run-together label. Both sides wrap to their own row on
              narrow widths. */}
          {branchName && (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="flex min-w-0 shrink items-center gap-1">
                <span className="shrink-0">Branch:</span>
                <span className="min-w-0 truncate font-mono" title={branchName}>
                  {branchName}
                </span>
                <button
                  type="button"
                  onClick={handleCopyBranch}
                  title="Copy branch name"
                  aria-label="Copy branch name"
                  className="icon-btn shrink-0 py-0 px-1"
                >
                  <Icon
                    name={copiedBranch ? "codicon-check" : "codicon-copy"}
                  />
                </button>
              </span>
              {hasWorktreeButtons && (
                <span className="flex shrink-0 flex-wrap items-center gap-1">
                  {!canOpenWorktree && worktree.worktreePath && (
                    <button
                      type="button"
                      onClick={handleCopyPath}
                      title="Copy worktree path"
                      aria-label="Copy worktree path"
                      className={WORKTREE_BUTTON_CLASS}
                    >
                      <Icon
                        name={copiedPath ? "codicon-check" : "codicon-copy"}
                      />
                      {copiedPath ? "Copied" : "Copy path"}
                    </button>
                  )}
                  {hasDiffButton && (
                    <button
                      type="button"
                      onClick={() => {
                        const baseCommit = worktree.baseCommit;
                        if (!baseCommit) return;
                        if (!canOpenGitDiff) {
                          void useWorkspaceViewerStore
                            .getState()
                            .openToWorktreeDiff(
                              worktree.sourceCheckoutRoot,
                              baseCommit,
                              worktree.branchName
                            );
                        } else {
                          sendMessage(MESSAGE_TYPES.VIEW_WORKTREE_DIFF, {
                            sourceCheckoutRoot: worktree.sourceCheckoutRoot,
                            baseCommit,
                            branchName: worktree.branchName,
                          });
                        }
                      }}
                      title="View the recorded branch against its recorded base commit"
                      className={WORKTREE_BUTTON_CLASS}
                    >
                      View Diff
                    </button>
                  )}
                  {hasOpenButton && (
                    <button
                      type="button"
                      onClick={() =>
                        sendMessage(MESSAGE_TYPES.OPEN_WORKTREE, {
                          worktreePath: worktree.worktreePath,
                        })
                      }
                      title="Open the worktree in a new window"
                      aria-label="Open Worktree in New Window"
                      className={WORKTREE_BUTTON_CLASS}
                    >
                      Open Worktree
                    </button>
                  )}
                  {hasMergeButton && (
                    <button
                      type="button"
                      onClick={() =>
                        sendMessage(MESSAGE_TYPES.MERGE_WORKTREE, { address })
                      }
                      title="Merge the managed branch into the captured source checkout"
                      className={WORKTREE_BUTTON_CLASS}
                    >
                      Merge
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
          {switchNotice && (
            <div className="text-warning-fg" role="status">
              {switchNotice}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

function isEndedWithoutCompleting(state: ExecutionState): boolean {
  return state === EXECUTION_STATES.ERROR || state === EXECUTION_STATES.STOPPED;
}

/** The runnable command inside a next-step note, or undefined when it names none. */
export function runnableCommand(nextCommand: string): string | undefined {
  const match = /ctrlyoke [^\n]+$/.exec(nextCommand);
  return match ? match[0] : undefined;
}

/** Why a run ended and what to do next, as `ctrlyoke continue` would say it. */
function EndReasonNotice({ reason }: { reason: RunEndReason }) {
  const [copied, setCopied] = useState(false);
  const command = runnableCommand(reason.nextCommand);
  const handleCopy = useCallback(async () => {
    if (!command) return;
    try {
      await writeClipboardText(command);
    } catch {
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }, [command]);
  const label = RUN_END_REASON_LABELS[reason.kind];
  return (
    <div
      className="flex min-w-0 flex-col gap-0.5"
      data-testid="run-end-reason"
      role="status"
    >
      <div className="min-w-0 truncate text-warning-fg" title={reason.message}>
        Ended: {label}
        {reason.resumeAt !== undefined && (
          <> &middot; resets {new Date(reason.resumeAt).toLocaleString()}</>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <span className="shrink-0">Next:</span>
        {command ? (
          <>
            <code
              className="min-w-0 truncate font-mono"
              title={reason.nextCommand}
            >
              {reason.nextCommand}
            </code>
            <button
              type="button"
              onClick={handleCopy}
              title="Copy the command"
              aria-label="Copy the command"
              className="icon-btn shrink-0 py-0 px-1"
            >
              <Icon name={copied ? "codicon-check" : "codicon-copy"} />
            </button>
          </>
        ) : (
          <span className="min-w-0 truncate" title={reason.nextCommand}>
            {reason.nextCommand}
          </span>
        )}
      </div>
    </div>
  );
}

function PauseReason({ reason }: { reason: WorkflowPauseReason }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (reason.resumeAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [reason.resumeAt]);
  return (
    <div
      className="text-warning-fg"
      data-testid="run-pause-reason"
      role="status"
    >
      <div>{reason.message}</div>
      {reason.resumeAt !== undefined && (
        <div>
          Resumes automatically in{" "}
          {formatDuration(Math.max(0, reason.resumeAt - now))}
        </div>
      )}
    </div>
  );
}
