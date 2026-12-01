import { useState } from "react";
import { Modal } from "@components/shared/Modal";
import { Button } from "@components/shared/Button";
import { InlineCopyConfirmModal } from "@components/editor/InlineCopyConfirmModal";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import { useUiStore } from "@store/uiStore";
import { sendMessage } from "@messaging/sendMessage";
import { getWorkflowDefinitionMutation } from "@utils/workflowMutation";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";
import {
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  MESSAGE_TYPES,
  SUB_WORKFLOW_QUEUE_LABELS,
  type QueuePosition,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { WorkflowDefinitionMutation } from "@root/types/WebviewMessageTypes";
import { copyWorkflowOptions } from "./useCopyWorkflowOptions";
import { useSubWorkflowFilePicker } from "./useSubWorkflowFilePicker";

export function useSubWorkflowChooser() {
  const { requestSubWorkflowFile, subWorkflowPickerModal } =
    useSubWorkflowFilePicker();
  const [target, setTarget] = useState<{
    address: WorkflowViewAddress;
    position: QueuePosition;
    mutation: WorkflowDefinitionMutation | undefined;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const workflows = useUiStore((s) => s.recentWorkflows);
  const requestSubWorkflow = (position: QueuePosition) => {
    const state = useUiStore.getState();
    if (!state.displayedViewAddress) return;
    setConfirming(false);
    setTarget({
      address: state.displayedViewAddress,
      position,
      mutation: getWorkflowDefinitionMutation(),
    });
    if (!state.recentWorkflowsLoaded)
      sendMessage(MESSAGE_TYPES.GET_RECENT_WORKFLOWS);
  };
  const chooserModal = (
    <>
      {target && (
        <Modal
          isOpen
          title={SUB_WORKFLOW_QUEUE_LABELS.chooserTitle}
          onClose={() => setTarget(null)}
          size="sm"
        >
          <div className="flex flex-col gap-2">
            {copyWorkflowOptions(workflows, target.address.workflowKey).map(
              (option) => (
                <Button
                  key={option.value}
                  variant="secondary"
                  onClick={() => {
                    if (
                      areWorkflowAddressesEqual(
                        target.address,
                        useUiStore.getState().displayedViewAddress
                      )
                    ) {
                      useInlineCopyStore.getState().requestQueue(
                        {
                          kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
                          workflowKey: option.value,
                        },
                        target.address,
                        target.position,
                        target.mutation
                      );
                      setConfirming(true);
                    }
                    setTarget(null);
                  }}
                >
                  {option.label}
                </Button>
              )
            )}
            <Button
              variant="secondary"
              onClick={() => {
                requestSubWorkflowFile(target.position, target.mutation);
                setTarget(null);
              }}
            >
              {SUB_WORKFLOW_QUEUE_LABELS.browseFile}
            </Button>
          </div>
        </Modal>
      )}
      {subWorkflowPickerModal}
      {confirming && <InlineCopyConfirmModal queue />}
    </>
  );
  return { requestSubWorkflow, chooserModal };
}
