import type { DescendantAttention } from "../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  type ExecutionState,
} from "../types/DashboardConstants";

/** How urgently a state wants the user; a quiet state is not folded. */
const ATTENTION_RANK: Readonly<Partial<Record<ExecutionState, number>>> = {
  [EXECUTION_STATES.ERROR]: 2,
  [EXECUTION_STATES.PAUSED]: 1,
};
const TERMINAL_RANK = 3;

export interface DescendantAttentionInput {
  state: ExecutionState;
  waitingOnTerminal: boolean;
}

/** The most urgent descendant, or undefined when none needs attention. */
export function foldDescendantAttention(
  descendants: readonly DescendantAttentionInput[]
): DescendantAttention | undefined {
  let best: { rank: number; entry: DescendantAttentionInput } | undefined;
  for (const entry of descendants) {
    const rank = entry.waitingOnTerminal
      ? TERMINAL_RANK
      : (ATTENTION_RANK[entry.state] ?? 0);
    if (rank > 0 && (!best || rank > best.rank)) best = { rank, entry };
  }
  return best
    ? {
        state: best.entry.state,
        waitingOnTerminal: best.entry.waitingOnTerminal,
      }
    : undefined;
}
