import React, { useEffect, useMemo, useState } from "react";
import {
  IN_FLIGHT_EXECUTION_STATES,
  OUTPUT_HISTORY_KINDS,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  UNDO_DIALOG_INTENTS,
  UNDO_REDO_DIRECTIONS,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import { FINAL_STEP_PHASES } from "@/types/messages";
import { IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE } from "@root/utils/InFlightRunUndo";
import { IMPORTED_OUTPUT_READ_ONLY_MESSAGE } from "@root/utils/ImportedRunUndo";
import { notifyUser } from "@utils/notifyUser";
import { useUiStore } from "@store/uiStore";
import {
  reportWorkspaceSnapshotContentFailure,
  useWorkspaceSnapshotContent,
} from "@hooks/useWorkspaceSnapshotContent";
import {
  buildChildRunChangeData,
  childRunChangesKey,
  isImportedRootRun,
} from "@utils/childRunChanges";
import { hydrateWorkflowStepEntries } from "@utils/hydrateWorkflowEntries";
import { getTargetKey, toOutputMessageTarget } from "@utils/outputProjection";
import type { WorkflowStepEntry } from "@utils/promptUndo";
import { UndoChangesDialog } from "./UndoChangesDialog";

interface ChildRunChangesDialogProps {
  /** Live reason undo is refused for the run on screen (a step is in flight). */
  undoBlockedReason?: string;
}

/**
 * The workflow-level changes dialog of one child attempt, opened by its
 * summary row's "View N changes". It is host-owned state (`childChangesDialog`)
 * rather than the row's, because rows unmount as the output scrolls. The
 * entries come from the attempt's own history, hydrated with the file bodies
 * the host keeps on demand, and every undo/redo it sends names the attempt.
 * A refreshed history (after an undo) rebuilds the entries in place.
 */
export const ChildRunChangesDialog: React.FC<ChildRunChangesDialogProps> = ({
  undoBlockedReason,
}) => {
  const dialog = useUiStore((s) => s.childChangesDialog);
  const history = useUiStore((s) =>
    s.childChangesDialog
      ? s.childChangeHistories[childRunChangesKey(s.childChangesDialog.run)]
      : undefined
  );
  const close = useUiStore((s) => s.closeChildChangesDialog);
  // An imported root makes every child's changes read-only; the host refuses
  // the undo and redo too, this just does not offer them.
  const rootImported = useUiStore((s) =>
    s.childChangesDialog
      ? isImportedRootRun(s.runSummaries, s.childChangesDialog.run)
      : false
  );
  const requestContent = useWorkspaceSnapshotContent();
  const [entries, setEntries] = useState<WorkflowStepEntry[] | null>(null);
  const runKey = dialog ? childRunChangesKey(dialog.run) : null;

  // Entries belong to one attempt: another attempt's must never show under it.
  useEffect(() => setEntries(null), [runKey]);

  useEffect(() => {
    if (!dialog || !history) return;
    let cancelled = false;
    const data = buildChildRunChangeData(history);
    // Nothing to list: say so rather than leave a click that does nothing.
    if (data.entries.length === 0) {
      close();
      notifyUser(
        SUB_WORKFLOW_DASHBOARD_LABELS.childChangesEmpty,
        USER_FEEDBACK_SEVERITY.INFO
      );
      return;
    }
    const snapshotOf = (entry: WorkflowStepEntry) =>
      entry.target.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? history.finalStepOutputs?.[entry.target.loopIndex]?.workspaceSnapshot
        : history.promptOutputs[entry.target.stepIndex]?.workspaceSnapshot;
    const workingDirectories = new Map<string, string>();
    for (const entry of history.orderedEntries) {
      if (entry.kind !== OUTPUT_HISTORY_KINDS.CLI) continue;
      const directory = entry.cliOutput.workingDirectory;
      if (directory) {
        workingDirectories.set(
          getTargetKey(toOutputMessageTarget(entry.target)),
          directory
        );
      }
    }
    hydrateWorkflowStepEntries({
      entries: data.entries,
      address: dialog.run,
      requestContent,
      getSnapshot: snapshotOf,
      getWorkspaceRoot: (target) =>
        workingDirectories.get(getTargetKey(toOutputMessageTarget(target))),
    })
      .then((hydrated) => {
        if (!cancelled) setEntries(hydrated);
      })
      .catch(() => {
        if (cancelled) return;
        reportWorkspaceSnapshotContentFailure();
        close();
      });
    return () => {
      cancelled = true;
    };
  }, [close, dialog, history, requestContent]);

  const blockedReason = useMemo(
    () =>
      undoBlockedReason ??
      (rootImported
        ? IMPORTED_OUTPUT_READ_ONLY_MESSAGE
        : history && IN_FLIGHT_EXECUTION_STATES.has(history.executionState)
          ? IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE
          : undefined),
    [history, rootImported, undoBlockedReason]
  );

  if (!dialog || !entries || entries.length === 0) return null;
  return (
    <UndoChangesDialog
      key={dialog.requestId}
      mode={UNDO_REDO_DIRECTIONS.UNDO}
      intent={UNDO_DIALOG_INTENTS.VIEW}
      target={entries[0].target}
      workflowKey={dialog.run.workflowKey}
      runRef={dialog.run.runRef}
      child={dialog.run.child}
      requestId={dialog.requestId}
      workflowEntries={entries}
      workflowName={dialog.name}
      undoBlockedReason={blockedReason}
      onClose={close}
    />
  );
};
