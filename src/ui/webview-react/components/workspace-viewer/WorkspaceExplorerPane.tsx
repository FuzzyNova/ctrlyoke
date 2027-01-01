import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import {
  HEADER_BUTTON_SIZES,
  SEPARATOR_VERTICAL,
  WORKSPACE_VIEWER_SIDE_PANEL_DEFAULT_SIZE,
  WORKSPACE_VIEWER_SIDE_PANEL_MAX_SIZE,
  WORKSPACE_VIEWER_SIDE_PANEL_MIN_SIZE,
} from "@/constants";
import { useUiStore } from "@store/uiStore";
import {
  selectFileAccessPending,
  useWorkspaceViewerStore,
} from "@store/workspaceViewerStore";
import {
  selectSettingWriteScope,
  useSettingsStore,
} from "@store/settingsStore";
import { useIsMobile } from "@hooks/useMediaQuery";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useWorkspaceEditorContextMenu } from "@hooks/useWorkspaceEditorContextMenu";
import { useWorkspaceExplorerContextMenu } from "@hooks/useWorkspaceExplorerContextMenu";
import {
  usePagedWorkspaceDirectory,
  workspaceDirectoryContentKey,
} from "@hooks/usePagedWorkspaceDirectory";
import {
  HOSTED_WORKSPACE_FILE_CHANGED_EVENT,
  MESSAGE_TYPES,
  WORKSPACE_VIEWER_TABS,
} from "@/types/messages";
import type {
  WorkspaceEntry,
  SourceControlFile,
  WorkspaceFileChangedMessage,
  WorkspaceFileResponse,
} from "@root/types/HostedWorkspaceViewerTypes";
import {
  HostedHttpError,
  workspaceFile,
  workspaceFileWatch,
  workspaceSaveFile,
  workspaceStatus,
  workspaceRawUrl,
} from "@utils/hostedApi";
import { VirtualizedPagedList } from "@components/shared";
import {
  SCM_IGNORED_COLOR_CLASS,
  SCM_KIND_COLOR_CLASS,
} from "@utils/scmStatus";
import { getLanguageFromPath } from "@utils/syntaxHighlighting";
import { MarkdownText } from "@components/output/MarkdownText";
import {
  WorkspaceFileEditor,
  type WorkspaceFileEditorHandle,
  type WorkspaceFileEditorPendingSelection,
} from "./WorkspaceFileEditor";
import {
  DirectoryPageFailureNotice,
  EntryRow,
  FILE_BROWSER_NARROW_THRESHOLD,
  FileBrowserSortHeader,
  renderBreadcrumb as renderBreadcrumbShared,
  isOutsideWorkspaceViewerPath,
  toForwardSlashPath,
  toWorkspaceRelative,
  viewerParentPath,
} from "../shared/fileBrowserShared";
import type { WorkspaceEntrySortKey } from "@root/types/HostedWorkspaceViewerTypes";
import { nextWorkspaceEntrySort } from "@utils/workspaceEntrySort";
import {
  CLIPBOARD_OPERATIONS,
  CTRLYOKE_FILE_KINDS,
  SCM_FILE_KINDS,
  WORKSPACE_ENTRY_KINDS,
} from "@root/types/DashboardConstants";
import { getCtrlYokeFileKind } from "@root/utils/WorkflowFileKind";
import { getPromptMarkdownText } from "@root/utils/MarkdownFrontmatter";
import { requestExternalFileAccess } from "@utils/externalFileAccess";
import { useAttachmentTokenCount } from "@hooks/useAttachmentTokenCount";
import { isTouchContextMenuEvent } from "@hooks/useLongPress";
import { Icon } from "../shared/Icon";
import { ButtonGroupButton } from "../shared/ButtonGroupButton";
import { WorkspaceLanguageReferencesBar } from "./WorkspaceLanguageReferencesPanel";
import { PromptTokenCount } from "../shared/PromptTokenCount";
import { workspaceEntryReference } from "@utils/workspaceEntryReference";

/**
 * Resolves the git-status text color class for an explorer entry, mirroring
 * VS Code's explorer gitDecoration coloring.
 * Ignored entries take priority. A directory with no status of its own falls
 * back to the aggregate status of its descendants; a mix of different kinds
 * is colored as modified (same as VS Code's folder decoration).
 */
function getEntryStatusColorClass(
  entry: WorkspaceEntry,
  sourceControlFiles: SourceControlFile[]
): string | undefined {
  if (entry.gitIgnored) return SCM_IGNORED_COLOR_CLASS;

  const ownStatus = sourceControlFiles.find((f) => f.path === entry.path);
  if (ownStatus && ownStatus.kind !== SCM_FILE_KINDS.DELETED) {
    return SCM_KIND_COLOR_CLASS[ownStatus.kind];
  }

  if (entry.kind !== WORKSPACE_ENTRY_KINDS.DIRECTORY) return undefined;

  const prefix = `${entry.path}/`;
  let aggregateKind: SourceControlFile["kind"] | undefined;
  for (const file of sourceControlFiles) {
    if (file.kind === SCM_FILE_KINDS.DELETED || !file.path.startsWith(prefix))
      continue;
    if (aggregateKind === undefined) {
      aggregateKind = file.kind;
    } else if (aggregateKind !== file.kind) {
      return SCM_KIND_COLOR_CLASS.modified;
    }
  }
  return aggregateKind ? SCM_KIND_COLOR_CLASS[aggregateKind] : undefined;
}

export const WorkspaceExplorerPane: React.FC = () => {
  const explorerPath = useWorkspaceViewerStore((s) => s.explorerPath);
  const setExplorerPath = useWorkspaceViewerStore((s) => s.setExplorerPath);
  const lastWorkspaceExplorerPath = useWorkspaceViewerStore(
    (s) => s.lastWorkspaceExplorerPath
  );
  const setLastWorkspaceExplorerPath = useWorkspaceViewerStore(
    (s) => s.setLastWorkspaceExplorerPath
  );
  const setActiveTab = useWorkspaceViewerStore((s) => s.setActiveTab);
  const openToDiff = useWorkspaceViewerStore((s) => s.openToDiff);
  const sourceControlFiles = useWorkspaceViewerStore(
    (s) => s.sourceControlFiles
  );
  const setSourceControlFiles = useWorkspaceViewerStore(
    (s) => s.setSourceControlFiles
  );
  const selectedFilePath = useWorkspaceViewerStore((s) => s.selectedFilePath);
  const viewerOpen = useWorkspaceViewerStore((s) => s.isOpen);
  const activeViewerTab = useWorkspaceViewerStore((s) => s.activeTab);
  const selectedFileExternal = useWorkspaceViewerStore(
    (s) => s.selectedFileExternal
  );
  const selectedFileParentListable = useWorkspaceViewerStore(
    (s) => s.selectedFileParentListable
  );
  const fileAccessPending = useWorkspaceViewerStore(selectFileAccessPending);
  const setSelectedFileAccess = useWorkspaceViewerStore(
    (s) => s.setSelectedFileAccess
  );
  const fileContent = useWorkspaceViewerStore((s) => s.fileContent);
  const fileDirty = useWorkspaceViewerStore((s) => s.fileDirty);
  const myClientId = useUiStore((s) => s.myClientId);
  const fileLoading = useWorkspaceViewerStore((s) => s.fileLoading);
  const fileSaving = useWorkspaceViewerStore((s) => s.fileSaving);
  const fileReadOnly = useWorkspaceViewerStore((s) => s.fileReadOnly);
  const fileReadOnlyReason = useWorkspaceViewerStore(
    (s) => s.fileReadOnlyReason
  );
  const fileReadOnlyContentAvailable = useWorkspaceViewerStore(
    (s) => s.fileReadOnlyContentAvailable
  );
  const fileMedia = useWorkspaceViewerStore((s) => s.fileMedia);
  const mobileEditorVisible = useWorkspaceViewerStore(
    (s) => s.mobileEditorVisible
  );
  const selectFile = useWorkspaceViewerStore((s) => s.selectFile);
  const setFileContent = useWorkspaceViewerStore((s) => s.setFileContent);
  const setLoadedFileContent = useWorkspaceViewerStore(
    (s) => s.setLoadedFileContent
  );
  const setLoadedReadOnlyFileContent = useWorkspaceViewerStore(
    (s) => s.setLoadedReadOnlyFileContent
  );
  const setLoadedMedia = useWorkspaceViewerStore((s) => s.setLoadedMedia);
  const discardFileDraft = useWorkspaceViewerStore((s) => s.discardFileDraft);
  const markFileSaved = useWorkspaceViewerStore((s) => s.markFileSaved);
  const setFileLoading = useWorkspaceViewerStore((s) => s.setFileLoading);
  const setFileSaving = useWorkspaceViewerStore((s) => s.setFileSaving);
  const setFileReadOnly = useWorkspaceViewerStore((s) => s.setFileReadOnly);
  const setMobileEditorVisible = useWorkspaceViewerStore(
    (s) => s.setMobileEditorVisible
  );
  const openToFileHistory = useWorkspaceViewerStore((s) => s.openToFileHistory);
  const setError = useWorkspaceViewerStore((s) => s.setError);

  const pendingNavigation = useWorkspaceViewerStore((s) => s.pendingNavigation);
  const clearPendingNavigation = useWorkspaceViewerStore(
    (s) => s.clearPendingNavigation
  );

  const selectionRequestSeqRef = useRef(0);
  const fileLoadRequestSeqRef = useRef(0);

  const workspacePath = useSettingsStore((s) => s.globalSettings.workspaceRoot);
  const hideGitIgnoredFiles = useSettingsStore(
    (s) => s.globalSettings.hideGitIgnoredFiles
  );
  const hideGitIgnoredFilesScope = useSettingsStore((s) =>
    selectSettingWriteScope(s, "ui.hideGitIgnoredFiles")
  );
  const vscode = useVsCodeApi();
  const workspaceEntrySort = useUiStore((s) => s.workspaceEntrySort);
  const setWorkspaceEntrySort = useUiStore((s) => s.setWorkspaceEntrySort);

  const isMobile = useIsMobile();
  const [narrowColumnRef, isNarrowColumnLayout] =
    useElementNarrow<HTMLDivElement>(FILE_BROWSER_NARROW_THRESHOLD);

  const editorRef = useRef<WorkspaceFileEditorHandle>(null);
  const fileWatchQueueRef = useRef<Promise<void>>(Promise.resolve());
  const modifiedAtRef = useRef<number | undefined>(undefined);
  const savedModifiedAtByPathRef = useRef(new Map<string, number>());
  const [externalChange, setExternalChange] = useState<number | undefined>();
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [pendingEditorSelection, setPendingEditorSelection] =
    useState<WorkspaceFileEditorPendingSelection | null>(null);

  const updateWorkspaceFileWatch = useCallback((path: string | null) => {
    fileWatchQueueRef.current = fileWatchQueueRef.current
      .then(() => workspaceFileWatch(path))
      .catch(() => undefined);
  }, []);

  // Markdown files can be toggled between the CodeMirror editor and a rendered
  // markdown preview (reusing MarkdownText). Non-markdown files never preview.
  const isMarkdownFile = useMemo(
    () =>
      !!selectedFilePath &&
      getLanguageFromPath(selectedFilePath) === "markdown",
    [selectedFilePath]
  );
  const showPreview = previewMode && isMarkdownFile && !fileReadOnly;

  // A `.prompt.md` file shows the token count of the text it sends — the
  // frontmatter-free body with its references expanded, as when it runs on its
  // own: no earlier steps (so no prior context), and `./` refs relative to it.
  const isPromptMarkdownFile = useMemo(
    () =>
      !!selectedFilePath &&
      getCtrlYokeFileKind(selectedFilePath) ===
        CTRLYOKE_FILE_KINDS.PROMPT_MARKDOWN,
    [selectedFilePath]
  );
  const promptMarkdownText = useMemo(
    () => (isPromptMarkdownFile ? getPromptMarkdownText(fileContent) : ""),
    [fileContent, isPromptMarkdownFile]
  );
  const promptTokenCount = useAttachmentTokenCount(
    promptMarkdownText,
    0,
    isPromptMarkdownFile ? (selectedFilePath ?? undefined) : undefined
  );

  // Reset to the editor view whenever the open file changes so a newly-opened
  // (possibly non-markdown) file never lands in a stale preview state.
  useEffect(() => {
    setPreviewMode(false);
  }, [selectedFilePath]);
  const {
    openContextMenu: openEditorContextMenu,
    editorContextMenuPortal,
    editorLongPressHandlers,
  } = useWorkspaceEditorContextMenu({
    editorRef,
    filePath: selectedFilePath,
    external: selectedFileExternal || fileAccessPending,
    canReference:
      !fileAccessPending &&
      (!selectedFileExternal || selectedFileParentListable),
  });

  const directoryScrollContainerRef = useRef<HTMLDivElement>(null);
  const directory = usePagedWorkspaceDirectory({
    path: explorerPath,
    includeGitIgnored: !hideGitIgnoredFiles,
    sort: workspaceEntrySort,
    sortAnchorPath: selectedFilePath ?? undefined,
    // A pending route/open request is consumed below. Let that request own
    // the first listing so the hook cannot issue a duplicate request that is
    // immediately aborted by the pending-navigation effect.
    enabled: pendingNavigation === null,
  });
  const parentPath = directory.parentPath;
  const externalRootPath = directory.externalRootPath;
  const isExternalListing = directory.external;
  const rootLabel = directory.rootLabel;
  const isRootsList = directory.isRootsList;
  const navigateDirectory = directory.navigate;
  const refreshPagedDirectory = directory.refresh;

  const handleSortKeyRequest = useCallback(
    (key: WorkspaceEntrySortKey) => {
      setWorkspaceEntrySort(nextWorkspaceEntrySort(workspaceEntrySort, key));
    },
    [setWorkspaceEntrySort, workspaceEntrySort]
  );

  // The hook is the listing source; explorerPath remains in the store only so
  // navigation URLs can describe the directory currently shown.
  useEffect(() => {
    if (directory.path !== useWorkspaceViewerStore.getState().explorerPath) {
      setExplorerPath(directory.path);
    }
  }, [directory.path, setExplorerPath]);

  // Back returns here from outside the workspace. Only a finished listing tells
  // whether a folder is in the workspace: it can be a link that leads out.
  const listedWorkspaceFolder =
    directory.listingId !== null &&
    !isExternalListing &&
    !isOutsideWorkspaceViewerPath(directory.path)
      ? directory.path
      : null;
  useEffect(() => {
    if (listedWorkspaceFolder !== null) {
      setLastWorkspaceExplorerPath(listedWorkspaceFolder);
    }
  }, [listedWorkspaceFolder, setLastWorkspaceExplorerPath]);

  const loadDirectory = useCallback(
    (dirPath: string, anchorPath?: string) => {
      navigateDirectory(dirPath, anchorPath ? { anchorPath } : undefined);
    },
    [navigateDirectory]
  );

  const refreshDirectory = useCallback(
    (affectedPath?: string) => {
      const candidate = affectedPath ?? selectedFilePath;
      const normalizedCandidate = candidate?.replace(/\\/g, "/");
      const lastSlash = normalizedCandidate?.lastIndexOf("/") ?? -1;
      const candidateParent =
        lastSlash > 0 ? normalizedCandidate?.slice(0, lastSlash) : "";
      const anchorPath =
        normalizedCandidate && candidateParent === directory.path
          ? normalizedCandidate
          : undefined;
      refreshPagedDirectory(anchorPath ? { anchorPath } : undefined);
    },
    [directory.path, refreshPagedDirectory, selectedFilePath]
  );

  // Loads git status for the whole workspace, used to color explorer entries
  // by their gitDecoration status (mirrors VS Code's explorer coloring).
  const loadGitStatus = useCallback(() => {
    workspaceStatus()
      .then((result) => setSourceControlFiles(result.files))
      .catch(() => {
        // silently ignore — entries simply render without status colors
      });
  }, [setSourceControlFiles]);

  // Load root on mount, unless a pending navigation will handle it
  useEffect(() => {
    loadGitStatus();
    // The paged-directory hook owns the initial listing; status remains an
    // aggregate, unpaged workspace request used for row coloring.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The one way a file response reaches the editor: open, change on disk,
  // reload and discard all come through here, so they agree on what is
  // external and what is read-only.
  const applyFileResponse = useCallback(
    (result: WorkspaceFileResponse, { discardDraft = false } = {}) => {
      // The server's canonical path, so selectedFilePath is self-corrected
      // even if the request used an absolute path that failed stripping.
      const path = toForwardSlashPath(result.path);
      setSelectedFileAccess(
        result.external === true,
        result.parentListable === true
      );
      if (
        result.approvalRequired ||
        (result.readOnly && typeof result.content !== "string")
      ) {
        // Show the reason without an editor, and keep any unsaved draft.
        setFileReadOnly(true, result.reason);
      } else if (result.media) {
        setLoadedMedia(path, {
          ...result.media,
          rawUrl: workspaceRawUrl({ path, version: result.modifiedAt }),
        });
      } else if (result.readOnly) {
        setLoadedReadOnlyFileContent(path, result.content, result.reason);
      } else if (discardDraft) {
        discardFileDraft(path, result.content);
      } else {
        setLoadedFileContent(path, result.content);
      }
    },
    [
      discardFileDraft,
      setFileReadOnly,
      setLoadedFileContent,
      setLoadedMedia,
      setLoadedReadOnlyFileContent,
      setSelectedFileAccess,
    ]
  );

  const openFile = useCallback(
    async (filePath: string, external = false) => {
      const requestSeq = ++fileLoadRequestSeqRef.current;
      const relPath = external
        ? filePath
        : toWorkspaceRelative(filePath, workspacePath);
      let selectedPath = relPath;
      const isCurrentRequest = () =>
        requestSeq === fileLoadRequestSeqRef.current &&
        useWorkspaceViewerStore.getState().selectedFilePath === selectedPath;
      // Returns null once the user has opened something else.
      const load = async (path: string) => {
        setFileLoading(true);
        const result = await workspaceFile(path);
        if (!isCurrentRequest()) return null;
        if (!result.approvalRequired) {
          const canonicalPath = toForwardSlashPath(result.path);
          // A save that finished while another file was open recorded its
          // mtime here. Prefer the newer of that and the fresh load, so a
          // later external change is not hidden behind the saved value (a
          // false 409).
          const savedModifiedAt =
            savedModifiedAtByPathRef.current.get(canonicalPath);
          modifiedAtRef.current =
            savedModifiedAt !== undefined && result.modifiedAt !== undefined
              ? Math.max(savedModifiedAt, result.modifiedAt)
              : (savedModifiedAt ?? result.modifiedAt);
          savedModifiedAtByPathRef.current.delete(canonicalPath);
        }
        setExternalChange(undefined);
        applyFileResponse(result);
        // Loading content moves the selection to the canonical path.
        selectedPath =
          useWorkspaceViewerStore.getState().selectedFilePath ?? selectedPath;
        setFileLoading(false);
        return result;
      };
      setError(null);
      selectFile(relPath, external);
      if (isMobile) setMobileEditorVisible(true);
      try {
        const result = await load(relPath);
        if (!result?.approvalRequired) return;
        // Asked once per open: a second refusal stays on screen.
        const granted = await requestExternalFileAccess(vscode, selectedPath);
        if (!granted || !isCurrentRequest()) return;
        if (await load(selectedPath)) {
          // The server refused the watch while the file was untrusted.
          updateWorkspaceFileWatch(selectedPath);
        }
      } catch (err) {
        if (isCurrentRequest()) {
          setError(String(err));
          setFileLoading(false);
        }
      }
    },
    [
      workspacePath,
      isMobile,
      vscode,
      selectFile,
      setFileLoading,
      applyFileResponse,
      updateWorkspaceFileWatch,
      setMobileEditorVisible,
      setError,
    ]
  );

  // A file opened from a list has no requested line selection. Dropping an
  // earlier one keeps a refused file's selection from landing on this file.
  const openListedFile = useCallback(
    (filePath: string) => {
      setPendingEditorSelection(null);
      void openFile(filePath);
    },
    [openFile]
  );

  // The folder the list should show for a file, or null to stay where it is:
  // the server refuses to list an external folder that is not trusted.
  // Without the server's answer, only a workspace-relative path is safe.
  const folderToShow = useCallback(
    (
      filePath: string,
      access?: { external: boolean; parentListable: boolean }
    ) => {
      const relativePath = toWorkspaceRelative(filePath, workspacePath);
      const listable = access
        ? !access.external || access.parentListable
        : !isOutsideWorkspaceViewerPath(relativePath);
      return listable
        ? { folder: viewerParentPath(relativePath), filePath: relativePath }
        : null;
    },
    [workspacePath]
  );
  const selectedFileTarget = useMemo(
    () =>
      selectedFilePath
        ? folderToShow(
            selectedFilePath,
            fileAccessPending
              ? undefined
              : {
                  external: selectedFileExternal,
                  parentListable: selectedFileParentListable,
                }
          )
        : null,
    [
      fileAccessPending,
      folderToShow,
      selectedFileExternal,
      selectedFileParentListable,
      selectedFilePath,
    ]
  );

  useEffect(() => {
    if (
      !viewerOpen ||
      activeViewerTab !== WORKSPACE_VIEWER_TABS.EXPLORER ||
      !selectedFilePath
    ) {
      updateWorkspaceFileWatch(null);
      return;
    }
    updateWorkspaceFileWatch(selectedFilePath);
    return () => {
      updateWorkspaceFileWatch(null);
    };
  }, [activeViewerTab, selectedFilePath, updateWorkspaceFileWatch, viewerOpen]);

  useEffect(() => {
    const handleFileChanged = (event: Event) => {
      const changed = (event as CustomEvent<WorkspaceFileChangedMessage>)
        .detail;
      if (
        changed.path.replace(/\\/g, "/") !==
          selectedFilePath?.replace(/\\/g, "/") ||
        changed.clientId === myClientId
      ) {
        refreshDirectory(changed.path);
        return;
      }
      refreshDirectory(changed.path);
      if (fileDirty) {
        setExternalChange(changed.modifiedAt ?? Date.now());
        return;
      }
      void workspaceFile(changed.path)
        .then((result) => {
          if (
            useWorkspaceViewerStore
              .getState()
              .selectedFilePath?.replace(/\\/g, "/") !==
              changed.path.replace(/\\/g, "/") ||
            useWorkspaceViewerStore.getState().fileDirty
          ) {
            return;
          }
          modifiedAtRef.current = result.modifiedAt;
          applyFileResponse(result);
        })
        .catch(() => undefined);
    };
    window.addEventListener(
      HOSTED_WORKSPACE_FILE_CHANGED_EVENT,
      handleFileChanged
    );
    return () =>
      window.removeEventListener(
        HOSTED_WORKSPACE_FILE_CHANGED_EVENT,
        handleFileChanged
      );
  }, [
    applyFileResponse,
    fileDirty,
    myClientId,
    refreshDirectory,
    selectedFilePath,
  ]);

  // Keep the directory listing in sync with the selected file.
  // Whenever a file is opened by any means (explorer click, CodeMirror link,
  // future callers), navigate the explorer to its parent directory if not already there.
  // The directory list already highlights whichever entry matches selectedFilePath,
  // so loading the parent is all that's needed.
  //
  // NOTE: explorerPath is intentionally NOT in the dependency array. Including it
  // would cause the effect to re-run on every manual directory navigation, dragging
  // the user back to the selected file's parent dir. We read it from store state
  // directly to keep the "don't reload if already there" optimisation without
  // making explorerPath a trigger.
  useEffect(() => {
    if (
      selectedFileTarget &&
      !pendingNavigation &&
      selectedFileTarget.folder !==
        useWorkspaceViewerStore.getState().explorerPath
    ) {
      loadDirectory(selectedFileTarget.folder, selectedFileTarget.filePath);
    }
  }, [loadDirectory, pendingNavigation, selectedFileTarget]);

  // Consume pending navigation set externally (e.g. from CodeMirror link clicks)
  useEffect(() => {
    if (!pendingNavigation) return;
    if (pendingNavigation.type === WORKSPACE_ENTRY_KINDS.DIRECTORY) {
      const normalizedPath = pendingNavigation.dirPath
        .replace(/\\/g, "/")
        .replace(/^\.\//, "");
      // Keep the hook's path prop aligned with the request before enabling
      // its normal option effect. This lets the one-shot navigate call below
      // be recognized as intentional rather than restarting the old path.
      setExplorerPath(normalizedPath);
      loadDirectory(normalizedPath);
    } else {
      // `external` marks a path that is outside the workspace although it does
      // not look it (the user settings alias).
      const { filePath, startLine, endLine, external } = pendingNavigation;
      const target = external ? null : folderToShow(filePath);
      if (target) {
        setExplorerPath(target.folder);
        loadDirectory(target.folder, target.filePath);
      }
      setPendingEditorSelection(
        startLine !== undefined && endLine !== undefined
          ? {
              requestId: ++selectionRequestSeqRef.current,
              startLine,
              endLine,
            }
          : null
      );
      openFile(filePath, external);
    }
    // File navigation updates selectedFilePath synchronously before its HTTP
    // request begins. Clear the request afterwards so navigation recording sees
    // the target file rather than the file that was previously open.
    clearPendingNavigation();
  }, [
    pendingNavigation,
    clearPendingNavigation,
    loadDirectory,
    openFile,
    setExplorerPath,
    folderToShow,
  ]);

  const handlePendingSelectionApplied = useCallback((requestId: number) => {
    setPendingEditorSelection((current) =>
      current?.requestId === requestId ? null : current
    );
  }, []);

  // The top of a trusted folder or a runtime worktree (or a folder the server
  // refused) has no parent: Back returns to the workspace instead. This goes
  // by the path, because a runtime worktree is not `external`.
  // A refused folder can also be a workspace link that leads out.
  const returnsToWorkspace =
    isOutsideWorkspaceViewerPath(directory.path) ||
    (directory.initialError !== null &&
      directory.path !== lastWorkspaceExplorerPath);
  const canGoBack = parentPath !== null || returnsToWorkspace;
  const handleBack = useCallback(() => {
    if (parentPath !== null) {
      loadDirectory(parentPath);
    } else if (returnsToWorkspace) {
      loadDirectory(lastWorkspaceExplorerPath);
    }
  }, [
    parentPath,
    returnsToWorkspace,
    lastWorkspaceExplorerPath,
    loadDirectory,
  ]);

  const handleRefresh = useCallback(
    (affectedPath?: string) => {
      refreshDirectory(affectedPath);
      loadGitStatus();
    },
    [loadGitStatus, refreshDirectory]
  );

  const handleSyncExplorer = useCallback(() => {
    if (selectedFileTarget) {
      loadDirectory(selectedFileTarget.folder, selectedFileTarget.filePath);
    }
  }, [loadDirectory, selectedFileTarget]);

  const {
    clipboard,
    openContextMenu,
    getEntryActions,
    explorerContextMenuPortal,
  } = useWorkspaceExplorerContextMenu({
    explorerPath,
    isRootsList,
    isExternalListing,
    onRefresh: handleRefresh,
    onOpenFile: openListedFile,
    onViewFileHistory: openToFileHistory,
  });

  // The open file's Add/History/Delete, shared with the explorer's context
  // menu. Outside the workspace only "Add File" can remain, and nothing is
  // offered until the server has said where the file is.
  const selectedFileActions = useMemo(
    () =>
      selectedFilePath
        ? getEntryActions(
            {
              name: selectedFilePath.slice(
                selectedFilePath.lastIndexOf("/") + 1
              ),
              path: selectedFilePath,
              kind: WORKSPACE_ENTRY_KINDS.FILE,
            },
            false,
            fileAccessPending
              ? { trusted: false }
              : selectedFileExternal
                ? { trusted: selectedFileParentListable }
                : undefined
          )
        : null,
    [
      fileAccessPending,
      getEntryActions,
      selectedFileExternal,
      selectedFileParentListable,
      selectedFilePath,
    ]
  );
  const toolbarActions = [
    selectedFileActions?.addToCtrlYoke,
    selectedFileActions?.viewFileHistory,
    selectedFileActions?.delete,
  ].filter((action) => !!action);
  const showPreviewToggle = isMarkdownFile && !fileReadOnly;
  const btnSize = isMobile
    ? HEADER_BUTTON_SIZES.touch
    : HEADER_BUTTON_SIZES.default;

  const handleMobileBack = useCallback(() => {
    setMobileEditorVisible(false);
  }, [setMobileEditorVisible]);

  const handleSave = useCallback(async () => {
    if (!selectedFilePath || useWorkspaceViewerStore.getState().fileSaving)
      return;
    const savedPath = selectedFilePath;
    const savedContent = fileContent;
    setFileSaving(true);
    try {
      const result = await workspaceSaveFile({
        path: savedPath,
        content: savedContent,
        baseModifiedAt: modifiedAtRef.current ?? null,
      });
      if (useWorkspaceViewerStore.getState().selectedFilePath === savedPath) {
        modifiedAtRef.current = result.modifiedAt;
        setExternalChange(undefined);
      } else {
        savedModifiedAtByPathRef.current.set(savedPath, result.modifiedAt);
      }
      markFileSaved(savedPath, savedContent);
      refreshDirectory(savedPath);
    } catch (err) {
      if (err instanceof HostedHttpError && err.status === 409) {
        setExternalChange(Date.now());
      }
      setError(String(err));
    } finally {
      setFileSaving(false);
    }
  }, [
    selectedFilePath,
    fileContent,
    setFileSaving,
    markFileSaved,
    refreshDirectory,
    setError,
  ]);

  const reloadChangedFile = useCallback(async () => {
    if (!selectedFilePath) return;
    try {
      const result = await workspaceFile(selectedFilePath);
      modifiedAtRef.current = result.modifiedAt;
      applyFileResponse(result, { discardDraft: true });
      setExternalChange(undefined);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }, [applyFileResponse, selectedFilePath, setError]);

  const keepLocalFile = useCallback(async () => {
    if (!selectedFilePath) return;
    try {
      const result = await workspaceFile(selectedFilePath);
      modifiedAtRef.current = result.modifiedAt;
      setExternalChange(undefined);
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  }, [selectedFilePath, setError]);

  const compareChangedFile = useCallback(() => {
    if (!selectedFilePath) return;
    openToDiff(selectedFilePath);
    setActiveTab("sourceControl");
  }, [openToDiff, selectedFilePath, setActiveTab]);

  const handleDiscardUnsaved = useCallback(async () => {
    if (!selectedFilePath) return;
    const requestSeq = ++fileLoadRequestSeqRef.current;
    const path = selectedFilePath;
    let selectedPath = path;
    const isCurrentRequest = () =>
      requestSeq === fileLoadRequestSeqRef.current &&
      useWorkspaceViewerStore.getState().selectedFilePath === selectedPath;
    setFileLoading(true);
    try {
      const result = await workspaceFile(path);
      if (!isCurrentRequest()) return;
      applyFileResponse(result, { discardDraft: true });
      selectedPath =
        useWorkspaceViewerStore.getState().selectedFilePath ?? selectedPath;
    } catch (err) {
      if (isCurrentRequest()) setError(String(err));
    } finally {
      if (isCurrentRequest()) {
        setFileLoading(false);
      }
    }
  }, [applyFileResponse, selectedFilePath, setFileLoading, setError]);

  const handleUndo = useCallback(() => {
    editorRef.current?.undo();
  }, []);

  const handleRedo = useCallback(() => {
    editorRef.current?.redo();
  }, []);

  const handleUndoRedoChange = useCallback(
    (newCanUndo: boolean, newCanRedo: boolean) => {
      setCanUndo(newCanUndo);
      setCanRedo(newCanRedo);
    },
    []
  );

  // ---------------------------------------------------------------------------
  // Directory list (left column / mobile default view)
  // ---------------------------------------------------------------------------

  const directoryListColumn = (
    <div
      ref={narrowColumnRef}
      className="flex flex-col h-full w-full overflow-hidden cy-no-select"
    >
      {/* Navigation toolbar */}
      <div className="cy-touch-toolbar flex items-center gap-1 px-2 py-1.5 border-b border-panel-border shrink-0">
        <button
          onClick={handleBack}
          disabled={!canGoBack}
          className={`flex items-center justify-center w-6 h-6 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 rounded-sm transition-colors shrink-0 ${
            !canGoBack
              ? "opacity-30 cursor-default"
              : "hover:bg-btn-secondary-hover text-editor-fg"
          }`}
          title="Go to parent directory"
          aria-label="Go to parent directory"
        >
          <Icon name="arrow-left" />
        </button>

        <div className="flex-1 min-w-0 px-1 py-0.5">
          <div className="flex flex-wrap items-center min-w-0">
            {renderBreadcrumbShared(
              explorerPath,
              rootLabel,
              loadDirectory,
              externalRootPath
            )}
          </div>
        </div>

        {directory.isGitRepo && (
          <button
            onClick={() =>
              vscode.postMessage({
                type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
                path: "ui.hideGitIgnoredFiles",
                value: !hideGitIgnoredFiles,
                scope: hideGitIgnoredFilesScope,
              })
            }
            className={`flex items-center justify-center w-6 h-6 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 rounded-sm transition-colors shrink-0 ${
              hideGitIgnoredFiles
                ? "hover:bg-btn-secondary-hover text-editor-fg opacity-40"
                : "hover:bg-btn-secondary-hover text-editor-fg"
            }`}
            title={
              hideGitIgnoredFiles
                ? "Show git-ignored files"
                : "Hide git-ignored files"
            }
            aria-label={
              hideGitIgnoredFiles
                ? "Show git-ignored files"
                : "Hide git-ignored files"
            }
          >
            <Icon
              name={hideGitIgnoredFiles ? "codicon-eye-closed" : "codicon-eye"}
            />
          </button>
        )}

        <button
          onClick={() => handleRefresh()}
          className="flex items-center justify-center w-6 h-6 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 rounded-sm hover:bg-btn-secondary-hover text-editor-fg transition-colors shrink-0"
          title="Refresh directory"
          aria-label="Refresh directory"
        >
          <Icon
            name="refresh"
            className={directory.isLoading ? "animate-spin" : ""}
          />
        </button>

        {!isMobile && (
          <button
            onClick={handleSyncExplorer}
            disabled={!selectedFileTarget}
            className={`flex items-center justify-center w-6 h-6 min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 rounded-sm transition-colors shrink-0 ${
              selectedFileTarget
                ? "hover:bg-btn-secondary-hover text-editor-fg"
                : "opacity-30 cursor-default"
            }`}
            title="Sync explorer to open file"
            aria-label="Sync explorer to open file"
          >
            <Icon name="arrow-swap" />
          </button>
        )}
      </div>

      {/* Entry list */}
      <div
        ref={directoryScrollContainerRef}
        className="flex-1 overflow-y-auto"
        aria-busy={directory.isLoading}
      >
        <FileBrowserSortHeader
          sort={workspaceEntrySort}
          onSortKeyRequest={handleSortKeyRequest}
          isNarrow={isNarrowColumnLayout}
        />
        {directory.initialError && directory.totalCount === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-8 text-sm text-warning-fg">
            <span className="cy-selectable">
              {directory.initialError.message}
            </span>
            <button
              type="button"
              className="rounded-sm border border-btn-border px-2 py-1 hover:bg-btn-secondary-hover"
              onClick={directory.retryInitial}
            >
              Retry
            </button>
          </div>
        ) : directory.isLoading && directory.totalCount === 0 ? (
          <div className="flex items-center justify-center py-8 text-editor-fg opacity-50">
            <Icon name="loading" className="animate-spin mr-2" />
            <span className="text-sm">Loading…</span>
          </div>
        ) : directory.totalCount === 0 ? (
          <div className="flex items-center justify-center py-8 text-editor-fg opacity-40 select-none">
            <span className="text-sm">Empty directory</span>
          </div>
        ) : (
          <div role="list" className="py-1">
            <VirtualizedPagedList
              totalCount={directory.totalCount}
              listingId={directory.listingId ?? ""}
              getItem={directory.getEntry}
              getItemKey={(entry) => entry.path}
              renderItem={(entry) => {
                const isSelected =
                  entry.kind === WORKSPACE_ENTRY_KINDS.FILE &&
                  selectedFilePath === entry.path;
                const isCut =
                  clipboard?.operation === CLIPBOARD_OPERATIONS.CUT &&
                  clipboard.path === entry.path;
                const statusColorClass = getEntryStatusColorClass(
                  entry,
                  sourceControlFiles
                );

                return (
                  <div role="listitem">
                    <EntryRow
                      entry={entry}
                      isSelected={isSelected}
                      isCut={isCut}
                      statusColorClass={statusColorClass}
                      onClick={() => {
                        if (entry.kind === WORKSPACE_ENTRY_KINDS.DIRECTORY) {
                          loadDirectory(entry.path);
                        } else {
                          openListedFile(entry.path);
                        }
                      }}
                      openContextMenu={openContextMenu}
                      isNarrow={isNarrowColumnLayout}
                      dragReference={workspaceEntryReference(entry)}
                    />
                  </div>
                );
              }}
              renderPlaceholder={(index) => {
                return (
                  <div
                    role="listitem"
                    className="min-h-[36px] animate-pulse px-3 py-2"
                    aria-label={`Loading entry ${index + 1}`}
                  >
                    <span className="block h-4 w-2/3 rounded-sm bg-panel-border opacity-50" />
                  </div>
                );
              }}
              scrollContainerRef={directoryScrollContainerRef}
              estimateItemSize={() => 36}
              overscan={12}
              threshold={50}
              onRangeChange={directory.onRangeChange}
              layoutResetKey={directory.listingId ?? undefined}
              scrollResetKey={workspaceDirectoryContentKey(
                directory.path,
                !hideGitIgnoredFiles,
                workspaceEntrySort
              )}
              scrollToIndex={directory.scrollRestoration?.index ?? null}
              scrollToIndexRequest={directory.scrollRestoration?.requestId}
            />
          </div>
        )}
      </div>
      <DirectoryPageFailureNotice
        failedRange={directory.failedRanges[0]}
        onRetry={directory.retryPage}
      />
      {!directory.isInitialLoading &&
        directory.totalCount > 0 &&
        directory.uniqueLoadedCount < directory.totalCount && (
          <p
            className="shrink-0 px-2 py-1 text-xs text-description-fg"
            aria-live="polite"
          >
            Loaded {directory.uniqueLoadedCount.toLocaleString()} of{" "}
            {directory.totalCount.toLocaleString()}
            {directory.pageLoading ? " …" : ""}
          </p>
        )}
    </div>
  );

  // ---------------------------------------------------------------------------
  // File editor column (right column on desktop; full-screen on mobile)
  // ---------------------------------------------------------------------------

  const fileEditorColumn = (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden relative">
      {/* File toolbar: the buffer's actions grouped on the left (save, undo,
          redo, discard), the file's own actions grouped on the right (the
          same entries as the explorer's context menu). */}
      <div className="cy-touch-toolbar flex flex-wrap items-center gap-2 px-3 py-1 border-b border-panel-border shrink-0 min-h-9">
        {isMobile && (
          <button
            type="button"
            onClick={handleMobileBack}
            aria-label="Back to file list"
            title="Back to file list"
            className="flex shrink-0 items-center justify-center text-editor-fg hover:opacity-80 transition-opacity"
          >
            <Icon name="arrow-left" />
          </button>
        )}
        {selectedFilePath ? (
          <>
            {!fileReadOnly && (
              <div
                className={`cy-button-group ${btnSize.groupContainer}`}
                role="group"
                aria-label="File edit controls"
              >
                <ButtonGroupButton
                  icon={fileSaving ? "loading" : "save"}
                  spin={fileSaving}
                  label={fileDirty ? "Save file" : "No changes to save"}
                  onClick={() => void handleSave()}
                  disabled={fileSaving || !fileDirty}
                  active={fileDirty}
                  btnSize={btnSize}
                />
                <div className="cy-button-group-divider" />
                <ButtonGroupButton
                  icon="discard"
                  label="Undo"
                  onClick={handleUndo}
                  disabled={!canUndo}
                  btnSize={btnSize}
                />
                <div className="cy-button-group-divider" />
                <ButtonGroupButton
                  icon="redo"
                  label="Redo"
                  onClick={handleRedo}
                  disabled={!canRedo}
                  btnSize={btnSize}
                />
                <div className="cy-button-group-divider" />
                <ButtonGroupButton
                  icon="debug-restart"
                  label={
                    fileDirty ? "Discard changes" : "No changes to discard"
                  }
                  title={
                    fileDirty
                      ? "Discard unsaved changes and reload from disk"
                      : "No changes to discard"
                  }
                  onClick={() => void handleDiscardUnsaved()}
                  disabled={fileSaving || fileLoading || !fileDirty}
                  btnSize={btnSize}
                />
              </div>
            )}
            {isPromptMarkdownFile && !fileReadOnly && !fileLoading && (
              <span className="shrink-0 text-xs text-description-fg">
                <PromptTokenCount
                  tokenCount={promptTokenCount}
                  compact={isMobile}
                />
              </span>
            )}
          </>
        ) : (
          !isMobile && (
            <span className="text-sm text-editor-fg opacity-40 select-none">
              No file selected
            </span>
          )
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {(showPreviewToggle || toolbarActions.length > 0) && (
            <div
              className={`cy-button-group ${btnSize.groupContainer}`}
              role="group"
              aria-label="File actions"
            >
              {showPreviewToggle && (
                <>
                  <ButtonGroupButton
                    icon={previewMode ? "codicon-code" : "codicon-preview"}
                    label={previewMode ? "Edit file" : "Preview file"}
                    title={
                      previewMode
                        ? "Show the editor"
                        : "Preview rendered markdown"
                    }
                    onClick={() => setPreviewMode((p) => !p)}
                    active={previewMode}
                    pressed={previewMode}
                    btnSize={btnSize}
                  />
                  {toolbarActions.length > 0 && (
                    <div className="cy-button-group-divider" />
                  )}
                </>
              )}
              {toolbarActions.map((action, index) => (
                <React.Fragment key={action.label}>
                  {index > 0 && <div className="cy-button-group-divider" />}
                  <ButtonGroupButton
                    icon={action.icon}
                    label={action.label}
                    title={
                      action.disabled ? action.disabledTitle : action.label
                    }
                    onClick={action.onClick}
                    disabled={action.disabled}
                    btnSize={btnSize}
                  />
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      </div>

      {isMobile && <WorkspaceLanguageReferencesBar />}

      {externalChange !== undefined && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warning-fg/40 bg-severity-warning-bg px-3 py-2 text-xs text-warning-fg"
        >
          <span className="mr-auto">This file changed on disk.</span>
          <button type="button" onClick={() => void reloadChangedFile()}>
            Reload
          </button>
          {!selectedFileExternal && !fileAccessPending && (
            <button type="button" onClick={compareChangedFile}>
              Compare
            </button>
          )}
          <button type="button" onClick={() => void keepLocalFile()}>
            Keep mine
          </button>
        </div>
      )}

      {/* Content area */}
      {selectedFilePath ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {fileLoading ? (
            <div className="flex items-center gap-2 p-4 opacity-50 text-editor-fg">
              <Icon name="loading" className="animate-spin" />
              <span className="text-sm">Loading file…</span>
            </div>
          ) : fileReadOnly && !fileReadOnlyContentAvailable && !fileMedia ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-editor-fg opacity-70">
              <Icon name="info" />
              <p className="text-sm">
                {fileReadOnlyReason ?? "This file cannot be edited"}
              </p>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {/* Its own row, so it never covers the file's first line. */}
              {fileReadOnly && !fileMedia && (
                <div
                  role="status"
                  className="shrink-0 border-b border-panel-border bg-panel-bg px-3 py-2 text-xs text-editor-fg"
                >
                  {fileReadOnlyReason ?? "This file cannot be edited"}
                </div>
              )}
              <div className="relative flex min-h-0 flex-1 overflow-hidden">
                {/* Editor stays mounted while previewing so undo history and
                  scroll position survive toggling back to edit mode. */}
                <div
                  className={`h-full min-w-0 w-full flex-1 ${showPreview ? "hidden" : ""}`}
                  role="presentation"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    // A touch long press is handled by editorLongPressHandlers.
                    if (isTouchContextMenuEvent(e.nativeEvent)) return;
                    openEditorContextMenu(e.clientX, e.clientY);
                  }}
                  {...editorLongPressHandlers}
                >
                  <WorkspaceFileEditor
                    ref={editorRef}
                    filePath={selectedFilePath}
                    content={fileContent}
                    media={fileMedia ?? undefined}
                    readOnly={fileReadOnly}
                    external={selectedFileExternal || fileAccessPending}
                    onChange={(newContent) => setFileContent(newContent)}
                    onSave={handleSave}
                    saving={fileSaving}
                    onUndoRedoChange={handleUndoRedoChange}
                    pendingSelection={pendingEditorSelection}
                    onPendingSelectionApplied={handlePendingSelectionApplied}
                  />
                </div>
                {showPreview && (
                  <div className="absolute inset-0 overflow-y-auto overflow-x-hidden bg-editor-bg px-4 py-3">
                    {/* tableFullscreen=false: streamdown's table fullscreen
                      overlay portals to document.body and doesn't surface from
                      this preview pane — hide the button (copy/download stay). */}
                    <MarkdownText
                      tableFullscreen={false}
                      documentPath={selectedFilePath}
                    >
                      {fileContent}
                    </MarkdownText>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 flex items-center justify-center text-editor-fg opacity-50 select-none">
          <p className="text-sm">Select a file to edit</p>
        </div>
      )}
    </div>
  );

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  if (isMobile) {
    return (
      <div className="flex flex-col h-full overflow-hidden">
        {mobileEditorVisible ? fileEditorColumn : directoryListColumn}
        {explorerContextMenuPortal}
        {editorContextMenuPortal}
      </div>
    );
  }

  return (
    <div className="flex h-full overflow-hidden">
      <Group
        orientation="horizontal"
        className="flex-1 min-w-0"
        id="workspace-explorer-layout"
      >
        <Panel
          id="workspace-explorer-tree-panel"
          defaultSize={WORKSPACE_VIEWER_SIDE_PANEL_DEFAULT_SIZE}
          minSize={WORKSPACE_VIEWER_SIDE_PANEL_MIN_SIZE}
          maxSize={WORKSPACE_VIEWER_SIDE_PANEL_MAX_SIZE}
          groupResizeBehavior="preserve-pixel-size"
        >
          <div className="h-full overflow-hidden">{directoryListColumn}</div>
        </Panel>
        <Separator className={SEPARATOR_VERTICAL} />
        <Panel id="workspace-explorer-editor-panel">
          <div className="h-full overflow-hidden">{fileEditorColumn}</div>
        </Panel>
      </Group>
      {explorerContextMenuPortal}
      {editorContextMenuPortal}
    </div>
  );
};
