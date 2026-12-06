import { useEffect, useRef } from "react";
import {
  PANEL_SHORTCUT_BINDINGS,
  PANEL_SHORTCUT_TARGETS,
  type PanelShortcutTarget,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { useIsMobile } from "@hooks/useMediaQuery";
import { isStandalone } from "@hooks/useVsCodeApi";
import { triggerPanelAnimation } from "@utils/panelAnimation";
import { isPromptEditorStepType } from "@utils/stepDraftContent";
import {
  isAltShortcutLeftToFocus,
  matchesAltShortcut,
  type AltShortcutKeyEvent,
} from "@utils/altShortcuts";
import { WebviewLog } from "@utils/logger";

/** The panel a keypress toggles, if any. */
export function resolvePanelShortcutTarget(
  event: AltShortcutKeyEvent
): PanelShortcutTarget | null {
  return (
    Object.values(PANEL_SHORTCUT_TARGETS).find((target) =>
      matchesAltShortcut(event, PANEL_SHORTCUT_BINDINGS[target])
    ) ?? null
  );
}

/**
 * What a panel shortcut does. Returning `false` declines the press, which
 * then reaches the focused element as if no shortcut were bound — for a
 * panel that isn't available right now.
 */
export type PanelShortcutAction = () => void | false;

/** A missing or undefined entry leaves that key alone. */
export type PanelShortcutActions = Partial<
  Record<PanelShortcutTarget, PanelShortcutAction | undefined>
>;

/**
 * Listens for the panel shortcuts in `actions` (see
 * dev/reference/KEYBOARD_SHORTCUTS.md). The listener runs in the window
 * capture phase so the keys work from the prompt editor, ahead of
 * CodeMirror; like every Alt shortcut it leaves the key to an open modal or
 * a focused terminal.
 */
export function usePanelShortcuts(actions: PanelShortcutActions) {
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = resolvePanelShortcutTarget(e);
      if (!target) return;
      const action = actionsRef.current[target];
      if (!action || isAltShortcutLeftToFocus(e)) return;
      if (action() === false) return;

      e.preventDefault();
      e.stopPropagation();
      WebviewLog.info(`[PanelShortcut] ${target}`);
    };

    window.addEventListener("keydown", handler, { capture: true });
    return () =>
      window.removeEventListener("keydown", handler, { capture: true });
  }, []);
}

/** Collapse or expand a resizable panel, animated like its header's click. */
const animated =
  (toggle: () => void): PanelShortcutAction =>
  () => {
    triggerPanelAnimation();
    toggle();
  };

/**
 * Toggle the prompt properties drawer, expanding a collapsed step editor to
 * show it open. Declined when the drawer doesn't apply: the editor holds a
 * script or workflow step, or several steps are selected (the footer's
 * Properties button is hidden or disabled then too).
 */
function togglePromptPropertiesDrawer(): void | false {
  const { stepType, multiSelection } = useEditorStore.getState();
  if (multiSelection !== null || !isPromptEditorStepType(stepType)) {
    return false;
  }
  const ui = useUiStore.getState();
  if (!ui.editorCollapsed) {
    ui.togglePromptPropertiesDrawer();
    return;
  }
  triggerPanelAnimation();
  ui.setEditorCollapsed(false);
  ui.openPromptPropertiesDrawer();
}

interface AppPanelShortcutOptions {
  /** App's animated Steps toggle for the narrow layout's overlay. */
  onToggleMobileSteps: () => void;
  /** App's animated Workflow Properties toggle for the narrow layout's overlay. */
  onToggleMobileWorkflowProps: () => void;
}

/**
 * The app-level panel shortcuts: the Steps and Workflow Properties panels
 * (side panels on desktop, overlays in the narrow layout), the step editor
 * and its prompt properties drawer, Global Settings, History Search, and the
 * workspace viewer (browser dashboard only). The output panel's shortcut
 * belongs to `OutputSection`, which prepares its own layout before it
 * collapses.
 */
export function useAppPanelShortcuts({
  onToggleMobileSteps,
  onToggleMobileWorkflowProps,
}: AppPanelShortcutOptions) {
  const isMobile = useIsMobile();
  const ui = useUiStore.getState;

  usePanelShortcuts({
    [PANEL_SHORTCUT_TARGETS.STEPS]: isMobile
      ? onToggleMobileSteps
      : animated(() => ui().togglePromptsCollapse()),
    [PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES]: isMobile
      ? onToggleMobileWorkflowProps
      : animated(() => ui().toggleSettingsCollapse()),
    [PANEL_SHORTCUT_TARGETS.STEP_EDITOR]: animated(() =>
      ui().toggleEditorCollapse()
    ),
    [PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES]: togglePromptPropertiesDrawer,
    [PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS]: () => ui().toggleGlobalSettings(),
    [PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH]: () => ui().toggleHistorySearch(),
    [PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER]: isStandalone
      ? () => useWorkspaceViewerStore.getState().toggle()
      : undefined,
  });
}
