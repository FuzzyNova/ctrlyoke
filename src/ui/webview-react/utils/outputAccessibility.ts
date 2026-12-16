/**
 * Accessible names for the output pane's landmarks: the heading on each step
 * header and the article around each assistant message. Screen-reader users
 * move through the pane by these (H for headings in NVDA/JAWS, the rotor in
 * VoiceOver), so each name says which step it is and how it went.
 */
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import { formatStepTargetLabel } from "@root/utils/FinalStepLabels";
import type { OutputMessageTarget } from "./outputProjection";
import type { OutputRenderRow } from "./outputRows";

/** The heading level of a step header within the output pane. */
export const OUTPUT_STEP_HEADING_LEVEL = 3;

export const STEP_HEADING_STATES = {
  RUNNING: "running",
  STOPPED: "stopped",
  FAILED: "failed",
  FINISHED: "finished",
} as const;

export type StepHeadingState =
  (typeof STEP_HEADING_STATES)[keyof typeof STEP_HEADING_STATES];

export interface StepHeadingInput {
  /** "Step 3", or a condition script's own label such as "End condition". */
  label: string;
  name?: string;
  /** Run/retry badge, e.g. "Run 2 · Retry 1". */
  executionBadge?: string;
  harness?: string;
  state: StepHeadingState;
}

/** "Step 3, Fix tests, Retry 1, Claude, running". */
export function describeStepHeading(input: StepHeadingInput): string {
  return [
    input.label,
    input.name?.trim(),
    input.executionBadge,
    input.harness,
    input.state,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Where an assistant message sits among those under one step heading. */
export interface ResponsePosition {
  /** 1-based. */
  position: number;
  count: number;
}

/** Whether a row is an assistant message, which gets an article landmark. */
export function isAssistantMessageRow(row: OutputRenderRow): boolean {
  return (
    row.rowKind === OUTPUT_ROW_KINDS.PLAIN_RESPONSE ||
    (row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
      row.event.type === CLI_EVENT_TYPES.TEXT)
  );
}

/**
 * Numbers the assistant messages under each step heading, keyed by row key,
 * so a step with several of them (text before and after tool calls) gives
 * each article a distinct name. A step with one message gets no entry.
 */
export function computeResponsePositions(
  rows: readonly OutputRenderRow[]
): Map<string, ResponsePosition> {
  const positions = new Map<string, ResponsePosition>();
  let group: string[] = [];
  const flush = () => {
    if (group.length > 1) {
      group.forEach((key, index) =>
        positions.set(key, { position: index + 1, count: group.length })
      );
    }
    group = [];
  };
  for (const row of rows) {
    if (row.rowKind === OUTPUT_ROW_KINDS.CLI_HEADER) flush();
    else if (isAssistantMessageRow(row)) group.push(row.key);
  }
  flush();
  return positions;
}

/**
 * Accessible name of an assistant message: "Response, Step 3", or
 * "Response 2 of 3, Step 3" when the step has several.
 */
export function describeResponseArticle(
  target: OutputMessageTarget,
  position?: ResponsePosition
): string {
  const step = formatStepTargetLabel(
    target.kind === FINAL_STEP_PHASES.FINAL_STEP,
    target.index
  );
  return position
    ? `Response ${position.position} of ${position.count}, ${step}`
    : `Response, ${step}`;
}
