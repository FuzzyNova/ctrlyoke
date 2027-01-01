/** Node-only reader and validator for a run's `bookmarks.json`. */
import * as fs from "fs/promises";
import {
  CLI_EVENT_TYPES,
  OUTPUT_BOOKMARK_COLORS,
  OUTPUT_BOOKMARK_LIMITS,
} from "../types/DashboardConstants";
import type {
  OutputBookmark,
  OutputBookmarkAnchor,
  OutputBookmarksFile,
} from "../types/OutputBookmarkTypes";
import {
  CURRENT_SCHEMA_VERSIONS,
  isNewerSchemaVersion,
  PERSISTED_STORES,
  readSchemaVersion,
} from "./PersistedSchemaGuard";

export const OUTPUT_BOOKMARKS_SCHEMA_VERSION =
  CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.OUTPUT_BOOKMARKS];
export const OUTPUT_BOOKMARKS_MAX_ENTRIES = 500;
export const OUTPUT_BOOKMARKS_READ_STATUS = {
  ABSENT: "absent",
  MALFORMED: "malformed",
  NEWER: "newer",
  OK: "ok",
} as const;
export type OutputBookmarksReadResult =
  | { status: typeof OUTPUT_BOOKMARKS_READ_STATUS.ABSENT }
  | { status: typeof OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED }
  | { status: typeof OUTPUT_BOOKMARKS_READ_STATUS.NEWER }
  | {
      status: typeof OUTPUT_BOOKMARKS_READ_STATUS.OK;
      file: OutputBookmarksFile;
    };

const eventTypes = new Set<string>(Object.values(CLI_EVENT_TYPES));
const colors = new Set<string>(Object.values(OUTPUT_BOOKMARK_COLORS));
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function isValidBookmarkAnchor(
  value: unknown
): value is OutputBookmarkAnchor {
  if (!object(value)) return false;
  return (
    Number.isSafeInteger(value.sequence) &&
    (value.sequence as number) >= 0 &&
    Number.isSafeInteger(value.eventIndex) &&
    (value.eventIndex as number) >= 0 &&
    typeof value.eventType === "string" &&
    eventTypes.has(value.eventType) &&
    (value.snippet === undefined ||
      (typeof value.snippet === "string" &&
        value.snippet.length <= OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS))
  );
}

function validBookmark(value: unknown): value is OutputBookmark {
  if (!object(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    isValidBookmarkAnchor(value.anchor) &&
    (value.name === undefined ||
      (typeof value.name === "string" &&
        value.name.length <= OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS)) &&
    typeof value.color === "string" &&
    colors.has(value.color) &&
    Number.isSafeInteger(value.createdAt) &&
    (value.createdAt as number) >= 0
  );
}

/** Missing, unreadable, malformed files never throw; invalid entries are dropped individually. */
export async function readOutputBookmarksFile(
  filePath: string
): Promise<OutputBookmarksReadResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
      return { status: OUTPUT_BOOKMARKS_READ_STATUS.ABSENT };
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED };
  }
  if (!object(parsed))
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED };
  const version = readSchemaVersion(parsed);
  if (isNewerSchemaVersion(PERSISTED_STORES.OUTPUT_BOOKMARKS, version))
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.NEWER };
  if (
    version !== OUTPUT_BOOKMARKS_SCHEMA_VERSION ||
    !Array.isArray(parsed.bookmarks)
  )
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED };
  const bookmarks: OutputBookmark[] = [];
  const ids = new Set<string>();
  for (const value of parsed.bookmarks) {
    if (!validBookmark(value) || ids.has(value.id)) continue;
    if (bookmarks.length >= OUTPUT_BOOKMARKS_MAX_ENTRIES) break;
    ids.add(value.id);
    bookmarks.push(value);
  }
  return {
    status: OUTPUT_BOOKMARKS_READ_STATUS.OK,
    file: { schemaVersion: OUTPUT_BOOKMARKS_SCHEMA_VERSION, bookmarks },
  };
}
