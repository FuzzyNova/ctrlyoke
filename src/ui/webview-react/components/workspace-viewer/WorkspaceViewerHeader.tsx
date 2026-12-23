import React from "react";
import { useIsMobile } from "@hooks/useMediaQuery";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { ExitButton } from "../shared/ExitButton";
import {
  WORKSPACE_VIEWER_TABS,
  type WorkspaceViewerTab,
} from "@root/types/DashboardConstants";
import { Icon } from "../shared/Icon";
import {
  isOutsideWorkspaceViewerPath,
  toWorkspaceRelative,
} from "../shared/fileBrowserShared";

interface WorkspaceViewerHeaderProps {
  activeTab: WorkspaceViewerTab;
  onTabChange: (tab: WorkspaceViewerTab) => void;
  onClose: () => void;
  workspacePath?: string;
}

const getFileName = (filePath: string): string =>
  filePath.split(/[/\\]/).filter(Boolean).pop() ?? filePath;

const getWorkspaceFilePath = (
  workspaceName: string | null,
  filePath: string,
  workspacePath: string | undefined,
  external: boolean
): string => {
  const relative = toWorkspaceRelative(filePath, workspacePath);
  // A file outside the workspace is shown by its own absolute path.
  if (external || isOutsideWorkspaceViewerPath(relative)) return relative;
  return workspaceName ? `${workspaceName}/${relative}` : relative;
};

export const WorkspaceViewerHeader: React.FC<WorkspaceViewerHeaderProps> = ({
  activeTab,
  onTabChange,
  onClose,
  workspacePath,
}) => {
  const selectedFilePath = useWorkspaceViewerStore((s) => s.selectedFilePath);
  const selectedFileExternal = useWorkspaceViewerStore(
    (s) => s.selectedFileExternal
  );
  const fileDirty = useWorkspaceViewerStore((s) => s.fileDirty);
  const mobileEditorVisible = useWorkspaceViewerStore(
    (s) => s.mobileEditorVisible
  );
  const selectedDiffPath = useWorkspaceViewerStore((s) => s.selectedDiffPath);
  const mobileDiffVisible = useWorkspaceViewerStore((s) => s.mobileDiffVisible);
  const diffTitle = useWorkspaceViewerStore((s) => s.diffTitle);
  const fileHistoryActive = useWorkspaceViewerStore((s) => s.fileHistoryActive);
  const fileHistoryPath = useWorkspaceViewerStore((s) => s.fileHistoryPath);
  const isMobile = useIsMobile();

  const workspaceRootName = workspacePath
    ? (workspacePath.split(/[/\\]/).filter(Boolean).pop() ?? workspacePath)
    : null;
  const workspaceName = workspaceRootName ?? "ctrlyoke Workspace";
  const explorerFileVisible =
    activeTab === WORKSPACE_VIEWER_TABS.EXPLORER &&
    selectedFilePath !== null &&
    (!isMobile || mobileEditorVisible);
  // Source Control's diff pane decides what it shows, in this order: a
  // file's history, a multi-file ref diff (named through `diffTitle`), or one
  // file's working-tree diff.
  const diffPaneVisible =
    activeTab === WORKSPACE_VIEWER_TABS.SOURCE_CONTROL &&
    (!isMobile || mobileDiffVisible);
  const historyPath =
    diffPaneVisible && fileHistoryActive ? fileHistoryPath : null;
  const refTitle = diffPaneVisible && !historyPath ? diffTitle : null;
  const diffFileVisible =
    diffPaneVisible && !historyPath && !refTitle && selectedDiffPath !== null;
  const titleFilePath = explorerFileVisible
    ? selectedFilePath
    : diffFileVisible
      ? selectedDiffPath
      : historyPath;
  const showDirtyDot = explorerFileVisible && fileDirty;
  const title = historyPath
    ? `File History: ${getFileName(historyPath)}`
    : refTitle
      ? refTitle.label
      : titleFilePath
        ? getFileName(titleFilePath)
        : `Workspace: ${workspaceName}`;
  const titleIcon = historyPath
    ? "codicon-history"
    : refTitle
      ? "codicon-git-commit"
      : titleFilePath
        ? "codicon-file"
        : "codicon-project";
  const subtitle = refTitle
    ? refTitle.fileCount === 1
      ? "1 file"
      : `${refTitle.fileCount} files`
    : titleFilePath
      ? getWorkspaceFilePath(
          workspaceRootName,
          titleFilePath,
          workspacePath,
          explorerFileVisible && selectedFileExternal
        )
      : workspacePath;

  return (
    <div className="cy-touch-toolbar flex items-center px-3 py-1.5 border-b border-panel-border bg-sidebar-bg shrink-0">
      {/* Tab buttons — fixed left, never shrink */}
      <div className="flex items-center shrink-0" role="tablist">
        <button
          className={`cy-tab cy-tab-hc h-(--cy-section-header-button) ${activeTab === WORKSPACE_VIEWER_TABS.EXPLORER ? "cy-tab-active cy-tab-hc-selected" : "cy-tab-inactive"}`}
          onClick={() => onTabChange(WORKSPACE_VIEWER_TABS.EXPLORER)}
          aria-selected={activeTab === WORKSPACE_VIEWER_TABS.EXPLORER}
          aria-label="Explorer"
          role="tab"
          title="Explorer"
        >
          <Icon name="files" className="codicon-sm px-1 sm:px-0" />
          <span className="hidden sm:inline">Explorer</span>
        </button>
        <button
          className={`cy-tab cy-tab-hc h-(--cy-section-header-button) ${activeTab === WORKSPACE_VIEWER_TABS.SOURCE_CONTROL ? "cy-tab-active cy-tab-hc-selected" : "cy-tab-inactive"}`}
          onClick={() => onTabChange(WORKSPACE_VIEWER_TABS.SOURCE_CONTROL)}
          aria-selected={activeTab === WORKSPACE_VIEWER_TABS.SOURCE_CONTROL}
          aria-label="Source Control"
          role="tab"
          title="Source Control"
        >
          <Icon name="source-control" className="codicon-sm px-1 sm:px-0" />
          <span className="hidden sm:inline">Source Control</span>
        </button>
        <button
          className={`cy-tab cy-tab-hc h-(--cy-section-header-button) ${activeTab === WORKSPACE_VIEWER_TABS.SEARCH ? "cy-tab-active cy-tab-hc-selected" : "cy-tab-inactive"}`}
          onClick={() => onTabChange(WORKSPACE_VIEWER_TABS.SEARCH)}
          aria-selected={activeTab === WORKSPACE_VIEWER_TABS.SEARCH}
          aria-label="Search"
          role="tab"
          title="Search"
        >
          <Icon name="search" className="codicon-sm px-1 sm:px-0" />
          <span className="hidden sm:inline">Search</span>
        </button>
      </div>

      {/* Title — takes remaining space, truncates before touching side elements */}
      <div className="flex-1 min-w-0 flex flex-col items-center px-2 select-none pointer-events-none">
        <div className="flex items-center gap-1 text-sm font-medium text-editor-fg opacity-70 max-w-full min-w-0">
          <Icon name={titleIcon} className="codicon-sm shrink-0" />
          <span className="truncate" data-testid="workspace-name">
            {title}
          </span>
          {showDirtyDot && (
            <span
              className="text-(--status-warning) shrink-0"
              title="Unsaved changes"
            >
              ●
            </span>
          )}
        </div>
        {subtitle && (
          <span
            className="text-xs text-description-fg truncate w-full text-center"
            title={subtitle}
          >
            {subtitle}
          </span>
        )}
      </div>

      {/* Close button — fixed right, never shrink */}
      <ExitButton
        className="shrink-0"
        onClick={onClose}
        title="Close workspace viewer"
        aria-label="Close workspace viewer"
      />
    </div>
  );
};
