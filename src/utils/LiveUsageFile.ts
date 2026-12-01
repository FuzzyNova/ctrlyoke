/**
 * `run-*\/live-usage.json`: the running host's latest usage reading for each
 * attempt, so another process (the MCP server) can see a step's token and
 * context usage while it runs. Mid-turn readings never reach `events.jsonl`,
 * which records usage only when an attempt completes.
 *
 * Keyed by attempt target so parallel members never overwrite each other: the
 * queue step's `stepId`, or `final:<passNumber>` (1-based) for a final-step
 * pass. An entry stays after its attempt finishes; a reader prefers the
 * timeline's recorded attempt when that is newer.
 *
 * Free of `vscode` and `Log`: imported by `mcp-server.ts`. The reader never
 * throws and never writes.
 */

import * as fs from "fs/promises";
import type { TokenStats } from "../types/WebviewMessageTypes";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
  isNewerSchemaVersion,
  readSchemaVersion,
} from "./PersistedSchemaGuard";

export const LIVE_USAGE_SCHEMA_VERSION =
  CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LIVE_USAGE];

/** How full the model's context window is, in tokens. */
export interface LiveUsageContextWindow {
  usedTokens: number;
  size: number;
}

export interface LiveUsageEntry {
  /** Same string as the entry's key in `steps`. */
  target: string;
  /** Attempt the reading belongs to (matches the timeline's `attemptIndex`). */
  attemptIndex: number;
  /** Cumulative attempt usage when the parser had it at reading time. */
  tokens?: TokenStats;
  contextWindow?: LiveUsageContextWindow;
  compactionCount?: number;
  /** Epoch ms of the reading. */
  asOf: number;
}

export interface LiveUsageFile {
  schemaVersion: typeof LIVE_USAGE_SCHEMA_VERSION;
  steps: Record<string, LiveUsageEntry>;
}

/** Key for a queue step's entry. */
export function queueLiveUsageKey(stepId: string): string {
  return stepId;
}

/** Key for a final-step pass's entry; `passNumber` is 1-based. */
export function finalPassLiveUsageKey(passNumber: number): string {
  return `final:${passNumber}`;
}

export const LIVE_USAGE_READ_STATUS = {
  ABSENT: "absent",
  NEWER: "newer",
  OK: "ok",
} as const;

export type LiveUsageReadResult =
  | { status: typeof LIVE_USAGE_READ_STATUS.ABSENT }
  | { status: typeof LIVE_USAGE_READ_STATUS.NEWER }
  | { status: typeof LIVE_USAGE_READ_STATUS.OK; file: LiveUsageFile };

function isEntry(value: unknown): value is LiveUsageEntry {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const entry = value as Partial<LiveUsageEntry>;
  return (
    typeof entry.target === "string" &&
    typeof entry.attemptIndex === "number" &&
    typeof entry.asOf === "number"
  );
}

/**
 * Reads the file. Missing, unreadable, malformed, and wrongly shaped files
 * read as `absent`; a newer-version file reads as `newer` (never write it).
 */
export async function readLiveUsageFile(
  filePath: string
): Promise<LiveUsageReadResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return { status: LIVE_USAGE_READ_STATUS.ABSENT };
  }
  if (parsed === null || typeof parsed !== "object") {
    return { status: LIVE_USAGE_READ_STATUS.ABSENT };
  }
  const version = readSchemaVersion(parsed);
  if (isNewerSchemaVersion(PERSISTED_STORES.LIVE_USAGE, version)) {
    return { status: LIVE_USAGE_READ_STATUS.NEWER };
  }
  const rawSteps = (parsed as { steps?: unknown }).steps;
  if (
    version !== LIVE_USAGE_SCHEMA_VERSION ||
    rawSteps === null ||
    typeof rawSteps !== "object"
  ) {
    return { status: LIVE_USAGE_READ_STATUS.ABSENT };
  }
  const steps: Record<string, LiveUsageEntry> = {};
  for (const [key, value] of Object.entries(rawSteps)) {
    if (isEntry(value)) {
      steps[key] = value;
    }
  }
  return {
    status: LIVE_USAGE_READ_STATUS.OK,
    file: { schemaVersion: LIVE_USAGE_SCHEMA_VERSION, steps },
  };
}

/** The entry for `key`, or `undefined` when the file or entry is absent. */
export async function readLiveUsageEntry(
  filePath: string,
  key: string
): Promise<LiveUsageEntry | undefined> {
  const result = await readLiveUsageFile(filePath);
  return result.status === LIVE_USAGE_READ_STATUS.OK
    ? result.file.steps[key]
    : undefined;
}
