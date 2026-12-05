import { MESSAGE_TYPES } from "@/types/messages";
import { sendMessage } from "@messaging/sendMessage";
import type { ChildRunAddress } from "@root/types/SubWorkflowTypes";
import { generateId } from "@utils/string";

/**
 * Ask the host for one child attempt's history (`LOAD_CHILD_RUN_CHANGES`). The
 * reply (`CHILD_RUN_CHANGES`) lands in `uiStore.childChangeHistories`. Returns
 * the request id so a caller can tell its own dialog from a refresh.
 */
export function requestChildRunChanges(run: ChildRunAddress): string {
  const requestId = generateId();
  sendMessage(MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES, { requestId, run });
  return requestId;
}
