import { HISTORY_EVENT_KINDS } from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";

export const EVENT_KIND_LABELS: Record<HistoryEventKind, string> = {
  [HISTORY_EVENT_KINDS.STEER]: "Steer Message",
  [HISTORY_EVENT_KINDS.QUESTION]: "Question",
  [HISTORY_EVENT_KINDS.TERMINAL_OUTPUT]: "Terminal Output",
  [HISTORY_EVENT_KINDS.PROMPT]: "Prompt",
  [HISTORY_EVENT_KINDS.RESPONSE]: "Response",
  [HISTORY_EVENT_KINDS.THINKING]: "Thinking",
  [HISTORY_EVENT_KINDS.BASH]: "Bash",
  [HISTORY_EVENT_KINDS.FILE_READ]: "File Read",
  [HISTORY_EVENT_KINDS.FILE_WRITE]: "File Write",
  [HISTORY_EVENT_KINDS.FILE_EDIT]: "File Edit",
  [HISTORY_EVENT_KINDS.FILE_DELETE]: "File Delete",
  [HISTORY_EVENT_KINDS.TOOL]: "Tool",
  [HISTORY_EVENT_KINDS.MCP_TOOL]: "MCP Tool",
  [HISTORY_EVENT_KINDS.WEB_SEARCH]: "Web Search",
  [HISTORY_EVENT_KINDS.COMPACTION]: "Compaction",
  [HISTORY_EVENT_KINDS.CLI_COMMAND]: "CLI Command",
  [HISTORY_EVENT_KINDS.STATUS]: "Status",
  [HISTORY_EVENT_KINDS.SCRIPT]: "Script",
  [HISTORY_EVENT_KINDS.PRE_CONDITION]: "Pre-condition",
  [HISTORY_EVENT_KINDS.END_CONDITION]: "End-condition",
};

/** The groups event kinds are listed under, in display order. */
export const EVENT_KIND_GROUPS = {
  FILE: "File",
  EXECUTION: "Execution",
  CONVERSATION: "Conversation",
  SCRIPT: "Script",
  RUN: "Run",
} as const;
export type EventKindGroup =
  (typeof EVENT_KIND_GROUPS)[keyof typeof EVENT_KIND_GROUPS];

/**
 * One color per group, so a badge's color says which group its kind is in.
 * The hues are VS Code's `charts.*` colors, which every theme (high contrast
 * included) defines for categorical data and which carry no success or error
 * meaning; `charts.red` is left out so no kind reads as a failure. Run is
 * information about the run rather than content, so it gets the neutral badge
 * color. Text is always `foreground`, which stays readable on a light tint in
 * light and dark themes alike.
 */
export const EVENT_KIND_GROUP_BADGES: Record<EventKindGroup, string> = {
  [EVENT_KIND_GROUPS.FILE]: "bg-charts-blue/20 text-foreground",
  [EVENT_KIND_GROUPS.EXECUTION]: "bg-charts-orange/20 text-foreground",
  [EVENT_KIND_GROUPS.CONVERSATION]: "bg-charts-green/20 text-foreground",
  [EVENT_KIND_GROUPS.SCRIPT]: "bg-charts-purple/20 text-foreground",
  [EVENT_KIND_GROUPS.RUN]: "bg-badge-bg/40 text-foreground",
};

/** Every kind under its group, in the order the pickers list them. */
const EVENT_KINDS_BY_GROUP: ReadonlyArray<
  readonly [EventKindGroup, readonly HistoryEventKind[]]
> = [
  [
    EVENT_KIND_GROUPS.FILE,
    [
      HISTORY_EVENT_KINDS.FILE_READ,
      HISTORY_EVENT_KINDS.FILE_WRITE,
      HISTORY_EVENT_KINDS.FILE_EDIT,
      HISTORY_EVENT_KINDS.FILE_DELETE,
    ],
  ],
  [
    EVENT_KIND_GROUPS.EXECUTION,
    [
      HISTORY_EVENT_KINDS.TERMINAL_OUTPUT,
      HISTORY_EVENT_KINDS.BASH,
      HISTORY_EVENT_KINDS.CLI_COMMAND,
      HISTORY_EVENT_KINDS.TOOL,
      HISTORY_EVENT_KINDS.MCP_TOOL,
      HISTORY_EVENT_KINDS.WEB_SEARCH,
    ],
  ],
  [
    EVENT_KIND_GROUPS.CONVERSATION,
    [
      HISTORY_EVENT_KINDS.STEER,
      HISTORY_EVENT_KINDS.QUESTION,
      HISTORY_EVENT_KINDS.PROMPT,
      HISTORY_EVENT_KINDS.RESPONSE,
      HISTORY_EVENT_KINDS.THINKING,
      HISTORY_EVENT_KINDS.COMPACTION,
    ],
  ],
  [
    EVENT_KIND_GROUPS.SCRIPT,
    [
      HISTORY_EVENT_KINDS.SCRIPT,
      HISTORY_EVENT_KINDS.PRE_CONDITION,
      HISTORY_EVENT_KINDS.END_CONDITION,
    ],
  ],
  [EVENT_KIND_GROUPS.RUN, [HISTORY_EVENT_KINDS.STATUS]],
];

export interface EventKindOption {
  value: HistoryEventKind;
  label: string;
  group: EventKindGroup;
  /** The kind's badge classes, from its group. */
  badgeClassName: string;
}

export const EVENT_KIND_OPTIONS: EventKindOption[] =
  EVENT_KINDS_BY_GROUP.flatMap(([group, kinds]) =>
    kinds.map((value) => ({
      value,
      label: EVENT_KIND_LABELS[value],
      group,
      badgeClassName: EVENT_KIND_GROUP_BADGES[group],
    }))
  );

export const EVENT_KIND_BADGES = Object.fromEntries(
  EVENT_KIND_OPTIONS.map((option) => [option.value, option.badgeClassName])
) as Record<HistoryEventKind, string>;
