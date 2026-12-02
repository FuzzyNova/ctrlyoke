/**
 * Test run messages from the host (design §5 "Test run (I4)", round 13):
 * the answer to `RUN_INLINE_TEST`, a path's Test run list, and the wrapper-row
 * badges every client viewing a parent receives.
 */
import {
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_RESULT_STATUSES,
  MESSAGE_TYPES,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import type {
  ChildRunTestResolvedMessage,
  InlineTestRunBadgesMessage,
  InlineTestRunResultMessage,
  InlineTestRunsLoadedMessage,
} from "@root/types/WebviewMessageTypes";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { useUiStore } from "@store/uiStore";
import { showWebviewToast } from "@utils/notifyUser";
import { openTestRunAsFrame } from "@utils/inlineTestRunNavigation";
import { workflowViewAddressKey } from "@utils/viewAddress";
import type { MessageHandlerMap } from "./inboundMessageRouter";

function applyResult(message: InlineTestRunResultMessage): void {
  const store = useInlineTestRunStore.getState();
  if (!store.pendingRequestId || message.requestId !== store.pendingRequestId)
    return;
  const frameLabels = store.launchFrameLabels;
  const lastRequest = store.lastRequest;
  // The view Test run was pressed on: the inline workflow itself, or one of
  // its child runs.
  const originKey =
    store.launchOriginKey ?? workflowViewAddressKey(message.address);
  store.settleLaunch();
  const displayedAddress = useUiStore.getState().displayedViewAddress;
  if (
    message.status !== INLINE_TEST_RUN_RESULT_STATUSES.REFUSED &&
    (!displayedAddress ||
      workflowViewAddressKey(displayedAddress) !== originKey)
  )
    return;
  switch (message.status) {
    case INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED:
      openTestRunAsFrame({
        workflowKey: message.testRun.workflowKey,
        runRef: message.testRun.runRef,
        base: message.address.base,
        inlinePath: message.address.inlinePath,
        frameLabels,
      });
      // The run list of the path now has one more entry.
      store.requestRuns(message.address);
      return;
    case INLINE_TEST_RUN_RESULT_STATUSES.REFUSED:
      showWebviewToast(message.error, USER_FEEDBACK_SEVERITY.ERROR, {
        detail: INLINE_PROJECTION_UI_TEXT.TEST_RUN_REFUSED_TITLE,
        dedupeKey: `inline-test-run-refused:${message.reason}`,
      });
      return;
    case INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION:
      store.setConfirmation({
        kind: message.confirmation,
        message: message.message,
        details: message.details ?? [],
        request: lastRequest ?? {
          address: message.address,
          expectedDefinitionRevision:
            useUiStore.getState().displayedDefinitionRevision ?? 0,
        },
        frameLabels,
      });
      return;
  }
}

export function registerInlineTestRunHandlers(
  handlers: MessageHandlerMap
): void {
  handlers[MESSAGE_TYPES.INLINE_TEST_RUN_RESULT] = (
    message: InlineTestRunResultMessage
  ) => applyResult(message);
  handlers[MESSAGE_TYPES.CHILD_RUN_TEST_RESOLVED] = (
    message: ChildRunTestResolvedMessage
  ) => useInlineTestRunStore.getState().resolveChildRunTarget(message);
  handlers[MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED] = (
    message: InlineTestRunsLoadedMessage
  ) => useInlineTestRunStore.getState().resolveRuns(message);
  handlers[MESSAGE_TYPES.INLINE_TEST_RUN_BADGES] = (
    message: InlineTestRunBadgesMessage
  ) =>
    useInlineTestRunStore.getState().setBadges(message.address, message.badges);
}
