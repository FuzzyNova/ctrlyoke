import React from "react";
import {
  INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES,
  INLINE_PROJECTION_UI_TEXT,
} from "@root/types/DashboardConstants";
import {
  useInlineProjectionReadOnly,
  useIsEditableRunModeFrame,
  useIsViewingInlineProjection,
} from "@hooks/useIsViewingInlineProjection";
import { useEditInNewRun } from "@hooks/useEditInNewRun";
import { useUiStore } from "@store/uiStore";
import { topInlineFrame } from "@utils/viewAddress";
import { StatusBanner, STATUS_BANNER_TONES } from "../shared/StatusBanner";

/**
 * The two banners an open inline projection can show (design §3):
 *
 * - **Read-only**, when the wrapper step has started in its parent run. The
 *   host's own reason is shown, with **Edit in a new run** when the frame hangs
 *   from a run. A level whose step launched a child opens in run mode, so the
 *   banner needs no link to it.
 * - **Parent continued**, on a joined child's editable run-mode frame whose
 *   attempt the parent has already settled (the host marks the frame): a
 *   follow-up changes the step's definition for the parent's next run, not what
 *   the parent used. Never while the parent step still waits on the child.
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
  const editInNewRun = useEditInNewRun();
  const editableRunMode = useIsEditableRunModeFrame();
  const parentContinued = useUiStore(
    (s) => topInlineFrame(s)?.parentContinued === true
  );

  if (!isProjection) return null;

  return (
    <>
      {readOnly && (
        <StatusBanner
          tone={STATUS_BANNER_TONES.WARNING}
          icon="lock"
          aria-label={readOnly.message}
          // A run-mode frame offers it in the breadcrumb bar instead.
          action={
            editInNewRun && !editInNewRun.runMode
              ? {
                  label: INLINE_PROJECTION_UI_TEXT.EDIT_IN_NEW_RUN_LABEL,
                  title: INLINE_PROJECTION_UI_TEXT.EDIT_IN_NEW_RUN_TITLE,
                  onClick: editInNewRun.edit,
                }
              : undefined
          }
        >
          <span className="mr-2">{readOnly.message}</span>
        </StatusBanner>
      )}
      {editableRunMode && parentContinued && (
        <StatusBanner
          tone={STATUS_BANNER_TONES.INFO}
          icon="info"
          aria-label={INLINE_PROJECTION_UI_TEXT.PARENT_CONTINUED_NOTE}
        >
          {INLINE_PROJECTION_UI_TEXT.PARENT_CONTINUED_NOTE}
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
