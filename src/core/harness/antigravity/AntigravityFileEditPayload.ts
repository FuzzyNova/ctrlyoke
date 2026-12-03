/**
 * Reads the whole-file line diff agy 1.5+ stores in a file-writing step's
 * `step_payload` (see `AntigravityStepDatabase`) and turns it into unified
 * diff hunks.
 *
 * This is deliberately not a general protobuf decoder. It walks only the
 * observed path `ANTIGRAVITY_STEP_PAYLOAD_FIELDS` names and returns
 * `undefined` for any other shape, so a schema change in agy degrades to the
 * transcript-only rendering instead of a wrong diff.
 */
import * as Diff from "diff";
import type { UnifiedDiffHunk } from "../../../types/CliOutputTypes";
import {
  ANTIGRAVITY_FILE_EDIT_KINDS,
  ANTIGRAVITY_FILE_EDIT_LINE_OPS,
  ANTIGRAVITY_FILE_EDIT_TYPE_URL,
  ANTIGRAVITY_STEP_PAYLOAD_FIELDS as FIELDS,
} from "./AntigravityProtocolConstants";

type AntigravityFileEditKind =
  (typeof ANTIGRAVITY_FILE_EDIT_KINDS)[keyof typeof ANTIGRAVITY_FILE_EDIT_KINDS];
type AntigravityFileEditLineOp =
  (typeof ANTIGRAVITY_FILE_EDIT_LINE_OPS)[keyof typeof ANTIGRAVITY_FILE_EDIT_LINE_OPS];

export interface AntigravityFileEditLine {
  /** Line text as agy stores it: CRLF lines keep their `\r`. */
  text: string;
  op: AntigravityFileEditLineOp;
}

/** A decoded `exa.cortex.core.tools.FileEdit`. */
export interface AntigravityFileEdit {
  kind: AntigravityFileEditKind;
  path: string;
  /**
   * Every line of the file, in order. A final empty entry is the file's
   * trailing newline (agy splits on `\n`, so joining with `\n` restores it).
   */
  lines: AntigravityFileEditLine[];
}

/** Unified-diff context lines, matching what the other harnesses report. */
const PATCH_CONTEXT_LINES = 3;

const WIRE_TYPES = {
  VARINT: 0,
  FIXED64: 1,
  LENGTH_DELIMITED: 2,
  FIXED32: 5,
} as const;

const KNOWN_KINDS: ReadonlySet<number> = new Set(
  Object.values(ANTIGRAVITY_FILE_EDIT_KINDS)
);
const KNOWN_LINE_OPS: ReadonlySet<number> = new Set(
  Object.values(ANTIGRAVITY_FILE_EDIT_LINE_OPS)
);

const utf8 = new TextDecoder("utf-8");

/** One top-level field of a protobuf message; fixed-width fields are skipped. */
interface ProtoField {
  field: number;
  varint?: number;
  bytes?: Uint8Array;
}

/** Decodes a varint at `offset`; `undefined` when it runs past the buffer. */
function readVarint(
  buffer: Uint8Array,
  offset: number
): { value: number; next: number } | undefined {
  let value = 0;
  let scale = 1;
  for (
    let index = offset;
    index < buffer.length && index < offset + 10;
    index++
  ) {
    const byte = buffer[index];
    value += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) {
      return { value, next: index + 1 };
    }
    scale *= 128;
  }
  return undefined;
}

/** Splits one message into its top-level fields, or `undefined` if malformed. */
function readFields(buffer: Uint8Array): ProtoField[] | undefined {
  const fields: ProtoField[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const key = readVarint(buffer, offset);
    if (!key) return undefined;
    const field = Math.floor(key.value / 8);
    const wireType = key.value % 8;
    offset = key.next;
    switch (wireType) {
      case WIRE_TYPES.VARINT: {
        const value = readVarint(buffer, offset);
        if (!value) return undefined;
        fields.push({ field, varint: value.value });
        offset = value.next;
        break;
      }
      case WIRE_TYPES.LENGTH_DELIMITED: {
        const length = readVarint(buffer, offset);
        if (!length || length.next + length.value > buffer.length) {
          return undefined;
        }
        fields.push({
          field,
          bytes: buffer.subarray(length.next, length.next + length.value),
        });
        offset = length.next + length.value;
        break;
      }
      case WIRE_TYPES.FIXED64:
        offset += 8;
        break;
      case WIRE_TYPES.FIXED32:
        offset += 4;
        break;
      default:
        // Groups (3/4) and reserved wire types never occur on this path.
        return undefined;
    }
  }
  return offset === buffer.length ? fields : undefined;
}

function bytesFields(fields: ProtoField[], field: number): Uint8Array[] {
  const values: Uint8Array[] = [];
  for (const entry of fields) {
    if (entry.field === field && entry.bytes) values.push(entry.bytes);
  }
  return values;
}

function firstBytes(
  fields: ProtoField[],
  field: number
): Uint8Array | undefined {
  return fields.find((entry) => entry.field === field)?.bytes;
}

function firstVarint(fields: ProtoField[], field: number): number | undefined {
  return fields.find((entry) => entry.field === field)?.varint;
}

/** Follows a chain of embedded-message fields; `undefined` if any link is missing. */
function descend(
  buffer: Uint8Array,
  path: readonly number[]
): ProtoField[] | undefined {
  let fields = readFields(buffer);
  for (const field of path) {
    const child = fields && firstBytes(fields, field);
    fields = child && readFields(child);
  }
  return fields;
}

function readLine(entry: Uint8Array): AntigravityFileEditLine | undefined {
  const fields = readFields(entry);
  if (!fields) return undefined;
  const op = firstVarint(fields, FIELDS.LINE_OP);
  if (op === undefined || !KNOWN_LINE_OPS.has(op)) return undefined;
  const text = firstBytes(fields, FIELDS.LINE_TEXT);
  return {
    text: text ? utf8.decode(text) : "",
    op: op as AntigravityFileEditLineOp,
  };
}

/**
 * Decodes the `FileEdit` in a file-writing step's payload. Returns
 * `undefined` for any other step (a failed write carries no `FileEdit`) or
 * an unexpected shape.
 */
export function readAntigravityFileEdit(
  payload: Uint8Array
): AntigravityFileEdit | undefined {
  const any = descend(payload, [
    FIELDS.TOOL_STEP,
    FIELDS.TOOL_RESULT,
    FIELDS.RESULT_DETAILS,
  ]);
  const typeUrl = any && firstBytes(any, FIELDS.ANY_TYPE_URL);
  if (!typeUrl || utf8.decode(typeUrl) !== ANTIGRAVITY_FILE_EDIT_TYPE_URL) {
    return undefined;
  }
  const value = firstBytes(any, FIELDS.ANY_VALUE);
  const fileEdit = value && readFields(value);
  if (!fileEdit) return undefined;

  const kind = firstVarint(fileEdit, FIELDS.FILE_EDIT_KIND);
  const pathBytes = firstBytes(fileEdit, FIELDS.FILE_EDIT_PATH);
  const diffBytes = firstBytes(fileEdit, FIELDS.FILE_EDIT_DIFF);
  const diff = diffBytes && readFields(diffBytes);
  if (kind === undefined || !KNOWN_KINDS.has(kind) || !pathBytes || !diff) {
    return undefined;
  }

  const lines: AntigravityFileEditLine[] = [];
  for (const container of bytesFields(diff, FIELDS.DIFF_LINES)) {
    const containerFields = readFields(container);
    if (!containerFields) return undefined;
    for (const entry of bytesFields(containerFields, FIELDS.DIFF_LINE_ENTRY)) {
      const line = readLine(entry);
      if (!line) return undefined;
      lines.push(line);
    }
  }

  return {
    kind: kind as AntigravityFileEditKind,
    path: utf8.decode(pathBytes),
    lines,
  };
}

/**
 * Rebuilds the before/after texts from the line ops and diffs them into
 * hunks with 3 context lines. Only the hunks leave this function: the
 * whole-file texts must never reach `events.jsonl` or the webview.
 *
 * Lines are LF-normalized (a CRLF line's trailing `\r` is dropped), the same
 * convention `WorkspaceSnapshotService` uses for its patches, because the
 * reverse-patch undo applies them to LF-normalized file content.
 */
export function buildAntigravityFileEditPatch(
  edit: AntigravityFileEdit
): UnifiedDiffHunk[] {
  const before: string[] = [];
  const after: string[] = [];
  for (const line of edit.lines) {
    const text = line.text.endsWith("\r") ? line.text.slice(0, -1) : line.text;
    if (line.op !== ANTIGRAVITY_FILE_EDIT_LINE_OPS.ADDED) before.push(text);
    if (line.op !== ANTIGRAVITY_FILE_EDIT_LINE_OPS.REMOVED) after.push(text);
  }
  const patch = Diff.structuredPatch(
    "",
    "",
    before.join("\n"),
    after.join("\n"),
    undefined,
    undefined,
    { context: PATCH_CONTEXT_LINES }
  );
  return patch.hunks.map((hunk) => ({
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines: hunk.lines,
  }));
}
