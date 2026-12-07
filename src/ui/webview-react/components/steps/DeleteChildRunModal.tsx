import React from "react";
import { SUB_WORKFLOW_DASHBOARD_LABELS } from "@root/types/DashboardConstants";
import { Button } from "../shared/Button";
import { Modal } from "../shared/Modal";

const LABELS = SUB_WORKFLOW_DASHBOARD_LABELS;

/**
 * The confirmation before a child attempt is permanently deleted. Shared by
 * the "Runs of this step" list and the step context menus' **Delete Child
 * Run…**. `subject` names the attempt; null keeps the dialog closed.
 */
export const DeleteChildRunModal: React.FC<{
  subject: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ subject, onConfirm, onCancel }) => (
  <Modal
    isOpen={subject !== null}
    onClose={onCancel}
    title={LABELS.runsDeleteDialogTitle}
    size="sm"
    footer={
      <>
        <Button variant="secondary" size="md" onClick={onCancel}>
          {LABELS.runsDeleteCancel}
        </Button>
        <Button variant="danger" size="md" onClick={onConfirm}>
          {LABELS.runsDeleteConfirm}
        </Button>
      </>
    }
  >
    {subject && <p className="mb-2 font-medium text-foreground">{subject}</p>}
    <p className="text-foreground">{LABELS.runsDeleteBody}</p>
  </Modal>
);
