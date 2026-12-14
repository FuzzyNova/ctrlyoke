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

export const EVENT_KIND_BADGES: Record<HistoryEventKind, string> = {
  [HISTORY_EVENT_KINDS.STEER]: "bg-(--status-success)/20 text-foreground",
  [HISTORY_EVENT_KINDS.QUESTION]: "bg-btn-bg/20 text-btn-fg",
  [HISTORY_EVENT_KINDS.TERMINAL_OUTPUT]:
    "bg-(--status-warning)/20 text-foreground",
  [HISTORY_EVENT_KINDS.PROMPT]: "bg-(--status-success)/20 text-foreground",
  [HISTORY_EVENT_KINDS.RESPONSE]: "bg-btn-bg/20 text-btn-fg",
  [HISTORY_EVENT_KINDS.THINKING]: "bg-btn-bg/15 text-description-fg",
  [HISTORY_EVENT_KINDS.BASH]: "bg-(--status-warning)/20 text-foreground",
  [HISTORY_EVENT_KINDS.FILE_READ]: "bg-(--status-info)/15 text-description-fg",
  [HISTORY_EVENT_KINDS.FILE_WRITE]: "bg-(--status-info)/20 text-foreground",
  [HISTORY_EVENT_KINDS.FILE_EDIT]: "bg-(--status-error)/15 text-foreground",
  [HISTORY_EVENT_KINDS.FILE_DELETE]: "bg-(--status-error)/20 text-foreground",
  [HISTORY_EVENT_KINDS.TOOL]: "bg-(--status-warning)/15 text-foreground",
  [HISTORY_EVENT_KINDS.MCP_TOOL]: "bg-(--status-warning)/20 text-foreground",
  [HISTORY_EVENT_KINDS.WEB_SEARCH]: "bg-(--status-info)/20 text-foreground",
  [HISTORY_EVENT_KINDS.COMPACTION]: "bg-btn-bg/15 text-description-fg",
  [HISTORY_EVENT_KINDS.CLI_COMMAND]: "bg-(--status-warning)/15 text-foreground",
  [HISTORY_EVENT_KINDS.STATUS]: "bg-(--status-info)/15 text-description-fg",
  [HISTORY_EVENT_KINDS.SCRIPT]: "bg-btn-bg/20 text-btn-fg",
  [HISTORY_EVENT_KINDS.PRE_CONDITION]:
    "bg-(--status-success)/15 text-foreground",
  [HISTORY_EVENT_KINDS.END_CONDITION]:
    "bg-(--status-success)/20 text-foreground",
};

export const EVENT_KIND_OPTIONS: Array<{
  value: HistoryEventKind;
  label: string;
  group: string;
}> = [
  { value: HISTORY_EVENT_KINDS.FILE_READ, label: "File Read", group: "File" },
  {
    value: HISTORY_EVENT_KINDS.FILE_WRITE,
    label: "File Write",
    group: "File",
  },
  { value: HISTORY_EVENT_KINDS.FILE_EDIT, label: "File Edit", group: "File" },
  {
    value: HISTORY_EVENT_KINDS.FILE_DELETE,
    label: "File Delete",
    group: "File",
  },
  {
    value: HISTORY_EVENT_KINDS.TERMINAL_OUTPUT,
    label: "Terminal Output",
    group: "Execution",
  },
  { value: HISTORY_EVENT_KINDS.BASH, label: "Bash", group: "Execution" },
  {
    value: HISTORY_EVENT_KINDS.CLI_COMMAND,
    label: "CLI Command",
    group: "Execution",
  },
  { value: HISTORY_EVENT_KINDS.TOOL, label: "Tool", group: "Execution" },
  {
    value: HISTORY_EVENT_KINDS.MCP_TOOL,
    label: "MCP Tool",
    group: "Execution",
  },
  {
    value: HISTORY_EVENT_KINDS.WEB_SEARCH,
    label: "Web Search",
    group: "Execution",
  },
  {
    value: HISTORY_EVENT_KINDS.STEER,
    label: "Steer Message",
    group: "Conversation",
  },
  {
    value: HISTORY_EVENT_KINDS.QUESTION,
    label: "Question",
    group: "Conversation",
  },
  {
    value: HISTORY_EVENT_KINDS.PROMPT,
    label: "Prompt",
    group: "Conversation",
  },
  {
    value: HISTORY_EVENT_KINDS.RESPONSE,
    label: "Response",
    group: "Conversation",
  },
  {
    value: HISTORY_EVENT_KINDS.THINKING,
    label: "Thinking",
    group: "Conversation",
  },
  {
    value: HISTORY_EVENT_KINDS.COMPACTION,
    label: "Compaction",
    group: "Conversation",
  },
  { value: HISTORY_EVENT_KINDS.SCRIPT, label: "Script", group: "Script" },
  {
    value: HISTORY_EVENT_KINDS.PRE_CONDITION,
    label: "Pre-condition",
    group: "Script",
  },
  {
    value: HISTORY_EVENT_KINDS.END_CONDITION,
    label: "End-condition",
    group: "Script",
  },
  { value: HISTORY_EVENT_KINDS.STATUS, label: "Status", group: "Run" },
];
