import {
  FINAL_STEP_PHASES,
  HISTORY_SHOW_STEP_SELECTORS,
  RUN_WARNING_KINDS,
} from "../types/DashboardConstants";
import type { OutputExecutionTarget } from "../types/OutputHistoryTypes";
import type { RunWarning } from "../types/CtrlYokeTypes";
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
