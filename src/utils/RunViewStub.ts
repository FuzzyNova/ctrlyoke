import { hashBashCommand } from "./BashCommandHash";
/**
 * Stubbing of paged run-view events (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md,
 * "Stubs and bodies"). A stub is the event with its large fields moved out into
 * a JSON body; filling the body back restores the original exactly. Pure and
 * webview-safe: nothing here mutates its input.
 */
import type {
  CliEvent,
  RunViewBodyRef,
  RunViewDiffHunkShape,
  RunViewDiffShape,
  RunViewStubEstimate,
  RunViewTextShape,
} from "../types/CliOutputTypes";
import { CLI_EVENT_TYPES } from "../types/DashboardConstants";
import {
  isPagedStructuredEventType,
  RUN_VIEW_ESTIMATE_INPUTS,
  RUN_VIEW_PREVIEW_MAX_CHARS,
  RUN_VIEW_SHAPE_HEAD_LINES,
  RUN_VIEW_STUB_FIELDS,
  type PagedStructuredEventType,
  type RunViewEstimateInputKey,
} from "./RunViewPaging";
import {
  normalizeTextForLayout,
  sanitizeTerminalOutput,
} from "./TerminalOutputSanitizer";
import { formatToolParametersText } from "./ToolParametersText";

/** The removed fields of one event, keyed by their dotted path in `event.data`. */
export type RunViewEventBody = Record<string, unknown>;

type DataRecord = Record<string, unknown>;

function isRecord(value: unknown): value is DataRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getAt(data: DataRecord, parts: readonly string[]): unknown {
  let current: unknown = data;
  for (const part of parts) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

/** A copy of `data` with the value at `parts` replaced, or removed when `remove`. */
function writeAt(
  data: DataRecord,
  parts: readonly string[],
  value: unknown,
  remove: boolean
): DataRecord {
  const [head, ...rest] = parts;
  const copy: DataRecord = { ...data };
  if (rest.length === 0) {
    if (remove) {
      delete copy[head];
    } else {
      copy[head] = value;
    }
    return copy;
  }
  const child = copy[head];
  if (remove && !isRecord(child)) {
    return copy;
  }
  copy[head] = writeAt(isRecord(child) ? child : {}, rest, value, remove);
  return copy;
}

/** Cuts at `maxChars` without splitting a surrogate pair. */
function capString(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const last = text.charCodeAt(maxChars - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars;
  return text.slice(0, end);
}

function jsonLength(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}

/**
 * A bounded stand-in for `value`, or undefined when the value is already small
 * enough to stay in the stub as it is. A parameters record keeps its keys and
 * shortens only the values that are too long (as strings).
 */
function previewOf(value: unknown): { preview: unknown } | undefined {
  if (typeof value === "string") {
    return value.length > RUN_VIEW_PREVIEW_MAX_CHARS
      ? { preview: capString(value, RUN_VIEW_PREVIEW_MAX_CHARS) }
      : undefined;
  }
  if (isRecord(value)) {
    let changed = false;
    const preview: DataRecord = {};
    for (const [key, entry] of Object.entries(value)) {
      const bounded = previewOf(entry);
      if (bounded) {
        changed = true;
        preview[key] = bounded.preview;
      } else {
        preview[key] = entry;
      }
    }
    return changed ? { preview } : undefined;
  }
  if (value !== undefined && jsonLength(value) > RUN_VIEW_PREVIEW_MAX_CHARS) {
    return {
      preview: capString(JSON.stringify(value), RUN_VIEW_PREVIEW_MAX_CHARS),
    };
  }
  return undefined;
}

function textShape(text: string): RunViewTextShape {
  const headLineLengths: number[] = [];
  let lines = 1;
  let lineStart = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
    if (headLineLengths.length < RUN_VIEW_SHAPE_HEAD_LINES) {
      headLineLengths.push(i - lineStart);
    }
    lineStart = i + 1;
    lines++;
  }
  if (headLineLengths.length < RUN_VIEW_SHAPE_HEAD_LINES) {
    headLineLengths.push(text.length - lineStart);
  }
  const shape: RunViewTextShape = {
    chars: text.length,
    lines,
    headLineLengths,
  };
  if (text.length > 0 && text.trim().length === 0) shape.blank = true;
  return shape;
}

/** The text a bash row's estimate counts: sanitized, then layout-normalized. */
function bashLayoutText(value: unknown): string {
  return typeof value === "string"
    ? normalizeTextForLayout(sanitizeTerminalOutput(value))
    : "";
}

function countLines(text: string): number {
  return text.split("\n").length;
}

function hunkShape(hunk: unknown): RunViewDiffHunkShape {
  const record = isRecord(hunk) ? hunk : {};
  const lines: unknown[] = Array.isArray(record.lines) ? record.lines : [];
  let prefixes = "";
  const lengths: number[] = [];
  for (const line of lines) {
    const text = typeof line === "string" ? line : "";
    prefixes += text.length === 0 ? "?" : text[0];
    lengths.push(normalizeTextForLayout(text.slice(1)).length);
  }
  const num = (key: string): number =>
    typeof record[key] === "number" ? (record[key] as number) : 0;
  return {
    oldStart: num("oldStart"),
    oldLines: num("oldLines"),
    newStart: num("newStart"),
    newLines: num("newLines"),
    prefixes,
    lengths,
  };
}

function diffShape(data: DataRecord): RunViewDiffShape {
  const patch = data.structuredPatch;
  if (Array.isArray(patch) && patch.length > 0) {
    let addedLines = 0;
    let removedLines = 0;
    let patchLines = 0;
    for (const hunk of patch) {
      const lines: unknown = isRecord(hunk) ? hunk.lines : undefined;
      if (!Array.isArray(lines)) continue;
      patchLines += lines.length;
      for (const line of lines) {
        if (typeof line !== "string") continue;
        if (line.startsWith("+")) addedLines++;
        else if (line.startsWith("-")) removedLines++;
      }
    }
    return {
      source: "patch",
      hunkCount: patch.length,
      addedLines,
      removedLines,
      patchLines,
      hunks: patch.map(hunkShape),
    };
  }
  if (
    typeof data.oldContent === "string" &&
    typeof data.newContent === "string"
  ) {
    return {
      source: "content",
      hunkCount: 0,
      addedLines: 0,
      removedLines: 0,
      patchLines: 0,
      oldLineCount: countLines(data.oldContent),
      newLineCount: countLines(data.newContent),
    };
  }
  return {
    source: "none",
    hunkCount: 0,
    addedLines: 0,
    removedLines: 0,
    patchLines: 0,
  };
}

function outputText(
  type: PagedStructuredEventType,
  data: DataRecord
): string | undefined {
  const value =
    type === CLI_EVENT_TYPES.BASH_COMMAND
      ? data.output
      : getAt(data, ["result", "output"]);
  return typeof value === "string" ? value : undefined;
}

/** Computes one estimate input from the full (unstubbed) event data. */
const ESTIMATE_COMPUTERS: Record<
  RunViewEstimateInputKey,
  (type: PagedStructuredEventType, data: DataRecord) => unknown
> = {
  [RUN_VIEW_ESTIMATE_INPUTS.PARAMS_SHAPE]: (_type, data) =>
    isRecord(data.parameters)
      ? textShape(formatToolParametersText(data.parameters))
      : undefined,
  [RUN_VIEW_ESTIMATE_INPUTS.OUTPUT_SHAPE]: (type, data) => {
    const text = outputText(type, data);
    if (text === undefined) return undefined;
    // A bash row counts sanitized, layout-normalized text; the others count it raw.
    return textShape(
      type === CLI_EVENT_TYPES.BASH_COMMAND ? bashLayoutText(text) : text
    );
  },
  [RUN_VIEW_ESTIMATE_INPUTS.OUTPUT_MATCHES_ERROR]: (_type, data) => {
    const output = bashLayoutText(data.output).trim();
    const error = bashLayoutText(data.error).trim();
    return output.length > 0 && output === error;
  },
  [RUN_VIEW_ESTIMATE_INPUTS.CONTENT_BYTES]: (_type, data) =>
    typeof data.content === "string"
      ? new TextEncoder().encode(data.content).length
      : undefined,
  [RUN_VIEW_ESTIMATE_INPUTS.DIFF]: (_type, data) => diffShape(data),
};

function computeStubEstimate(
  type: PagedStructuredEventType,
  data: DataRecord
): RunViewStubEstimate | undefined {
  const estimate: Record<string, unknown> = {};
  for (const key of RUN_VIEW_STUB_FIELDS[type].estimate) {
    const value = ESTIMATE_COMPUTERS[key](type, data);
    if (value !== undefined) estimate[key] = value;
  }
  return Object.keys(estimate).length > 0
    ? (estimate as RunViewStubEstimate)
    : undefined;
}

interface BodyPlan {
  body: RunViewEventBody;
  /** Replacement values for preview paths, written into the stub's data. */
  previews: [parts: string[], preview: unknown][];
  /** Paths removed from the stub's data. */
  removed: string[][];
}

function planBody(
  type: PagedStructuredEventType,
  data: DataRecord
): BodyPlan | undefined {
  const spec = RUN_VIEW_STUB_FIELDS[type];
  const body: RunViewEventBody = {};
  const previews: BodyPlan["previews"] = [];
  const removed: string[][] = [];
  for (const path of spec.remove as readonly string[]) {
    const parts = path.split(".");
    const value = getAt(data, parts);
    if (value === undefined) continue;
    body[path] = value;
    removed.push(parts);
  }
  for (const path of spec.preview as readonly string[]) {
    const parts = path.split(".");
    const value = getAt(data, parts);
    const bounded = previewOf(value);
    if (!bounded) continue;
    body[path] = value;
    previews.push([parts, bounded.preview]);
  }
  return Object.keys(body).length > 0 ? { body, previews, removed } : undefined;
}

function pagedDataOf(
  event: CliEvent
): { type: PagedStructuredEventType; data: DataRecord } | undefined {
  if (!isPagedStructuredEventType(event.type) || event.body) return undefined;
  return { type: event.type, data: event.data as unknown as DataRecord };
}

/** UTF-8 size of a body as it will be serialized, for `RunViewBodyRef.bytes`. */
export function measureRunViewBodyBytes(body: RunViewEventBody): number {
  return new TextEncoder().encode(JSON.stringify(body)).length;
}

/**
 * The fields `stubPagedEvent` removes or shortens, with their full values.
 * `undefined` for an event with nothing to move: a non-paged event, one already
 * stubbed, or a paged event whose large fields are all absent or small.
 */
export function extractPagedEventBody(
  event: CliEvent
): RunViewEventBody | undefined {
  const paged = pagedDataOf(event);
  return paged ? planBody(paged.type, paged.data)?.body : undefined;
}

/**
 * The event with its body moved out, a `body` ref and the estimate inputs the
 * body-less row still needs. An event with no body to move is returned as a
 * copy without a `body`, so the caller can tell it needs no page.
 */
export function stubPagedEvent(
  event: CliEvent,
  bodyRef: RunViewBodyRef
): CliEvent {
  const paged = pagedDataOf(event);
  if (!paged) return event;
  const plan = planBody(paged.type, paged.data);
  let data = paged.data;
  if (plan) {
    for (const parts of plan.removed) {
      data = writeAt(data, parts, undefined, true);
    }
    for (const [parts, preview] of plan.previews) {
      data = writeAt(data, parts, preview, false);
    }
  } else {
    data = { ...data };
  }
  const stub: CliEvent = {
    ...event,
    data: data as unknown as CliEvent["data"],
  };
  if (plan) {
    // Estimate inputs only stand in for a body that left; without one the
    // event is complete and its rows read it directly.
    const stubEstimate = computeStubEstimate(paged.type, paged.data);
    if (stubEstimate) stub.stubEstimate = stubEstimate;
    if (
      paged.type === CLI_EVENT_TYPES.BASH_COMMAND &&
      typeof paged.data.command === "string"
    ) {
      stub.stubCommandHash = hashBashCommand(paged.data.command);
    }
    stub.body = bodyRef;
  }
  return stub;
}

/** The original event: a stub with its body written back and the stub fields dropped. */
export function fillPagedEventBody(
  stub: CliEvent,
  body: RunViewEventBody
): CliEvent {
  let data = stub.data as unknown as DataRecord;
  for (const [path, value] of Object.entries(body)) {
    data = writeAt(data, path.split("."), value, false);
  }
  const {
    body: _ref,
    stubEstimate: _estimate,
    stubCommandHash: _commandHash,
    ...rest
  } = stub;
  return { ...rest, data: data as unknown as CliEvent["data"] };
}

/**
 * The event as a live merge leaves it: a stub that a live event was merged
 * into stops being a stub. The live event carries the content the stub's body
 * held (a toolResult its output, a bash update its command and output), so the
 * row renders from it at once and never waits for a page that holds only the
 * older half. `stubCommandHash` stays, so a later streamed update of the same
 * command still keys alike. Fields of the stub the live event did not restate
 * (a long parameters preview) stay as the stub had them.
 */
export function dropStubBody(event: CliEvent): CliEvent {
  if (event.body === undefined && event.stubEstimate === undefined) {
    return event;
  }
  const { body: _ref, stubEstimate: _estimate, ...rest } = event;
  return rest;
}
