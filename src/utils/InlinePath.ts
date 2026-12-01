import type { InlinePath } from "../types/CtrlYokeTypes";
import { STEP_KEY_FORMAT } from "../types/DashboardConstants";

/** Encode an inline path without ambiguous segments. */
export function inlinePathKey(path: InlinePath): string {
  if (
    path.some(
      (segment) =>
        !segment || segment.includes(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR)
    )
  ) {
    throw new Error("Invalid inline path segment");
  }
  return path.join(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR);
}

/** Decode an inline path key, rejecting empty segments. */
export function parseInlinePathKey(key: string): InlinePath {
  if (!key) return [];
  const segments = key.split(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR);
  if (segments.some((segment) => !segment))
    throw new Error("Invalid inline path key");
  return segments;
}
