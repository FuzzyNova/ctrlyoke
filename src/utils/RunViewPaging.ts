/**
 * Shared paging policy for the "Stubs and bodies" section of
 * dev/backlog/RUN_VIEW_PAYLOAD_FOLLOWUPS.md (Design: paged run view, item 3, 1A).
 * This describes the future stub; it does not produce one.
 */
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

/**
 * Paths are relative to event.data. Preview fields replace the full value with
 * a bounded preview; derived inputs must be recorded before the body is removed.
 * Error text is retained for headers and estimates (it can itself be large).
 */
export const RUN_VIEW_STUB_FIELDS = {
  [CLI_EVENT_TYPES.TOOL_CALL]: {
    remove: ["result.output"],
    keep: ["id", "name", "result.success", "result.error", "subagentSpawn"],
    preview: ["parameters"],
    derive: ["collapsed tool input and output line counts"],
  },
  [CLI_EVENT_TYPES.TOOL_RESULT]: {
    remove: ["result.output"],
    keep: ["toolCallId", "result.success", "result.error"],
    preview: ["result.output"],
    derive: ["tool result height estimate inputs"],
  },
  [CLI_EVENT_TYPES.BASH_COMMAND]: {
    remove: ["output"],
    keep: ["workingDir", "exitCode", "error", "status", "toolCallId"],
    preview: ["command"],
    derive: [
      "collapsed command and output line counts",
      "output/error duplicate state",
    ],
  },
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
    derive: ["diff hunk and changed-line counts and view type"],
  },
  [CLI_EVENT_TYPES.FILE_WRITE]: {
    remove: ["content"],
    keep: ["path", "status", "success", "error", "toolCallId"],
    preview: [],
    derive: [
      "content byte length for header",
      "diff hunk and changed-line counts and view type",
    ],
  },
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
    derive: [],
  },
  [CLI_EVENT_TYPES.FILE_DELETE]: {
    remove: [],
    keep: ["path", "success", "error", "toolCallId"],
    preview: [],
    derive: ["diff hunk and changed-line counts and view type"],
  },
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
    derive: [
      "collapsed tool input and output line counts",
      "custom view height estimate inputs",
    ],
  },
} as const satisfies Record<
  PagedStructuredEventType,
  {
    remove: readonly string[];
    keep: readonly string[];
    preview: readonly string[];
    derive: readonly string[];
  }
>;

export function isPagedStructuredEventType(
  type: CliEventType
): type is PagedStructuredEventType {
  return Object.prototype.hasOwnProperty.call(RUN_VIEW_STUB_FIELDS, type);
}
