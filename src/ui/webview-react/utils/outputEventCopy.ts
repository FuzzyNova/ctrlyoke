/** The full text of one output event, for the output menu's Copy Event. */
import {
  CLI_EVENT_TYPES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type {
  BackgroundWorkAbandonedData,
  BackgroundWorkHoldData,
  BashCommandData,
  CliEvent,
  CompactionData,
  FileEditData,
  FileWriteData,
  McpToolCallData,
  UserSteerData,
} from "@root/types/CliOutputTypes";
import {
  getBackgroundWorkAbandonedNotice,
  getBackgroundWorkHoldHeadline,
} from "@root/utils/BackgroundWorkHoldText";
import { formatEditDiff } from "@root/utils/CliEventDiff";
import { formatMcpToolLabel } from "@root/utils/formatMcpToolLabel";
import { sanitizeTerminalOutput } from "@root/utils/TerminalOutputSanitizer";
import { getToolResultText } from "@root/utils/toolResultText";
import type { CliOutput } from "@/types/cliEvents";
import { KEEP_OUTPUT, type OutputResolver } from "./copyBuiltFromOutputs";
import { getBaseOutputRowSearchSegments } from "./outputFind";
import { getDisplayStructuredPatch } from "./outputRenderUtils";
import type { OutputRenderRow, StructuredEventRow } from "./outputRows";
import { getGenericToolCallParamsText } from "./toolCallLayout";

function joinParts(
  parts: ReadonlyArray<string | undefined>,
  separator: string
): string {
  return parts
    .map((part) => part?.trimEnd())
    .filter((part) => !!part)
    .join(separator);
}

/** The text find searches: what the row can show, collapsed parts included. */
function searchableText(row: OutputRenderRow): string {
  return joinParts(
    getBaseOutputRowSearchSegments(row).map((segment) => segment.text),
    "\n"
  );
}

function structuredEventText(row: StructuredEventRow): string {
  const { event } = row;
  switch (event.type) {
    case CLI_EVENT_TYPES.BASH_COMMAND: {
      // The command keeps its line breaks, which the row folds into spaces.
      const data = event.data as BashCommandData;
      const output = sanitizeTerminalOutput(data.output ?? "");
      const error = sanitizeTerminalOutput(data.error ?? "");
      return joinParts(
        [
          sanitizeTerminalOutput(data.command ?? ""),
          output.trim() === error.trim() ? undefined : output,
          error,
        ],
        "\n\n"
      );
    }
    case CLI_EVENT_TYPES.FILE_EDIT: {
      const data = event.data as FileEditData;
      const diff = formatEditDiff({
        ...data,
        structuredPatch: getDisplayStructuredPatch(
          data.path,
          data.structuredPatch,
          row.workspaceSnapshot
        ),
      });
      return joinParts([diff ?? data.path, data.error], "\n\n");
    }
    case CLI_EVENT_TYPES.FILE_WRITE: {
      const data = event.data as FileWriteData;
      return joinParts([data.path, data.content, data.error], "\n\n");
    }
    case CLI_EVENT_TYPES.MCP_TOOL_CALL: {
      // ctrlyoke's own tools have a custom view that leaves the raw call out.
      const data = event.data as McpToolCallData;
      return joinParts(
        [
          formatMcpToolLabel(data.server, data.tool),
          getGenericToolCallParamsText(data.parameters),
          getToolResultText(data.result),
        ],
        "\n"
      );
    }
    case CLI_EVENT_TYPES.COMPACTION:
      return joinParts(
        [searchableText(row), (event.data as CompactionData).summary],
        "\n\n"
      );
    case CLI_EVENT_TYPES.USER_STEER:
      return (event.data as UserSteerData).text;
    case CLI_EVENT_TYPES.BACKGROUND_WORK_HOLD:
      return getBackgroundWorkHoldHeadline(
        event.data as BackgroundWorkHoldData
      );
    case CLI_EVENT_TYPES.BACKGROUND_WORK_ABANDONED:
      return getBackgroundWorkAbandonedNotice(
        (event.data as BackgroundWorkAbandonedData).pendingTasks
      );
    default:
      return searchableText(row);
  }
}

/** `event` through `resolve`, which works on whole outputs. */
function resolveEvent(event: CliEvent, resolve: OutputResolver): CliEvent {
  const output: CliOutput = {
    structured: { events: [event], metadata: {} },
    elapsed: 0,
    isStreaming: false,
  };
  return resolve(output).structured?.events?.[0] ?? event;
}

/**
 * Everything one event holds, whatever the pane shows of it: a collapsed
 * command's or script's whole output, a folded diff, a tool call's parameters.
 * Undefined for a row that is not an event or has no text. `resolve` fills
 * the body of a paged run's event (see `copyBuiltFromOutputs`).
 */
export function getOutputEventCopyText(
  row: OutputRenderRow,
  resolve: OutputResolver = KEEP_OUTPUT
): string | undefined {
  switch (row.rowKind) {
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      return (
        structuredEventText({
          ...row,
          event: resolveEvent(row.event, resolve),
        }) || undefined
      );
    // The command as it can be run, without the directory shown before it.
    case OUTPUT_ROW_KINDS.CLI_COMMAND:
    case OUTPUT_ROW_KINDS.SCRIPT_COMMAND:
      return row.command || undefined;
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT:
      return row.fullText || undefined;
    case OUTPUT_ROW_KINDS.PROMPT:
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE:
    case OUTPUT_ROW_KINDS.STATUS:
    case OUTPUT_ROW_KINDS.ERROR:
    case OUTPUT_ROW_KINDS.SCRIPT_VERDICT:
      return searchableText(row) || undefined;
    default:
      return undefined;
  }
}
