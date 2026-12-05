import { useEffect } from "react";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";

/**
 * Keeps at most one of the app views open: Global Settings, History Search
 * and the workspace viewer. All three open over the same area (below the
 * header, covering the content and the narrow layout's bottom bar), so a
 * second one would hide the first behind it with no way back but closing it.
 *
 * `uiStore` already keeps Settings and Search exclusive. The viewer lives in
 * its own store and opens from many places (the header, file links in the
 * output, `~git` references, the extension), so the rule is enforced here,
 * on the state change itself, rather than at every caller: whichever view
 * opened last wins.
 *
 * Opening any of them also leaves focus mode. On desktop focus mode is a
 * full-window overlay above the app views, so a view opened from a shortcut
 * (Ctrl+Shift+F) or a file link would otherwise open hidden beneath it.
 */
export function useExclusiveAppViews(): void {
  useEffect(() => {
    const unsubscribeViewer = useWorkspaceViewerStore.subscribe(
      (state, previous) => {
        if (!state.isOpen || previous.isOpen) return;
        const ui = useUiStore.getState();
        if (ui.isHistorySearchOpen) ui.closeHistorySearch();
        if (ui.globalSettingsOpen) ui.closeGlobalSettings();
        if (ui.focusModeOpen) ui.setFocusModeOpen(false);
      }
    );
    const unsubscribeUi = useUiStore.subscribe((state, previous) => {
      const opened =
        (state.isHistorySearchOpen && !previous.isHistorySearchOpen) ||
        (state.globalSettingsOpen && !previous.globalSettingsOpen);
      if (!opened) return;
      if (state.focusModeOpen) state.setFocusModeOpen(false);
      const viewer = useWorkspaceViewerStore.getState();
      if (viewer.isOpen) viewer.close();
    });
    return () => {
      unsubscribeViewer();
      unsubscribeUi();
    };
  }, []);
}
