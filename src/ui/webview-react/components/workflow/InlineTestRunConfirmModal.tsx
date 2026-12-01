import React from "react";
import {
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_CONFIRMATION_KINDS,
} from "@root/types/DashboardConstants";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { Modal } from "../shared/Modal";
import { Button } from "../shared/Button";

/**
 * Asks before a Test run starts when the host needs the user's yes: steps that
 * read the parent's output (which a test does not have), or a run in the
 * workspace checkout (I11). Our own modal, never a native dialog, so hosted
 * browser clients see it too. Confirming re-sends the launch with the
 * matching acknowledgement; neither answer is remembered.
 */
export const InlineTestRunConfirmModal: React.FC = () => {
  const confirmation = useInlineTestRunStore((s) => s.confirmation);
  if (!confirmation) return null;
  const isParentReads =
    confirmation.kind ===
    INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS;
  const close = () => useInlineTestRunStore.getState().setConfirmation(null);
  return (
    <Modal
      isOpen
      onClose={close}
      title={
        isParentReads
          ? INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_PARENT_OUTPUT_TITLE
          : INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_WORKSPACE_TITLE
      }
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={close}>
            {INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_CANCEL}
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={() => useInlineTestRunStore.getState().confirmPending()}
          >
            {INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_RUN}
          </Button>
        </>
      }
    >
      <p className="text-foreground">{confirmation.message}</p>
      {isParentReads && (
        <p className="mt-2 text-sm text-description-fg">
          {INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_PARENT_OUTPUT_NOTE}
        </p>
      )}
      {confirmation.details.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-sm text-foreground">
          {confirmation.details.map((detail) => (
            <li key={detail}>{detail}</li>
          ))}
        </ul>
      )}
    </Modal>
  );
};
