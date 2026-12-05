/**
 * The changes a sub-workflow child attempt made, for the "View N changes"
 * dialog of its summary row. The host sends the attempt's own redacted history
 * (`LOAD_CHILD_RUN_CHANGES`); this turns it into the same step entries the
 * displayed run's workflow dialog lists, so both look and undo the same way.
 */
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";
import type { RunAddress } from "@root/types/SubWorkflowTypes";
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

export { childRunChangesKey } from "./childRunChangesKey";

/**
 * Whether the top-level run a changes dialog belongs to was imported. An
 * imported run's children are read-only for undo (the host refuses them), so
 * the dialog and the step buttons are not offered. The lineage's run summaries
 * carry the import provenance; the host's refusal stays the backstop.
 */
export function isImportedRootRun(
  summaries: readonly RunSummary[],
  root: Pick<RunAddress, "workflowKey" | "runRef">
): boolean {
  return summaries.some(
    (summary) =>
      summary.workflowKey === root.workflowKey &&
      summary.runRef === root.runRef &&
      summary.importedFrom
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
