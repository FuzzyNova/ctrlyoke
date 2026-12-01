import React from "react";
import {
  INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES,
  INLINE_PROJECTION_UI_TEXT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import {
  useInlineProjectionReadOnly,
  useIsViewingInlineProjection,
} from "@hooks/useIsViewingInlineProjection";
import { navigateToWorkflowAddress } from "@utils/runNavigation";
import { useUiStore } from "@store/uiStore";
import {
  StatusBanner,
  STATUS_BANNER_LINK_CLASS,
  STATUS_BANNER_TONES,
} from "../shared/StatusBanner";

/**
 * The two banners an open inline projection can show (design §3):
 *
 * - **Read-only**, when the wrapper step has started in its parent run. The
 *   host's own reason is shown, with a link to the exact child run when one
 *   was launched (the host resolves it down the path; a step that ended
 *   before launch has none, so no link is offered).
 * - **Commit failed**, from the stored failure state: the parent refused the
 *   last edit. The rejected input stays in the field that produced it, so the
 *   banner only explains why and is dismissed by hand; the next successful
 *   view clears it.
 */
export const InlineProjectionBanners: React.FC = () => {
  const isProjection = useIsViewingInlineProjection();
  const readOnly = useInlineProjectionReadOnly();
  const commitFailure = useUiStore((s) => s.inlineCommitFailure);
  const setCommitFailure = useUiStore((s) => s.setInlineCommitFailure);
  const vscode = useVsCodeApi();

  if (!isProjection) return null;

  const childRun = readOnly?.childRun;
  const openChildRun = childRun
    ? () =>
        navigateToWorkflowAddress(vscode, {
          workflowKey: childRun.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: childRun.runRef,
        })
    : null;

  return (
    <>
      {readOnly && (
        <StatusBanner
          tone={STATUS_BANNER_TONES.WARNING}
          icon="lock"
          aria-label={readOnly.message}
        >
          <span className="mr-2">{readOnly.message}</span>
          {openChildRun && (
            <button
              type="button"
              className={STATUS_BANNER_LINK_CLASS}
              onClick={openChildRun}
            >
              {INLINE_PROJECTION_UI_TEXT.READ_ONLY_CHILD_RUN_LINK}
            </button>
          )}
        </StatusBanner>
      )}
      {commitFailure && (
        <StatusBanner
          tone={STATUS_BANNER_TONES.ERROR}
          icon="warning"
          aria-label={
            INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES[commitFailure.reason]
          }
          action={{
            label: INLINE_PROJECTION_UI_TEXT.COMMIT_FAILURE_DISMISS,
            onClick: () => setCommitFailure(null),
          }}
        >
          {INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES[commitFailure.reason]}
        </StatusBanner>
      )}
    </>
  );
};
