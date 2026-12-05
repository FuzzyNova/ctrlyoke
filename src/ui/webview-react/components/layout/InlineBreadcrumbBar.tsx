import React from "react";
import { INLINE_PROJECTION_UI_TEXT } from "@root/types/DashboardConstants";
import { useIsViewingInlineProjection } from "@hooks/useIsViewingInlineProjection";
import { useOpenedTestRun } from "@hooks/useOpenedTestRun";
import { useEditInNewRun } from "@hooks/useEditInNewRun";
import { InlineProjectionBreadcrumb } from "../workflow/InlineProjectionBreadcrumb";
import { TestRunBreadcrumb } from "../workflow/TestRunBreadcrumb";
import { InlineTestRunsMenu } from "../workflow/InlineTestRunsMenu";

/**
 * Where an open inline workflow (a definition or a child run) or an opened
 * Test run sits, as its own row at the top of the header's banner stack:
 * `Workflow › Step 3 › …` with Back. It sits above the status banners so a
 * paused or read-only child shows both, and leaves the header's title slot to
 * the workflow switcher. Inside an inline workflow it also lists that
 * workflow's Test runs.
 */
export const InlineBreadcrumbBar: React.FC = () => {
  const isProjection = useIsViewingInlineProjection();
  const isTestRun = useOpenedTestRun() !== null;
  const editInNewRun = useEditInNewRun();
  if (!isProjection && !isTestRun) return null;
  return (
    <div
      className="cy-no-select flex items-center justify-between gap-2 min-w-0 px-2 py-0.5 text-sm leading-5 bg-sidebar-bg border-b border-panel-border"
      role="region"
      aria-label={INLINE_PROJECTION_UI_TEXT.BREADCRUMB_BAR_LABEL}
    >
      {isProjection ? (
        <>
          <InlineProjectionBreadcrumb className="min-w-0" />
          <div className="flex items-center gap-2 shrink-0">
            {editInNewRun?.runMode && (
              <button
                type="button"
                className="px-2 py-0.5 rounded-sm bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
                title={INLINE_PROJECTION_UI_TEXT.EDIT_IN_NEW_RUN_TITLE}
                onClick={editInNewRun.edit}
              >
                {INLINE_PROJECTION_UI_TEXT.EDIT_IN_NEW_RUN_LABEL}
              </button>
            )}
            <InlineTestRunsMenu />
          </div>
        </>
      ) : (
        <TestRunBreadcrumb className="min-w-0" />
      )}
    </div>
  );
};
