import {
  FINAL_STEP_PHASES,
  HISTORY_SHOW_STEP_SELECTORS,
  RUN_WARNING_KINDS,
} from "../types/DashboardConstants";
import type { OutputExecutionTarget } from "../types/OutputHistoryTypes";
import type { RunWarning } from "../types/CtrlYokeTypes";
import {
  TIMELINE_EVENT_TYPES,
  type WorkflowTimelineEvent,
} from "../types/WorkflowTimelineTypes";
import { formatFinalPassPhrase } from "./FinalStepLabels";

/** One refused ctrlyoke MCP mutation, as the timeline recorded it. */
export interface RecordedMcpMutationRefusal {
  tool: string;
  reason: string;
  /** The step that made the call: a queue step, or a final-step pass. */
  target: OutputExecutionTarget;
}

/** What a timeline scan found that warnings are derived from. */
export interface RunWarningFacts {
  refusals: readonly RecordedMcpMutationRefusal[];
  /** Highest 0-based final-step pass the run started, if any ran. */
  lastFinalPassIndex?: number;
}

/** Mutable accumulator used by both streaming scans and incremental updates. */
export interface MutableRunWarningFacts {
  refusals: RecordedMcpMutationRefusal[];
  lastFinalPassIndex?: number;
}

export function createEmptyRunWarningFacts(): MutableRunWarningFacts {
  return { refusals: [] };
}

/**
 * Fold one timeline event into `facts` in place. Returns true when the event
 * changed the warning inputs (an `mcpMutationRefused` event or a higher
 * final-step pass index).
 */
export function foldTimelineEventIntoRunWarningFacts(
  facts: MutableRunWarningFacts,
  event: WorkflowTimelineEvent
): boolean {
  let changed = false;
  if (event.eventType === TIMELINE_EVENT_TYPES.MCP_MUTATION_REFUSED) {
    facts.refusals.push({
      tool: event.payload.tool,
      reason: event.payload.reason,
      target: event.target,
    });
    changed = true;
  }
  if (
    "target" in event &&
    event.target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
    (facts.lastFinalPassIndex === undefined ||
      event.target.loopIndex > facts.lastFinalPassIndex)
  ) {
    facts.lastFinalPassIndex = event.target.loopIndex;
    changed = true;
  }
  return changed;
}

/**
 * Whether `event` can change derived warnings when full run facts are not
 * cached: any `mcpMutationRefused` event (which can add a warning), or a
 * final-step event whose pass index is strictly higher than both `0` (pass 1
 * cannot supersede an earlier pass) and `lastObservedFinalPass` (which can
 * supersede an earlier pass's refusal).
 */
export function canTimelineEventChangeRunWarnings(
  event: WorkflowTimelineEvent,
  lastObservedFinalPass?: number
): boolean {
  if (event.eventType === TIMELINE_EVENT_TYPES.MCP_MUTATION_REFUSED) {
    return true;
  }
  return (
    "target" in event &&
    event.target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
    event.target.loopIndex > (lastObservedFinalPass ?? 0)
  );
}

/** Value equality over derived warning lists. */
export function sameRunWarnings(
  a: readonly RunWarning[],
  b: readonly RunWarning[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].kind !== b[i].kind ||
      a[i].step !== b[i].step ||
      a[i].message !== b[i].message
    ) {
      return false;
    }
  }
  return true;
}

/** The `--step` selector of a final-step pass (1-based pass number). */
export function formatFinalPassStepSelector(loopIndex: number): string {
  return `${HISTORY_SHOW_STEP_SELECTORS.FINAL}:${loopIndex + 1}`;
}

/** The reason's first sentence; the server's full text is long advice to a model. */
function firstSentence(text: string): string {
  const end = text.search(/[.!?](\s|$)/);
  return end < 0 ? text : text.slice(0, end + 1);
}

/**
 * Warnings a finished run carries. A refusal during the final step's last pass
 * means the step tried to queue more work and was told no, so the run stopped
 * short of what the step planned even though nothing failed. Earlier passes are
 * not reported: a later pass ran after them and could have queued the work.
 */
export function deriveRunWarnings(facts: RunWarningFacts): RunWarning[] {
  const last = facts.lastFinalPassIndex;
  if (last === undefined) return [];
  const seen = new Set<string>();
  return facts.refusals
    .filter(
      (refusal) =>
        refusal.target.kind === FINAL_STEP_PHASES.FINAL_STEP &&
        refusal.target.loopIndex === last
    )
    .map((refusal) => ({
      kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
      step: formatFinalPassStepSelector(last),
      message: `The ${formatFinalPassPhrase(last + 1)} called ${refusal.tool}, but ctrlyoke refused it, so the work it tried to queue was not added and the run may have stopped short of its goal. Reason: ${firstSentence(refusal.reason)}`,
    }))
    .filter((warning) => {
      // Three refused retries of one call are one warning.
      const key = JSON.stringify([warning.kind, warning.step, warning.message]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
