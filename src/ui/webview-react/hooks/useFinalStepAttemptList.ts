import { isSubWorkflowStep } from "@root/types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  STEP_STATUS,
  type StepStatus,
} from "@root/types/DashboardConstants";
import type { OutputAttemptRef } from "@root/types/OutputHistoryTypes";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import { formatFinalPassBadge } from "@root/utils/FinalStepLabels";
import { formatTokenCount } from "@root/utils/TokenFormatting";
import { useUiStore } from "@store/uiStore";
import type { WorkflowStep } from "@store/workflowStore";
import { getTargetKey } from "@utils/outputProjection";
import { formatAttemptLabel } from "@utils/outputUtils";
import {
  getAttemptListKey,
  getFinalPassListKey,
  getStepAttemptStatus,
  type TargetAttempts,
} from "@utils/stepAttemptIndex";
import {
  sumAttempts,
  toAttemptListRow,
  toAttemptRef,
} from "@utils/stepAttemptRows";
import { getChildRunDurationMs } from "@utils/subWorkflowDisplay";
import type {
  StepAttemptListProps,
  StepAttemptListRow,
} from "../components/steps/StepAttemptList";
import {
  useFinalStepPassAttempts,
  useFinalStepPassLoopIndexes,
} from "./useLatestStepOutput";
import { navigateOutputTo } from "./useStepClickHandler";

const ITEM_NAME = "final step";

interface FinalPass {
  loopIndex: number;
  /** Undefined for a workflow final step, whose passes have no attempts. */
  targetAttempts: TargetAttempts | undefined;
  row: StepAttemptListRow;
}

const passTarget = (loopIndex: number) =>
  ({ kind: FINAL_STEP_PHASES.FINAL_STEP, index: loopIndex }) as const;

/** Rows arrive in attempt order, so a pass's last row is its latest run. */
function findLatestPassRun(
  rows: readonly ChildRunRowData[],
  passNumber: number
): ChildRunRowData | undefined {
  const runs = rows.filter((row) => row.pass === passNumber);
  return runs[runs.length - 1];
}

/** A workflow pass's row, from the latest child run it launched. */
function getChildPass(
  childRun: ChildRunRowData | undefined,
  isEarlierPass: boolean,
  stepStatus: StepStatus
): Pick<StepAttemptListRow, "durationSeconds" | "tokenLabel" | "status"> {
  const durationSeconds = getFinalPassDurationSeconds(
    true,
    (childRun?.pass ?? 1) - 1,
    undefined,
    childRun ? [childRun] : []
  );
  const earlierStatus =
    childRun?.executionState === EXECUTION_STATES.ERROR
      ? STEP_STATUS.FAILED
      : STEP_STATUS.COMPLETED;
  return {
    durationSeconds,
    tokenLabel: formatTokenCount(childRun?.tokenTotals?.total) || undefined,
    status: isEarlierPass ? earlierStatus : stepStatus,
  };
}

/** Shared by footer pass rows and main-list dividers. */
export function getFinalPassDurationSeconds(
  isWorkflow: boolean,
  loopIndex: number,
  attempts: TargetAttempts | undefined,
  childRunRows: readonly ChildRunRowData[]
): number | undefined {
  if (!isWorkflow && attempts?.attempts.length) {
    return sumAttempts(attempts.attempts).durationSeconds;
  }
  const child = isWorkflow
    ? findLatestPassRun(childRunRows, loopIndex + 1)
    : undefined;
  const durationMs = child && getChildRunDurationMs(child);
  return durationMs === undefined ? undefined : durationMs / 1000;
}

/**
 * The final step's list: its passes once there are two, else the attempts of a
 * single pass that was retried, else undefined. A workflow final step's passes
 * have no attempts to list.
 */
export function useFinalStepAttemptList({
  finalStep,
  status,
  loopCount,
  isSelected,
  onSelectPass,
}: {
  finalStep: WorkflowStep | null;
  status: StepStatus;
  /** 0-based index of the current pass. */
  loopCount: number;
  isSelected: boolean;
  onSelectPass: (loopIndex: number, attempt?: OutputAttemptRef) => void;
}): StepAttemptListProps | undefined {
  const loopIndexes = useFinalStepPassLoopIndexes();
  const passAttempts = useFinalStepPassAttempts(loopIndexes);
  const childRunRows = useUiStore((state) => state.childRunRows);
  const viewAddress = useUiStore((state) => state.displayedViewAddress);
  if (!finalStep || loopIndexes.length === 0) return undefined;

  const isWorkflow = isSubWorkflowStep(finalStep);
  const statusOptions = { stepStatus: status, latestPassLoopIndex: loopCount };
  const passes: FinalPass[] = loopIndexes.map((loopIndex, i) => {
    const targetAttempts = isWorkflow ? undefined : passAttempts[i];
    const attempts = targetAttempts?.attempts ?? [];
    const latest = attempts[attempts.length - 1];
    const isEarlierPass = loopIndex < loopCount;
    const details = latest
      ? {
          ...sumAttempts(attempts),
          status: getStepAttemptStatus(targetAttempts!, latest, statusOptions),
        }
      : getChildPass(
          isWorkflow
            ? // A row's `pass` is 1-based; the last one is the latest.
              findLatestPassRun(childRunRows, loopIndex + 1)
            : undefined,
          isEarlierPass,
          status
        );
    return {
      loopIndex,
      targetAttempts,
      row: {
        key: String(loopIndex),
        label: formatFinalPassBadge(loopIndex + 1),
        inViewTargetKey: getTargetKey(passTarget(loopIndex)),
        ...details,
      },
    };
  });

  const newest = passes[passes.length - 1];
  const attempts = newest.targetAttempts?.attempts ?? [];
  const latest = attempts[attempts.length - 1];
  const hasRetried = attempts.length > 1;
  const isRunning =
    status === STEP_STATUS.RUNNING && newest.loopIndex >= loopCount;
  // A pass's row never reads "Retried": it takes its last attempt's status.
  const headerStatus = newest.row.status as StepStatus;
  const tickingSince =
    isRunning && latest?.cliOutput.isStreaming
      ? latest.cliOutput.timestampMs
      : undefined;
  const shared = { itemName: ITEM_NAME, isSelected };

  if (passes.length === 1) {
    // A pending step's current pass belongs to a run that a rewind discarded.
    const isDiscarded =
      status === STEP_STATUS.PENDING && newest.loopIndex >= loopCount;
    if (!hasRetried || isDiscarded) return undefined;
    const targetAttempts = newest.targetAttempts!;
    return {
      ...shared,
      listKey: getAttemptListKey(
        viewAddress,
        getTargetKey(passTarget(newest.loopIndex)),
        targetAttempts.latestRunIndex
      ),
      listLabel: `attempts of ${ITEM_NAME}`,
      header: {
        label: formatAttemptLabel(latest.attemptIndex, true),
        status: headerStatus,
        tickingSince,
        countLabel: isRunning ? undefined : `${attempts.length} attempts`,
      },
      rows: attempts.map((attempt) =>
        toAttemptListRow(targetAttempts, attempt, statusOptions)
      ),
      onSelectHeader: () =>
        navigateOutputTo(passTarget(newest.loopIndex), toAttemptRef(latest)),
      onSelectRow: (key) => {
        const attempt = attempts.find(
          (candidate) => String(candidate.attemptIndex) === key
        );
        if (attempt) onSelectPass(newest.loopIndex, toAttemptRef(attempt));
      },
    };
  }

  const selections = new Map<string, Parameters<typeof onSelectPass>>();
  const rows: StepAttemptListRow[] = [];
  for (const { loopIndex, targetAttempts, row } of passes) {
    rows.push(row);
    selections.set(row.key, [loopIndex]);
    if (!targetAttempts || targetAttempts.attempts.length < 2) continue;
    for (const attempt of targetAttempts.attempts) {
      const nested = toAttemptListRow(targetAttempts, attempt, statusOptions);
      const key = `${row.key}:${nested.key}`;
      rows.push({ ...nested, key, isIndented: true, context: row.label });
      selections.set(key, [loopIndex, toAttemptRef(attempt)]);
    }
  }
  return {
    ...shared,
    listKey: getFinalPassListKey(viewAddress),
    listLabel: `passes of ${ITEM_NAME}`,
    header: {
      label: hasRetried
        ? `${newest.row.label} · ${formatAttemptLabel(latest.attemptIndex, true)}`
        : newest.row.label,
      status: headerStatus,
      tickingSince,
      countLabel: isRunning ? undefined : `${passes.length} passes`,
    },
    rows,
    onSelectHeader: () => navigateOutputTo(passTarget(newest.loopIndex)),
    onSelectRow: (key) => {
      const selection = selections.get(key);
      if (selection) onSelectPass(...selection);
    },
  };
}
