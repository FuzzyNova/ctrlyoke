/**
 * Anchors of output bookmarks: which events can have one, what is stored, and
 * how it is found again. Pure and webview-safe.
 */
import type {
  AskUserQuestionData,
  BashCommandData,
  CliEvent,
  CliEventType,
  FileReadData,
  McpToolCallData,
  TextData,
  ThinkingBlock,
  ToolCall,
  WebSearchData,
} from "../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  OUTPUT_BOOKMARK_LIMITS,
} from "../types/DashboardConstants";
import type { OutputBookmarkAnchor } from "../types/OutputBookmarkTypes";
import { splitLines } from "./LineBreaks";
import {
  MARKDOWN_FENCE_OPEN,
  MARKDOWN_HORIZONTAL_RULE,
  stripMarkdownLine,
} from "./MarkdownText";
import { capAtCharBoundary } from "./TextUtils";

/** An event with a durable identity, as one output row shows it. */
export interface OutputBookmarkCandidate {
  sequence: number;
  eventIndex: number;
  /** Only the type and data are read; a paged stub is enough. */
  event: Pick<CliEvent, "type" | "data">;
}

interface BookmarkableKind {
  /** The name of an event with no text at all. */
  label: string;
  /**
   * The text the event is recognized by. For a tool call, only fields a paged
   * stub keeps (`RUN_VIEW_STUB_FIELDS`), so a stub and a full body agree.
   */
  text: (data: CliEvent["data"]) => string | undefined;
}

const messageText = (data: CliEvent["data"]) =>
  (data as TextData | ThinkingBlock).text;
const filePath = (data: CliEvent["data"]) => (data as FileReadData).path;

/** Kinds whose text is markdown; a command or path must be named as it is. */
const MARKDOWN_KINDS: ReadonlySet<CliEventType> = new Set([
  CLI_EVENT_TYPES.TEXT,
  CLI_EVENT_TYPES.THINKING,
  CLI_EVENT_TYPES.ASK_USER_QUESTION,
]);

/** Responses, thinking, tool calls, and commands. */
const BOOKMARKABLE_KINDS: Partial<Record<CliEventType, BookmarkableKind>> = {
  [CLI_EVENT_TYPES.TEXT]: { label: "Response", text: messageText },
  [CLI_EVENT_TYPES.THINKING]: { label: "Thinking", text: messageText },
  [CLI_EVENT_TYPES.BASH_COMMAND]: {
    label: "Command",
    text: (data) => (data as BashCommandData).command,
  },
  [CLI_EVENT_TYPES.FILE_READ]: { label: "File read", text: filePath },
  [CLI_EVENT_TYPES.FILE_WRITE]: { label: "File write", text: filePath },
  [CLI_EVENT_TYPES.FILE_EDIT]: { label: "File edit", text: filePath },
  [CLI_EVENT_TYPES.FILE_DELETE]: { label: "File delete", text: filePath },
  [CLI_EVENT_TYPES.MCP_TOOL_CALL]: {
    label: "Tool call",
    text: (data) => (data as McpToolCallData).tool,
  },
  [CLI_EVENT_TYPES.TOOL_CALL]: {
    label: "Tool call",
    text: (data) => (data as ToolCall).name,
  },
  [CLI_EVENT_TYPES.WEB_SEARCH]: {
    label: "Web search",
    text: (data) =>
      (data as WebSearchData).query || (data as WebSearchData).url,
  },
  [CLI_EVENT_TYPES.ASK_USER_QUESTION]: {
    label: "Question",
    text: (data) => (data as AskUserQuestionData).questions?.[0]?.question,
  },
};

export function isBookmarkableEventType(type: CliEventType): boolean {
  return BOOKMARKABLE_KINDS[type] !== undefined;
}

function eventText(
  event: OutputBookmarkCandidate["event"]
): string | undefined {
  return BOOKMARKABLE_KINDS[event.type]?.text(event.data);
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function getBookmarkMatchText(
  event: OutputBookmarkCandidate["event"]
): string {
  return collapseWhitespace(eventText(event) ?? "");
}

/**
 * The start of the event's text with whitespace collapsed. A text that only
 * grows at the end keeps its earlier snippet as a prefix.
 */
export function getBookmarkSnippet(
  event: OutputBookmarkCandidate["event"]
): string | undefined {
  const snippet = capAtCharBoundary(
    getBookmarkMatchText(event),
    OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS
  ).trimEnd();
  return snippet || undefined;
}

/**
 * The first non-empty line of the event's text (a tool call's command, path, or
 * tool name) without markdown's marks, or a label for its type.
 */
export function getDefaultBookmarkName(
  event: OutputBookmarkCandidate["event"]
): string {
  const isMarkdown = MARKDOWN_KINDS.has(event.type);
  const line = splitLines(eventText(event) ?? "")
    .filter(
      (part) =>
        !isMarkdown ||
        !(MARKDOWN_FENCE_OPEN.test(part) || MARKDOWN_HORIZONTAL_RULE.test(part))
    )
    .map((part) => (isMarkdown ? stripMarkdownLine(part) : part))
    .find((part) => part.trim());
  return line
    ? capAtCharBoundary(
        collapseWhitespace(line),
        OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS
      ).trimEnd()
    : (BOOKMARKABLE_KINDS[event.type]?.label ?? event.type);
}

export function createBookmarkAnchor(
  candidate: OutputBookmarkCandidate
): OutputBookmarkAnchor {
  const snippet = getBookmarkSnippet(candidate.event);
  return {
    sequence: candidate.sequence,
    eventIndex: candidate.eventIndex,
    eventType: candidate.event.type,
    ...(snippet !== undefined ? { snippet } : {}),
  };
}

/** Prefix in either direction: a text bookmarked while growing is shorter. */
export function bookmarkSnippetsMatch(left: string, right: string): boolean {
  return left.startsWith(right) || right.startsWith(left);
}

interface IndexedCandidate<T> {
  item: T;
  eventIndex: number;
  eventType: CliEventType;
  snippet: string | undefined;
}

function pickCandidate<T>(
  anchor: OutputBookmarkAnchor,
  candidates: readonly IndexedCandidate<T>[]
): T | undefined {
  const sameKind = candidates.filter(
    (candidate) =>
      candidate.eventType === anchor.eventType &&
      (anchor.snippet === undefined ||
        (candidate.snippet !== undefined &&
          bookmarkSnippetsMatch(anchor.snippet, candidate.snippet)))
  );
  const atIndex = sameKind.filter(
    (candidate) => candidate.eventIndex === anchor.eventIndex
  );
  if (atIndex.length > 0) {
    return atIndex.length === 1 ? atIndex[0].item : undefined;
  }
  // The index moved. Only a snippet can find the event again.
  return anchor.snippet !== undefined && sameKind.length === 1
    ? sameKind[0].item
    : undefined;
}

/**
 * The item each anchor points at, in the anchors' order; undefined when it
 * cannot be told for certain. Walks `items` once for all anchors.
 */
export function resolveBookmarkAnchors<T>(
  anchors: readonly OutputBookmarkAnchor[],
  items: Iterable<T>,
  describe: (item: T) => OutputBookmarkCandidate | undefined
): Array<T | undefined> {
  const bySequence = new Map<number, IndexedCandidate<T>[]>();
  for (const anchor of anchors) bySequence.set(anchor.sequence, []);
  if (bySequence.size > 0) {
    for (const item of items) {
      const candidate = describe(item);
      if (!candidate) continue;
      bySequence.get(candidate.sequence)?.push({
        item,
        eventIndex: candidate.eventIndex,
        eventType: candidate.event.type,
        snippet: getBookmarkSnippet(candidate.event),
      });
    }
  }
  return anchors.map((anchor) =>
    pickCandidate(anchor, bySequence.get(anchor.sequence) ?? [])
  );
}
