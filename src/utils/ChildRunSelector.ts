// Node-free child-run segment and selector helpers; shared with the dashboard.
import { CHILD_RUN_LAYOUT, STEP_KEY_FORMAT } from "../types/DashboardConstants";
import type { InlinePath } from "../types/CtrlYokeTypes";
import type { ChildRunSelector } from "../types/SubWorkflowTypes";
import { isSafeSegment } from "./SafePathSegment";

export interface ParsedChildRunSegment {
  readonly segment: string;
  readonly pass?: number;
}

export function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

/** Parse a directory segment, including the reserved final-step spelling. */
export function parseChildRunSegment(
  segment: string
): ParsedChildRunSegment | undefined {
  if (
    !isSafeSegment(segment) ||
    segment.includes("#") ||
    segment === STEP_KEY_FORMAT.FINAL_STEP
  )
    return undefined;
  if (segment.startsWith(CHILD_RUN_LAYOUT.FINAL_PREFIX)) {
    const suffix = segment.slice(CHILD_RUN_LAYOUT.FINAL_PREFIX.length);
    if (!/^[1-9]\d*$/.test(suffix) || !positiveInteger(Number(suffix)))
      return undefined;
    return { segment, pass: Number(suffix) };
  }
  return { segment };
}

/** Format a step ID or a final-step pass as a directory segment. */
export function formatChildRunSegment(stepId: string, pass?: number): string {
  const segment =
    stepId === STEP_KEY_FORMAT.FINAL_STEP
      ? `${CHILD_RUN_LAYOUT.FINAL_PREFIX}${pass}`
      : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            stepId
          )
        ? stepId
            .replace(/-/g, "")
            .slice(0, CHILD_RUN_LAYOUT.UUID_SEGMENT_LENGTH)
            .toLowerCase()
        : stepId;
  const parsed = parseChildRunSegment(segment);
  if (
    !parsed ||
    (stepId === STEP_KEY_FORMAT.FINAL_STEP
      ? pass === undefined || parsed.pass !== pass
      : pass !== undefined)
  ) {
    throw new Error("Invalid child run segment");
  }
  return segment;
}

export const childRunSegmentOfStep = formatChildRunSegment;

export function stepMatchesChildSegment(
  stepId: string,
  segment: string
): boolean {
  return childRunSegmentOfStep(stepId) === segment;
}

export class ChildRunSegmentCollisionError extends Error {
  constructor(segment: string) {
    super(`Multiple steps map to child run segment "${segment}"`);
    this.name = "ChildRunSegmentCollisionError";
  }
}

export function resolveChildSegmentStep<
  T extends { _runtime?: { stepId?: string } },
>(steps: readonly T[], segment: string): T | undefined {
  const matches = steps.filter(
    (step) =>
      step._runtime?.stepId !== undefined &&
      stepMatchesChildSegment(step._runtime.stepId, segment)
  );
  if (matches.length > 1) throw new ChildRunSegmentCollisionError(segment);
  return matches[0];
}

export function childPathKey(
  child: readonly { segment: string; attempt: number }[] | undefined
): string {
  return child?.length ? formatChildRunSelector(child) : "";
}

/**
 * `childPathKey` for a value read from shared state (a lock file): a
 * malformed entry yields `undefined` instead of throwing, so it never
 * matches anything.
 */
export function safeChildPathKey(entry: unknown): string | undefined {
  try {
    return childPathKey(entry as readonly ChildRunPathEntryLike[]);
  } catch {
    return undefined;
  }
}

type ChildRunPathEntryLike = { segment: string; attempt: number };

export function parseChildRunSelector(
  value: string
): ChildRunSelector | undefined {
  if (!value) return undefined;
  const result: { segment: string; attempt?: number }[] = [];
  for (const part of value.split("/")) {
    const pieces = part.split("#");
    if (pieces.length > 2 || !parseChildRunSegment(pieces[0])) return undefined;
    if (pieces.length === 2) {
      if (!/^[1-9]\d*$/.test(pieces[1]) || !positiveInteger(Number(pieces[1])))
        return undefined;
      result.push({ segment: pieces[0], attempt: Number(pieces[1]) });
    } else result.push({ segment: pieces[0] });
  }
  return result;
}

export function formatChildRunSelector(selector: ChildRunSelector): string {
  if (
    !selector.length ||
    selector.some(
      ({ segment, attempt }) =>
        !parseChildRunSegment(segment) ||
        (attempt !== undefined && !positiveInteger(attempt))
    )
  )
    throw new Error("Invalid child run selector");
  const value = selector
    .map(
      ({ segment, attempt }) =>
        `${segment}${attempt === undefined ? "" : `#${attempt}`}`
    )
    .join("/");
  if (!parseChildRunSelector(value))
    throw new Error("Invalid child run selector");
  return value;
}

export interface ChildRunLevelSelection {
  readonly pass?: number;
  readonly attempt?: number;
}

export function inlinePathToChildRunSelector(
  inlinePath: InlinePath,
  levels: readonly ChildRunLevelSelection[]
): ChildRunSelector {
  if (!inlinePath.length || inlinePath.length !== levels.length)
    throw new Error("Invalid inline path selections");
  const selector = inlinePath.map((step, index) => ({
    segment: formatChildRunSegment(step, levels[index].pass),
    ...(levels[index].attempt === undefined
      ? {}
      : { attempt: levels[index].attempt }),
  }));
  formatChildRunSelector(selector);
  return selector;
}

export function childRunSelectorToInlinePath(selector: ChildRunSelector): {
  inlinePath: InlinePath;
  levels: readonly ChildRunLevelSelection[];
} {
  formatChildRunSelector(selector);
  const inlinePath: string[] = [];
  const levels: ChildRunLevelSelection[] = [];
  for (const entry of selector) {
    const parsed = parseChildRunSegment(entry.segment)!;
    inlinePath.push(
      parsed.pass === undefined ? entry.segment : STEP_KEY_FORMAT.FINAL_STEP
    );
    levels.push({
      ...(parsed.pass === undefined ? {} : { pass: parsed.pass }),
      ...(entry.attempt === undefined ? {} : { attempt: entry.attempt }),
    });
  }
  return { inlinePath, levels };
}
