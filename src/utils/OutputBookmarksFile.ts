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
import { isRecord } from "./JsonTypeGuards";
import { capAtCharBoundary } from "./TextUtils";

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

type ParsedOutputBookmarks =
  | (Extract<OutputBookmarksReadResult, { file: OutputBookmarksFile }> & {
      omittedCount: number;
    })
  | {
      status:
        | typeof OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED
        | typeof OUTPUT_BOOKMARKS_READ_STATUS.NEWER;
      omittedCount?: number;
    };

const eventTypes = new Set<string>(Object.values(CLI_EVENT_TYPES));
const colors = new Set<string>(Object.values(OUTPUT_BOOKMARK_COLORS));

export function isValidBookmarkAnchor(
  value: unknown
): value is OutputBookmarkAnchor {
  if (!isRecord(value)) return false;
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
  if (!isRecord(value)) return false;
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
  try {
    const parsed = parseOutputBookmarksFile(
      await fs.readFile(filePath, "utf8")
    );
    return parsed.status === OUTPUT_BOOKMARKS_READ_STATUS.OK
      ? { status: parsed.status, file: parsed.file }
      : { status: parsed.status };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
      return { status: OUTPUT_BOOKMARKS_READ_STATUS.ABSENT };
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED };
  }
}

export function parseOutputBookmarksFile(text: string): ParsedOutputBookmarks {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED };
  }
  if (!isRecord(parsed))
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED };
  const version = readSchemaVersion(parsed);
  const omittedCount = Array.isArray(parsed.bookmarks)
    ? parsed.bookmarks.length
    : undefined;
  if (isNewerSchemaVersion(PERSISTED_STORES.OUTPUT_BOOKMARKS, version))
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.NEWER, omittedCount };
  if (
    version !== OUTPUT_BOOKMARKS_SCHEMA_VERSION ||
    !Array.isArray(parsed.bookmarks)
  )
    return { status: OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED, omittedCount };
  const bookmarks: OutputBookmark[] = [];
  const ids = new Set<string>();
  for (const value of parsed.bookmarks) {
    if (!validBookmark(value) || ids.has(value.id)) continue;
    if (bookmarks.length >= OUTPUT_BOOKMARKS_MAX_ENTRIES) break;
    ids.add(value.id);
    const { id, anchor, name, color, createdAt } = value;
    const { sequence, eventIndex, eventType, snippet } = anchor;
    bookmarks.push({
      id,
      anchor: {
        sequence,
        eventIndex,
        eventType,
        ...(snippet !== undefined ? { snippet } : {}),
      },
      ...(name !== undefined ? { name } : {}),
      color,
      createdAt,
    });
  }
  return {
    status: OUTPUT_BOOKMARKS_READ_STATUS.OK,
    file: { schemaVersion: OUTPUT_BOOKMARKS_SCHEMA_VERSION, bookmarks },
    omittedCount: parsed.bookmarks.length - bookmarks.length,
  };
}

/** Transform the user text before applying the storage limits. */
export function mapOutputBookmarkText(
  bookmark: OutputBookmark,
  transform: (text: string) => string
): OutputBookmark {
  const { name, anchor } = bookmark;
  return {
    ...bookmark,
    name:
      name === undefined
        ? undefined
        : capAtCharBoundary(
            transform(name),
            OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS
          ),
    anchor: {
      ...anchor,
      snippet:
        anchor.snippet === undefined
          ? undefined
          : capAtCharBoundary(
              transform(anchor.snippet),
              OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS
            ),
    },
  };
}
