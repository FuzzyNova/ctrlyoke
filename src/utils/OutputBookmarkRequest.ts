import {
  MESSAGE_TYPES,
  OUTPUT_BOOKMARK_COLORS,
  OUTPUT_BOOKMARK_LIMITS,
  type OutputBookmarkColor,
} from "../types/DashboardConstants";
import type { OutputBookmarkAnchor } from "../types/OutputBookmarkTypes";
import type { OutputBookmarkRequestMessage } from "../types/WebviewMessageTypes";
import { changesMessageRunAddress } from "./ChangesMessageRunAddress";
import { isBookmarkableEventType } from "./OutputBookmarkAnchors";
import { isValidBookmarkAnchor } from "./OutputBookmarksFile";

/** Generous for the host's UUIDs. */
const ID_MAX_CHARS = 64;

const colors = new Set<string>(Object.values(OUTPUT_BOOKMARK_COLORS));

const isColor = (value: unknown): value is OutputBookmarkColor =>
  typeof value === "string" && colors.has(value);
const isName = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS;
const isId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= ID_MAX_CHARS;

/** Only the anchor's own fields, so nothing else a client sends is stored. */
function parseAnchor(value: unknown): OutputBookmarkAnchor | undefined {
  if (!isValidBookmarkAnchor(value)) return undefined;
  const { sequence, eventIndex, eventType, snippet } = value;
  if (!isBookmarkableEventType(eventType)) return undefined;
  return {
    sequence,
    eventIndex,
    eventType,
    ...(snippet !== undefined ? { snippet } : {}),
  };
}

/**
 * A bookmark change from a client, which may be a hosted browser: every part is
 * validated and copied. Undefined when anything is malformed.
 */
export function parseOutputBookmarkRequest(
  message: unknown
): OutputBookmarkRequestMessage | undefined {
  const source = (message ?? {}) as Record<string, unknown>;
  // `run` only: `changesMessageRunAddress` also reads `data`.
  const run = source.run
    ? changesMessageRunAddress({ run: source.run })
    : undefined;
  const { type, id, name, color } = source;
  if (!run) return undefined;
  if (name !== undefined && !isName(name)) return undefined;
  if (color !== undefined && !isColor(color)) return undefined;
  const changes = {
    ...(name !== undefined ? { name } : {}),
    ...(color !== undefined ? { color } : {}),
  };
  switch (type) {
    case MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK: {
      const anchor = parseAnchor(source.anchor);
      return anchor ? { type, run, anchor, ...changes } : undefined;
    }
    case MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK:
      return isId(id) && (name !== undefined || color !== undefined)
        ? { type, run, id, ...changes }
        : undefined;
    case MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK:
      return isId(id) ? { type, run, id } : undefined;
    default:
      return undefined;
  }
}
