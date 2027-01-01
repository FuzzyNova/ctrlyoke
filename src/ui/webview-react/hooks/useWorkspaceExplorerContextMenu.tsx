import { useCallback, useState } from "react";
import {
  ContextMenu,
  type ContextMenuItem,
  type ContextMenuState,
} from "@components/shared/ContextMenu";
import { useWorkflowFileMenuItems } from "@hooks/useWorkflowFileMenuItems";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import {
  workspaceCopyEntry,
  workspaceDeleteEntry,
  workspaceMoveEntry,
} from "@utils/hostedApi";
import { WebviewLog } from "@utils/logger";
import { writeClipboardText } from "@utils/clipboard";
import { toAbsoluteWorkspacePath } from "@utils/workspacePaths";
import { workspaceEntryReference } from "@utils/workspaceEntryReference";
import type { WorkspaceEntry } from "@root/types/HostedWorkspaceViewerTypes";
import { MESSAGE_TYPES, PROMPT_EDITOR_INSERT_MODES } from "@/types/messages";
import { WorkspaceFileDeleteConfirmModal } from "@components/shared/WorkspaceFileDeleteConfirmModal";
import {
  CLIPBOARD_OPERATIONS,
  WORKSPACE_ENTRY_KINDS,
} from "@root/types/DashboardConstants";
import { normalizePagedPath } from "@utils/pagedListing";

export interface WorkspaceClipboard {
  operation: (typeof CLIPBOARD_OPERATIONS)[keyof typeof CLIPBOARD_OPERATIONS];
  path: string;
  kind:
    typeof WORKSPACE_ENTRY_KINDS.FILE | typeof WORKSPACE_ENTRY_KINDS.DIRECTORY;
}

export interface UseWorkspaceExplorerContextMenuOptions {
  explorerPath: string;
  /**
   * True when the current directory listing is the virtual top level of a
   * multi-root workspace (one entry per root folder). Cut/Copy/Delete/Paste
   * are disabled in that view since each entry represents an entire
   * workspace root, not a real file or subdirectory.
   */
  isRootsList: boolean;
  /** True when the listed folder is outside the workspace. */
  isExternalListing: boolean;
  onRefresh: (affectedPath?: string) => void;
  onOpenFile: (path: string) => void;
  onViewFileHistory: (path: string) => void;
}

/**
 * The entry actions the explorer's context menu shares with the file
 * toolbar, so both show the same labels, icons and disabled states.
 */
export interface WorkspaceEntryActions {
  /** Null for a file opened once. */
  addToCtrlYoke: ContextMenuItem | null;
  /** Null for a directory, and outside the workspace. */
  viewFileHistory: ContextMenuItem | null;
  /** Null outside the workspace. */
  delete: ContextMenuItem | null;
}

/** How an entry outside the workspace limits its actions. */
export interface ExternalEntryAccess {
  /** Its folder is trusted, so agents can be pointed at it. */
  trusted: boolean;
}

const ROOT_DISABLED_TITLE = "Cannot modify a workspace root folder";

function buildPastedFilePath(sourcePath: string, destDir: string): string {
  const normalizedSourcePath = sourcePath.replace(/\\/g, "/");
  const normalizedDestDir = destDir.replace(/\\/g, "/").replace(/\/$/, "");
  const baseName = normalizedSourcePath.slice(
    normalizedSourcePath.lastIndexOf("/") + 1
  );
  return normalizedDestDir ? `${normalizedDestDir}/${baseName}` : baseName;
}

export function useWorkspaceExplorerContextMenu({
  explorerPath,
  isRootsList,
  isExternalListing,
  onRefresh,
  onOpenFile,
  onViewFileHistory,
}: UseWorkspaceExplorerContextMenuOptions) {
  const [clipboard, setClipboard] = useState<WorkspaceClipboard | null>(null);
  const buildWorkflowFileMenuItems = useWorkflowFileMenuItems();
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<WorkspaceEntry | null>(
    null
  );
  const [dontWarnAgain, setDontWarnAgain] = useState(false);
  const confirmDeleteOperations = useSettingsStore(
    (s) => s.globalSettings.confirmDeleteOperations
  );
  const workspaceRoot = useSettingsStore((s) => s.globalSettings.workspaceRoot);
  const isMultiRoot = useSettingsStore((s) => s.globalSettings.isMultiRoot);
  const vscode = useVsCodeApi();

  const handleAddToCtrlYoke = useCallback((entry: WorkspaceEntry) => {
    const ref = workspaceEntryReference(entry);
    const editorStore = useEditorStore.getState();
    editorStore.preparePromptEditorForInsert();
    editorStore.enqueuePromptEditorInsert({
      requestId: `workspace-explorer-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      references: [ref],
      mode: PROMPT_EDITOR_INSERT_MODES.APPEND,
    });
  }, []);

  const handleViewFileHistory = useCallback(
    (entry: WorkspaceEntry) => {
      if (entry.kind !== WORKSPACE_ENTRY_KINDS.FILE) return;
      onViewFileHistory(normalizePagedPath(entry.path));
    },
    [onViewFileHistory]
  );

  const performDelete = useCallback(
    async (path: string) => {
      try {
        await workspaceDeleteEntry({ path });
        useWorkspaceViewerStore.getState().deleteFilePath(path);
        onRefresh(path);
      } catch (err) {
        WebviewLog.error(
          "[useWorkspaceExplorerContextMenu] Delete failed:",
          err
        );
      }
    },
    [onRefresh]
  );

  const handleDelete = useCallback(
    (entry: WorkspaceEntry) => {
      if (confirmDeleteOperations) {
        setDontWarnAgain(false);
        setPendingDelete(entry);
      } else {
        void performDelete(entry.path);
      }
    },
    [confirmDeleteOperations, performDelete]
  );

  const handleDontWarnAgainChange = useCallback(
    (checked: boolean) => {
      setDontWarnAgain(checked);
      vscode.postMessage({
        type: MESSAGE_TYPES.UPDATE_CONFIRM_DELETE,
        value: !checked,
      });
    },
    [vscode]
  );

  const handleConfirmDelete = useCallback(() => {
    const entry = pendingDelete;
    setPendingDelete(null);
    if (entry) void performDelete(entry.path);
  }, [pendingDelete, performDelete]);

  const handlePaste = useCallback(async () => {
    if (!clipboard || isRootsList) return;
    const destDir = explorerPath;
    try {
      if (clipboard.operation === CLIPBOARD_OPERATIONS.CUT) {
        await workspaceMoveEntry({ sourcePath: clipboard.path, destDir });
        useWorkspaceViewerStore
          .getState()
          .moveFilePath(
            clipboard.path,
            buildPastedFilePath(clipboard.path, destDir)
          );
        setClipboard(null);
      } else {
        await workspaceCopyEntry({ sourcePath: clipboard.path, destDir });
      }
      onRefresh(
        clipboard.kind === WORKSPACE_ENTRY_KINDS.FILE
          ? buildPastedFilePath(clipboard.path, destDir)
          : destDir
      );
      if (clipboard.kind === WORKSPACE_ENTRY_KINDS.FILE) {
        onOpenFile(buildPastedFilePath(clipboard.path, destDir));
      }
    } catch (err) {
      WebviewLog.error("[useWorkspaceExplorerContextMenu] Paste failed:", err);
    }
  }, [clipboard, explorerPath, isRootsList, onOpenFile, onRefresh]);

  const getEntryActions = useCallback(
    (
      entry: WorkspaceEntry,
      isRootEntry = false,
      external?: ExternalEntryAccess
    ): WorkspaceEntryActions => ({
      addToCtrlYoke:
        external && !external.trusted
          ? null
          : {
              label:
                entry.kind === WORKSPACE_ENTRY_KINDS.FILE
                  ? "Add File to ctrlyoke"
                  : "Add Directory to ctrlyoke",
              icon: "codicon-add",
              disabled: false,
              onClick: () => handleAddToCtrlYoke(entry),
            },
      viewFileHistory:
        !external && entry.kind === WORKSPACE_ENTRY_KINDS.FILE
          ? {
              label: "View File History",
              icon: "codicon-history",
              disabled: false,
              onClick: () => handleViewFileHistory(entry),
            }
          : null,
      delete: external
        ? null
        : {
            label: "Delete",
            icon: "codicon-trash",
            disabled: entry.path.length === 0 || isRootEntry,
            disabledTitle:
              entry.path.length === 0
                ? "Cannot delete workspace root"
                : isRootEntry
                  ? ROOT_DISABLED_TITLE
                  : undefined,
            onClick: () => {
              if (!entry.path) return;
              handleDelete(entry);
            },
          },
    }),
    [handleAddToCtrlYoke, handleDelete, handleViewFileHistory]
  );

  const getCopyPathItems = useCallback(
    (entry: WorkspaceEntry): ContextMenuItem[] => {
      const copyItem = (label: string, text: string): ContextMenuItem => ({
        label,
        icon: "codicon-copy",
        disabled: false,
        onClick: () => void writeClipboardText(text),
      });
      // Outside the workspace the entry's path is absolute already.
      if (isExternalListing) return [copyItem("Copy Path", entry.path)];
      // Multi-root viewer paths start with a folder name, which the client
      // cannot resolve to a location on disk.
      const canCopyAbsolute = !isMultiRoot && workspaceRoot.length > 0;
      return [
        {
          ...copyItem(
            "Copy Path",
            toAbsoluteWorkspacePath(entry.path, workspaceRoot)
          ),
          disabled: !canCopyAbsolute,
          disabledTitle: canCopyAbsolute
            ? undefined
            : "Not available in a multi-root workspace",
        },
        copyItem("Copy Relative Path", normalizePagedPath(entry.path)),
      ];
    },
    [isExternalListing, isMultiRoot, workspaceRoot]
  );

  const openContextMenu = useCallback(
    (x: number, y: number, entry: WorkspaceEntry) => {
      if (isExternalListing) {
        // Only trusted folders can be listed, and the server refuses every
        // change to their entries.
        const { addToCtrlYoke } = getEntryActions(entry, false, {
          trusted: true,
        });
        setContextMenu({
          x,
          y,
          items: [
            ...getCopyPathItems(entry),
            ...(addToCtrlYoke
              ? [{ type: "divider" as const }, addToCtrlYoke]
              : []),
          ],
        });
        return;
      }
      const rootDisabledTitle = isRootsList ? ROOT_DISABLED_TITLE : undefined;
      const actions = getEntryActions(entry, isRootsList);

      setContextMenu({
        x,
        y,
        items: [
          {
            label: "Cut",
            icon: "codicon-screen-cut",
            disabled: isRootsList,
            disabledTitle: rootDisabledTitle,
            onClick: () => {
              setClipboard({
                operation: CLIPBOARD_OPERATIONS.CUT,
                path: entry.path,
                kind: entry.kind,
              });
            },
          },
          {
            label: "Copy",
            icon: "codicon-copy",
            disabled: isRootsList,
            disabledTitle: rootDisabledTitle,
            onClick: () => {
              setClipboard({
                operation: CLIPBOARD_OPERATIONS.COPY,
                path: entry.path,
                kind: entry.kind,
              });
            },
          },
          {
            label: "Paste",
            icon: "codicon-clippy",
            disabled: clipboard === null || isRootsList,
            disabledTitle: isRootsList
              ? rootDisabledTitle
              : clipboard === null
                ? "Nothing to paste"
                : undefined,
            onClick: () => {
              void handlePaste();
            },
          },
          { type: "divider" },
          ...getCopyPathItems(entry),
          { type: "divider" },
          ...(actions.addToCtrlYoke ? [actions.addToCtrlYoke] : []),
          ...(actions.viewFileHistory ? [actions.viewFileHistory] : []),
          ...(entry.kind === WORKSPACE_ENTRY_KINDS.FILE
            ? buildWorkflowFileMenuItems(normalizePagedPath(entry.path))
            : []),
          ...(actions.delete
            ? [{ type: "divider" as const }, actions.delete]
            : []),
        ],
      });
    },
    [
      buildWorkflowFileMenuItems,
      clipboard,
      getCopyPathItems,
      getEntryActions,
      handlePaste,
      isExternalListing,
      isRootsList,
    ]
  );

  // The delete confirmation travels with the context menu so a consumer that
  // renders the menu can never drop the modal and turn Delete into a no-op.
  const explorerContextMenuPortal = (
    <>
      {contextMenu ? (
        <ContextMenu {...contextMenu} onClose={() => setContextMenu(null)} />
      ) : null}
      <WorkspaceFileDeleteConfirmModal
        isOpen={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title={
          pendingDelete?.kind === WORKSPACE_ENTRY_KINDS.DIRECTORY
            ? "Delete Folder?"
            : "Delete File?"
        }
        message={
          pendingDelete?.kind === WORKSPACE_ENTRY_KINDS.DIRECTORY
            ? `Delete “${pendingDelete.name}” permanently? Everything inside this folder will also be deleted.`
            : `Delete “${pendingDelete?.name ?? ""}” permanently?`
        }
        confirmLabel="Delete"
        onConfirm={handleConfirmDelete}
        dontWarnAgain={dontWarnAgain}
        onDontWarnAgainChange={handleDontWarnAgainChange}
        dontWarnAgainLabel="Don't warn me again before deleting workspace files"
      />
    </>
  );

  return {
    clipboard,
    openContextMenu,
    getEntryActions,
    explorerContextMenuPortal,
  };
}
