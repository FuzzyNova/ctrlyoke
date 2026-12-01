/**
 * Layout stand-ins for stubbed run-view events (dev/backlog/
 * RUN_VIEW_PAYLOAD_FOLLOWUPS.md, "Rendering a row without its body").
 *
 * A stub carries the *shape* of the fields its body removed (`stubEstimate`),
 * not their text. The row estimators and render plans only ever count line
 * lengths, so a stand-in event whose removed fields are rebuilt as filler of
 * the recorded shape runs through the unchanged estimator code and lands on the
 * same height as the full event. That is how a stub row's estimate equals the
 * full row's without a second set of estimators.
 */
import type {
  RunViewDiffShape,
  RunViewTextShape,
} from "@root/types/CliOutputTypes";
import type {
  CliEvent,
  FileEditData,
  McpToolCallData,
  ToolCall,
  ToolResultData,
  UnifiedDiffHunk,
} from "../types/cliEvents";
import { CLI_EVENT_TYPES } from "../types/messages";

type BashLayoutData = {
  output?: string;
  error?: string;
};

/** The first-line columns a `key: ` prefix takes from a parameters text. */
const EMPTY_KEY_PREFIX_COLUMNS = ": ".length;

/** Whether the event is a stub whose body has not been filled in. */
export function isRunViewStub(event: CliEvent): boolean {
  return event.body !== undefined;
}

/**
 * Filler text with the recorded line structure. Exact up to the shape's head
 * lines; later lines share the remaining characters evenly, which no collapsed
 * preview ever reads.
 */
export function synthesizeTextFromShape(shape: RunViewTextShape): string {
  const fill = shape.blank ? " " : "x";
  const head = shape.headLineLengths;
  const lengths = [...head];
  const restLines = shape.lines - head.length;
  if (restLines > 0) {
    const headChars = head.reduce((sum, length) => sum + length, 0);
    // Every head line is followed by a break, and so is every rest line but the last.
    const restContent = Math.max(
      0,
      shape.chars - headChars - head.length - (restLines - 1)
    );
    const base = Math.floor(restContent / restLines);
    const extra = restContent - base * restLines;
    for (let i = 0; i < restLines; i++) {
      lengths.push(base + (i < extra ? 1 : 0));
    }
  }
  return lengths.map((length) => fill.repeat(length)).join("\n");
}

function synthesizeParameters(
  shape: RunViewTextShape
): Record<string, unknown> {
  if (shape.chars === 0) return {};
  // The text renders as `key: value`; an empty key costs the fewest columns.
  const [first = 0, ...rest] = shape.headLineLengths;
  const value = synthesizeTextFromShape({
    ...shape,
    chars: Math.max(0, shape.chars - EMPTY_KEY_PREFIX_COLUMNS),
    headLineLengths: [Math.max(0, first - EMPTY_KEY_PREFIX_COLUMNS), ...rest],
  });
  return { "": value };
}

function synthesizePatch(
  diff: RunViewDiffShape
): UnifiedDiffHunk[] | undefined {
  if (diff.source === "patch" && diff.hunks) {
    return diff.hunks.map((hunk) => ({
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: hunk.lengths.map((length, index) => {
        const prefix = hunk.prefixes[index];
        return prefix === "?" ? "" : prefix + "x".repeat(length);
      }),
    }));
  }
  if (diff.source === "content") {
    // Only line counts survive for a content diff, so its hunk geometry is
    // approximated as one replace-everything hunk (see the backlog doc).
    const oldCount = diff.oldLineCount ?? 0;
    const newCount = diff.newLineCount ?? 0;
    if (oldCount + newCount === 0) return undefined;
    return [
      {
        oldStart: 1,
        oldLines: oldCount,
        newStart: 1,
        newLines: newCount,
        lines: [
          ...Array.from({ length: oldCount }, () => "-x"),
          ...Array.from({ length: newCount }, () => "+x"),
        ],
      },
    ];
  }
  return undefined;
}

function withResultOutput(
  result: ToolCall["result"],
  shape: RunViewTextShape | undefined
): ToolCall["result"] {
  if (!result || !shape) return result;
  return { ...result, output: synthesizeTextFromShape(shape) };
}

function buildLayoutEvent(event: CliEvent): CliEvent {
  const estimate = event.stubEstimate;
  if (!estimate) return event;
  switch (event.type) {
    case CLI_EVENT_TYPES.TOOL_CALL:
    case CLI_EVENT_TYPES.MCP_TOOL_CALL: {
      const data = event.data as ToolCall | McpToolCallData;
      return {
        ...event,
        data: {
          ...data,
          parameters: estimate.paramsShape
            ? synthesizeParameters(estimate.paramsShape)
            : data.parameters,
          result: withResultOutput(data.result, estimate.outputShape),
        } as CliEvent["data"],
      };
    }
    case CLI_EVENT_TYPES.TOOL_RESULT: {
      const data = event.data as ToolResultData;
      return {
        ...event,
        data: {
          ...data,
          result: withResultOutput(data.result, estimate.outputShape),
        } as CliEvent["data"],
      };
    }
    case CLI_EVENT_TYPES.BASH_COMMAND: {
      const data = event.data as BashLayoutData;
      // A duplicate renders as the error alone; stand in with the error itself.
      const output = estimate.outputMatchesError
        ? data.error
        : estimate.outputShape
          ? synthesizeTextFromShape(estimate.outputShape)
          : data.output;
      return { ...event, data: { ...data, output } as CliEvent["data"] };
    }
    case CLI_EVENT_TYPES.FILE_EDIT: {
      const data = event.data as FileEditData;
      const structuredPatch = estimate.diff
        ? synthesizePatch(estimate.diff)
        : undefined;
      return structuredPatch
        ? { ...event, data: { ...data, structuredPatch } }
        : event;
    }
    default:
      return event;
  }
}

const layoutEvents = new WeakMap<CliEvent, CliEvent>();

/**
 * The event a height estimate or render plan should read: the event itself
 * unless it is a stub, in which case a stand-in rebuilt from its recorded
 * shape. Cached per stub, so repeated estimates share one stand-in.
 */
export function getLayoutEvent(event: CliEvent): CliEvent {
  if (!isRunViewStub(event)) return event;
  let layout = layoutEvents.get(event);
  if (!layout) {
    layout = buildLayoutEvent(event);
    layoutEvents.set(event, layout);
  }
  return layout;
}

/**
 * UTF-8 byte length of a file write's content, from the event or, for a stub,
 * from the recorded count (the content itself is not worth rebuilding).
 */
export function getFileWriteContentBytes(event: CliEvent): number {
  if (isRunViewStub(event)) return event.stubEstimate?.contentBytes ?? 0;
  const content = (event.data as { content?: string }).content;
  return content ? new TextEncoder().encode(content).length : 0;
}
