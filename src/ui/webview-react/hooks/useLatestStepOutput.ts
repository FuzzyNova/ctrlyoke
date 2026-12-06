import { useCallback } from "react";
import { useWorkflowStore, type CliOutput } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import {
  OUTPUT_HISTORY_KINDS,
  FINAL_STEP_PHASES,
  isPromptExecutionPhase,
} from "../types/messages";
import type {
  OrderedCliHistoryEntry,
  OrderedHistoryEntry,
} from "@root/types/OutputHistoryTypes";

function findLatestFinalPromptEntry(
  entries: readonly OrderedHistoryEntry[]
): OrderedCliHistoryEntry | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (
      entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
      isPromptExecutionPhase(entry.phase) &&
      entry.target.kind === FINAL_STEP_PHASES.FINAL_STEP
    )
      return entry;
  }
  return undefined;
}

function useLatestFinalPromptEntry(): OrderedCliHistoryEntry | undefined {
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  return useWorkflowStore((state) =>
    findLatestFinalPromptEntry(
      isViewingHistory && state.historyOutputs
        ? state.historyOutputs.orderedEntries
        : state.liveOrderedEntries
    )
  );
}

/**
 * Returns the final step's most recent CLI output from any pass.
 * History-aware, mirroring `useLatestStepOutput` below.
 *
 * Not restricted to the current pass: once a new pass begins, the queue
 * runs before the final step does, so the current pass has no output yet.
 * Matching only that pass blanked the footer's context-window bar and stats
 * from pass 2 onward. Context-window stats live only in output history, never
 * in `_runtime`, so there was nothing to fall back to. Queue steps likewise
 * keep their previous loop's output until the new loop's output arrives.
 *
 * Condition/setup phases are skipped for the same reason as `useLatestStepOutput`.
 *
 * Shared by WorkflowStepsPanel and StepChipRail.
 */
export function useFinalStepLatestOutput(): CliOutput | null {
  return useLatestFinalPromptEntry()?.cliOutput ?? null;
}

/** Returns the prompt paired with the latest prompt-phase final-step output. */
export function useFinalStepLatestPrompt(): string | undefined {
  return useLatestFinalPromptEntry()?.prompt;
}

/**
 * Returns a `getLatestOutput(index)` helper that retrieves the most recent
 * CLI output entry for a queue step. History-aware: when the user is viewing
 * a historical run, entries are sourced from `historyOutputs` instead of
 * `liveOrderedEntries`.
 *
 * Only the step's own prompt/script phase counts. A step with a pre/end
 * condition emits *later* CLI entries at the same `stepIndex` for the condition
 * script, and those carry no tokens, no session ID, and the script's own
 * runtime — so taking the last entry regardless of phase silently replaced the
 * step row's context-window bar, token total, and duration with the condition
 * script's (a step whose `npm test` end condition ran for 2.3s reported "2.3s"
 * and no context bar, while its sibling steps without conditions were fine).
 *
 * Shared by WorkflowStepsPanel and StepChipRail.
 */
export function useLatestStepOutput() {
  return useCallback((index: number) => {
    const state = useWorkflowStore.getState();
    const { isViewingHistory } = useUiStore.getState();
    const entries =
      isViewingHistory && state.historyOutputs
        ? state.historyOutputs.orderedEntries
        : state.liveOrderedEntries;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (
        entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
        isPromptExecutionPhase(entry.phase) &&
        entry.target.kind === FINAL_STEP_PHASES.QUEUE &&
        entry.target.stepIndex === index
      )
        return entry.cliOutput;
    }
    return null;
  }, []);
}

/** Returns a queue step's latest prompt-phase request text by step index. */
export function useLatestStepPrompt() {
  return useCallback((index: number) => {
    const state = useWorkflowStore.getState();
    const { isViewingHistory } = useUiStore.getState();
    const entries =
      isViewingHistory && state.historyOutputs
        ? state.historyOutputs.orderedEntries
        : state.liveOrderedEntries;
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (
        entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
        isPromptExecutionPhase(entry.phase) &&
        entry.target.kind === FINAL_STEP_PHASES.QUEUE &&
        entry.target.stepIndex === index
      )
        return entry.prompt;
    }
    return undefined;
  }, []);
}
