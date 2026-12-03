/**
 * The changes a sub-workflow child attempt made, for the "View N changes"
 * dialog of its summary row. The host sends the attempt's own redacted history
 * (`LOAD_CHILD_RUN_CHANGES`); this turns it into the same step entries the
 * displayed run's workflow dialog lists, so both look and undo the same way.
 */
import type { WorkflowKey, RunRef } from "@root/types/CtrlYokeTypes";
import type {
  ChildRunAddress,
  ChildRunPath,
  ChildRunPathEntry,
  RunAddress,
} from "@root/types/SubWorkflowTypes";
import type {
  UndoExecutionTarget,
  WorkflowOutputHistory,
} from "@root/types/OutputHistoryTypes";
import {
  FINAL_STEP_PHASES,
  OUTPUT_MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import { formatFinalPassLabel } from "@root/utils/FinalStepLabels";
import type { CliOutput } from "@/types/cliEvents";
import {
  getTargetKey,
  mapOrderedHistoryEntriesToMessages,
} from "./outputProjection";
import {
  buildStepChangeEntry,
  summarizeWorkflowChangeEntries,
  type PromptChangeSummary,
  type WorkflowStepEntry,
} from "./promptUndo";
import { getQueueStepLabel } from "./stepLabels";

/** A run a changes dialog acts on: a top-level run, or a child attempt under it. */
export interface ChangesRunAddress {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  child?: ChildRunPath;
}

/** The attempt a row names (path relative to `shown`), as a directory address. */
export function childAttemptAddress(
  shown: RunAddress,
  entry: ChildRunPathEntry
): ChildRunAddress {
  return {
    workflowKey: shown.workflowKey,
    runRef: shown.runRef,
    child: [
      ...(shown.child ?? []),
      entry,
    ] as unknown as ChildRunAddress["child"],
  };
}

/** Stable key of a child attempt, for `uiStore.childChangeHistories`. */
export function childRunChangesKey(run: ChildRunAddress): string {
  return JSON.stringify([
    run.workflowKey,
    run.runRef,
    run.child.map((entry) => [entry.segment, entry.attempt]),
  ]);
}

/** Whether two run addresses name the same run (same root, same child path). */
export function isSameChildRunAddress(
  left: { workflowKey: string; runRef: string; child?: ChildRunPath },
  right: { workflowKey: string; runRef: string; child?: ChildRunPath }
): boolean {
  const leftChild = left.child ?? [];
  const rightChild = right.child ?? [];
  return (
    left.workflowKey === right.workflowKey &&
    left.runRef === right.runRef &&
    leftChild.length === rightChild.length &&
    leftChild.every(
      (entry, index) =>
        entry.segment === rightChild[index].segment &&
        entry.attempt === rightChild[index].attempt
    )
  );
}

export interface ChildRunChangeData {
  entries: WorkflowStepEntry[];
  summary: PromptChangeSummary;
}

/**
 * Step entries and counts for a child attempt's history. Targets are the
 * attempt's own steps (Q8): a grandchild's changes are on its own row one
 * level down. Labels are positional because the history carries no step names.
 */
export function buildChildRunChangeData(
  history: WorkflowOutputHistory
): ChildRunChangeData {
  const messages = mapOrderedHistoryEntriesToMessages(
    history.orderedEntries,
    history.activityEntries
  );
  const targets = new Map<
    string,
    { target: UndoExecutionTarget; outputs: CliOutput[] }
  >();
  for (const message of messages) {
    if (message.type !== OUTPUT_MESSAGE_TYPES.CLI) continue;
    const key = getTargetKey(message.target);
    const group = targets.get(key) ?? {
      target:
        message.target.kind === FINAL_STEP_PHASES.FINAL_STEP
          ? {
              kind: FINAL_STEP_PHASES.FINAL_STEP,
              loopIndex: message.target.index,
            }
          : { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: message.target.index },
      outputs: [],
    };
    group.outputs.push((message.aggregate ?? message.data) as CliOutput);
    targets.set(key, group);
  }
  const entries: WorkflowStepEntry[] = [];
  for (const { target, outputs } of targets.values()) {
    const isFinal = target.kind === FINAL_STEP_PHASES.FINAL_STEP;
    const stepOutput = isFinal
      ? history.finalStepOutputs?.[target.loopIndex]
      : history.promptOutputs[target.stepIndex];
    const entry = buildStepChangeEntry({
      target,
      label: isFinal
        ? formatFinalPassLabel(target.loopIndex + 1)
        : getQueueStepLabel(target.stepIndex),
      stepOutputs: outputs,
      snapshot: stepOutput?.workspaceSnapshot,
      undoRecord: stepOutput?.undoRecord,
    });
    if (entry) entries.push(entry);
  }
  return { entries, summary: summarizeWorkflowChangeEntries(entries) };
}
