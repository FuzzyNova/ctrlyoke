import { HARNESS_IDS, type HarnessId } from "../types/DashboardConstants";

/**
 * Recognizes a harness's own "usage limit reached" error text and reads the
 * reset time out of it. Pure and exported: `RunEndReasonDerivation` uses it for
 * the end-of-run record, and `continue --dry-run` and `--wait-for-quota` are
 * meant to reuse it, so nothing here touches the clock except through `now`.
 *
 * Reset times are interpreted in the local time zone. A zone name quoted by
 * the harness ("resets 7pm (America/New_York)") is not applied.
 */
export interface HarnessQuotaClassification {
  exhausted: boolean;
  /** Reset time as epoch milliseconds, when the text carried one. */
  resetAt?: number;
}

const NOT_EXHAUSTED: HarnessQuotaClassification = { exhausted: false };

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

const CODEX_LIMIT = /(?:hit|reached)\s+your\s+(?:\w+\s+)?usage\s+limit/i;
const CLAUDE_LIMIT_PATTERNS: readonly RegExp[] = [
  /usage\s+limit\s+reached/i,
  /(?:hit|reached)\s+your\s+(?:[\w-]+\s+)*limit/i,
  /\b\d+-hour\s+limit\s+reached/i,
  /\b(?:weekly|session|opus|sonnet)\s+limit\s+reached/i,
];
/** Claude CLI's legacy form: `Claude AI usage limit reached|1733853600`. */
const CLAUDE_EPOCH_RESET = /limit\s+reached\|(\d{9,13})\b/i;

const RESET_CLAUSE =
  /(?:try\s+again\s+at|resets?(?:\s+at)?|available\s+(?:again\s+)?at)\s+([^\n.(]*?(?:\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}T[\d:.]+Z?)[^\n.(]*)/i;
const RELATIVE_CLAUSE =
  /try\s+again\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)/i;

/** Classify one harness error message. */
export function classifyHarnessQuotaError(
  harnessId: HarnessId | string,
  errorText: string,
  now: number = Date.now()
): HarnessQuotaClassification {
  if (!errorText) return NOT_EXHAUSTED;
  if (!isQuotaText(harnessId, errorText)) return NOT_EXHAUSTED;
  const resetAt = parseResetTime(errorText, now);
  return resetAt === undefined
    ? { exhausted: true }
    : { exhausted: true, resetAt };
}

function isQuotaText(harnessId: string, text: string): boolean {
  switch (harnessId) {
    case HARNESS_IDS.CODEX_CLI:
      return CODEX_LIMIT.test(text);
    case HARNESS_IDS.CLAUDE_CLI:
      return CLAUDE_LIMIT_PATTERNS.some((pattern) => pattern.test(text));
    default:
      return false;
  }
}

/** The reset time named in an error message, as epoch milliseconds. */
export function parseResetTime(
  text: string,
  now: number = Date.now()
): number | undefined {
  const epoch = CLAUDE_EPOCH_RESET.exec(text);
  if (epoch) {
    const value = Number(epoch[1]);
    return value < 1e11 ? value * 1000 : value;
  }
  const relative = RELATIVE_CLAUSE.exec(text);
  if (relative) {
    const ms = relativeDurationMs(relative[1]);
    if (ms > 0) return now + ms;
  }
  const clause = RESET_CLAUSE.exec(text);
  return clause ? resolveWallClock(clause[1].trim(), now) : undefined;
}

function relativeDurationMs(text: string): number {
  let total = 0;
  const unit =
    /(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
  for (const match of text.matchAll(unit)) {
    const amount = Number(match[1]);
    const key = match[2].toLowerCase()[0];
    total +=
      amount *
      (key === "d"
        ? 86_400_000
        : key === "h"
          ? 3_600_000
          : key === "m"
            ? 60_000
            : 1000);
  }
  return total;
}

/**
 * A wall-clock phrase: `7:17 PM`, `7pm`, `Dec 12th, 2026 3:47 PM`,
 * `Dec 12, 3:47 PM`, or an ISO timestamp. A time with no date is the next
 * occurrence at or after `now`; a date with no year is the next such date.
 */
function resolveWallClock(phrase: string, now: number): number | undefined {
  const iso = /\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?/.exec(phrase);
  if (iso) {
    const parsed = Date.parse(iso[0]);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  // A time needs a colon or a meridiem, so the day number in "Jan 3" is not read as an hour.
  const time = /(\d{1,2})(?::(\d{2})\s*(am|pm)?|()\s*(am|pm))/i.exec(
    phrase
      .replace(/\b\d{4}\b/, " ")
      .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, " ")
  );
  if (!time) return undefined;
  let hour = Number(time[1]);
  const minute = time[2] ? Number(time[2]) : 0;
  const meridiem = (time[3] ?? time[5])?.toLowerCase();
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return undefined;

  const reference = new Date(now);
  const monthMatch = new RegExp(
    `\\b(${MONTHS.join("|")})[a-z]*\\.?\\s+(\\d{1,2})`,
    "i"
  ).exec(phrase);
  if (!monthMatch) {
    const candidate = new Date(now);
    candidate.setHours(hour, minute, 0, 0);
    if (candidate.getTime() < now) candidate.setDate(candidate.getDate() + 1);
    return candidate.getTime();
  }
  const month = MONTHS.indexOf(monthMatch[1].toLowerCase());
  const day = Number(monthMatch[2]);
  const yearMatch = /\b(20\d{2})\b/.exec(phrase);
  const candidate = new Date(
    yearMatch ? Number(yearMatch[1]) : reference.getFullYear(),
    month,
    day,
    hour,
    minute,
    0,
    0
  );
  if (!yearMatch && candidate.getTime() < now) {
    candidate.setFullYear(candidate.getFullYear() + 1);
  }
  return candidate.getTime();
}
