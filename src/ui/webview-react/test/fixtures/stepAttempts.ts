/** Seeds step attempts into the live output history. */
import { useWorkflowStore } from "@store/workflowStore";
import {
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
} from "@root/types/DashboardConstants";
import type { CliOutput } from "@root/types/WebviewMessageTypes";

export function appendStepAttempt(
  stepIndex: number,
  attemptIndex: number,
  { runIndex = 0, ...output }: Partial<CliOutput> & { runIndex?: number } = {}
): void {
  const sequence = stepIndex * 10_000 + runIndex * 1_000 + attemptIndex + 1;
  useWorkflowStore.getState().appendLiveEntry({
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
    runIndex,
    attemptIndex,
    cliOutput: {
      structured: { events: [], metadata: {} },
      elapsed: 31,
      isStreaming: false,
      timestampMs: sequence,
      attemptIndex,
      runIndex,
      ...output,
    },
    timestampMs: sequence,
    sequence,
  });
}

export function appendFinalPassAttempt(
  loopIndex: number,
  attemptIndex: number,
  output: Partial<CliOutput> = {}
): void {
  const sequence = 1_000_000 + loopIndex * 1_000 + attemptIndex;
  useWorkflowStore.getState().appendLiveEntry({
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
    attemptIndex,
    cliOutput: {
      structured: { events: [], metadata: {} },
      elapsed: 31,
      isStreaming: false,
      timestampMs: sequence,
      attemptIndex,
      ...output,
    },
    timestampMs: sequence,
    sequence,
  });
}
