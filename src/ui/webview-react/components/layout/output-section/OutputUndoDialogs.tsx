import React from "react";
import { UndoChangesDialog } from "@components/output/UndoChangesDialog";
import type { WorkflowStepEntry } from "@components/output/UndoChangesDialog";
import type { UndoExecutionTarget } from "@root/types/OutputHistoryTypes";
import type { UndoFileInstruction } from "@/types/messages";
import type { UndoDialogInput } from "@utils/promptUndo";
import type { RunAddress } from "@root/types/SubWorkflowTypes";
import type {
  UndoDialogIntent,
  UndoRedoDirection,
} from "@root/types/DashboardConstants";

export interface MinimapDialogState {
  mode: UndoRedoDirection;
  intent: UndoDialogIntent;
  target: UndoExecutionTarget;
  address: RunAddress;
  input?: UndoDialogInput;
  redoInstructions?: UndoFileInstruction[];
  stepLabel?: string;
  stepName?: string;
  requestId: string;
}

export interface WorkflowDialogState {
  mode: UndoRedoDirection;
  intent: UndoDialogIntent;
  address: RunAddress;
  entries: WorkflowStepEntry[];
  requestId: string;
}

interface OutputUndoDialogsProps {
  minimapDialogState: MinimapDialogState | null;
  workflowDialogState: WorkflowDialogState | null;
  /** Live reason undo/redo is refused right now (a step is in flight). */
  undoBlockedReason?: string;
  onCloseMinimapDialog: () => void;
  onCloseWorkflowDialog: () => void;
}

export const OutputUndoDialogs: React.FC<OutputUndoDialogsProps> = ({
  minimapDialogState,
  workflowDialogState,
  undoBlockedReason,
  onCloseMinimapDialog,
  onCloseWorkflowDialog,
}) => (
  <>
    {minimapDialogState && (
      <UndoChangesDialog
        key={minimapDialogState.requestId}
        mode={minimapDialogState.mode}
        intent={minimapDialogState.intent}
        target={minimapDialogState.target}
        workflowKey={minimapDialogState.address.workflowKey}
        runRef={minimapDialogState.address.runRef}
        child={minimapDialogState.address.child}
        input={minimapDialogState.input}
        redoInstructions={minimapDialogState.redoInstructions}
        stepLabel={minimapDialogState.stepLabel}
        stepName={minimapDialogState.stepName}
        requestId={minimapDialogState.requestId}
        undoBlockedReason={undoBlockedReason}
        onClose={onCloseMinimapDialog}
      />
    )}

    {workflowDialogState && workflowDialogState.entries.length > 0 && (
      <UndoChangesDialog
        key={workflowDialogState.requestId}
        mode={workflowDialogState.mode}
        intent={workflowDialogState.intent}
        target={workflowDialogState.entries[0].target}
        workflowKey={workflowDialogState.address.workflowKey}
        runRef={workflowDialogState.address.runRef}
        child={workflowDialogState.address.child}
        requestId={workflowDialogState.requestId}
        workflowEntries={workflowDialogState.entries}
        undoBlockedReason={undoBlockedReason}
        onClose={onCloseWorkflowDialog}
      />
    )}
  </>
);
