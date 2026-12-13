import React from "react";
import type { WorkspaceCommitInfo } from "@root/types/HostedWorkspaceViewerTypes";
import { ExpandCollapseAllDiffsButton } from "@components/shared";
import { reflowCommitBody } from "@utils/commitMessageReflow";
import { Icon } from "../shared/Icon";

interface WorkspaceDiffRefHeaderProps {
  fileCount: number;
  anyDiffCollapsed: boolean;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  /** Omit to hide Download (a worktree diff has no downloadable ref). */
  onDownload?: () => void;
  downloading: boolean;
  commitInfo: WorkspaceCommitInfo | null;
  commitDetailsExpanded: boolean;
  onToggleCommitDetails: () => void;
  /** Puts a Back button at the start of the row (the mobile layout). */
  onBack?: () => void;
}

interface DiffBackButtonProps {
  onClick: () => void;
  ariaLabel?: string;
}

/** The Back button of the mobile diff views. */
export const DiffBackButton: React.FC<DiffBackButtonProps> = ({
  onClick,
  ariaLabel = "Back to source control",
}) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={ariaLabel}
    title="Back"
    className="flex shrink-0 items-center gap-1 text-sm text-editor-fg hover:opacity-80 transition-opacity"
  >
    <Icon name="arrow-left" />
    <span>Back</span>
  </button>
);

/**
 * The banner above a multi-file diff in Source Control: Back on mobile, the
 * expand/collapse-all and Download buttons, and the commit's
 * collapsible message and metadata. On a touchscreen the banner is a touch
 * toolbar, and the commit message reads one size larger than the rest of
 * the viewer's text.
 *
 * Expanded, the subject wraps instead of truncating, and the details take at
 * most 40% of the pane and scroll on their own, so a long message can never
 * cover the diff below. (The details stay outside the diff's scroll
 * container: the diff lists virtualize against it, and content above them
 * would offset every row.)
 */
export const WorkspaceDiffRefHeader: React.FC<WorkspaceDiffRefHeaderProps> = ({
  fileCount,
  anyDiffCollapsed,
  onExpandAll,
  onCollapseAll,
  onDownload,
  downloading,
  commitInfo,
  commitDetailsExpanded,
  onToggleCommitDetails,
  onBack,
}) => (
  <>
    <div className="cy-touch-toolbar flex items-center justify-between gap-2 px-3 py-1.5 border-b border-panel-border shrink-0">
      <div className="flex items-center gap-2 min-w-0">
        {onBack && <DiffBackButton onClick={onBack} />}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {fileCount > 0 && (
          <ExpandCollapseAllDiffsButton
            anyDiffCollapsed={anyDiffCollapsed}
            onExpand={onExpandAll}
            onCollapse={onCollapseAll}
          />
        )}
        {onDownload && (
          <button
            onClick={onDownload}
            disabled={downloading}
            className="icon-btn px-1 py-1"
            title="Download as .diff file"
            aria-label="Download"
          >
            <Icon
              name={downloading ? "loading" : "cloud-download"}
              className={`codicon-lg${downloading ? " animate-spin" : ""}`}
            />
          </button>
        )}
      </div>
    </div>

    {commitInfo && (
      <div
        className={`border-b border-panel-border shrink-0 ${
          commitDetailsExpanded ? "flex max-h-[40%] min-h-0 flex-col" : ""
        }`}
      >
        <button
          onClick={onToggleCommitDetails}
          aria-label="Toggle commit details"
          className="flex w-full shrink-0 items-center gap-1.5 px-3 py-1.5 text-left text-xs text-editor-fg hover:bg-list-hover-bg transition-colors pointer-coarse:min-h-(--cy-touch-target) pointer-coarse:text-sm"
          title={
            commitDetailsExpanded
              ? "Hide commit details"
              : "Show commit details"
          }
        >
          <Icon
            name="chevron-right"
            className={`text-xs shrink-0 transition-transform duration-150 ${commitDetailsExpanded ? "rotate-90" : ""}`}
          />
          <span
            className={`min-w-0 font-medium ${
              commitDetailsExpanded ? "wrap-break-word" : "truncate"
            }`}
          >
            {commitInfo.subject}
          </span>
        </button>
        {commitDetailsExpanded && (
          <div
            data-testid="commit-details-body"
            className="min-h-0 overflow-y-auto px-3 pb-2 pl-7 text-xs text-editor-fg pointer-coarse:text-sm"
          >
            {commitInfo.body && (
              <p className="whitespace-pre-wrap opacity-80 mb-2">
                {reflowCommitBody(commitInfo.body)}
              </p>
            )}
            <div className="opacity-50 font-mono text-xxs space-y-0.5">
              <div>
                {commitInfo.author} &lt;{commitInfo.authorEmail}&gt;
              </div>
              <div>
                {commitInfo.date} ({commitInfo.relativeDate})
              </div>
              <div>{commitInfo.hash}</div>
            </div>
          </div>
        )}
      </div>
    )}
  </>
);
