/**
 * The dashboard's keyboard shortcuts as data, for the "Keyboard shortcuts"
 * dialog. Alt shortcuts take their keys from the same bindings the handlers
 * match on (`PANEL_SHORTCUT_BINDINGS`, `PICKER_SHORTCUT_BINDINGS`, ...), so a
 * rebinding there shows up here. The remaining keys are written out because
 * their handlers match them inline; see dev/reference/KEYBOARD_SHORTCUTS.md.
 */
import {
  PANEL_SHORTCUT_TARGETS,
  PICKER_SHORTCUT_TARGETS,
  type PanelShortcutTarget,
  type PickerShortcutTarget,
} from "@root/types/DashboardConstants";
import {
  formatPanelShortcut,
  formatPickerShortcut,
  formatShortcut,
  formatRunInNewWorkflowShortcut,
  formatRunInParallelShortcut,
  formatSteerShortcut,
} from "./platform";

export interface KeyboardShortcutEntry {
  /** Platform-aware label, e.g. "Option+S" on macOS. */
  keys: string;
  action: string;
}

export interface KeyboardShortcutGroup {
  title: string;
  entries: KeyboardShortcutEntry[];
}

const PANEL_ACTIONS: Record<PanelShortcutTarget, string> = {
  [PANEL_SHORTCUT_TARGETS.STEPS]: "Expand or collapse the Steps panel",
  [PANEL_SHORTCUT_TARGETS.STEP_EDITOR]: "Expand or collapse the step editor",
  [PANEL_SHORTCUT_TARGETS.OUTPUT]: "Expand or collapse the output",
  [PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES]:
    "Expand or collapse Workflow Properties",
  [PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES]:
    "Open or close the properties drawer of the prompt you're editing",
  [PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS]: "Open or close Settings",
  [PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH]: "Open or close Search History",
  [PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER]:
    "Open or close the workspace viewer",
};

const PICKER_ACTIONS: Record<PickerShortcutTarget, string> = {
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_HARNESS]: "Pick the workflow harness",
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_MODEL]: "Pick the workflow model",
  [PICKER_SHORTCUT_TARGETS.WORKFLOW_RESUME]:
    "Pick the workflow's resume session setting",
  [PICKER_SHORTCUT_TARGETS.STEP_HARNESS]:
    "Pick the harness for the step you're editing",
  [PICKER_SHORTCUT_TARGETS.STEP_MODEL]:
    "Pick the model for the step you're editing",
  [PICKER_SHORTCUT_TARGETS.STEP_RESUME]:
    "Pick the resume session setting for the step you're editing",
};

/** Alt shortcuts that are neither panel nor picker shortcuts. */
export interface ExtraAltShortcuts {
  /** Each is a label from `formatAltShortcut` plus what it does. */
  readLastResponse: string;
  readStepResponse: string;
  showShortcuts: string;
  /** False in the VS Code panel, which has no workspace viewer shortcut. */
  isBrowserDashboard: boolean;
}

/** The groups shown in the dialog, in reading order. */
export function getKeyboardShortcutGroups(
  extra: ExtraAltShortcuts
): KeyboardShortcutGroup[] {
  return [
    {
      title: "Prompts and workflows",
      entries: [
        { keys: formatShortcut("Ctrl", "N"), action: "New blank workflow" },
        {
          keys: formatShortcut("Ctrl", "Shift", "N"),
          action: "New workflow from a template",
        },
        // Literal Ctrl on every platform; see KEYBOARD_SHORTCUTS.md.
        {
          keys: "Ctrl+Enter",
          action: "Append the prompt in the editor and run it",
        },
        {
          keys: "Ctrl+Shift+Enter",
          action: "Append the prompt in the editor without running it",
        },
        {
          keys: formatSteerShortcut(),
          action:
            "Send the prompt in the editor to the running step as a steer",
        },
        {
          keys: formatRunInParallelShortcut(),
          action:
            "Run the prompt in the editor in parallel with the running step",
        },
        {
          keys: formatRunInNewWorkflowShortcut(),
          action: "Run the prompt in the editor in a new workflow",
        },
        { keys: formatShortcut("Ctrl", "F"), action: "Find in the output" },
        {
          keys: formatShortcut("Ctrl", "Z"),
          action: "Undo the last workflow edit",
        },
        {
          keys: formatShortcut("Ctrl", "Y"),
          action: "Redo the last undone workflow edit",
        },
      ],
    },
    {
      title: "Prompt editor",
      entries: [
        { keys: formatShortcut("Ctrl", "B"), action: "Bold" },
        { keys: formatShortcut("Ctrl", "I"), action: "Italic" },
        { keys: formatShortcut("Ctrl", "K"), action: "Insert a link" },
        {
          keys: formatShortcut("Ctrl", "E"),
          action: "Inline code, or a code block for several lines",
        },
        { keys: formatShortcut("Ctrl", "Shift", "E"), action: "Code block" },
        {
          keys: formatShortcut("Ctrl", "/"),
          action: "Comment or uncomment (comments are still sent)",
        },
        { keys: "Tab", action: "Indent the selection or list item" },
        { keys: "Shift+Tab", action: "Unindent" },
        { keys: "Esc, then Tab", action: "Move focus out of the editor" },
        { keys: formatShortcut("Ctrl", "L"), action: "Select the line" },
        {
          keys: formatShortcut("Alt", "Up/Down"),
          action: "Move the line up or down",
        },
        {
          keys: formatShortcut("Shift", "Alt", "Up/Down"),
          action: "Copy the line up or down",
        },
        {
          keys: formatShortcut("Ctrl", "Shift", "K"),
          action: "Delete the line",
        },
        {
          keys: formatShortcut("Ctrl", "D"),
          action: "Select the next match of the selection",
        },
        {
          keys: formatShortcut("Ctrl", "Shift", "L"),
          action: "Select every match of the selection",
        },
        {
          keys: formatShortcut("Ctrl", "Alt", "Up/Down"),
          action: "Add a cursor above or below",
        },
      ],
    },
    {
      title: "Panels",
      entries: Object.values(PANEL_SHORTCUT_TARGETS)
        .filter(
          (target) =>
            extra.isBrowserDashboard ||
            target !== PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER
        )
        .map((target) => ({
          keys: formatPanelShortcut(target),
          action: PANEL_ACTIONS[target],
        })),
    },
    {
      title: "Pickers",
      entries: Object.values(PICKER_SHORTCUT_TARGETS).map((target) => ({
        keys: formatPickerShortcut(target),
        action: PICKER_ACTIONS[target],
      })),
    },
    {
      title: "Screen readers and help",
      entries: [
        {
          keys: extra.readLastResponse,
          action: "Read the last finished response",
        },
        {
          keys: extra.readStepResponse,
          action: "Pick a step and read its response",
        },
        { keys: extra.showShortcuts, action: "Show this list" },
      ],
    },
  ];
}
