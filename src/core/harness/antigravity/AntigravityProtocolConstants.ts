/** Wire-level `source`/`status` values from Antigravity's transcript protocol. */
export const ANTIGRAVITY_WIRE_VALUES = {
  MODEL: "MODEL",
  SYSTEM: "SYSTEM",
  USER_EXPLICIT: "USER_EXPLICIT",
  SYSTEM_MESSAGE: "SYSTEM_MESSAGE",
  GENERIC: "GENERIC",
  RUNNING: "RUNNING",
  DONE: "DONE",
  ERROR: "ERROR",
} as const;

/**
 * `terminationReason` values in the Stop hook's stdin (agy 1.5.3 capture in
 * src/test/fixtures/harness-errors/antigravity/). A failed API turn still fires
 * Stop, so ERROR is the only signal that the turn did not complete.
 */
export const ANTIGRAVITY_TERMINATION_REASONS = {
  ERROR: "ERROR",
  NO_TOOL_CALL: "NO_TOOL_CALL",
} as const;

/**
 * `entry.type` values from Antigravity's transcript protocol (SCREAMING_SNAKE_CASE).
 * Distinct vocabulary from `ANTIGRAVITY_TOOL_NAMES` below: a planner tool call's
 * `name` (e.g. "call_mcp_tool", "list_dir") is not a case-folded version of its
 * result's entry type (e.g. "MCP_TOOL", "LIST_DIRECTORY") — several pairs use
 * unrelated words entirely, so the two vocabularies cannot be merged into one
 * case-insensitive comparison without risking a false match.
 */
export const ANTIGRAVITY_ENTRY_TYPES = {
  PLANNER_RESPONSE: "PLANNER_RESPONSE",
  RUN_COMMAND: "RUN_COMMAND",
  VIEW_FILE: "VIEW_FILE",
  CODE_ACTION: "CODE_ACTION",
  LIST_DIRECTORY: "LIST_DIRECTORY",
  GREP_SEARCH: "GREP_SEARCH",
  MCP_TOOL: "MCP_TOOL",
  LIST_RESOURCES: "LIST_RESOURCES",
  READ_RESOURCE: "READ_RESOURCE",
  SEARCH_WEB: "SEARCH_WEB",
  ASK_QUESTION: "ASK_QUESTION",
  USER_INPUT: "USER_INPUT",
  CHECKPOINT: "CHECKPOINT",
  ERROR_MESSAGE: "ERROR_MESSAGE",
} as const;

/**
 * Planner tool-call `name` values (lower snake_case), as invoked by the model.
 * agy 1.5.x renamed the file tools: `read_file` (`Path`, `StartLine`,
 * `EndLine`), `edit_file` (`Path`, `Target`, `Replacement`; replaces every
 * occurrence) and `write_file` (`Path`, `Content`, `Overwrite`, `Append`)
 * replace `view_file`, `replace_file_content`/`multi_replace_file_content`
 * and `write_to_file`. Both sets stay recognized so older transcripts still
 * render as file operations.
 */
export const ANTIGRAVITY_TOOL_NAMES = {
  RUN_COMMAND: "run_command",
  VIEW_FILE: "view_file",
  READ_FILE: "read_file",
  WRITE_TO_FILE: "write_to_file",
  WRITE_FILE: "write_file",
  REPLACE_FILE_CONTENT: "replace_file_content",
  MULTI_REPLACE_FILE_CONTENT: "multi_replace_file_content",
  EDIT_FILE: "edit_file",
  CALL_MCP_TOOL: "call_mcp_tool",
  LIST_RESOURCES: "list_resources",
  READ_RESOURCE: "read_resource",
  SEARCH_WEB: "search_web",
  LIST_DIR: "list_dir",
  GREP_SEARCH: "grep_search",
  ASK_QUESTION: "ask_question",
  INVOKE_SUBAGENT: "invoke_subagent",
} as const;

/** Tool names whose result is a file read (current and pre-1.5 names). */
export const ANTIGRAVITY_FILE_READ_TOOL_NAMES: ReadonlySet<string> = new Set([
  ANTIGRAVITY_TOOL_NAMES.VIEW_FILE,
  ANTIGRAVITY_TOOL_NAMES.READ_FILE,
]);

/** Tools that create a whole file (current and pre-1.5 names). */
export const ANTIGRAVITY_FILE_CREATE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ANTIGRAVITY_TOOL_NAMES.WRITE_TO_FILE,
  ANTIGRAVITY_TOOL_NAMES.WRITE_FILE,
]);

/** Tools whose result is a file write or edit (`CODE_ACTION` before agy 1.1.12). */
export const ANTIGRAVITY_FILE_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...ANTIGRAVITY_FILE_CREATE_TOOL_NAMES,
  ANTIGRAVITY_TOOL_NAMES.REPLACE_FILE_CONTENT,
  ANTIGRAVITY_TOOL_NAMES.MULTI_REPLACE_FILE_CONTENT,
  ANTIGRAVITY_TOOL_NAMES.EDIT_FILE,
]);

/**
 * Field numbers on the path from a `steps.step_payload` blob in agy's
 * per-conversation database (`conversations/<id>.db`) to the `FileEdit`
 * diff that agy 1.5+ stores for every successful file write. Observed on agy
 * 1.5.20–1.5.22; there is no published schema. See
 * `AntigravityFileEditPayload.ts` and dev/implemented/ANTIGRAVITY_STEP_DB_DIFFS_PLAN.md.
 */
export const ANTIGRAVITY_STEP_PAYLOAD_FIELDS = {
  /** step_payload → the tool step (call arguments plus result). */
  TOOL_STEP: 140,
  /** tool step → the result message. */
  TOOL_RESULT: 2,
  /** result message → a `google.protobuf.Any` with the typed result. */
  RESULT_DETAILS: 6,
  /** `Any` → its type URL. */
  ANY_TYPE_URL: 1,
  /** `Any` → its encoded message. */
  ANY_VALUE: 2,
  /** FileEdit → kind (`ANTIGRAVITY_FILE_EDIT_KINDS`). */
  FILE_EDIT_KIND: 1,
  /** FileEdit → absolute path. */
  FILE_EDIT_PATH: 2,
  /** FileEdit → diff (field 2 is the old line count, unused). */
  FILE_EDIT_DIFF: 3,
  /** diff → line container (one observed, read as repeated). */
  DIFF_LINES: 3,
  /** line container → repeated line entries, whole file, in order. */
  DIFF_LINE_ENTRY: 3,
  /** line entry → text (absent for an empty line). */
  LINE_TEXT: 1,
  /** line entry → op (`ANTIGRAVITY_FILE_EDIT_LINE_OPS`). */
  LINE_OP: 2,
} as const;

/** `Any` type URL of the result message that carries a file write's diff. */
export const ANTIGRAVITY_FILE_EDIT_TYPE_URL =
  "type.googleapis.com/exa.cortex.core.tools.FileEdit";

/** FileEdit `kind`: which write produced the diff. */
export const ANTIGRAVITY_FILE_EDIT_KINDS = {
  CREATE: 1,
  /** `write_file` with `Overwrite` or `Append`. */
  WRITE: 2,
  EDIT: 3,
} as const;

/** Line entry `op` in a FileEdit diff. */
export const ANTIGRAVITY_FILE_EDIT_LINE_OPS = {
  ADDED: 1,
  REMOVED: 2,
  UNCHANGED: 3,
} as const;

/** Parent SYSTEM_MESSAGE report envelope carrying the completed child id. */
export const ANTIGRAVITY_SUBAGENT_REPORT_PATTERN =
  /sender=([0-9a-f-]{36})[^\n]*content=/i;

export const ANTIGRAVITY_STREAM_JSON_INPUT_EVENTS = {
  USER: "user",
} as const;

/**
 * `event` values from Antigravity's headless stream-json **stdout**, a separate
 * vocabulary from the transcript protocol above. Shared by the usage
 * accumulator and the provider's session-ID extraction so the two cannot drift.
 */
export const ANTIGRAVITY_STREAM_JSON_EVENTS = {
  INIT: "init",
  STEP_UPDATE: "step_update",
  RESULT: "result",
} as const;

export const ANTIGRAVITY_STREAM_JSON_USER_ROLE =
  ANTIGRAVITY_STREAM_JSON_INPUT_EVENTS.USER;

export const ANTIGRAVITY_STREAM_JSON_ARGS = {
  INPUT_FORMAT_FLAG: "--input-format",
  OUTPUT_FORMAT_FLAG: "--output-format",
  FORMAT: "stream-json",
} as const;

/** `result.status` values on the terminal stream-json `result` event. */
export const ANTIGRAVITY_STREAM_JSON_RESULT_STATUSES = {
  ERROR: "ERROR",
} as const;

/** agy's reasoning-effort flag. It conflicts with an effort suffix on `--model`. */
export const ANTIGRAVITY_EFFORT_FLAG = "--effort";
