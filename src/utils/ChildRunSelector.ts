// Node-free child-run segment and selector helpers; shared with the dashboard.
import { CHILD_RUN_LAYOUT, STEP_KEY_FORMAT } from "../types/DashboardConstants";
import type { InlinePathSegment } from "../types/CtrlYokeTypes";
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
  try {
    return childRunSegmentOfStep(stepId) === segment;
  } catch {
    return false;
  }
}

export class ChildRunSegmentCollisionError extends Error {
  constructor(segment: string, stepIds: readonly string[]) {
    super(
      `Multiple steps map to child run segment "${segment}": ${stepIds.join(", ")}`
    );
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
  if (matches.length > 1)
    throw new ChildRunSegmentCollisionError(
      segment,
      matches.map((step) => step._runtime!.stepId!)
    );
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

export function childSegmentOfInlineSegment(
  segment: InlinePathSegment,
  pass?: number
): string {
  return formatChildRunSegment(segment, pass);
}

export function inlineSegmentOfChildSegment(
  segment: string,
  steps: readonly { _runtime?: { stepId?: string } }[]
): { segment: InlinePathSegment; pass?: number } | undefined {
  const parsed = parseChildRunSegment(segment);
  if (!parsed) return undefined;
  if (parsed.pass !== undefined)
    return { segment: STEP_KEY_FORMAT.FINAL_STEP, pass: parsed.pass };
  try {
    const stepId = resolveChildSegmentStep(steps, segment)?._runtime?.stepId;
    return stepId ? { segment: stepId } : undefined;
  } catch (error) {
    if (error instanceof ChildRunSegmentCollisionError) return undefined;
    throw error;
  }
}

export function formatChildRunLevel({
  pass,
  attempt,
}: ChildRunLevelSelection): string {
  return `${pass ?? ""}${attempt === undefined ? "" : `#${attempt}`}`;
}

/** Canonical route/key spelling, omitting an all-default selection. */
export function childRunLevelsKey(
  levels: readonly ChildRunLevelSelection[] | undefined
): string {
  if (
    !levels?.some(
      ({ pass, attempt }) => pass !== undefined || attempt !== undefined
    )
  )
    return "";
  return levels.map(formatChildRunLevel).join("/");
}

export function parseChildRunLevels(
  value: string,
  path: readonly string[]
): ChildRunLevelSelection[] | undefined {
  const parts = value.split("/");
  if (parts.length !== path.length) return undefined;
  const levels: ChildRunLevelSelection[] = [];
  for (const [index, part] of parts.entries()) {
    const match = /^(?:([1-9]\d*))?(?:#([1-9]\d*))?$/.exec(part);
    if (!match) return undefined;
    const pass = match[1] === undefined ? undefined : Number(match[1]);
    const attempt = match[2] === undefined ? undefined : Number(match[2]);
    if (
      (pass !== undefined &&
        (!positiveInteger(pass) ||
          path[index] !== STEP_KEY_FORMAT.FINAL_STEP)) ||
      (attempt !== undefined && !positiveInteger(attempt))
    )
      return undefined;
    levels.push({
      ...(pass === undefined ? {} : { pass }),
      ...(attempt === undefined ? {} : { attempt }),
    });
  }
  return levels;
}
