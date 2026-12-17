import { describe, expect, it } from "vitest";
import {
  PANEL_SHORTCUT_TARGETS,
  PICKER_SHORTCUT_TARGETS,
} from "@root/types/DashboardConstants";
import { getKeyboardShortcutGroups } from "@utils/keyboardShortcuts";
import { formatPanelShortcut, formatPickerShortcut } from "@utils/platform";

const extra = {
  readLastResponse: "Alt+L",
  readStepResponse: "Alt+Shift+L",
  showShortcuts: "Alt+Q",
};
const groups = getKeyboardShortcutGroups({
  ...extra,
  isBrowserDashboard: true,
});
const allKeys = groups.flatMap((group) => group.entries.map((e) => e.keys));

describe("getKeyboardShortcutGroups", () => {
  it.each(Object.values(PANEL_SHORTCUT_TARGETS))(
    "lists the %s panel shortcut",
    (target) => {
      expect(allKeys).toContain(formatPanelShortcut(target));
    }
  );

  it.each(Object.values(PICKER_SHORTCUT_TARGETS))(
    "lists the %s picker shortcut",
    (target) => {
      expect(allKeys).toContain(formatPickerShortcut(target));
    }
  );

  it("lists each key combination once", () => {
    expect(new Set(allKeys).size).toBe(allKeys.length);
  });

  it("leaves out the workspace viewer in the VS Code panel", () => {
    const panelKeys = getKeyboardShortcutGroups({
      ...extra,
      isBrowserDashboard: false,
    }).flatMap((group) => group.entries.map((e) => e.keys));
    expect(panelKeys).not.toContain(
      formatPanelShortcut(PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER)
    );
    expect(panelKeys).toContain(
      formatPanelShortcut(PANEL_SHORTCUT_TARGETS.OUTPUT)
    );
  });
});
