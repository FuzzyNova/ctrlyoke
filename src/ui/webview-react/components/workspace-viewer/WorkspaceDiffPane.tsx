import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { ExpandCollapseAllDiffsButton } from "@components/shared";
import {
  DiffFileList,
  type DiffFileGroup,
  type DiffFileListHandle,
  fromDiffKind,
  OpenFileButton,
} from "@components/diff";
import { DiffFileHistoryList } from "@components/diff/DiffFileHistoryList";
import { DiffRefDiffList } from "@components/diff/DiffRefDiffList";
import {
  usePagedGitRefDiff,
  type PagedGitRefDiffPageRequest,
} from "@hooks/usePagedGitRefDiff";
import { downloadBlob } from "@utils/download";
import {
  hostedErrorMessage,
  workspaceGitRefDiffDownload,
  workspaceWorktreeDiffPage,
} from "@utils/hostedApi";
import {
  DIFF_PAYLOAD_KINDS,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import { notifyUser } from "@utils/notifyUser";
import type { DiffFileCardProps } from "@components/diff/DiffFileCard";
import {
  mergeNonTextDiffEntries,
  type ParsedDiffFile,
} from "@utils/rdvAdapter";
import { Icon } from "../shared/Icon";
import {
  DiffBackButton,
  WorkspaceDiffRefHeader,
} from "./WorkspaceDiffRefHeader";

interface WorkspaceDiffPaneProps {
  /**
   * Shows a Back button (the mobile layout, where the diff covers the file
   * list). It sits in the commit header's row when there is one, and in a
   * row of its own otherwise. File history has its own Back.
   */
  onBack?: () => void;
}

export const WorkspaceDiffPane: React.FC<WorkspaceDiffPaneProps> = ({
  onBack,
}) => {
  const selectedDiffPath = useWorkspaceViewerStore((s) => s.selectedDiffPath);
  const diffOldContent = useWorkspaceViewerStore((s) => s.diffOldContent);
  const diffNewContent = useWorkspaceViewerStore((s) => s.diffNewContent);
  const diffLanguage = useWorkspaceViewerStore((s) => s.diffLanguage);
  const diffLoading = useWorkspaceViewerStore((s) => s.diffLoading);
  const diffFiles = useWorkspaceViewerStore((s) => s.diffFiles);
  const diffNonTextEntries = useWorkspaceViewerStore(
    (s) => s.diffNonTextEntries
  );
  const diffRefLabel = useWorkspaceViewerStore((s) => s.diffRefLabel);
  const diffCommitInfo = useWorkspaceViewerStore((s) => s.diffCommitInfo);
  const selectedRepoId = useWorkspaceViewerStore((s) => s.selectedRepoId);
  const diffRefLoading = useWorkspaceViewerStore((s) => s.diffRefLoading);
  const diffRef = useWorkspaceViewerStore((s) => s.diffRef);
  const worktreeDiffRequest = useWorkspaceViewerStore(
    (s) => s.worktreeDiffRequest
  );
  const diffKind = useWorkspaceViewerStore((s) => s.diffKind);
  const diffPayloadKind = useWorkspaceViewerStore((s) => s.diffPayloadKind);
  const diffMedia = useWorkspaceViewerStore((s) => s.diffMedia);
  const fileHistoryPath = useWorkspaceViewerStore((s) => s.fileHistoryPath);
  const fileHistoryRepoId = useWorkspaceViewerStore((s) => s.fileHistoryRepoId);
  const fileHistoryActive = useWorkspaceViewerStore((s) => s.fileHistoryActive);
  const closeFileHistoryView = useWorkspaceViewerStore(
    (s) => s.closeFileHistoryView
  );
  const setMobileDiffVisible = useWorkspaceViewerStore(
    (s) => s.setMobileDiffVisible
  );

  const [downloading, setDownloading] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const diffFileListRef = useRef<DiffFileListHandle>(null);
  const [commitDiffsCollapsed, setCommitDiffsCollapsed] = useState(false);
  const [commitDiffResetVersion, setCommitDiffResetVersion] = useState(0);
  const [commitDetailsExpanded, setCommitDetailsExpanded] = useState(false);
  // History diffs are fetched one commit at a time, so they start collapsed.
  const [historyDiffsCollapsed, setHistoryDiffsCollapsed] = useState(true);
  const [historyDiffResetVersion, setHistoryDiffResetVersion] = useState(0);

  const visibleFiles = useMemo(
    () => mergeNonTextDiffEntries(diffFiles ?? [], diffNonTextEntries),
    [diffFiles, diffNonTextEntries]
  );

  const sourceForParsedFile = useCallback(
    (file: ParsedDiffFile): DiffFileCardProps["source"] => {
      switch (file.payloadKind) {
        case DIFF_PAYLOAD_KINDS.MEDIA:
          return { kind: DIFF_PAYLOAD_KINDS.MEDIA, media: file.media! };
        case DIFF_PAYLOAD_KINDS.BINARY:
          return { kind: "binary" };
        case DIFF_PAYLOAD_KINDS.TOO_LARGE:
          return { kind: DIFF_PAYLOAD_KINDS.TOO_LARGE };
        default:
          return {
            kind: "hunks",
            hunks: file.hunks,
            diffType: file.diffType,
          };
      }
    },
    []
  );

  const commitGroups = useMemo<DiffFileGroup[]>(
    () => [
      {
        key: "workspace-commit",
        files: visibleFiles.map((file) => ({
          key: file.path,
          path: file.path,
          oldPath: file.oldPath,
          changeType: file.changeType,
          language: file.language,
          source: sourceForParsedFile(file),
          headerActions: <OpenFileButton path={file.path} />,
        })),
      },
    ],
    [sourceForParsedFile, visibleFiles]
  );

  const fetchWorktreeDiffPage = useCallback(
    (request: PagedGitRefDiffPageRequest, _signal?: AbortSignal) => {
      if (!worktreeDiffRequest) {
        throw new Error("Worktree diff request is no longer active");
      }
      return workspaceWorktreeDiffPage(
        worktreeDiffRequest.sourceCheckoutRoot,
        worktreeDiffRequest.baseCommit,
        worktreeDiffRequest.branchName,
        request.offset,
        request.pageSize,
        request.diffId
      );
    },
    [worktreeDiffRequest]
  );
  const activeDiffRef = diffRef ?? (worktreeDiffRequest ? "worktree" : "");
  const pagedGitRefDiff = usePagedGitRefDiff({
    ref: worktreeDiffRequest
      ? `worktree:${JSON.stringify(worktreeDiffRequest)}`
      : (diffRef ?? ""),
    repo: selectedRepoId ?? undefined,
    enabled: diffRef !== null || worktreeDiffRequest !== null,
    fetchPage: worktreeDiffRequest ? fetchWorktreeDiffPage : undefined,
  });
  const activeDiffLabel = worktreeDiffRequest
    ? `Branch ${worktreeDiffRequest.branchName}`
    : pagedGitRefDiff.refLabel;

  const sourceForSingleFile = useMemo((): DiffFileCardProps["source"] => {
    switch (diffPayloadKind) {
      case DIFF_PAYLOAD_KINDS.MEDIA:
        return { kind: DIFF_PAYLOAD_KINDS.MEDIA, media: diffMedia! };
      case DIFF_PAYLOAD_KINDS.BINARY:
        return { kind: "binary" };
      case DIFF_PAYLOAD_KINDS.TOO_LARGE:
        return { kind: DIFF_PAYLOAD_KINDS.TOO_LARGE };
      default:
        return {
          kind: "content",
          oldContent: diffOldContent,
          newContent: diffNewContent,
        };
    }
  }, [diffMedia, diffNewContent, diffOldContent, diffPayloadKind]);
  const singleFileGroups = useMemo<DiffFileGroup[]>(
    () =>
      selectedDiffPath
        ? [
            {
              key: "workspace-working-tree",
              files: [
                {
                  key: selectedDiffPath,
                  path: selectedDiffPath,
                  changeType: fromDiffKind(diffKind ?? "modified"),
                  language: diffLanguage,
                  source: sourceForSingleFile,
                  headerActions: <OpenFileButton path={selectedDiffPath} />,
                },
              ],
            },
          ]
        : [],
    [diffKind, diffLanguage, selectedDiffPath, sourceForSingleFile]
  );

  useEffect(() => {
    setCommitDetailsExpanded(false);
  }, [diffRef, diffRefLabel]);

  const handleExpandAllDiffs = useCallback(() => {
    diffFileListRef.current?.prepareGlobalLayoutChange();
    setCommitDiffsCollapsed(false);
    setCommitDiffResetVersion((version) => version + 1);
  }, []);

  const handleCollapseAllDiffs = useCallback(() => {
    diffFileListRef.current?.prepareGlobalLayoutChange();
    setCommitDiffsCollapsed(true);
    setCommitDiffResetVersion((version) => version + 1);
  }, []);

  const handleExpandAllHistoryDiffs = useCallback(() => {
    diffFileListRef.current?.prepareGlobalLayoutChange();
    setHistoryDiffsCollapsed(false);
    setHistoryDiffResetVersion((version) => version + 1);
  }, []);

  const handleCollapseAllHistoryDiffs = useCallback(() => {
    diffFileListRef.current?.prepareGlobalLayoutChange();
    setHistoryDiffsCollapsed(true);
    setHistoryDiffResetVersion((version) => version + 1);
  }, []);

  const handleDownload = useCallback(async () => {
    const refLabel = diffRef ? pagedGitRefDiff.refLabel : diffRefLabel;
    const activeCommitInfo = diffRef
      ? pagedGitRefDiff.commitInfo
      : diffCommitInfo;
    if (!refLabel) return;
    setDownloading(true);
    try {
      // Reconstruct the ref from the label to avoid storing it separately.
      let ref: string;
      if (refLabel === "Working Tree Changes") ref = "~diff";
      else if (refLabel === "Staged Changes") ref = "~staged";
      else if (refLabel.startsWith("Stash #"))
        ref = `~stash:${refLabel.slice("Stash #".length)}`;
      else {
        // "Commit abc1234" — the ref-diff response carries the full hash, so
        // downloads remain correct even when that commit is outside the
        // virtualized history window.
        const shortHash = refLabel.replace("Commit ", "");
        const fullHash = activeCommitInfo?.hash ?? shortHash;
        ref = `~${fullHash}`;
      }
      const blob = await workspaceGitRefDiffDownload(
        ref,
        selectedRepoId ?? undefined
      );
      const safeName = refLabel.replace(/[^a-z0-9_]/gi, "-").toLowerCase();
      downloadBlob(`ctrlyoke-${safeName}.diff`, blob);
    } catch (error) {
      notifyUser(
        "Failed to download diff",
        USER_FEEDBACK_SEVERITY.ERROR,
        hostedErrorMessage(error)
      );
    } finally {
      setDownloading(false);
    }
  }, [
    diffCommitInfo,
    diffRef,
    diffRefLabel,
    pagedGitRefDiff.commitInfo,
    pagedGitRefDiff.refLabel,
    selectedRepoId,
  ]);
  const handleDownloadClick = useCallback(() => {
    void handleDownload();
  }, [handleDownload]);
  const toggleCommitDetails = useCallback(() => {
    setCommitDetailsExpanded((expanded) => !expanded);
  }, []);

  const handleFileHistoryBack = useCallback(() => {
    closeFileHistoryView();
    setMobileDiffVisible(false);
  }, [closeFileHistoryView, setMobileDiffVisible]);

  // The viewer's title bar names the ref diff on screen (WorkspaceViewerHeader
  // reads it back), so this header row holds only its buttons. Mirrors the
  // branch order of the render below.
  const refDiffActive = diffRef !== null || worktreeDiffRequest !== null;
  const titleSource =
    fileHistoryActive && fileHistoryPath
      ? null
      : refDiffActive
        ? pagedGitRefDiff.initialLoading
          ? null
          : { label: activeDiffLabel, fileCount: pagedGitRefDiff.totalCount }
        : !diffRefLoading && diffFiles !== null
          ? { label: diffRefLabel, fileCount: visibleFiles.length }
          : null;
  const titleLabel = titleSource?.label ?? null;
  const titleFileCount = titleSource?.fileCount ?? 0;
  const setDiffTitle = useWorkspaceViewerStore((s) => s.setDiffTitle);
  useEffect(() => {
    setDiffTitle(
      titleLabel ? { label: titleLabel, fileCount: titleFileCount } : null
    );
  }, [setDiffTitle, titleLabel, titleFileCount]);
  useEffect(() => () => setDiffTitle(null), [setDiffTitle]);

  const withBackRow = (content: React.ReactElement): React.ReactElement =>
    onBack ? (
      <div className="flex h-full flex-col overflow-hidden">
        <div className="cy-touch-toolbar flex items-center px-3 py-1.5 border-b border-panel-border shrink-0">
          <DiffBackButton onClick={onBack} />
        </div>
        <div className="min-h-0 flex-1">{content}</div>
      </div>
    ) : (
      content
    );

  if (fileHistoryActive && fileHistoryPath) {
    return (
      <div className="flex flex-col h-full overflow-hidden">
        <div className="cy-touch-toolbar flex items-center gap-2 px-3 py-1.5 border-b border-panel-border shrink-0">
          <DiffBackButton
            onClick={handleFileHistoryBack}
            ariaLabel="Back to source control files"
          />
          {/* The viewer's title bar names the file. */}
          <span className="flex-1" />
          <ExpandCollapseAllDiffsButton
            anyDiffCollapsed={historyDiffsCollapsed}
            onExpand={handleExpandAllHistoryDiffs}
            onCollapse={handleCollapseAllHistoryDiffs}
          />
        </div>
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-auto px-3 py-2"
        >
          <DiffFileHistoryList
            ref={diffFileListRef}
            path={fileHistoryPath}
            repo={fileHistoryRepoId ?? undefined}
            command={{
              version: historyDiffResetVersion,
              collapsed: historyDiffsCollapsed,
            }}
            scrollContainerRef={scrollContainerRef}
          />
        </div>
      </div>
    );
  }

  // ── Multi-file git-ref diff mode ──────────────────────────────────────────

  if (
    (diffRef !== null || worktreeDiffRequest !== null) &&
    pagedGitRefDiff.initialLoading
  ) {
    return withBackRow(
      <div className="flex items-center justify-center h-full gap-2 text-editor-fg opacity-50">
        <Icon name="loading" className="animate-spin" />
        <span className="text-sm">Loading diff…</span>
      </div>
    );
  }

  if (diffRef !== null || worktreeDiffRequest !== null) {
    return (
      <div className="flex flex-col h-full overflow-hidden">
        <WorkspaceDiffRefHeader
          fileCount={pagedGitRefDiff.totalCount}
          anyDiffCollapsed={commitDiffsCollapsed}
          onExpandAll={handleExpandAllDiffs}
          onCollapseAll={handleCollapseAllDiffs}
          onDownload={diffRef !== null ? handleDownloadClick : undefined}
          downloading={downloading}
          commitInfo={pagedGitRefDiff.commitInfo}
          commitDetailsExpanded={commitDetailsExpanded}
          onToggleCommitDetails={toggleCommitDetails}
          onBack={onBack}
        />

        {/* File list */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-auto px-3 py-2"
        >
          <DiffRefDiffList
            ref={diffFileListRef}
            gitRef={activeDiffRef}
            repo={selectedRepoId ?? undefined}
            controller={pagedGitRefDiff}
            command={{
              version: commitDiffResetVersion,
              collapsed: commitDiffsCollapsed,
            }}
            scrollContainerRef={scrollContainerRef}
          />
        </div>
      </div>
    );
  }

  if (diffRefLoading) {
    return withBackRow(
      <div className="flex items-center justify-center h-full gap-2 text-editor-fg opacity-50">
        <Icon name="loading" className="animate-spin" />
        <span className="text-sm">Loading diff…</span>
      </div>
    );
  }

  if (diffFiles !== null) {
    return (
      <div className="flex flex-col h-full overflow-hidden">
        <WorkspaceDiffRefHeader
          fileCount={visibleFiles.length}
          anyDiffCollapsed={commitDiffsCollapsed}
          onExpandAll={handleExpandAllDiffs}
          onCollapseAll={handleCollapseAllDiffs}
          onDownload={handleDownloadClick}
          downloading={downloading}
          commitInfo={diffCommitInfo}
          commitDetailsExpanded={commitDetailsExpanded}
          onToggleCommitDetails={toggleCommitDetails}
          onBack={onBack}
        />

        {/* File list */}
        <div
          ref={scrollContainerRef}
          className="flex-1 overflow-auto px-3 py-2"
        >
          <DiffFileList
            ref={diffFileListRef}
            groups={commitGroups}
            emptyMessage="No text changes to display"
            command={{
              version: commitDiffResetVersion,
              collapsed: commitDiffsCollapsed,
            }}
            scrollContainerRef={scrollContainerRef}
          />
        </div>
      </div>
    );
  }

  // ── Single-file working-tree diff mode (existing) ─────────────────────────

  if (!selectedDiffPath) {
    return withBackRow(
      <div className="flex items-center justify-center h-full text-editor-fg opacity-40 select-none">
        <p className="text-sm">Select a file to see its diff</p>
      </div>
    );
  }

  if (diffLoading) {
    return withBackRow(
      <div className="flex items-center justify-center h-full gap-2 text-editor-fg opacity-50">
        <Icon name="loading" className="animate-spin" />
        <span className="text-sm">Loading diff…</span>
      </div>
    );
  }

  return withBackRow(
    <div ref={scrollContainerRef} className="h-full overflow-auto px-3 py-2">
      <DiffFileList
        ref={diffFileListRef}
        groups={singleFileGroups}
        emptyMessage="No text changes to display"
        command={{
          version: commitDiffResetVersion,
          collapsed: commitDiffsCollapsed,
        }}
        scrollContainerRef={scrollContainerRef}
      />
    </div>
  );
};
