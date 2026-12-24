import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { webviewRawStorage } from "@utils/webviewStateStorage";
import type {
  SourceControlFile,
  DiffKind,
  WorkspaceCommitInfo,
  WorkspaceRepo,
  WorkspaceSearchResponse,
  WorkspaceSearchResult,
  WorkspaceSearchScope,
  WorkspaceSearchStatus,
  WorkspaceDiffEntry,
  WorkspaceMediaDiffSides,
  WorkspaceScmDiffResponse,
  WorkspaceFileResponse,
} from "@root/types/HostedWorkspaceViewerTypes";
import {
  DIFF_PAYLOAD_KINDS,
  type DiffPayloadKind,
} from "@root/types/DashboardConstants";
import type { ParsedDiffFile } from "@utils/rdvAdapter";
import { normalizePagedPath } from "@utils/pagedListing";
import { isOutsideWorkspaceViewerPath } from "@components/shared/fileBrowserShared";

// ============================================================================
// Types
// ============================================================================

export type PendingNavigation =
  | {
      type: "file";
      filePath: string;
      startLine?: number;
      endLine?: number;
      /** Set for a file outside every workspace root (e.g. the user-scope
       * settings.json) — the consumer must skip explorer-tree navigation. */
      external?: boolean;
    }
  | { type: "directory"; dirPath: string };

export interface PendingFileHistory {
  path: string;
  repoId: string | null;
  generation: number;
}

/** A position in a workspace file: `line` is 1-based, `character` is the
 * 0-based UTF-16 column, as LSP and JS string indices count it. */
export interface LanguageReferencePosition {
  path: string;
  line: number;
  character: number;
}

/** One reference to a symbol. Symbols never span lines, so a reference is a
 * single line plus the column range of the symbol on it. */
export interface LanguageReferenceResult {
  path: string;
  line: number;
  startCharacter: number;
  endCharacter: number;
  /** The full text of the reference's line, once loaded. */
  preview?: string;
}

/** The reference the user last navigated to from the references panel. */
export interface LanguageReferenceSelection {
  path: string;
  line: number;
}

/** A "Find All References" query: where it was run and what it found. */
export interface LanguageReferencesView {
  origin: LanguageReferencePosition;
  /** Null while the query is still running. */
  results: LanguageReferenceResult[] | null;
  error: string | null;
  selected: LanguageReferenceSelection | null;
}

export function sameLanguageReferencePosition(
  a: LanguageReferencePosition,
  b: LanguageReferencePosition
): boolean {
  return a.path === b.path && a.line === b.line && a.character === b.character;
}

/**
 * Match a viewer path to the repo that owns it, for defaulting the SCM repo
 * selector to follow the open file. Viewer paths are folder-name-prefixed with
 * the root name in multi-root (`secondary/foo.ts`); the server supplies the
 * authoritative prefix → repo-id map (`prefixRepoIds`) so we never guess from
 * `label`/`id` — those diverge from the prefix when a root sits below its git
 * toplevel. Returns null for unprefixed/unknown paths (single-root falls back
 * to the first repo).
 *
 * The first-segment split mirrors `firstViewerSegment` in
 * `platform/WorkspaceViewerPath.ts`, which can't be imported here (it pulls in
 * `node:path`); keep the two in sync.
 */
function repoIdForPath(
  path: string | null,
  prefixRepoIds: Record<string, string>
): string | null {
  if (!path) return null;
  const firstSegment = path.replace(/\\/g, "/").split("/")[0];
  return prefixRepoIds[firstSegment] ?? null;
}

// ============================================================================
// State
// ============================================================================

interface CachedFileDraft {
  content: string;
}

export interface WorktreeDiffRequest {
  sourceCheckoutRoot: string;
  baseCommit: string;
  branchName: string;
}

interface WorkspaceViewerState {
  isOpen: boolean;
  activeTab: "explorer" | "sourceControl" | "search";

  // Explorer
  explorerPath: string;
  /** The last workspace folder shown, where Back returns from outside it. */
  lastWorkspaceExplorerPath: string;

  // File editor
  selectedFilePath: string | null;
  /** True when selectedFilePath is outside every workspace root (e.g. the
   * user-scope settings.json). The server's file response decides it. */
  selectedFileExternal: boolean;
  /** Set with `selectedFileExternal`: its folder can be listed (trusted). */
  selectedFileParentListable: boolean;
  /** False until the server has said whether the selected file is external. */
  selectedFileAccessKnown: boolean;
  fileContent: string;
  originalFileContent: string;
  fileDirty: boolean;
  fileLoading: boolean;
  fileSaving: boolean;
  fileReadOnly: boolean;
  fileReadOnlyReason: string | undefined;
  fileReadOnlyContentAvailable: boolean;
  /** Known media descriptor and raw URL. Null while a text file is selected. */
  fileMedia:
    (NonNullable<WorkspaceFileResponse["media"]> & { rawUrl: string }) | null;
  fileDrafts: Record<string, CachedFileDraft>;

  // Mobile: in explorer tab, whether the file editor is shown (vs directory list)
  mobileEditorVisible: boolean;

  // Mobile: in source control tab, whether the diff is shown (vs changed-file list)
  mobileDiffVisible: boolean;

  // Repos (multi-repo workspaces). Empty/one → the repo selector stays hidden.
  repos: WorkspaceRepo[];
  /** Server-supplied viewer-path prefix → repo-id map (authoritative; see `repoIdForPath`). */
  prefixRepoIds: Record<string, string>;
  /** Repo whose SCM state (status, diff, commit, history) the pane currently shows. */
  selectedRepoId: string | null;

  // Source control
  sourceControlFiles: SourceControlFile[];
  sourceControlLoading: boolean;
  selectedDiffPath: string | null;
  diffOldContent: string;
  diffNewContent: string;
  diffLanguage: string | undefined;
  diffKind: DiffKind | null;
  diffPayloadKind: DiffPayloadKind | null;
  diffMedia: WorkspaceMediaDiffSides | null;
  diffLoading: boolean;

  // Search
  searchQuery: string;
  searchScope: WorkspaceSearchScope;
  searchIncludeGitIgnored: boolean;
  searchResults: WorkspaceSearchResult[];
  searchLoading: boolean;
  /** Progress of the search `searchResults` came from; null before its first page. */
  searchStatus: WorkspaceSearchStatus | null;
  languageReferences: LanguageReferencesView | null;
  /** Mobile only: whether the references panel covers the viewer. Desktop
   * shows the panel whenever `languageReferences` is set. */
  languageReferencesPanelOpen: boolean;

  // Commit area
  commitMessage: string;
  committing: boolean;
  generatingCommitMessage: boolean;
  pushing: boolean;
  pulling: boolean;
  scmError: string | null;

  // Commit history
  currentBranch: string | null;
  detached: boolean;
  previousBranch: string | null;

  // Multi-file git-ref diff (e.g. from clicking a ~<hash> link in browser mode)
  diffFiles: ParsedDiffFile[] | null;
  diffNonTextEntries: WorkspaceDiffEntry[];
  diffRefLabel: string | null;
  diffRefLoading: boolean;
  /** Full commit metadata, present only when diffFiles came from a single commit ref. */
  diffCommitInfo: WorkspaceCommitInfo | null;
  /**
   * Raw git ref currently shown in the diff pane (commit hash or
   * `~diff`/`~staged`/`~stash:N`). Drives navigation URLs for commit/ref views.
   */
  diffRef: string | null;
  /** Worktree snapshot parameters used by the paged diff fetcher. */
  worktreeDiffRequest: WorktreeDiffRequest | null;
  /**
   * What the diff pane's multi-file ref diff is showing, for the viewer's
   * title bar: published by `WorkspaceDiffPane` while the diff is on screen
   * (the paged diff's label and count live in that pane's hook), else null.
   */
  diffTitle: WorkspaceDiffTitle | null;

  // Pending navigation (set externally, consumed by WorkspaceExplorerPane)
  pendingNavigation: PendingNavigation | null;
  // Pending diff selection (set externally, consumed by WorkspaceSourceControlPane)
  pendingDiff: string | null;
  // File-history projection (set externally, consumed by WorkspaceSourceControlPane)
  fileHistoryPath: string | null;
  fileHistoryRepoId: string | null;
  fileHistoryActive: boolean;
  pendingFileHistory: PendingFileHistory | null;
  fileHistoryGeneration: number;

  // General
  error: string | null;
}

export interface WorkspaceDiffTitle {
  /** e.g. "Commit abc1234", "Staged Changes" or "Branch feature". */
  label: string;
  fileCount: number;
}

// ============================================================================
// Actions
// ============================================================================

interface WorkspaceViewerActions {
  // Modal control
  open(): void;
  close(): void;
  /** Open when closed, close when open — the header's Explore button. */
  toggle(): void;
  reset(): void;
  setActiveTab(tab: "explorer" | "sourceControl" | "search"): void;

  // Explorer
  setExplorerPath(path: string): void;
  setLastWorkspaceExplorerPath(path: string): void;

  // File editor
  selectFile(path: string, external?: boolean): void;
  setSelectedFileAccess(external: boolean, parentListable: boolean): void;
  setFileContent(content: string): void;
  setLoadedFileContent(path: string, content: string): void;
  /** Load a known media file for raw preview (read-only, no text content). */
  setLoadedMedia(
    path: string,
    media: NonNullable<WorkspaceFileResponse["media"]> & { rawUrl: string }
  ): void;
  discardFileDraft(path: string, diskContent: string): void;
  markFileSaved(path: string, savedContent: string): void;
  setFileLoading(loading: boolean): void;
  setFileSaving(saving: boolean): void;
  setFileReadOnly(readOnly: boolean, reason?: string): void;
  setLoadedReadOnlyFileContent(
    path: string,
    content: string,
    reason?: string
  ): void;
  deleteFilePath(path: string): void;
  moveFilePath(sourcePath: string, destinationPath: string): void;
  clearFile(): void;

  // Mobile editor visibility
  setMobileEditorVisible(v: boolean): void;
  setMobileDiffVisible(v: boolean): void;
  setDiffTitle(title: WorkspaceDiffTitle | null): void;

  // Repos
  setRepos(repos: WorkspaceRepo[], prefixRepoIds: Record<string, string>): void;
  setSelectedRepoId(id: string | null): void;

  // Source control
  setSourceControlFiles(files: SourceControlFile[]): void;
  setSourceControlLoading(loading: boolean): void;
  selectDiff(path: string | null): void;
  clearDiff(): void;
  setDiffData(path: string, response: WorkspaceScmDiffResponse): void;
  setDiffLoading(loading: boolean): void;
  setCommitMessage(msg: string): void;
  setCommitting(v: boolean): void;
  setGeneratingCommitMessage(v: boolean): void;
  setPushing(v: boolean): void;
  setPulling(v: boolean): void;
  setScmError(err: string | null): void;
  setError(err: string | null): void;

  // Search
  setSearchQuery(query: string): void;
  setSearchScope(scope: WorkspaceSearchScope): void;
  setSearchIncludeGitIgnored(include: boolean): void;
  setSearchResults(results: WorkspaceSearchResult[]): void;
  setSearchLoading(loading: boolean): void;
  /** Appends a page's results in order and takes its status; ends loading. */
  appendSearchPage(page: WorkspaceSearchResponse): void;
  /** Drops results and status ahead of a new search. */
  resetSearchResults(): void;
  /**
   * Show the references for `origin`, keeping already-loaded results when the
   * origin is unchanged. With no selection the mobile panel opens; with one it
   * stays out of the way of the selected file.
   */
  showLanguageReferences(
    origin: LanguageReferencePosition,
    selected?: LanguageReferenceSelection | null
  ): void;
  /** Apply query results, ignored unless `origin` is still the one shown. */
  setLanguageReferenceResults(
    origin: LanguageReferencePosition,
    results: LanguageReferenceResult[],
    error?: string | null
  ): void;
  /** Navigate to a reference, keeping the result list available. */
  selectLanguageReference(selection: LanguageReferenceSelection): void;
  setLanguageReferencesPanelOpen(open: boolean): void;
  clearLanguageReferences(): void;

  // Commit history metadata used by the context menu and detached banner.
  setCurrentBranch(branch: string | null): void;
  setPreviousBranch(branch: string | null): void;
  setDetached(detached: boolean): void;

  // Git-ref diff (browser multi-file pane)
  openToGitRef(ref: string): void;
  /** Diff a recorded worktree run's branch against its recorded base commit. */
  openToWorktreeDiff(
    sourceCheckoutRoot: string,
    baseCommit: string,
    branchName: string
  ): void;

  // Pending navigation
  openToFile(filePath: string, startLine?: number, endLine?: number): void;
  /** Open a file outside every workspace root (e.g. the user-scope
   * settings.json) — skips explorer-tree navigation entirely. */
  openToExternalFile(filePath: string): void;
  openToDirectory(dirPath: string): void;
  clearPendingNavigation(): void;
  openToDiff(path: string): void;
  clearPendingDiff(): void;
  openToFileHistory(path: string): void;
  clearPendingFileHistory(): void;
  closeFileHistoryView(): void;
}

// ============================================================================
// Initial state
// ============================================================================

const INITIAL_STATE: WorkspaceViewerState = {
  isOpen: false,
  activeTab: "explorer",

  explorerPath: "",
  lastWorkspaceExplorerPath: "",

  selectedFilePath: null,
  selectedFileExternal: false,
  selectedFileParentListable: false,
  selectedFileAccessKnown: false,
  fileContent: "",
  originalFileContent: "",
  fileDirty: false,
  fileLoading: false,
  fileSaving: false,
  fileReadOnly: false,
  fileReadOnlyReason: undefined,
  fileReadOnlyContentAvailable: false,
  fileMedia: null,
  fileDrafts: {},

  mobileEditorVisible: false,
  mobileDiffVisible: false,

  repos: [],
  prefixRepoIds: {},
  selectedRepoId: null,

  sourceControlFiles: [],
  sourceControlLoading: false,
  selectedDiffPath: null,
  diffOldContent: "",
  diffNewContent: "",
  diffLanguage: undefined,
  diffKind: null,
  diffPayloadKind: null,
  diffMedia: null,
  diffLoading: false,

  searchQuery: "",
  searchScope: "both",
  searchIncludeGitIgnored: false,
  searchResults: [],
  searchLoading: false,
  searchStatus: null,
  languageReferences: null,
  languageReferencesPanelOpen: false,

  commitMessage: "",
  committing: false,
  generatingCommitMessage: false,
  pushing: false,
  pulling: false,
  scmError: null,

  currentBranch: null,
  detached: false,
  previousBranch: null,

  diffFiles: null,
  diffNonTextEntries: [],
  diffRefLabel: null,
  diffRefLoading: false,
  diffCommitInfo: null,
  diffRef: null,
  worktreeDiffRequest: null,
  diffTitle: null,

  pendingNavigation: null,
  pendingDiff: null,
  fileHistoryPath: null,
  fileHistoryRepoId: null,
  fileHistoryActive: false,
  pendingFileHistory: null,
  fileHistoryGeneration: 0,

  error: null,
};

// ============================================================================
// Store
// ============================================================================

/**
 * True while the selected file may be outside the workspace and the server has
 * not said yet. A workspace-relative path is not, so its actions never flicker.
 */
export function selectFileAccessPending(state: {
  selectedFilePath: string | null;
  selectedFileAccessKnown: boolean;
}): boolean {
  return (
    !state.selectedFileAccessKnown &&
    state.selectedFilePath !== null &&
    isOutsideWorkspaceViewerPath(state.selectedFilePath)
  );
}

export const useWorkspaceViewerStore = create<
  WorkspaceViewerState & WorkspaceViewerActions
>()(
  persist(
    (set, get) => ({
      ...INITIAL_STATE,

      // --- Modal control ---

      open() {
        set({ isOpen: true });
      },

      toggle() {
        if (get().isOpen) get().close();
        else get().open();
      },

      // The modal stays mounted while hidden, so a reopened viewer should show
      // exactly what was left: the search query and results, and the diff,
      // ref diff or file history in the SCM pane are kept. For the same
      // reason committing/generatingCommitMessage/pushing/pulling and the
      // search/diff loading flags are left alone: their requests keep running
      // and their own completion clears the flag. Resetting the SCM ones here
      // dropped the spinner mid-push and let a reopened viewer start a second.
      close() {
        set({
          isOpen: false,
          fileLoading: false,
          fileSaving: false,
          sourceControlLoading: false,
          pendingDiff: null,
          pendingFileHistory: null,
          scmError: null,
          error: null,
          languageReferences: null,
          languageReferencesPanelOpen: false,
        });
      },

      reset() {
        set({ ...INITIAL_STATE });
      },

      setActiveTab(tab) {
        set({ activeTab: tab });
      },

      // --- Explorer ---

      setExplorerPath(path) {
        set({ explorerPath: path });
      },

      setLastWorkspaceExplorerPath(path) {
        set({ lastWorkspaceExplorerPath: path });
      },

      // --- File editor ---

      selectFile(path, external = false) {
        const draft = get().fileDrafts[path];
        set({
          selectedFilePath: path,
          selectedFileExternal: external,
          selectedFileParentListable: false,
          selectedFileAccessKnown: external,
          fileContent: draft?.content ?? "",
          originalFileContent: "",
          fileDirty: draft !== undefined,
          fileReadOnly: false,
          fileReadOnlyReason: undefined,
          fileReadOnlyContentAvailable: false,
          fileMedia: null,
        });
      },

      setSelectedFileAccess(external, parentListable) {
        set({
          selectedFileExternal: external,
          selectedFileParentListable: parentListable,
          selectedFileAccessKnown: true,
        });
      },

      setFileContent(content) {
        const { selectedFilePath, originalFileContent, fileDrafts } = get();
        const fileDirty = content !== originalFileContent;
        const nextDrafts =
          selectedFilePath === null
            ? fileDrafts
            : fileDirty
              ? { ...fileDrafts, [selectedFilePath]: { content } }
              : Object.fromEntries(
                  Object.entries(fileDrafts).filter(
                    ([path]) => path !== selectedFilePath
                  )
                );

        set({ fileContent: content, fileDirty, fileDrafts: nextDrafts });
      },

      setLoadedFileContent(path, content) {
        const draft = get().fileDrafts[path];
        const fileContent = draft?.content ?? content;
        const fileDirty = fileContent !== content;
        const nextDrafts =
          draft !== undefined && !fileDirty
            ? Object.fromEntries(
                Object.entries(get().fileDrafts).filter(
                  ([draftPath]) => draftPath !== path
                )
              )
            : get().fileDrafts;

        set({
          selectedFilePath: path,
          fileContent,
          originalFileContent: content,
          fileDirty,
          fileDrafts: nextDrafts,
          fileReadOnly: false,
          fileReadOnlyReason: undefined,
          fileReadOnlyContentAvailable: false,
          fileMedia: null,
        });
      },

      setLoadedReadOnlyFileContent(path, content, reason) {
        const fileDrafts = { ...get().fileDrafts };
        delete fileDrafts[path];
        set({
          selectedFilePath: path,
          fileContent: content,
          originalFileContent: content,
          fileDirty: false,
          fileDrafts,
          fileReadOnly: true,
          fileReadOnlyReason: reason,
          fileReadOnlyContentAvailable: true,
          fileMedia: null,
        });
      },

      deleteFilePath(path) {
        const normalizedPath = normalizePagedPath(path).replace(/\/$/, "");
        const isWithinPath = (candidate: string) => {
          const normalizedCandidate = normalizePagedPath(candidate);
          return (
            normalizedCandidate === normalizedPath ||
            normalizedCandidate.startsWith(`${normalizedPath}/`)
          );
        };
        const { selectedFilePath, fileDrafts } = get();
        const nextDrafts = Object.fromEntries(
          Object.entries(fileDrafts).filter(
            ([draftPath]) => !isWithinPath(draftPath)
          )
        );
        const clearSelected =
          selectedFilePath !== null && isWithinPath(selectedFilePath);
        set({
          fileDrafts: nextDrafts,
          ...(clearSelected
            ? {
                selectedFilePath: null,
                selectedFileExternal: false,
                selectedFileParentListable: false,
                selectedFileAccessKnown: false,
                fileContent: "",
                originalFileContent: "",
                fileDirty: false,
                fileLoading: false,
                fileSaving: false,
                fileReadOnly: false,
                fileReadOnlyReason: undefined,
                fileReadOnlyContentAvailable: false,
                fileMedia: null,
              }
            : {}),
        });
      },

      moveFilePath(sourcePath, destinationPath) {
        const source = normalizePagedPath(sourcePath).replace(/\/$/, "");
        const destination = normalizePagedPath(destinationPath).replace(
          /\/$/,
          ""
        );
        const remapPath = (path: string) => {
          const normalizedPath = normalizePagedPath(path);
          if (normalizedPath === source) return destination;
          return normalizedPath.startsWith(`${source}/`)
            ? `${destination}${normalizedPath.slice(source.length)}`
            : null;
        };
        const { fileDrafts, selectedFilePath } = get();
        const nextDrafts = { ...fileDrafts };
        for (const [draftPath, draft] of Object.entries(fileDrafts)) {
          const movedPath = remapPath(draftPath);
          if (movedPath !== null) {
            delete nextDrafts[draftPath];
            nextDrafts[movedPath] = draft;
          }
        }
        const movedSelectedPath = selectedFilePath
          ? remapPath(selectedFilePath)
          : null;
        set({
          fileDrafts: nextDrafts,
          ...(movedSelectedPath !== null
            ? { selectedFilePath: movedSelectedPath }
            : {}),
        });
      },

      setLoadedMedia(path, media) {
        set({
          selectedFilePath: path,
          fileContent: "",
          originalFileContent: "",
          fileDirty: false,
          fileReadOnly: true,
          fileReadOnlyReason: undefined,
          fileReadOnlyContentAvailable: false,
          fileMedia: media,
        });
      },

      discardFileDraft(path, diskContent) {
        const nextDrafts = Object.fromEntries(
          Object.entries(get().fileDrafts).filter(
            ([draftPath]) => draftPath !== path
          )
        );

        set({
          selectedFilePath: path,
          fileContent: diskContent,
          originalFileContent: diskContent,
          fileDirty: false,
          fileReadOnly: false,
          fileReadOnlyReason: undefined,
          fileReadOnlyContentAvailable: false,
          fileDrafts: nextDrafts,
          fileMedia: null,
        });
      },

      markFileSaved(path, savedContent) {
        const { selectedFilePath, fileContent, fileDrafts } = get();
        if (selectedFilePath !== path) return;

        const nextDrafts = { ...fileDrafts };
        if (nextDrafts[path]?.content === savedContent) delete nextDrafts[path];

        set({
          originalFileContent: savedContent,
          fileDirty: fileContent !== savedContent,
          fileDrafts: nextDrafts,
        });
      },

      setFileLoading(loading) {
        set({ fileLoading: loading });
      },

      setFileSaving(saving) {
        set({ fileSaving: saving });
      },

      setFileReadOnly(readOnly, reason) {
        set({
          fileReadOnly: readOnly,
          fileReadOnlyReason: readOnly ? reason : undefined,
          fileReadOnlyContentAvailable: false,
          ...(readOnly ? { fileMedia: null } : {}),
        });
      },

      clearFile() {
        set({
          selectedFilePath: null,
          selectedFileExternal: false,
          selectedFileParentListable: false,
          selectedFileAccessKnown: false,
          fileContent: "",
          originalFileContent: "",
          fileDirty: false,
          fileReadOnly: false,
          fileReadOnlyReason: undefined,
          fileReadOnlyContentAvailable: false,
          fileMedia: null,
        });
      },

      // --- Mobile ---

      setMobileEditorVisible(v) {
        set({ mobileEditorVisible: v });
      },

      setMobileDiffVisible(v) {
        set({ mobileDiffVisible: v });
      },

      setDiffTitle(title) {
        const current = get().diffTitle;
        if (
          current === title ||
          (current !== null &&
            title !== null &&
            current.label === title.label &&
            current.fileCount === title.fileCount)
        ) {
          return;
        }
        set({ diffTitle: title });
      },

      // --- Repos ---

      setRepos(repos, prefixRepoIds) {
        const { selectedRepoId, selectedDiffPath, selectedFilePath } = get();
        const stillValid =
          selectedRepoId !== null &&
          repos.some((repo) => repo.id === selectedRepoId);
        const next = stillValid
          ? selectedRepoId
          : (repoIdForPath(
              selectedDiffPath ?? selectedFilePath,
              prefixRepoIds
            ) ??
            repos[0]?.id ??
            null);
        set({ repos, prefixRepoIds, selectedRepoId: next });
      },

      setSelectedRepoId(id) {
        set({ selectedRepoId: id });
      },

      // --- Source control ---

      setSourceControlFiles(files) {
        const selectedDiffPath = get().selectedDiffPath;
        const selectedStillExists =
          selectedDiffPath !== null &&
          files.some((file) => file.path === selectedDiffPath);

        set({
          sourceControlFiles: files,
          ...(selectedDiffPath !== null && !selectedStillExists
            ? {
                selectedDiffPath: null,
                diffOldContent: "",
                diffNewContent: "",
                diffLanguage: undefined,
                diffKind: null,
                diffPayloadKind: null,
                diffMedia: null,
                diffLoading: false,
              }
            : {}),
        });
      },

      setSourceControlLoading(loading) {
        set({ sourceControlLoading: loading });
      },

      selectDiff(path) {
        set({
          selectedDiffPath: path,
          fileHistoryPath: null,
          fileHistoryRepoId: null,
          fileHistoryActive: false,
          pendingFileHistory: null,
          diffPayloadKind: null,
          diffMedia: null,
          diffOldContent: "",
          diffNewContent: "",
          diffLanguage: undefined,
          diffKind: null,
          diffFiles: null,
          diffNonTextEntries: [],
          diffRefLabel: null,
          diffRefLoading: false,
          diffCommitInfo: null,
          diffRef: null,
          worktreeDiffRequest: null,
        });
      },

      clearDiff() {
        set({
          selectedDiffPath: null,
          diffOldContent: "",
          diffNewContent: "",
          diffLanguage: undefined,
          diffKind: null,
          diffPayloadKind: null,
          diffMedia: null,
          diffLoading: false,
          diffFiles: null,
          diffNonTextEntries: [],
          diffRefLabel: null,
          diffRefLoading: false,
          diffCommitInfo: null,
          diffRef: null,
          worktreeDiffRequest: null,
          pendingDiff: null,
          fileHistoryPath: null,
          fileHistoryRepoId: null,
          fileHistoryActive: false,
          pendingFileHistory: null,
        });
      },

      setDiffData(path, response) {
        if (get().selectedDiffPath !== path) return;
        const isText = response.payloadKind === DIFF_PAYLOAD_KINDS.TEXT;
        set({
          diffOldContent: isText ? response.oldContent : "",
          diffNewContent: isText ? response.newContent : "",
          diffLanguage: isText ? response.language : undefined,
          diffKind: response.kind,
          diffPayloadKind: response.payloadKind,
          diffMedia:
            response.payloadKind === DIFF_PAYLOAD_KINDS.MEDIA
              ? response.media
              : null,
        });
      },

      setDiffLoading(loading) {
        set({ diffLoading: loading });
      },

      setCommitMessage(msg) {
        set({ commitMessage: msg });
      },

      setCommitting(v) {
        set({ committing: v });
      },

      setGeneratingCommitMessage(v) {
        set({ generatingCommitMessage: v });
      },

      setPushing(v) {
        set({ pushing: v });
      },

      setPulling(v) {
        set({ pulling: v });
      },

      setScmError(err) {
        set({ scmError: err });
      },

      setError(err) {
        set({ error: err });
      },

      // --- Search ---

      setSearchQuery(query) {
        set({ searchQuery: query });
      },

      setSearchScope(scope) {
        set({ searchScope: scope });
      },

      setSearchIncludeGitIgnored(include) {
        set({ searchIncludeGitIgnored: include });
      },

      setSearchResults(results) {
        set({ searchResults: results });
      },

      setSearchLoading(loading) {
        set({ searchLoading: loading });
      },

      appendSearchPage({ results, ...status }) {
        set((state) => ({
          searchResults:
            results.length > 0
              ? [...state.searchResults, ...results]
              : state.searchResults,
          searchStatus: status,
          searchLoading: false,
        }));
      },

      resetSearchResults() {
        set({ searchResults: [], searchStatus: null, searchLoading: false });
      },

      showLanguageReferences(origin, selected = null) {
        const current = get().languageReferences;
        const keep =
          current !== null &&
          sameLanguageReferencePosition(current.origin, origin);
        set({
          languageReferences: {
            origin,
            results: keep ? current.results : null,
            error: keep ? current.error : null,
            selected,
          },
          languageReferencesPanelOpen: selected === null,
        });
      },

      setLanguageReferenceResults(origin, results, error = null) {
        const current = get().languageReferences;
        if (!current || !sameLanguageReferencePosition(current.origin, origin))
          return;
        set({ languageReferences: { ...current, results, error } });
      },

      selectLanguageReference(selection) {
        const current = get().languageReferences;
        if (!current) return;
        set({
          languageReferences: { ...current, selected: selection },
          languageReferencesPanelOpen: false,
        });
        get().openToFile(selection.path, selection.line, selection.line);
      },

      setLanguageReferencesPanelOpen(open) {
        set({ languageReferencesPanelOpen: open });
      },

      clearLanguageReferences() {
        set({ languageReferences: null, languageReferencesPanelOpen: false });
      },

      // --- Commit history metadata ---

      setCurrentBranch(branch) {
        set({ currentBranch: branch });
      },

      setPreviousBranch(branch) {
        set({ previousBranch: branch });
      },

      setDetached(detached) {
        set({ detached });
      },

      // --- Git-ref diff (browser multi-file) ---

      openToGitRef(ref) {
        set({
          isOpen: true,
          activeTab: "sourceControl",
          // Clear single-file diff so the pane switches to ref mode
          selectedDiffPath: null,
          diffRef: ref,
          worktreeDiffRequest: null,
          pendingDiff: null,
          pendingFileHistory: null,
          fileHistoryActive: false,
          fileHistoryPath: null,
          fileHistoryRepoId: null,
        });
      },

      openToWorktreeDiff(sourceCheckoutRoot, baseCommit, branchName) {
        set({
          isOpen: true,
          activeTab: "sourceControl",
          selectedDiffPath: null,
          diffFiles: null,
          diffNonTextEntries: [],
          diffRefLoading: false,
          diffCommitInfo: null,
          diffRef: null,
          worktreeDiffRequest: {
            sourceCheckoutRoot,
            baseCommit,
            branchName,
          },
          diffRefLabel: `Branch ${branchName}`,
          pendingDiff: null,
          pendingFileHistory: null,
          fileHistoryActive: false,
          fileHistoryPath: null,
          fileHistoryRepoId: null,
        });
      },

      // --- Pending navigation ---

      openToFile(filePath, startLine, endLine) {
        // Select the target synchronously so navigation history records the
        // destination immediately, before WorkspaceExplorerPane consumes the
        // pending request and starts the asynchronous file fetch.
        get().selectFile(filePath);
        set({
          isOpen: true,
          activeTab: "explorer",
          pendingNavigation: { type: "file", filePath, startLine, endLine },
        });
      },

      openToExternalFile(filePath) {
        get().selectFile(filePath, true);
        set({
          isOpen: true,
          activeTab: "explorer",
          pendingNavigation: { type: "file", filePath, external: true },
        });
      },

      openToDirectory(dirPath) {
        set({
          isOpen: true,
          activeTab: "explorer",
          pendingNavigation: { type: "directory", dirPath },
        });
      },

      clearPendingNavigation() {
        set({ pendingNavigation: null });
      },

      openToDiff(path) {
        set({
          isOpen: true,
          activeTab: "sourceControl",
          selectedDiffPath: path,
          pendingDiff: path,
          fileHistoryPath: null,
          fileHistoryRepoId: null,
          fileHistoryActive: false,
          pendingFileHistory: null,
          // Leaving ref mode for a single-file diff.
          diffFiles: null,
          diffRefLabel: null,
          diffRefLoading: false,
          diffCommitInfo: null,
          diffRef: null,
          worktreeDiffRequest: null,
        });
      },

      clearPendingDiff() {
        set({ pendingDiff: null });
      },

      openToFileHistory(path) {
        const normalizedPath = normalizePagedPath(path);
        const repoId = get().selectedRepoId;
        const generation = get().fileHistoryGeneration + 1;
        set({
          isOpen: true,
          activeTab: "sourceControl",
          selectedDiffPath: null,
          pendingDiff: null,
          fileHistoryPath: normalizedPath,
          fileHistoryRepoId: repoId,
          fileHistoryActive: true,
          pendingFileHistory: {
            path: normalizedPath,
            repoId,
            generation,
          },
          fileHistoryGeneration: generation,
          // Leaving ref mode for the file-history projection.
          diffFiles: null,
          diffNonTextEntries: [],
          diffRefLabel: null,
          diffRefLoading: false,
          diffCommitInfo: null,
          diffRef: null,
          worktreeDiffRequest: null,
        });
      },

      clearPendingFileHistory() {
        set({ pendingFileHistory: null });
      },

      closeFileHistoryView() {
        set({ fileHistoryActive: false, pendingFileHistory: null });
      },
    }),
    {
      name: "ctrlyoke-workspace-viewer-state",
      skipHydration: true,
      storage: createJSONStorage(() => webviewRawStorage),
      partialize: (state) => ({
        fileDrafts: state.fileDrafts,
      }),
    }
  )
);
