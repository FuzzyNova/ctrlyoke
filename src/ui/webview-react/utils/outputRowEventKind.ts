import {
  CLI_EVENT_TYPES,
  HISTORY_EVENT_KINDS,
  OPERATION_STATUS,
  OUTPUT_ROW_KINDS,
  STATUS_MESSAGE_SEVERITY,
} from "@root/types/DashboardConstants";
import type {
  AskUserQuestionData,
  CliEvent,
  ToolCall,
  ToolResultData,
} from "@root/types/CliOutputTypes";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import {
  SCRIPT_EVENT_KIND_BY_SOURCE,
  historyEventKindForCliEventType,
} from "@root/utils/HistoryEventKinds";
import type { OutputRenderRow, StructuredEventRow } from "./outputRows";

/** The kind of the call a tool-call id names, for a result rendered alone. */
export type ToolCallKindLookup = (
  toolCallId: string
) => HistoryEventKind | undefined;

/** A subagent's header: the parent's `TOOL_CALL` that spawned it. */
export function isSubagentSpawnRow(
  row: OutputRenderRow
): row is StructuredEventRow {
  return (
    row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
    row.event.type === CLI_EVENT_TYPES.TOOL_CALL &&
    !!(row.event.data as ToolCall).subagentSpawn
  );
}

function isAwaitingAnswer(event: CliEvent): boolean {
  if (event.type !== CLI_EVENT_TYPES.ASK_USER_QUESTION) return false;
  const data = event.data as AskUserQuestionData;
  return (
    !data.declined &&
    data.status !== OPERATION_STATUS.COMPLETED &&
    data.status !== OPERATION_STATUS.FAILED
  );
}

/** The tool-call id a call-shaped event carries, if any. */
function toolCallIdOf(event: CliEvent): string | undefined {
  if (event.type === CLI_EVENT_TYPES.TOOL_CALL) {
    return (event.data as ToolCall).id || undefined;
  }
  const id = (event.data as { toolCallId?: unknown }).toolCallId;
  return typeof id === "string" && id ? id : undefined;
}

/**
 * Index call events by tool-call id under their history kind, so a
 * `TOOL_RESULT` that normalization left standing alone (its call was in no
 * list it could merge into) is classified by its call: a bash or file-edit
 * result follows its bash or file-edit call.
 */
export function indexToolCallKinds(
  events: Iterable<CliEvent>,
  into: Map<string, HistoryEventKind> = new Map()
): Map<string, HistoryEventKind> {
  for (const event of events) {
    if (event.type === CLI_EVENT_TYPES.TOOL_RESULT) continue;
    const id = toolCallIdOf(event);
    const kind = historyEventKindForCliEventType(event.type);
    if (id && kind) into.set(id, kind);
  }
  return into;
}

/**
 * The kind a structured event is filtered by, or undefined for a spawn card
 * and a question still waiting on the user. Shared by the row classifier and
 * the facet counts so both name an event the same way.
 */
export function structuredEventKind(
  event: CliEvent,
  toolCallKind?: ToolCallKindLookup
): HistoryEventKind | undefined {
  if (
    (event.type === CLI_EVENT_TYPES.TOOL_CALL &&
      !!(event.data as ToolCall).subagentSpawn) ||
    isAwaitingAnswer(event)
  ) {
    return undefined;
  }
  if (event.type === CLI_EVENT_TYPES.TOOL_RESULT) {
    const id = (event.data as Partial<ToolResultData>).toolCallId;
    return (id && toolCallKind?.(id)) || HISTORY_EVENT_KINDS.TOOL;
  }
  return historyEventKindForCliEventType(event.type);
}

/**
 * The history event kind an output row is filtered by, or undefined for a
 * row no kind filter may hide: structural rows, errors, approvals, a question
 * still waiting on the user, the `FOLLOW_UP_RESUMED` divider and a subagent's
 * spawn card (its header). Uses the history taxonomy so the output filter,
 * history search and `history show --kind` share one set of names.
 */
export function outputRowEventKind(
  row: OutputRenderRow,
  toolCallKind?: ToolCallKindLookup
): HistoryEventKind | undefined {
  switch (row.rowKind) {
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      return structuredEventKind(row.event, toolCallKind);
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE:
      return HISTORY_EVENT_KINDS.RESPONSE;
    case OUTPUT_ROW_KINDS.PROMPT:
      return HISTORY_EVENT_KINDS.PROMPT;
    case OUTPUT_ROW_KINDS.CLI_COMMAND:
      return HISTORY_EVENT_KINDS.CLI_COMMAND;
    case OUTPUT_ROW_KINDS.SCRIPT_COMMAND:
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT:
    case OUTPUT_ROW_KINDS.SCRIPT_VERDICT:
      return row.scriptSource
        ? SCRIPT_EVENT_KIND_BY_SOURCE[row.scriptSource]
        : HISTORY_EVENT_KINDS.SCRIPT;
    case OUTPUT_ROW_KINDS.STATUS:
      return row.status.severity === STATUS_MESSAGE_SEVERITY.ERROR
        ? undefined
        : HISTORY_EVENT_KINDS.STATUS;
    case OUTPUT_ROW_KINDS.ERROR:
    case OUTPUT_ROW_KINDS.HEADLESS_APPROVAL:
    case OUTPUT_ROW_KINDS.STEP_ANCHOR:
    case OUTPUT_ROW_KINDS.STEP_HIDDEN:
    case OUTPUT_ROW_KINDS.FILTERED_RUN:
    case OUTPUT_ROW_KINDS.FINAL_STEP_LABEL:
    case OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER:
    case OUTPUT_ROW_KINDS.CLI_HEADER:
    case OUTPUT_ROW_KINDS.ATTEMPT_GROUP_SUMMARY:
    case OUTPUT_ROW_KINDS.STATS:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW:
      return undefined;
    default: {
      // A new row kind must be classified here.
      const unclassified: never = row;
      return unclassified;
    }
  }
}
