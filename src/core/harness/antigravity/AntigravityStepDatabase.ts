/**
 * Read-only access to agy's per-conversation step database,
 * `~/.gemini/antigravity-cli/conversations/<conversationId>.db` (SQLite, WAL
 * mode). Its `steps.idx` equals a transcript entry's `step_index`.
 *
 * Uses `node:sqlite`, which is loaded lazily and optionally: before Node 22.13
 * it needs `--experimental-sqlite`, so on those runtimes (and on any failure:
 * missing file, missing row, locked database) every lookup returns
 * `undefined` and callers keep their transcript-only output. Nothing here
 * ever throws into the log parser.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type * as NodeSqlite from "node:sqlite";
import { Log } from "../../../utils/Log";
import { isRecord } from "../../../utils/JsonTypeGuards";

type NodeSqliteModule = typeof NodeSqlite;

/**
 * A one-line edit to a 20,000-line file stores about 430 KB, because every
 * diff covers the whole file. Larger payloads are skipped, not loaded.
 */
const MAX_STEP_PAYLOAD_BYTES = 20 * 1024 * 1024;

/** agy conversation IDs are UUIDs; anything else must not become a path. */
const CONVERSATION_ID_PATTERN =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const SELECT_STEP_PAYLOAD =
  "select step_payload from steps where idx = ? and length(step_payload) <= ?";

const EXPERIMENTAL_WARNING_TYPE = "ExperimentalWarning";

let nodeSqlite: NodeSqliteModule | null | undefined;

function isSqliteExperimentalWarning(
  warning: string | Error,
  typeOrOptions: unknown
): boolean {
  const type = isRecord(typeOrOptions) ? typeOrOptions.type : typeOrOptions;
  const message = typeof warning === "string" ? warning : warning.message;
  return type === EXPERIMENTAL_WARNING_TYPE && /\bSQLite\b/i.test(message);
}

/**
 * Node 22.13–23 print an `ExperimentalWarning` to stderr the first time
 * `node:sqlite` loads, which would land in the CLI's output. Swallow exactly
 * that warning while the module loads.
 */
function loadNodeSqlite(): NodeSqliteModule | null {
  if (nodeSqlite !== undefined) return nodeSqlite;
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning: string | Error, ...rest: unknown[]) => {
    if (!isSqliteExperimentalWarning(warning, rest[0])) {
      Reflect.apply(emitWarning, process, [warning, ...rest]);
    }
  };
  try {
    nodeSqlite = require("node:sqlite") as NodeSqliteModule;
  } catch (error) {
    nodeSqlite = null;
    Log.debug(
      "[AntigravityStepDatabase] node:sqlite is unavailable; agy diffs fall back to the transcript:",
      error
    );
  } finally {
    process.emitWarning = emitWarning;
  }
  return nodeSqlite;
}

export class AntigravityStepDatabase {
  /** Absolute path of a conversation's database, or `undefined` for a malformed ID. */
  static databasePath(conversationId: string): string | undefined {
    if (!CONVERSATION_ID_PATTERN.test(conversationId)) return undefined;
    return path.join(
      os.homedir(),
      ".gemini",
      "antigravity-cli",
      "conversations",
      `${conversationId}.db`
    );
  }

  /**
   * Returns one step's raw `step_payload`, opening and closing the database
   * around the single read so agy's own writes and checkpoints are never held
   * up.
   */
  readStepPayload(
    conversationId: string,
    stepIndex: number
  ): Uint8Array | undefined {
    const dbPath = AntigravityStepDatabase.databasePath(conversationId);
    if (!dbPath || !Number.isInteger(stepIndex) || !fs.existsSync(dbPath)) {
      return undefined;
    }
    const sqlite = loadNodeSqlite();
    if (!sqlite) return undefined;
    let db: NodeSqlite.DatabaseSync | undefined;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const row = db
        .prepare(SELECT_STEP_PAYLOAD)
        .get(stepIndex, MAX_STEP_PAYLOAD_BYTES);
      const payload = row?.step_payload;
      return payload instanceof Uint8Array ? payload : undefined;
    } catch (error) {
      Log.debug(
        `[AntigravityStepDatabase] Could not read step ${stepIndex} of ${conversationId}:`,
        error
      );
      return undefined;
    } finally {
      try {
        db?.close();
      } catch {
        // Already closed or never opened.
      }
    }
  }
}
