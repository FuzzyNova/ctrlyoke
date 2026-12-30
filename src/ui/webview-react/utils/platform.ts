import {
  PANEL_SHORTCUT_BINDINGS,
  PICKER_SHORTCUT_BINDINGS,
  UI_PLATFORMS,
  type AltShortcutBinding,
  type PanelShortcutTarget,
  type PickerShortcutTarget,
  type UiPlatform,
} from "@root/types/DashboardConstants";

/** Friendly host-OS tag detected client-side from `navigator`. Single source for
 * this check — do not re-implement `navigator.platform`/`navigator.userAgent`
 * sniffing locally. */
export function detectPlatform(): UiPlatform {
  const platform = navigator.platform.toLowerCase();
  const userAgent = navigator.userAgent.toLowerCase();
  if (platform.includes("win") || userAgent.includes("windows")) {
    return UI_PLATFORMS.WINDOWS;
  }
  if (platform.includes("mac")) {
    return UI_PLATFORMS.MAC;
  }
  return UI_PLATFORMS.LINUX;
}

/** True on iPhone/iPod/iPad, including iPadOS Safari, which reports itself as
 * desktop macOS ("MacIntel") but has a touch screen. Every iOS browser is
 * WebKit underneath, so this also identifies iOS WebKit behavior. */
export function isIosDevice(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

/** True when the dashboard runs as an installed app (added to the home screen)
 * rather than in a browser tab. `navigator.standalone` is iOS-only. */
export function isInstalledWebApp(): boolean {
  return (
    (window.navigator as Navigator & { standalone?: boolean }).standalone ===
      true || window.matchMedia("(display-mode: standalone)").matches
  );
}

const MAC_MODIFIER_LABELS: Readonly<Record<string, string>> = {
  Ctrl: "Cmd",
  Alt: "Option",
};

/**
 * Joins modifier/key parts into a shortcut label, swapping "Ctrl" for "Cmd"
 * and "Alt" for "Option" on macOS. Only use this for shortcuts whose handler
 * actually checks `e.ctrlKey || e.metaKey` (so Cmd genuinely triggers the
 * action there) — it must NOT be applied to the deliberately-literal-Ctrl Run/Queue shortcuts
 * (see dev/reference/KEYBOARD_SHORTCUTS.md) or to terminal control-key
 * labels in `TerminalControlBarEditor.tsx`, which represent PTY byte
 * sequences that stay literal Ctrl on every OS. "Alt" is always safe to pass:
 * `e.altKey` is the Option key on macOS.
 */
export function formatShortcut(...parts: string[]): string {
  const isMac = detectPlatform() === UI_PLATFORMS.MAC;
  return parts
    .map((part) => (isMac ? (MAC_MODIFIER_LABELS[part] ?? part) : part))
    .join("+");
}

/**
 * The prompt editor's steer shortcut, "Alt+Enter" ("Option+Enter" on macOS).
 * Unlike Run and Queue it follows the platform: it is an Alt shortcut, and
 * `e.altKey` is the Option key.
 */
export function formatSteerShortcut(): string {
  return formatShortcut("Alt", "Enter");
}

/**
 * The prompt editor's Run in Parallel shortcut, "Alt+Shift+Enter"
 * ("Option+Shift+Enter" on macOS): the steer shortcut plus Shift.
 */
export function formatRunInParallelShortcut(): string {
  return formatShortcut("Alt", "Shift", "Enter");
}

/**
 * The Run in New Workflow shortcut, "Ctrl+Alt+Shift+Enter". Its Ctrl is literal
 * on every platform, like Run's; only Alt follows the platform
 * ("Ctrl+Option+Shift+Enter" on macOS).
 */
export function formatRunInNewWorkflowShortcut(): string {
  return `Ctrl+${formatShortcut("Alt", "Shift", "Enter")}`;
}

/** Label for an Alt shortcut, e.g. "Alt+Shift+M" ("Option+Shift+M" on macOS). */
export function formatAltShortcut({
  shift,
  letter,
}: AltShortcutBinding): string {
  return formatShortcut("Alt", ...(shift ? ["Shift"] : []), letter);
}

/** Label for a picker shortcut, e.g. "Alt+Shift+M" ("Option+Shift+M" on macOS). */
export function formatPickerShortcut(target: PickerShortcutTarget): string {
  return formatAltShortcut(PICKER_SHORTCUT_BINDINGS[target]);
}

/** Append a picker's shortcut to its tooltip as a final paragraph. */
export function withPickerShortcutHint(
  title: string | undefined,
  target: PickerShortcutTarget | undefined
): string | undefined {
  if (!target) return title;
  const hint = `Shortcut: ${formatPickerShortcut(target)}`;
  return title ? `${title}\n\n${hint}` : hint;
}

/** Label for a panel shortcut, e.g. "Alt+S" ("Option+S" on macOS). */
export function formatPanelShortcut(target: PanelShortcutTarget): string {
  return formatAltShortcut(PANEL_SHORTCUT_BINDINGS[target]);
}

/** A panel toggle's tooltip with its shortcut, e.g. "Steps (Alt+S)". */
export function withPanelShortcutHint(
  title: string,
  target: PanelShortcutTarget
): string {
  return `${title} (${formatPanelShortcut(target)})`;
}
