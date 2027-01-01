import { findOccurrences } from "@root/utils/OutputFindMatcher";
import {
  isSameOutputAttempt,
  pickOutputAttempt,
} from "@root/utils/OutputAttemptIdentity";
import type {
  OptionalOutputAttempt,
  OutputAttemptRef,
} from "@root/types/OutputHistoryTypes";
import React from "react";
import type {
  AskUserQuestionData,
  BashCommandData,
  CliEvent,
  CompactionData,
  FileDeleteData,
  FileEditData,
  FileReadData,
  FileWriteData,
  McpToolCallData,
  TextData,
  ThinkingBlock,
  ToolCall,
  ToolResultData,
  WebSearchData,
} from "@/types/cliEvents";
import { CLI_EVENT_TYPES } from "@/types/cliEvents";
import { sanitizeTerminalOutput } from "@root/utils/TerminalOutputSanitizer";
import { resolveVerdictDisplay } from "@root/utils/ScriptComparison";
import {
  getStructuredPatchDiffLines,
  normalizeStructuredPatch,
} from "@root/utils/DiffLines";
import type { OutputMessageTarget } from "./outputProjection";
import type { FilteredRunRow, OutputRenderRow } from "./outputRows";
import { getCliCommandDisplayParts } from "../../../utils/outputCommandDisplay";
import { buildAskUserQuestionSearchSegments } from "./askUserQuestionLayout";
import { getGenericToolCallParamsText } from "./toolCallLayout";
import { resolveCtrlYokeToolView } from "../components/output/ctrlyoke-tools/registry";
import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";
import { getFileReadHeaderText } from "@root/utils/FileReadHeaderText";
import { formatMcpToolLabel } from "@root/utils/formatMcpToolLabel";
import { getToolResultText } from "@root/utils/toolResultText";
import {
  getWebSearchLabel,
  getWebSearchToolResult,
} from "@root/utils/WebSearchText";

type OutputFindField =
  | "header"
  | "prompt"
  | "command"
  | "error"
  | "response"
  | "status"
  | "expected"
  | "actual"
  | "action"
  | "filePath"
  | "toolLabel"
  | "params"
  | "toolBody"
  | "toolContent"
  | "diff";

/** A match, with the attempt of its row when the row belongs to one. */
export type OutputFindMatch = OptionalOutputAttempt & OutputFindMatchBase;

interface OutputFindMatchBase {
  matchId: string;
  rowKey: string;
  rowIndex: number;
  rowKind: OutputRenderRow["rowKind"];
  target?: OutputMessageTarget;
  field: OutputFindField;
  start: number;
  end: number;
  preview: string;
  /**
   * A placeholder for a stub row whose body the extension reported as a find
   * candidate: `count` is the candidate's occurrence estimate. It is replaced
   * by the row's real matches once its page is resident.
   */
  pending?: { pageId: string; bodyId: string; count: number };
}

export interface RowFindDecoration {
  matches: Array<{
    start: number;
    end: number;
    active: boolean;
  }>;
}

export interface OutputRowSearchSegment {
  field: OutputFindField;
  text: string;
  start: number;
  end: number;
}

export const OUTPUT_FIND_ACTIVE_ATTRIBUTE = "data-find-active";
export const OUTPUT_FIND_ACTIVE_CLASS = "diff-code-mark-find-active";
export const OUTPUT_FIND_TOOL_CONTENT_FIELD = "toolContent";
export const OUTPUT_FIND_PROMPT_FIELD = "prompt";

function getRenderedBashTexts(data: BashCommandData): {
  command: string;
  output: string;
  error: string;
} {
  const command =
    sanitizeTerminalOutput(data.command ?? "")
      .trim()
      .replace(/\s*\n+\s*/g, " ") || "command unavailable";
  const output = sanitizeTerminalOutput(data.output ?? "");
  const error = sanitizeTerminalOutput(data.error ?? "");
  const isDuplicateOutputAndError =
    output.trim().length > 0 && output.trim() === error.trim();

  return {
    command,
    output: isDuplicateOutputAndError ? "" : output,
    error,
  };
}

function getStructuredPatchText(event: CliEvent): string {
  if (
    event.type !== CLI_EVENT_TYPES.FILE_EDIT &&
    event.type !== CLI_EVENT_TYPES.FILE_WRITE &&
    event.type !== CLI_EVENT_TYPES.FILE_DELETE
  ) {
    return "";
  }

  const data = event.data as FileEditData;
  // Normalize (dedup identical hunks) so offsets computed here line up with
  // `locateActiveDiffMatch`, which walks the same normalized sequence to map a
  // match back to the diff line/side it renders on.
  return getStructuredPatchDiffLines(
    normalizeStructuredPatch(data.structuredPatch)
  )
    .map((line) => line.content)
    .join("\n");
}

function createSegments(
  entries: Array<{ field: OutputFindField; text?: string }>
): OutputRowSearchSegment[] {
  const segments: OutputRowSearchSegment[] = [];
  let cursor = 0;

  for (const entry of entries) {
    const text = entry.text ?? "";
    if (!text) {
      continue;
    }
    const start = cursor;
    const end = start + text.length;
    segments.push({
      field: entry.field,
      text,
      start,
      end,
    });
    cursor = end + 1;
  }

  return segments;
}

/** A row's searchable text, without the subagent label drawn above it. */
export function getBaseOutputRowSearchSegments(
  row: OutputRenderRow
): OutputRowSearchSegment[] {
  switch (row.rowKind) {
    case OUTPUT_ROW_KINDS.STATS:
    case OUTPUT_ROW_KINDS.STEP_ANCHOR:
    case OUTPUT_ROW_KINDS.STEP_HIDDEN:
    // A stub's counts are not output: find searches only what renders.
    case OUTPUT_ROW_KINDS.FILTERED_RUN:
    case OUTPUT_ROW_KINDS.HEADLESS_APPROVAL:
    case OUTPUT_ROW_KINDS.FINAL_STEP_LABEL:
    case OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL:
    // Clipped and changing every refresh: a match in it could not be shown.
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW:
      return [];
    case OUTPUT_ROW_KINDS.SCRIPT_VERDICT: {
      const display = resolveVerdictDisplay(row.verdict);
      return createSegments([
        ...(display.expected === undefined
          ? []
          : [{ field: "expected" as const, text: display.expected }]),
        { field: "actual", text: display.actual },
        {
          field: "action",
          text: row.verdict.actionDetail ?? row.verdict.action,
        },
      ]);
    }
    case OUTPUT_ROW_KINDS.CLI_HEADER:
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER:
      return createSegments([
        { field: "header", text: row.stepLabel },
        { field: "header", text: row.stepName },
      ]);
    case OUTPUT_ROW_KINDS.PROMPT:
      return createSegments([{ field: "prompt", text: row.text }]);
    case OUTPUT_ROW_KINDS.CLI_COMMAND:
    case OUTPUT_ROW_KINDS.SCRIPT_COMMAND:
      return createSegments([
        {
          field: "command",
          text: getCliCommandDisplayParts(
            row.command,
            row.workingDirectory,
            row.sentToRunningTerminal
          ).body,
        },
      ]);
    case OUTPUT_ROW_KINDS.ERROR:
      return createSegments([{ field: "error", text: row.errorMessage }]);
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE:
    case OUTPUT_ROW_KINDS.SCRIPT_OUTPUT:
      return createSegments([{ field: "response", text: row.text }]);
    case OUTPUT_ROW_KINDS.STATUS:
      return createSegments([{ field: "status", text: row.status.message }]);
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT: {
      const event = row.event;
      switch (event.type) {
        case CLI_EVENT_TYPES.TEXT:
          return createSegments([
            { field: "response", text: (event.data as TextData).text },
          ]);
        case CLI_EVENT_TYPES.THINKING:
          return createSegments([
            { field: "response", text: (event.data as ThinkingBlock).text },
          ]);
        case CLI_EVENT_TYPES.TERMINAL_OUTPUT:
          return createSegments([
            { field: "response", text: (event.data as { text: string }).text },
          ]);
        case CLI_EVENT_TYPES.BASH_COMMAND: {
          const data = event.data as BashCommandData;
          const rendered = getRenderedBashTexts(data);
          return createSegments([
            { field: "command", text: rendered.command },
            { field: "response", text: rendered.output },
            { field: "error", text: rendered.error },
          ]);
        }
        case CLI_EVENT_TYPES.FILE_EDIT:
        case CLI_EVENT_TYPES.FILE_WRITE:
        case CLI_EVENT_TYPES.FILE_DELETE: {
          const data = event.data as
            FileEditData | FileWriteData | FileDeleteData;
          return createSegments([
            { field: "filePath", text: data.path },
            { field: "diff", text: getStructuredPatchText(event) },
          ]);
        }
        case CLI_EVENT_TYPES.FILE_READ: {
          const data = event.data as FileReadData;
          return createSegments([
            { field: "filePath", text: getFileReadHeaderText(data) },
          ]);
        }
        case CLI_EVENT_TYPES.MCP_TOOL_CALL: {
          const data = event.data as McpToolCallData;
          const customView = resolveCtrlYokeToolView(data);
          if (customView) {
            return createSegments([
              { field: "toolLabel", text: customView.heading },
              ...customView.searchText.map((text) => ({
                field: "toolBody" as const,
                text,
              })),
              ...(row.toolCall?.expansion.rawExpanded
                ? [
                    {
                      field: "params" as const,
                      text: getGenericToolCallParamsText(data.parameters),
                    },
                    {
                      field: "toolContent" as const,
                      text: getToolResultText(data.result),
                    },
                  ]
                : []),
            ]);
          }
          return createSegments([
            {
              field: "toolLabel",
              text: formatMcpToolLabel(data.server, data.tool),
            },
            {
              field: "params",
              text: getGenericToolCallParamsText(data.parameters),
            },
            { field: "toolContent", text: getToolResultText(data.result) },
          ]);
        }
        case CLI_EVENT_TYPES.WEB_SEARCH: {
          const data = event.data as WebSearchData;
          return createSegments([
            { field: "toolLabel", text: getWebSearchLabel(data) },
            {
              field: "toolContent",
              text: getToolResultText(getWebSearchToolResult(data)),
            },
          ]);
        }
        case CLI_EVENT_TYPES.TOOL_CALL: {
          const data = event.data as ToolCall;
          return createSegments([
            { field: "toolLabel", text: data.name },
            { field: "header", text: data.subagentSpawn?.description },
            { field: "header", text: data.subagentSpawn?.agentType },
            { field: "status", text: data.subagentSpawn?.statusLine },
            { field: "prompt", text: data.subagentSpawn?.prompt },
            {
              field: "params",
              text: getGenericToolCallParamsText(data.parameters),
            },
            { field: "toolContent", text: getToolResultText(data.result) },
          ]);
        }
        case CLI_EVENT_TYPES.TOOL_RESULT: {
          const data = event.data as ToolResultData;
          return createSegments([
            { field: "toolContent", text: getToolResultText(data.result) },
          ]);
        }
        case CLI_EVENT_TYPES.ASK_USER_QUESTION: {
          const data = event.data as AskUserQuestionData;
          return buildAskUserQuestionSearchSegments(data).map(
            ({ field, text, start, end }) => ({ field, text, start, end })
          );
        }
        case CLI_EVENT_TYPES.COMPACTION: {
          const data = event.data as CompactionData;
          const tokenInfo =
            data.preTokens != null && data.postTokens != null
              ? ` — ${data.preTokens.toLocaleString()} → ${data.postTokens.toLocaleString()} tokens`
              : data.preTokens != null
                ? ` — ${data.preTokens.toLocaleString()} tokens compacted`
                : "";
          return createSegments([
            {
              field: "response",
              text: `Conversation compacted (${data.trigger})${tokenInfo}`,
            },
          ]);
        }
        default:
          return [];
      }
    }
  }
}

export function getOutputRowSearchSegments(
  row: OutputRenderRow
): OutputRowSearchSegment[] {
  const segments = getBaseOutputRowSearchSegments(row);
  if (
    row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
    !row.subagent?.showLabel
  ) {
    return segments;
  }
  return createSegments([
    { field: "header", text: row.subagent.label },
    ...segments.map(({ field, text }) => ({ field, text })),
  ]);
}

function normalizeMatches(
  textLength: number,
  decorations: RowFindDecoration["matches"]
): RowFindDecoration["matches"] {
  const validMatches = decorations
    .filter((match) => match.end > match.start)
    .map((match) => ({
      start: Math.max(0, Math.min(textLength, match.start)),
      end: Math.max(0, Math.min(textLength, match.end)),
      active: match.active,
    }))
    .filter((match) => match.end > match.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);

  if (validMatches.length === 0) {
    return [];
  }

  const merged: RowFindDecoration["matches"] = [validMatches[0]];
  for (const match of validMatches.slice(1)) {
    const previous = merged[merged.length - 1];
    if (match.start <= previous.end) {
      previous.end = Math.max(previous.end, match.end);
      previous.active = previous.active || match.active;
      continue;
    }
    merged.push(match);
  }

  return merged;
}

export function sliceDecorationMatches(
  decoration: RowFindDecoration | undefined,
  start: number,
  end: number
): RowFindDecoration["matches"] {
  if (!decoration) {
    return [];
  }

  return decoration.matches
    .filter((match) => match.start < end && match.end > start)
    .map((match) => ({
      start: Math.max(0, match.start - start),
      end: Math.min(end, match.end) - start,
      active: match.active,
    }));
}

export function highlightText(
  text: string,
  decorations: RowFindDecoration["matches"]
): React.ReactNode {
  const normalizedMatches = normalizeMatches(text.length, decorations);
  if (normalizedMatches.length === 0) {
    return text;
  }

  const nodes: React.ReactNode[] = [];
  let cursor = 0;

  normalizedMatches.forEach((match, index) => {
    if (match.start > cursor) {
      nodes.push(
        React.createElement(
          React.Fragment,
          { key: `text-${index}-${cursor}` },
          text.slice(cursor, match.start)
        )
      );
    }

    nodes.push(
      React.createElement(
        "mark",
        {
          key: `mark-${index}-${match.start}`,
          [OUTPUT_FIND_ACTIVE_ATTRIBUTE]: match.active ? "true" : undefined,
          className: `rounded-sm px-0.5 ${
            match.active
              ? "bg-find-match text-foreground ring-1 ring-find-match-border"
              : "bg-find-match-highlight text-foreground"
          }`,
        },
        text.slice(match.start, match.end)
      )
    );
    cursor = match.end;
  });

  if (cursor < text.length) {
    nodes.push(
      React.createElement(
        React.Fragment,
        { key: `text-tail-${cursor}` },
        text.slice(cursor)
      )
    );
  }

  return nodes;
}

export function findOutputMatches(
  rows: OutputRenderRow[],
  query: string,
  caseSensitive: boolean
): OutputFindMatch[] {
  if (!query) {
    return [];
  }

  const matches: OutputFindMatch[] = [];

  rows.forEach((row, rowIndex) => {
    const segments = getOutputRowSearchSegments(row);
    for (const segment of segments) {
      const occurrences = findOccurrences(segment.text, query, caseSensitive);
      for (const localStart of occurrences) {
        const globalStart = segment.start + localStart;
        matches.push({
          ...pickOutputAttempt(row),
          matchId: `${rowIndex}-${segment.field}-${globalStart}`,
          rowKey: row.key,
          rowIndex,
          rowKind: row.rowKind,
          target: row.target,
          field: segment.field,
          start: globalStart,
          end: globalStart + query.length,
          preview: segment.text.slice(0, 80),
        });
      }
    }
  });

  return matches;
}

/**
 * Merges the extension's candidate bodies into local matches. A candidate
 * whose body belongs to a stub row (`event.body`, page not resident) adds one
 * pending placeholder at that row, after the row's own local matches; rows
 * already filled are searched locally only. Result is in row order.
 */
export function mergeCandidateMatches(
  rows: readonly OutputRenderRow[],
  local: OutputFindMatch[],
  candidates: ReadonlyMap<string, { pageId: string; count: number }>,
  skippedBodyIds?: ReadonlySet<string>
): OutputFindMatch[] {
  if (candidates.size === 0) return local;
  const pending: OutputFindMatch[] = [];
  rows.forEach((row, rowIndex) => {
    if (row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT) return;
    const ref = row.event.body;
    if (!ref || skippedBodyIds?.has(ref.bodyId)) return;
    const candidate = candidates.get(ref.bodyId);
    if (!candidate) return;
    pending.push({
      ...pickOutputAttempt(row),
      matchId: `${rowIndex}-pending-${ref.bodyId}`,
      rowKey: row.key,
      rowIndex,
      rowKind: row.rowKind,
      target: row.target,
      field: OUTPUT_FIND_TOOL_CONTENT_FIELD,
      start: 0,
      end: 0,
      preview: "",
      pending: {
        pageId: ref.pageId,
        bodyId: ref.bodyId,
        count: candidate.count,
      },
    });
  });
  if (pending.length === 0) return local;
  return [...local, ...pending]
    .map((match, order) => ({ match, order }))
    .sort((a, b) => a.match.rowIndex - b.match.rowIndex || a.order - b.order)
    .map(({ match }) => match);
}

function rowHasMatch(
  row: OutputRenderRow,
  query: string,
  caseSensitive: boolean
): boolean {
  return getOutputRowSearchSegments(row).some(
    (segment) => findOccurrences(segment.text, query, caseSensitive).length > 0
  );
}

function isCollapsedStub(row: OutputRenderRow): row is FilteredRunRow {
  return row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN && !row.expanded;
}

/**
 * The key of the first collapsed stub whose hidden rows hold `query` in
 * `target`, and in `attempt` when given: the one hide to open so find can land
 * on the match. The attempt is each hidden row's own, since a stub can span
 * several. Find itself searches rendered rows only, so this is how navigation
 * reaches a hit that a filter folded away. Matching goes through the same
 * segment extraction as `findOutputMatches`.
 */
export function findCollapsedRunHoldingMatch(
  rows: readonly OutputRenderRow[],
  query: string,
  caseSensitive: boolean,
  target: OutputMessageTarget,
  attempt?: OutputAttemptRef
): string | undefined {
  if (!query) return undefined;
  return rows.find(
    (row) =>
      isCollapsedStub(row) &&
      row.target.kind === target.kind &&
      row.target.index === target.index &&
      row.hiddenRows?.some(
        (hidden) =>
          (!attempt || isSameOutputAttempt(hidden, attempt)) &&
          rowHasMatch(hidden, query, caseSensitive)
      )
  )?.key;
}

/** The key of the first collapsed stub hiding a row that satisfies `matches`. */
export function findCollapsedRunHoldingRow(
  rows: readonly OutputRenderRow[],
  matches: (row: OutputRenderRow) => boolean
): string | undefined {
  return rows.find(
    (row) => isCollapsedStub(row) && row.hiddenRows?.some(matches)
  )?.key;
}
