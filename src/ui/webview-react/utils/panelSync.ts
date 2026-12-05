import type { MutableRefObject } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";

/**
 * Computes stable defaultSize values for the output/editor center panel pair.
 * Output fills remaining space (undefined = flexGrow:1) when not collapsed.
 * Editor mounts at its last pixel size when both panels are open.
 * Handles all collapse combinations: both open, one collapsed, both collapsed.
 * A collapsed panel mounts at `collapsedPx` (see usePanelCollapsedSizePx).
 */
export function centerPanelMountDefaults(
  outputCollapsed: boolean,
  editorCollapsed: boolean,
  editorPx: number,
  collapsedPx: number
): { output: string | undefined; editor: string | undefined } {
  const collapsedSize = `${collapsedPx}px`;
  return {
    output: outputCollapsed ? collapsedSize : undefined,
    editor: editorCollapsed
      ? collapsedSize
      : outputCollapsed
        ? undefined
        : `${editorPx}px`,
  };
}

/**
 * Synchronizes a collapsible panel to the requested state without issuing
 * redundant imperative calls. This matters for the two-panel center layout:
 * calling expand() on a panel that already mounted open can disturb the
 * sibling panel's collapsed state when the Group remounts.
 */
export function syncCollapsiblePanel(
  panelRef: MutableRefObject<PanelImperativeHandle | null>,
  shouldBeCollapsed: boolean
): void {
  const panel = panelRef.current;
  if (!panel) return;

  const isCollapsed = panel.isCollapsed();

  if (shouldBeCollapsed) {
    if (!isCollapsed) {
      panel.collapse();
    }
    return;
  }

  if (isCollapsed) {
    panel.expand();
  }
}
