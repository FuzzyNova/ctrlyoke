import { isSubWorkflowStep } from "@root/types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  STEP_STATUS,
  type StepStatus,
} from "@root/types/DashboardConstants";
import type { OutputAttemptRef } from "@root/types/OutputHistoryTypes";
import { formatRetryDenominator } from "@root/utils/LimitUtils";
import {
  formatTokenCount,
  resolveTokenTotal,
} from "@root/utils/TokenFormatting";
import { resolveDisplayedAttemptTokens } from "@root/utils/TokenUsage";
import { useEditorStore } from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
import type { RetryState, WorkflowStep } from "@store/workflowStore";
import { getTargetKey } from "@utils/outputProjection";
import { formatAttemptLabel } from "@utils/outputUtils";
import {
  getAttemptListKey,
  getStepAttemptStatus,
  type StepAttempt,
} from "@utils/stepAttemptIndex";
import type { StepAttemptListProps } from "../components/steps/StepAttemptList";
import { useStepAttempts } from "./useLatestStepOutput";
import { navigateOutputTo } from "./useStepClickHandler";

function toAttemptRef({
  runIndex,
  attemptIndex,
}: StepAttempt): OutputAttemptRef {
  return { runIndex, attemptIndex };
}

/**
 * The attempts list of one queue step, or undefined when the step shows none.
 * Workflow steps never do: their Runs menu lists the child attempts.
 */
export function useQueueStepAttemptList({
  step,
  index,
  slotNumber,
  status,
  retryState,
  isSelected,
  allowSelection,
}: {
  step: WorkflowStep;
  index: number;
  slotNumber: number;
  status: StepStatus;
  retryState: RetryState | undefined;
  isSelected: boolean;
  allowSelection: boolean;
}): StepAttemptListProps | undefined {
  const target = { kind: FINAL_STEP_PHASES.QUEUE, index } as const;
  const targetAttempts = useStepAttempts(target);
  const viewAddress = useUiStore((state) => state.displayedViewAddress);
  // A pending step's attempts belong to a run that a rewind discarded.
  if (isSubWorkflowStep(step) || status === STEP_STATUS.PENDING) {
    return undefined;
  }

  const attempts = targetAttempts?.attempts ?? [];
  const latest = attempts[attempts.length - 1];
  const isRunning = status === STEP_STATUS.RUNNING;
  // The host leaves the retry state behind when a retried step fails.
  const retry =
    isRunning && retryState && retryState.currentRetry > 0
      ? retryState
      : undefined;
  // A retry is announced before its first output.
  const hasUnindexedRetry =
    retry !== undefined && retry.currentRetry > (latest?.attemptIndex ?? 0);
  if (attempts.length < 2 && !hasUnindexedRetry) return undefined;

  const itemName = `step ${slotNumber}`;
  const isLatestStreaming =
    isRunning && !hasUnindexedRetry && latest?.cliOutput.isStreaming;

  return {
    listKey: getAttemptListKey(
      viewAddress,
      getTargetKey(target),
      targetAttempts?.latestRunIndex ?? 0
    ),
    itemName,
    listLabel: `attempts of ${itemName}`,
    isSelected,
    header: {
      label: retry
        ? `${formatAttemptLabel(retry.currentRetry, true)} of ${formatRetryDenominator(retry.maxRetries)}`
        : formatAttemptLabel(latest.attemptIndex, true),
      status,
      tickingSince: isLatestStreaming
        ? latest.cliOutput.timestampMs
        : undefined,
      countLabel: isRunning ? undefined : `${attempts.length} attempts`,
    },
    rows: attempts.map((attempt) => {
      const tokens = resolveDisplayedAttemptTokens(attempt.cliOutput);
      return {
        key: String(attempt.attemptIndex),
        label: formatAttemptLabel(attempt.attemptIndex, true),
        // A streaming attempt has no duration yet.
        durationSeconds: attempt.cliOutput.elapsed || undefined,
        tokenLabel:
          formatTokenCount(
            resolveTokenTotal(tokens?.total, tokens?.prompt, tokens?.completion)
          ) || undefined,
        status: getStepAttemptStatus(targetAttempts!, attempt, {
          stepStatus: status,
          hasUnindexedRetry,
        }),
      };
    }),
    onSelectHeader: () =>
      navigateOutputTo(target, latest && toAttemptRef(latest)),
    onSelectRow: (key) => {
      const attempt = attempts.find(
        (candidate) => String(candidate.attemptIndex) === key
      );
      if (!attempt) return;
      if (allowSelection) {
        useEditorStore.getState().selectPrompt(target, step);
      }
      navigateOutputTo(target, toAttemptRef(attempt));
    },
  };
}
