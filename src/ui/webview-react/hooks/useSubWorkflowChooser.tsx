import { useEffect, useId, useState } from "react";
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
  INLINE_COPY_TARGETS,
  MESSAGE_TYPES,
  SUB_WORKFLOW_QUEUE_LABELS,
  type QueuePosition,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { WorkflowDefinitionMutation } from "@root/types/WebviewMessageTypes";
import { copyWorkflowOptions } from "./copyWorkflowOptions";
import { useSubWorkflowFilePicker } from "./useSubWorkflowFilePicker";

export function useSubWorkflowChooser() {
  const { requestSubWorkflowFile, subWorkflowPickerModal } =
    useSubWorkflowFilePicker();
  const [target, setTarget] = useState<{
    address: WorkflowViewAddress;
    position: QueuePosition;
    mutation: WorkflowDefinitionMutation | undefined;
  } | null>(null);
  const owner = useId();
  const outcome = useInlineCopyStore((s) => s.outcome);
  const pending = useInlineCopyStore((s) => s.pending);
  const editorBusy =
    (!!pending && !pending.queue) || (!!outcome && !outcome.queue);
  const displayed = useUiStore((s) => s.displayedViewAddress);
  const loaded = useUiStore((s) => s.recentWorkflowsLoaded);
  useEffect(() => {
    if (target && !areWorkflowAddressesEqual(target.address, displayed))
      setTarget(null);
    const state = useInlineCopyStore.getState();
    const address = state.pending?.queue
      ? state.pending.address
      : state.outcome?.queue
        ? state.outcome.queue.address
        : null;
    if (address && !areWorkflowAddressesEqual(address, displayed))
      state.dismiss(INLINE_COPY_TARGETS.QUEUE);
  }, [displayed, target]);
  const workflows = useUiStore((s) => s.recentWorkflows);
  const requestSubWorkflow = (position: QueuePosition) => {
    const state = useUiStore.getState();
    if (!state.displayedViewAddress) return;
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
            {!loaded && <p>{SUB_WORKFLOW_QUEUE_LABELS.loading}</p>}
            {copyWorkflowOptions(workflows, target.address.workflowKey).map(
              (option) => (
                <Button
                  key={option.value}
                  variant="secondary"
                  disabled={editorBusy}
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
                        target.mutation,
                        owner
                      );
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
      {outcome?.queue?.owner === owner && <InlineCopyConfirmModal queue />}
    </>
  );
  return { requestSubWorkflow, chooserModal };
}
