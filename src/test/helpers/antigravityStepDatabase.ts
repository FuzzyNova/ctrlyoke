/**
 * Builds agy step-database fixtures: `step_payload` blobs in the field layout
 * observed on agy 1.5.20–1.5.22 (see `ANTIGRAVITY_STEP_PAYLOAD_FIELDS`), and
 * real SQLite files in the `~/.gemini/antigravity-cli/conversations/` layout.
 *
 * Fixtures are encoded here rather than captured, because a captured blob
 * embeds local absolute paths and length prefixes that cannot be edited by
 * hand.
 */
import * as fs from "fs";
import * as path from "path";
import { DatabaseSync } from "node:sqlite";
import {
  ANTIGRAVITY_FILE_EDIT_LINE_OPS,
  ANTIGRAVITY_FILE_EDIT_TYPE_URL,
  ANTIGRAVITY_STEP_PAYLOAD_FIELDS as FIELDS,
} from "../../core/harness/antigravity/AntigravityProtocolConstants";

const { ADDED, REMOVED, UNCHANGED } = ANTIGRAVITY_FILE_EDIT_LINE_OPS;

/** `[text, op]`; text may be "" (encoded with no text field, as agy does). */
export type FileEditLineFixture = readonly [string, number];

export interface FileEditPayloadFixture {
  kind: number;
  path: string;
  lines: readonly FileEditLineFixture[];
  /** Defaults to the real FileEdit type URL. */
  typeUrl?: string;
}

function varint(value: number): number[] {
  const bytes: number[] = [];
  let remaining = value;
  while (remaining >= 0x80) {
    bytes.push((remaining % 0x80) | 0x80);
    remaining = Math.floor(remaining / 0x80);
  }
  bytes.push(remaining);
  return bytes;
}

export function varintField(field: number, value: number): Uint8Array {
  return Uint8Array.from([...varint(field * 8), ...varint(value)]);
}

export function bytesField(
  field: number,
  value: Uint8Array | string
): Uint8Array {
  const bytes =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  return Buffer.concat([
    Uint8Array.from([...varint(field * 8 + 2), ...varint(bytes.length)]),
    bytes,
  ]);
}

/** A fixed64 field, which the reader must skip. */
function fixed64Field(field: number): Uint8Array {
  return Uint8Array.from([...varint(field * 8 + 1), 1, 2, 3, 4, 5, 6, 7, 8]);
}

function message(...parts: Uint8Array[]): Uint8Array {
  return Buffer.concat(parts);
}

/** Lines that split `text` on "\n" exactly as agy does, all with one op. */
export function linesOf(text: string, op: number): FileEditLineFixture[] {
  return text.split("\n").map((line) => [line, op] as const);
}

/**
 * Lines of an edit that replaces `before[index]` with `replacement` for each
 * index in `changes`, inside a file whose lines are `before` (plus the
 * trailing-newline entry).
 */
export function editLines(
  before: readonly string[],
  changes: ReadonlyMap<number, string>
): FileEditLineFixture[] {
  const lines: FileEditLineFixture[] = [];
  before.forEach((line, index) => {
    const replacement = changes.get(index);
    if (replacement === undefined) {
      lines.push([line, UNCHANGED]);
    } else {
      lines.push([line, REMOVED], [replacement, ADDED]);
    }
  });
  lines.push(["", UNCHANGED]);
  return lines;
}

/**
 * A whole `step_payload`, wrapped in the unrelated fields real payloads
 * carry around the tool step, so the reader has to skip them.
 */
export function encodeFileEditPayload(
  fixture: FileEditPayloadFixture
): Uint8Array {
  const entries = fixture.lines.map(([text, op]) =>
    bytesField(
      FIELDS.DIFF_LINE_ENTRY,
      message(
        ...(text ? [bytesField(FIELDS.LINE_TEXT, text)] : []),
        varintField(FIELDS.LINE_OP, op)
      )
    )
  );
  const oldLineCount = fixture.lines.filter(([, op]) => op !== ADDED).length;
  const fileEdit = message(
    varintField(FIELDS.FILE_EDIT_KIND, fixture.kind),
    bytesField(FIELDS.FILE_EDIT_PATH, fixture.path),
    bytesField(
      FIELDS.FILE_EDIT_DIFF,
      message(
        varintField(2, oldLineCount),
        bytesField(FIELDS.DIFF_LINES, message(...entries))
      )
    ),
    bytesField(4, message(varintField(1, 1), varintField(2, 1)))
  );
  const result = message(
    bytesField(1, "Created At: …\nCompleted At: …\nMade 1 replacement"),
    bytesField(
      FIELDS.RESULT_DETAILS,
      message(
        bytesField(
          FIELDS.ANY_TYPE_URL,
          fixture.typeUrl ?? ANTIGRAVITY_FILE_EDIT_TYPE_URL
        ),
        bytesField(FIELDS.ANY_VALUE, fileEdit)
      )
    ),
    bytesField(7, "file:///brain/output.txt")
  );
  const toolStep = message(
    bytesField(1, message(bytesField(1, "Path"), bytesField(2, fixture.path))),
    bytesField(FIELDS.TOOL_RESULT, result)
  );
  return message(
    varintField(1, 132),
    fixed64Field(3),
    bytesField(5, "planner metadata"),
    bytesField(FIELDS.TOOL_STEP, toolStep)
  );
}

/** A failed step: its result holds only the error, no FileEdit. */
export function encodeFailedStepPayload(error: string): Uint8Array {
  return message(
    varintField(1, 132),
    bytesField(
      FIELDS.TOOL_STEP,
      bytesField(FIELDS.TOOL_RESULT, bytesField(1, error))
    )
  );
}

/**
 * Writes `conversations/<conversationId>.db` under `homeDir` with agy's
 * `steps` table, in WAL mode like agy's own files.
 */
export function writeAntigravityStepDatabase(
  homeDir: string,
  conversationId: string,
  rows: ReadonlyArray<{ idx: number; payload: Uint8Array }>
): string {
  const dir = path.join(homeDir, ".gemini", "antigravity-cli", "conversations");
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, `${conversationId}.db`);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("pragma journal_mode = wal");
    db.exec(
      "create table if not exists `steps` (`idx` integer, `step_type` integer, " +
        "`status` integer, `step_payload` blob, primary key (`idx`))"
    );
    const insert = db.prepare(
      "insert or replace into steps (idx, step_type, status, step_payload) values (?, 132, 3, ?)"
    );
    for (const row of rows) insert.run(row.idx, row.payload);
  } finally {
    db.close();
  }
  return dbPath;
}
