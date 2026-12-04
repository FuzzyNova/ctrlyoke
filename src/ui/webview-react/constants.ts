/**
 * Panel sizing constants for consistent layout management across mobile and desktop
 */

import {
  WORKFLOW_ROW_KINDS,
  WORKFLOW_ROW_TIERS,
} from "@root/types/DashboardConstants";

export { WORKFLOW_ROW_KINDS, WORKFLOW_ROW_TIERS };

/** Wording shared by file-copy frames, wrapper rows and editor cards. */
export const FILE_WORKFLOW_TEXT = {
  TITLE: "This run's file copy",
  COPY: (file: string) =>
    `Changes here apply to this run's copy of ${file}. Changes stay in this run; the file is not changed. Re-run reads the file again.`,
  CHANGED:
    "The file changed since this run read it. This run keeps its copy; Re-run reads the file again.",
  MISSING:
    "The file is no longer there. This run keeps its copy; restore the file before Re-run reads it again.",
  CHANGED_MARKER: "File changed",
  MISSING_MARKER: "File missing",
  PARENT_CONTINUED: (file: string) =>
    `The parent has continued past this step; this follow-up changes this run's copy of ${file} only, not what the parent already used.`,
  TRUSTED_ROOTS:
    "Trusted external roots are set by the workflow file and cannot be changed in this run's copy.",
  EDIT: "Open this run's copy",
  RUNS: (file: string, count: number) =>
    `Runs ${file} · ${count} ${count === 1 ? "step" : "steps"}`,
} as const;

export const WORKFLOW_SCHEDULE_FILTER_VALUES = {
  SCHEDULED: "scheduled",
  UNSCHEDULED: "unscheduled",
} as const;
export const ALL_WORKFLOW_SCHEDULE_FILTERS = Object.values(
  WORKFLOW_SCHEDULE_FILTER_VALUES
);
export const WORKFLOW_SCHEDULE_FILTER_OPTIONS = [
  { value: WORKFLOW_SCHEDULE_FILTER_VALUES.SCHEDULED, label: "Scheduled" },
  {
    value: WORKFLOW_SCHEDULE_FILTER_VALUES.UNSCHEDULED,
    label: "Not scheduled",
  },
];

/** Collapsed panel size - fixed height/width bar when panel is minimized */
export const PANEL_COLLAPSED_SIZE_DEFAULT = "30px";
export const PANEL_COLLAPSED_SIZE_DEFAULT_PX = 30;

/** Alternative collapsed size for prompts/settings panels (desktop) */
export const PANEL_COLLAPSED_SIZE_SIDEBAR = "32px";

/** Minimum panel size in pixels for desktop sidebar panels (prompts/settings) */
export const PANEL_MIN_SIZE_SIDEBAR = "192px";

/** Minimum panel size as percentage for vertical center panels (output/editor) */
export const PANEL_MIN_SIZE_CENTER = "15";

/** Minimum height in pixels for the prompt editor before it can collapse */
export const PANEL_MIN_SIZE_EDITOR = "100px";
export const PANEL_MIN_SIZE_EDITOR_PX = 100;

/** Minimum width in pixels for the desktop center column (output/editor) */
export const PANEL_MIN_SIZE_CENTER_COLUMN = "360px";

/** Maximum panel size in pixels for sidebar panels (prompts/settings) */
export const PANEL_MAX_SIZE_SIDEBAR = "480px";

/** Default width for the workspace viewer's left-hand list panel (explorer tree / SCM file list). */
export const WORKSPACE_VIEWER_SIDE_PANEL_DEFAULT_SIZE = "256px";

/** Minimum width for the workspace viewer's left-hand list panel. */
export const WORKSPACE_VIEWER_SIDE_PANEL_MIN_SIZE = "170px";

/** Maximum width for the workspace viewer's left-hand list panel, as a percentage of the pane. */
export const WORKSPACE_VIEWER_SIDE_PANEL_MAX_SIZE = "50%";

/** Default panel sizes for desktop layout — single source of truth for initial layout.
 *  steps/settings/editor are in pixels; output is a percentage. */
export const DEFAULT_DESKTOP_SIZES = {
  steps: 240,
  output: 60,
  editor: 180,
  settings: 240,
};

/** Default panel sizes for mobile layout — output is a percentage; editor is in pixels. */
export const DEFAULT_MOBILE_SIZES = {
  output: 50,
  editor: 200,
};

/** Shared timing and capacity contract for the transient toast viewport. */
export const TOAST_QUEUE_LIMIT = 10;
export const TOAST_MAX_VISIBLE_COUNT = 3;
export const TOAST_INFO_SUCCESS_TIMEOUT_MS = 5_000;
export const TOAST_WARNING_ERROR_TIMEOUT_MS = 12_000;
/**
 * How long a clicked Pause keeps showing as "pausing" while the extension's
 * authoritative state update has not been applied. Long enough to cover a busy
 * dashboard's message backlog in normal use; short enough that a request lost
 * in a reconnect gap does not pin the control in the pausing state.
 */
export const PAUSE_REQUEST_FEEDBACK_TIMEOUT_MS = 15_000;
export const TOAST_VIEWPORT_BOTTOM_OFFSET =
  "calc(var(--safe-area-bottom) + 3rem)";

/** Separator styling constants for consistent appearance and interaction */
/** Horizontal separator (vertical resize handle) - thin horizontal line */
export const SEPARATOR_HORIZONTAL =
  "h-0.5 bg-panel-border hover:bg-focus-border active:bg-focus-border cursor-row-resize transition-colors";

/** Vertical separator (horizontal resize handle) - thin vertical line */
export const SEPARATOR_VERTICAL =
  "w-0.5 bg-panel-border hover:bg-focus-border active:bg-focus-border cursor-col-resize transition-colors";

/**
 * Narrow-header widths below which disabled Run/Pause/Stop slots are hidden.
 * Each is the smallest viewport at which the narrow header's row 1
 * ([New][Save·Undo·Redo] [Run·Pause·Stop] [app nav]) holds all three slots at
 * touch sizing, measured in the hosted dashboard (Playwright, 2026-11-05):
 * the browser's app nav carries the extra Workspace Explorer button (37px), so
 * it needs more room than the VS Code panel. Re-measure if a row-1 button is
 * added or removed, or --cy-touch-target / touch padding changes. Tailwind
 * only sees literal class strings, so each class is spelled out in full.
 */
export const HEADER_RUN_SLOT_FIT_CLASSES = {
  standalone: {
    slot: "hidden min-[425px]:flex",
    divider: "hidden min-[425px]:block",
  },
  vscode: {
    slot: "hidden min-[388px]:flex",
    divider: "hidden min-[388px]:block",
  },
} as const;

/**
 * Narrow-header widths below which Undo/Redo (and the divider before them) are
 * hidden, so the app nav — Settings in particular — stays on screen. Each is
 * the narrowest the header's row 1 can get with Undo/Redo shown, measured in
 * the hosted dashboard (Playwright, 2026-11-09) with every disabled run slot
 * already hidden (HEADER_RUN_SLOT_FIT_CLASSES); the VS Code panel lacks the
 * Workspace Explorer button (37px). Undo and redo stay reachable through their
 * keyboard shortcuts. `contents` keeps the two buttons laid out inside the
 * Save group when shown. Re-measure alongside HEADER_RUN_SLOT_FIT_CLASSES.
 */
export const HEADER_UNDO_REDO_FIT_CLASSES = {
  standalone: "hidden min-[321px]:contents",
  vscode: "hidden min-[284px]:contents",
} as const;

/**
 * Header button sizing — single source of truth for button/icon size in the Header.
 * To tune the touch target HEIGHT, change --cy-touch-target in globals.css (one place).
 * To tune the icon size, change the `icon` value in the `touch` block below.
 */
export const HEADER_BUTTON_SIZES = {
  /** Desktop / VS Code: compact, matches VS Code native button density */
  default: {
    /** Padding + min-width for icon-only header buttons */
    iconButton: "min-w-[28px] px-2 py-1.5 text-sm",
    /** Height applied to grouped controls with a shared outer border */
    groupContainer: "",
    /** Main action button in split-button groups */
    splitButtonMain: "px-2 sm:px-3 py-1 text-sm",
    /** Dropdown trigger button in split-button groups */
    splitButtonDropdown: "px-2 py-1 text-sm",
    /** Font-size class applied to the codicon <i> element */
    icon: "codicon-sm",
    /** Height/padding applied to the mobile half-pill toggle buttons */
    mobileToggleButton: "py-1.5",
    /** Vertical padding for separator dividers inside button groups */
    separatorPy: "py-1",
  },
  /** Mobile / touch: height controlled by --cy-touch-target in globals.css */
  touch: {
    iconButton: "h-(--cy-touch-target) min-w-(--cy-touch-target) px-2 text-sm",
    groupContainer: "h-(--cy-touch-target)",
    splitButtonMain: "h-full px-2 sm:px-3 text-sm",
    splitButtonDropdown:
      "h-full min-w-[calc(var(--cy-touch-target)-2px)] px-2 text-sm",
    icon: "codicon-lg",
    mobileToggleButton: "h-(--cy-touch-target)",
    separatorPy: "h-full py-0",
  },
} as const;

/**
 * Editor footer button sizing — the compact split-button form used beside the
 * prompt editor controls.
 */
export const EDITOR_BUTTON_SIZES = {
  compact: {
    groupContainer: "",
    splitButtonMain: "px-3 py-1 text-xs",
    splitButtonDropdown: "px-2 py-1 text-xs",
    separatorPy: "py-1",
  },
} as const;

/**
 * Fixed track widths (px) for the workflow row layout — every row in the
 * dropdown (workflow list, running region, run panel) uses one three-line
 * layout regardless of dropdown width: harness icon, name, run indicator and
 * state badge on the first line; two lines of metadata beneath, with the
 * action rail centred across them. Only
 * the badge's form changes below `WORKFLOW_DROPDOWN_COMPACT_WIDTH`. These are
 * the source of truth for that breakpoint, computed below.
 */
export const WORKFLOW_ROW_TRACKS = {
  /** Mirrors the fixed `14px` harness-icon track; here so the budget below is complete. */
  harness: 14,
  /**
   * Fits the longest execution state label, "CANCELLING", and is never
   * narrower than `actions`: at full text the rail sits wholly under the
   * badge.
   */
  state: 90,
  /**
   * Widest `#1042 ›` drill affordance. The indicator itself is content-sized
   * and absent on rows with no other runs; this is its worst case in the
   * first-line budget below.
   */
  runIndicator: 52,
  /** Trailing action rail: three touching 30px icon buttons. */
  actions: 90,
} as const;

/** Shared labels used by lineage schedule controls and their context-menu entry. */
export const WORKFLOW_SCHEDULE_LABELS = {
  schedule: "Schedule…",
  editSchedule: "Edit Schedule…",
  scheduleWorkflow: "Schedule workflow…",
  scheduleTitle: "Schedule",
  nextRun: "Next run",
  repeat: "Repeat",
  once: "Once",
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  custom: "Custom",
  dateTime: "Date and time",
  time: "Time",
  dayOfMonth: "Day of month",
  dayOfMonthSkipNote: "Months without this day are skipped.",
  weekdays: "Days",
  noWeekdays: "Pick at least one day.",
  neverRuns: "This schedule has no future runs. Pick a later time.",
  cronExpression: "Cron expression",
  cronHint: "minute hour day-of-month month day-of-week, in {zone}",
  untilOptional: "Until (optional)",
  pauseSchedule: "Pause this schedule",
  noNextRun: "None",
  pausedNextRun: "Paused",
  hostRunningNote:
    "Runs start unattended, and only while VS Code with ctrlyoke or ctrlyoke server is running. Runs missed while it is closed are skipped.",
  otherHostNote: "Scheduled on another machine; saving here moves it.",
  timeZoneNote: "Times are in",
  switchTimeZone: "Switch to {zone} and reinterpret these wall-clock times",
  missedRunNote: "A scheduled run was missed while ctrlyoke was not running.",
  cancel: "Cancel",
  create: "Schedule",
  saveChanges: "Save changes",
  remove: "Remove schedule",
  backToWorkflows: "Back to workflow list",
  backToRuns: "Back to runs",
} as const;

/** Stable values used to control schedule picker behavior. */
export const WORKFLOW_SCHEDULE_FREQUENCIES = {
  once: "once",
  daily: "daily",
  weekly: "weekly",
  monthly: "monthly",
  custom: "custom",
} as const;

export const WORKFLOW_SCHEDULE_WEEKDAYS = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
] as const;

export const WORKFLOW_SCHEDULE_DEFAULT_CRON = "0 9 * * 1-5";
export const WORKFLOW_SCHEDULE_PREVIEW_HOST_ID = "preview";

const WORKFLOW_ROW_HORIZONTAL_PADDING = 16;
const WORKFLOW_ROW_COLUMN_GAP = 4;
const WORKFLOW_ROW_MIN_NAME_WIDTH = 140;

/**
 * Everything the row's first line spends before the name gets a pixel: the
 * harness icon, the run indicator and the state badge. The action rail sits
 * beside the metadata lines, which truncate their own content, so the first
 * line is what the breakpoint below has to be sized for.
 */
const workflowStackedFirstLineWidth =
  WORKFLOW_ROW_HORIZONTAL_PADDING +
  WORKFLOW_ROW_TRACKS.harness +
  3 * WORKFLOW_ROW_COLUMN_GAP +
  WORKFLOW_ROW_TRACKS.runIndicator +
  WORKFLOW_ROW_TRACKS.state;

/**
 * Width (px) the workflow dropdown opens to on desktop, before being clamped to
 * the viewport and re-centred on its trigger. The popup is a fixed-position
 * overlay, so it may exceed its trigger and overlap neighbouring panels — the
 * limit is legibility of the row content, not the header's own width.
 */
export const WORKFLOW_DROPDOWN_TARGET_WIDTH = 640;

/**
 * Width (px) below which rows drop their state badge to its icon-only form.
 *
 * Every row already stacks its name onto its own line; this is the only
 * remaining breakpoint. The first-line budget is computed from the harness
 * icon, run indicator, full-text badge, and their gaps. Dropping the badge to its icon
 * returns ~60px of that width.
 *
 * Set so the name keeps ~140px on the stacked first line while the badge still
 * carries text; below it the icon buys that width back instead. See
 * `workflowRowWidths.test.ts`.
 */
export const WORKFLOW_DROPDOWN_COMPACT_WIDTH =
  workflowStackedFirstLineWidth + WORKFLOW_ROW_MIN_NAME_WIDTH;

/**
 * How much a workflow dropdown row compacts at the width it is rendered at.
 * Every row is always three lines (name, then two of metadata) — `compact` additionally
 * drops the state badge to its icon-only form.
 */
export type WorkflowRowTier =
  (typeof WORKFLOW_ROW_TIERS)[keyof typeof WORKFLOW_ROW_TIERS];

/** Resolves the row tier for a measured dropdown width. */
export function resolveWorkflowRowTier(width: number): WorkflowRowTier {
  return width < WORKFLOW_DROPDOWN_COMPACT_WIDTH
    ? WORKFLOW_ROW_TIERS.COMPACT
    : WORKFLOW_ROW_TIERS.STACKED;
}

/**
 * Virtualizer size estimate (px) for a workflow dropdown row. Every row is
 * three lines regardless of tier. The virtualizer corrects to the real measured
 * height once a row is realized, but the estimate drives total scroll height
 * and `scrollToIndex` before that — an estimate short of the real row height
 * makes the scrollbar lie and drops seeks well short of their target on a
 * long list.
 */
export const WORKFLOW_DROPDOWN_ROW_HEIGHT_ESTIMATE = 70;

/**
 * Highest workflow count the header's count badge renders as a literal
 * number. Above this, the badge caps at `${WORKFLOW_COUNT_BADGE_MAX}+` so an
 * unbounded workflow history can't keep widening the header — the tooltip
 * still carries the real count.
 */
const WORKFLOW_COUNT_BADGE_MAX = 99_999;

/** Formats a workflow count for the header's count badge, capping it at `WORKFLOW_COUNT_BADGE_MAX`. */
export function formatWorkflowCountBadge(count: number): string {
  return count > WORKFLOW_COUNT_BADGE_MAX
    ? `${WORKFLOW_COUNT_BADGE_MAX}+`
    : String(count);
}

/**
 * WorkflowSwitcher header button sizing — the workflow name field and dropdown arrow.
 * Does not affect the expanded dropdown list items.
 * Touch target height controlled by --cy-touch-target in globals.css.
 */
export const WORKFLOW_STATUS_BUTTON_SIZES = {
  /** Desktop / VS Code: compact */
  default: {
    container: "",
    mainButton: "px-3 py-1",
    triggerButton: "px-2 py-1",
    separatorPy: "py-1",
  },
  /** Mobile / touch: height controlled by --cy-touch-target in globals.css */
  touch: {
    container: "h-(--cy-touch-target)",
    mainButton: "h-full px-3",
    triggerButton: "h-full px-3",
    separatorPy: "h-full py-0",
  },
} as const;
