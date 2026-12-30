import { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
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
import {
  getFinalPassLoopIndexesWithOutput,
  getFinalStepPassLoopIndexes,
  getFinalPassDividerPositions,
  getStepOutputIndex,
  type TargetAttempts,
  type FinalPassDividerPosition,
} from "@utils/stepAttemptIndex";
import {
  getTargetKey,
  type OutputMessageTarget,
} from "@utils/outputProjection";

type WorkflowState = ReturnType<typeof useWorkflowStore.getState>;

/** The history on screen: live, or the historical run being viewed. */
function selectDisplayedEntries(
  state: WorkflowState,
  isViewingHistory: boolean
): readonly OrderedHistoryEntry[] {
  return isViewingHistory && state.historyOutputs
    ? state.historyOutputs.orderedEntries
    : state.liveOrderedEntries;
}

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
    findLatestFinalPromptEntry(selectDisplayedEntries(state, isViewingHistory))
  );
}

/** Subscribe only to the latest prompt-phase entry for each queue step. */
export function useLatestQueuePromptEntries(): readonly (
  OrderedCliHistoryEntry | undefined
)[] {
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  return useWorkflowStore(
    useShallow((state) => {
      const entries = selectDisplayedEntries(state, isViewingHistory);
      const latest: (OrderedCliHistoryEntry | undefined)[] = [];
      for (const entry of entries) {
        if (
          entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
          isPromptExecutionPhase(entry.phase) &&
          entry.target.kind === FINAL_STEP_PHASES.QUEUE
        ) {
          latest[entry.target.stepIndex] = entry;
        }
      }
      return latest;
    })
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
 * The `loopIndex` of the newest final-step pass that has output, or undefined
 * when no pass has any. Not `finalStepLoopCount`: while the next pass's queue
 * runs, that pass has no output yet.
 *
 * Reads the stores when called (at click time), so no component re-renders for
 * streamed output.
 */
export function getLatestFinalPassLoopIndex(): number | undefined {
  const { isViewingHistory, childRunRows } = useUiStore.getState();
  const entries = selectDisplayedEntries(
    useWorkflowStore.getState(),
    isViewingHistory
  );
  const passes = getFinalPassLoopIndexesWithOutput(entries, childRunRows);
  return passes[passes.length - 1];
}

/**
 * A target's latest-run attempts, or undefined before it has any. Re-renders
 * only when that target's attempts change.
 */
export function useStepAttempts(
  target: OutputMessageTarget
): TargetAttempts | undefined {
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  const key = getTargetKey(target);
  return useWorkflowStore((state) =>
    getStepOutputIndex(
      selectDisplayedEntries(state, isViewingHistory)
    ).targets.get(key)
  );
}

/** `useStepAttempts` for event time: reads the stores without subscribing. */
export function getStepAttempts(
  target: OutputMessageTarget
): TargetAttempts | undefined {
  const entries = selectDisplayedEntries(
    useWorkflowStore.getState(),
    useUiStore.getState().isViewingHistory
  );
  return getStepOutputIndex(entries).targets.get(getTargetKey(target));
}

/** `loopIndex` of every final-step pass to list, ascending. */
export function useFinalStepPassLoopIndexes(): readonly number[] {
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  const childRunRows = useUiStore((state) => state.childRunRows);
  return useWorkflowStore(
    useShallow((state) =>
      getFinalStepPassLoopIndexes(
        selectDisplayedEntries(state, isViewingHistory),
        childRunRows,
        state.finalStepLoopCount
      )
    )
  );
}

/** Pass dividers, derived once per history write and stable across output streams. */
export function useFinalPassDividerPositions(
  stepCount: number,
  parallelGroups: readonly { startIndex: number; endIndex: number }[]
): readonly FinalPassDividerPosition[] {
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  const childRunRows = useUiStore((state) => state.childRunRows);
  return useWorkflowStore(
    useShallow((state) => {
      const entries = selectDisplayedEntries(state, isViewingHistory);
      const loopIndexes = getFinalStepPassLoopIndexes(
        entries,
        childRunRows,
        state.finalStepLoopCount
      );
      return getFinalPassDividerPositions(
        entries,
        loopIndexes,
        stepCount,
        parallelGroups
      );
    })
  );
}

/**
 * The attempts of each given final-step pass, in the same order. Re-renders only
 * when one of those passes' attempts change.
 */
export function useFinalStepPassAttempts(
  loopIndexes: readonly number[]
): readonly (TargetAttempts | undefined)[] {
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  return useWorkflowStore(
    useShallow((state) => {
      const { targets } = getStepOutputIndex(
        selectDisplayedEntries(state, isViewingHistory)
      );
      return loopIndexes.map((index) =>
        targets.get(getTargetKey({ kind: FINAL_STEP_PHASES.FINAL_STEP, index }))
      );
    })
  );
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
  const latestEntries = useLatestQueuePromptEntries();
  return useCallback(
    (index: number) => latestEntries[index]?.cliOutput ?? null,
    [latestEntries]
  );
}

/** Returns a queue step's latest prompt-phase request text by step index. */
export function useLatestStepPrompt() {
  const latestEntries = useLatestQueuePromptEntries();
  return useCallback(
    (index: number) => latestEntries[index]?.prompt,
    [latestEntries]
  );
}
