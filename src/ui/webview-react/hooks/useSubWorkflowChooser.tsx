import { useEffect, useId, useState } from "react";
import { WorkflowPickerModal } from "@components/workflow/WorkflowPickerModal";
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
  QUEUE_POSITION,
  SUB_WORKFLOW_QUEUE_LABELS,
  type QueuePosition,
} from "@root/types/DashboardConstants";
import type {
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type { WorkflowDefinitionMutation } from "@root/types/WebviewMessageTypes";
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
  /**
   * Copy a workflow, once the user confirms, into one inline sub-workflow
   * step on `address`. Refused if the view has moved on since.
   */
  const requestQueueCopy = (
    workflowKey: WorkflowKey,
    address: WorkflowViewAddress,
    position: QueuePosition,
    mutation: WorkflowDefinitionMutation | undefined
  ) => {
    if (
      !areWorkflowAddressesEqual(
        address,
        useUiStore.getState().displayedViewAddress
      )
    )
      return;
    useInlineCopyStore
      .getState()
      .requestQueue(
        { kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE, workflowKey },
        address,
        position,
        mutation,
        owner
      );
  };
  /** Append one named workflow to the end of the displayed one, skipping the picker. */
  const appendWorkflowToDisplayed = (workflowKey: WorkflowKey) => {
    const address = useUiStore.getState().displayedViewAddress;
    if (!address) return;
    requestQueueCopy(
      workflowKey,
      address,
      QUEUE_POSITION.END,
      getWorkflowDefinitionMutation()
    );
  };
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
        <WorkflowPickerModal
          title={SUB_WORKFLOW_QUEUE_LABELS.chooserTitle}
          excludeWorkflowKey={target.address.workflowKey}
          pickDisabled={editorBusy}
          onPick={(workflow) => {
            requestQueueCopy(
              workflow.address.workflowKey,
              target.address,
              target.position,
              target.mutation
            );
            setTarget(null);
          }}
          browseFileLabel={SUB_WORKFLOW_QUEUE_LABELS.browseFile}
          onBrowseFile={() => {
            requestSubWorkflowFile(target.position, target.mutation);
            setTarget(null);
          }}
          onClose={() => setTarget(null)}
        />
      )}
      {subWorkflowPickerModal}
      {outcome?.queue?.owner === owner && <InlineCopyConfirmModal queue />}
    </>
  );
  return { requestSubWorkflow, appendWorkflowToDisplayed, chooserModal };
}
