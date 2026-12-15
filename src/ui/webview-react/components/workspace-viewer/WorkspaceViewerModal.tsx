import React, { useCallback, useState, useEffect, useRef } from "react";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { useSettingsStore } from "@store/settingsStore";
import { WorkspaceViewerHeader } from "./WorkspaceViewerHeader";
import { WorkspaceExplorerPane } from "./WorkspaceExplorerPane";
import { WorkspaceSourceControlPane } from "./WorkspaceSourceControlPane";
import { WorkspaceSearchPane } from "./WorkspaceSearchPane";
import { WorkspaceLanguageReferencesPanel } from "./WorkspaceLanguageReferencesPanel";
import { WORKSPACE_VIEWER_TABS } from "@root/types/DashboardConstants";
import { SLIDE_DOWN_PANEL_EXIT_DURATION_MS } from "@utils/panelAnimation";

/**
 * The workspace viewer: Explorer, Source Control and Search over the
 * workspace, in the hosted browser dashboard only.
 *
 * It opens like Global Settings and History Search: inside App's layout,
 * below the dashboard header (which keeps showing the workflow the viewer
 * belongs to) and over the content and the narrow layout's bottom bar. App
 * places it; `useExclusiveAppViews` keeps it and those two drawers from being
 * open together. Living inside App's root also means App's iOS keyboard
 * pinning and safe-area spacer already cover it.
 */
export const WorkspaceViewerModal: React.FC = () => {
  const isOpen = useWorkspaceViewerStore((s) => s.isOpen);
  const activeTab = useWorkspaceViewerStore((s) => s.activeTab);
  const close = useWorkspaceViewerStore((s) => s.close);
  const setActiveTab = useWorkspaceViewerStore((s) => s.setActiveTab);
  const workspacePath = useSettingsStore((s) => s.globalSettings.workspaceRoot);

  // Once opened, the modal stays mounted (hidden via CSS) rather than
  // unmounting on close. This keeps WorkspaceExplorerPane / WorkspaceFileEditor
  // alive across close/reopen so scroll position, markdown-preview toggle, and
  // CodeMirror undo history survive for free instead of resetting each time.
  const [everOpened, setEverOpened] = useState(isOpen);
  const [closing, setClosing] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setClosing(false);
      setEverOpened(true);
    } else if (everOpened) {
      setClosing(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setClosing(false);
        timerRef.current = null;
      }, SLIDE_DOWN_PANEL_EXIT_DURATION_MS);
    }
  }, [isOpen, everOpened]);

  const handleAnimationEnd = useCallback(() => {
    if (closing) {
      if (timerRef.current) clearTimeout(timerRef.current);
      setClosing(false);
    }
  }, [closing]);

  const handleClose = useCallback(() => {
    close();
  }, [close]);

  if (!everOpened) return null;

  return (
    <div
      className={`cy-touch-text absolute inset-0 z-drawer flex flex-col bg-sidebar-bg ${
        closing
          ? "animate-modal-exit"
          : isOpen
            ? "animate-modal-enter"
            : "hidden"
      }`}
      aria-hidden={!isOpen}
      onAnimationEnd={handleAnimationEnd}
    >
      <WorkspaceViewerHeader
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onClose={handleClose}
        workspacePath={workspacePath ?? undefined}
      />
      <div className="flex-1 overflow-hidden relative flex">
        <div className="relative min-w-0 flex-1 overflow-hidden">
          {activeTab === WORKSPACE_VIEWER_TABS.EXPLORER ? (
            <WorkspaceExplorerPane />
          ) : activeTab === WORKSPACE_VIEWER_TABS.SOURCE_CONTROL ? (
            <WorkspaceSourceControlPane />
          ) : (
            <WorkspaceSearchPane />
          )}
        </div>
        {/* References navigate the explorer, so they belong to its tab: a
            side column on desktop, a panel over the viewer on mobile. */}
        {activeTab === WORKSPACE_VIEWER_TABS.EXPLORER && (
          <WorkspaceLanguageReferencesPanel />
        )}
      </div>
    </div>
  );
};
