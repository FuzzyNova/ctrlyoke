/**
 * Shared paging policy for the "Stubs and bodies" section of
 * dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md (Design: paged run view, item 3, 1A).
 * The table below declares the stub; `RunViewStub.ts` produces it.
 */
import type {
  BashCommandData,
  FileDeleteData,
  FileEditData,
  FileReadData,
  FileWriteData,
  McpToolCallData,
  RunViewStubEstimate,
  ToolCall,
  ToolResult,
  ToolResultData,
} from "../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  type CliEventType,
} from "../types/DashboardConstants";

export type PagedStructuredEventType =
  | typeof CLI_EVENT_TYPES.TOOL_CALL
  | typeof CLI_EVENT_TYPES.TOOL_RESULT
  | typeof CLI_EVENT_TYPES.BASH_COMMAND
  | typeof CLI_EVENT_TYPES.FILE_EDIT
  | typeof CLI_EVENT_TYPES.FILE_WRITE
  | typeof CLI_EVENT_TYPES.FILE_READ
  | typeof CLI_EVENT_TYPES.FILE_DELETE
  | typeof CLI_EVENT_TYPES.MCP_TOOL_CALL;

/** Longest preview kept in a stub in place of a large string or parameter value. */
export const RUN_VIEW_PREVIEW_MAX_CHARS = 160;

/** Lines whose lengths a text shape records; the collapsed preview shows fewer. */
export const RUN_VIEW_SHAPE_HEAD_LINES = 40;

/** The estimate-input keys a stub can carry (`RunViewStubEstimate`). */
export const RUN_VIEW_ESTIMATE_INPUTS = {
  PARAMS_SHAPE: "paramsShape",
  OUTPUT_SHAPE: "outputShape",
  OUTPUT_MATCHES_ERROR: "outputMatchesError",
  CONTENT_BYTES: "contentBytes",
  DIFF: "diff",
} as const satisfies Record<string, keyof RunViewStubEstimate>;

export type RunViewEstimateInputKey =
  (typeof RUN_VIEW_ESTIMATE_INPUTS)[keyof typeof RUN_VIEW_ESTIMATE_INPUTS];

const E = RUN_VIEW_ESTIMATE_INPUTS;

/** A dotted path into an event's `data`, one level into a `ToolResult` at most. */
type StubPath<D> = {
  [K in keyof D & string]: NonNullable<D[K]> extends ToolResult
    ? K | `${K}.${keyof ToolResult & string}`
    : K;
}[keyof D & string];

interface StubFieldSpec<D> {
  /** Moved whole into the body; absent from the stub. */
  remove: readonly StubPath<D>[];
  /** Stay in the stub as they are. */
  keep: readonly StubPath<D>[];
  /** Replaced in the stub by a value bounded by RUN_VIEW_PREVIEW_MAX_CHARS; the full value goes in the body. */
  preview: readonly StubPath<D>[];
  /** Body-derived values recorded on `stubEstimate` before the body leaves. */
  estimate: readonly RunViewEstimateInputKey[];
}

/**
 * Paths are relative to event.data and are checked against the data types at
 * compile time. Error text is retained for headers and estimates (it can
 * itself be large).
 *
 * Where each estimate input is read (webview-react/utils unless noted):
 * - paramsShape: `buildToolCallRenderPlan` (toolCallLayout.ts) for the hidden
 *   parameters section, from `getGenericToolCallParamsText`.
 * - outputShape: `buildResultSectionRenderPlan` (toolCallLayout.ts, wrapped
 *   visual lines of the collapsed result), `estimateBashOutputHeight`
 *   (outputRows.ts, collapsed output preview) and the TOOL_RESULT case of
 *   `estimateStructuredTextHeight` (first 200 characters).
 * - outputMatchesError: `estimateBashOutputHeight`'s duplicate detection.
 * - contentBytes: `fileWriteActionLabel` (outputLineMetrics.ts) for the
 *   `Wrote (1.5 KB)` header, and `computeOutputDiffStats` (outputRenderUtils.ts),
 *   which only asks whether the content is non-empty.
 * - diff: `computeOutputDiffStats` for a file edit (hunk and changed-line
 *   counts, which drive `buildDiffRenderPlanFromStats`).
 *
 * Not recorded, deliberately: custom ctrlyoke tool views
 * (`resolveCtrlYokeToolView`) read full parameters and results to estimate
 * their height, so an MCP stub for one of them has no faithful estimate until
 * its body arrives.
 */
export const RUN_VIEW_STUB_FIELDS = {
  [CLI_EVENT_TYPES.TOOL_CALL]: {
    remove: ["result.output"],
    keep: ["id", "name", "result.success", "result.error", "subagentSpawn"],
    preview: ["parameters"],
    estimate: [E.PARAMS_SHAPE, E.OUTPUT_SHAPE],
  } satisfies StubFieldSpec<ToolCall>,
  [CLI_EVENT_TYPES.TOOL_RESULT]: {
    remove: [],
    keep: ["toolCallId", "result.success", "result.error"],
    preview: ["result.output"],
    estimate: [E.OUTPUT_SHAPE],
  } satisfies StubFieldSpec<ToolResultData>,
  // Bash stubs also carry stubCommandHash, derived from the full command.
  [CLI_EVENT_TYPES.BASH_COMMAND]: {
    remove: ["output"],
    keep: ["workingDir", "exitCode", "error", "status", "toolCallId"],
    preview: ["command"],
    estimate: [E.OUTPUT_SHAPE, E.OUTPUT_MATCHES_ERROR],
  } satisfies StubFieldSpec<BashCommandData>,
  [CLI_EVENT_TYPES.FILE_EDIT]: {
    remove: ["oldContent", "newContent", "structuredPatch"],
    keep: [
      "path",
      "status",
      "userModified",
      "replaceAll",
      "success",
      "error",
      "toolCallId",
    ],
    preview: [],
    estimate: [E.DIFF],
  } satisfies StubFieldSpec<FileEditData>,
  [CLI_EVENT_TYPES.FILE_WRITE]: {
    remove: ["content"],
    keep: ["path", "status", "success", "error", "toolCallId"],
    preview: [],
    estimate: [E.CONTENT_BYTES],
  } satisfies StubFieldSpec<FileWriteData>,
  [CLI_EVENT_TYPES.FILE_READ]: {
    remove: ["content"],
    keep: [
      "path",
      "toolCallId",
      "lineStart",
      "lineEnd",
      "status",
      "success",
      "error",
    ],
    preview: [],
    estimate: [],
  } satisfies StubFieldSpec<FileReadData>,
  [CLI_EVENT_TYPES.FILE_DELETE]: {
    remove: [],
    keep: ["path", "success", "error", "toolCallId"],
    preview: [],
    estimate: [],
  } satisfies StubFieldSpec<FileDeleteData>,
  [CLI_EVENT_TYPES.MCP_TOOL_CALL]: {
    remove: ["result.output"],
    keep: [
      "server",
      "tool",
      "via",
      "toolCallId",
      "result.success",
      "result.error",
    ],
    preview: ["parameters"],
    estimate: [E.PARAMS_SHAPE, E.OUTPUT_SHAPE],
  } satisfies StubFieldSpec<McpToolCallData>,
} as const satisfies Record<PagedStructuredEventType, unknown>;

export function isPagedStructuredEventType(
  type: CliEventType
): type is PagedStructuredEventType {
  return Object.prototype.hasOwnProperty.call(RUN_VIEW_STUB_FIELDS, type);
}

/** Serialized body-page budget and initial body allowance, in bytes. */
export const RUN_VIEW_PAGE_BUDGET_BYTES = 1024 * 1024;
export const RUN_VIEW_INITIAL_BODY_BUDGET_BYTES = 2 * 1024 * 1024;
/** Runs larger than this serialized size use paged delivery. */
export const RUN_VIEW_PAGING_THRESHOLD_BYTES = 5 * 1024 * 1024;
export const RUN_VIEW_EFFECTIVE_PAGING_THRESHOLD_BYTES =
  RUN_VIEW_PAGING_THRESHOLD_BYTES;
export const RUN_VIEW_FIND_MAX_CANDIDATES = 5000;
export const RUN_VIEW_RESIDENT_BUDGET_BYTES = 12 * 1024 * 1024;
export const RUN_VIEW_LIGHT_LAYER_WARNING_BYTES = 12 * 1024 * 1024;
export const RUN_VIEW_PREFETCH_MARGIN_VIEWPORTS = 2;

/** A page request unanswered after this long is retired and retried once. */
export const RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS = 15_000;
/** Sends per page set: the first attempt plus one retry, then the pages are given up on. */
export const RUN_VIEW_PAGE_REQUEST_MAX_ATTEMPTS = 2;
/** One request names pages totalling at most this many page-table bytes (a single larger page goes alone). */
export const RUN_VIEW_PAGE_REQUEST_MAX_BYTES = 2 * RUN_VIEW_PAGE_BUDGET_BYTES;
/** Scrolling is considered over, and the idle edge prefetch allowed, after this long without a scroll event. */
export const RUN_VIEW_PREFETCH_IDLE_MS = 250;
/** Scroll events are coalesced to at most one fetch decision per this interval. */
export const RUN_VIEW_PREFETCH_THROTTLE_MS = 100;
