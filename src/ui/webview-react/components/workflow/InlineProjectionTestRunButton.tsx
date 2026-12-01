import React from "react";
import {
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { useIsMobile } from "@hooks/useMediaQuery";
import { useUiStore } from "@store/uiStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { HEADER_BUTTON_SIZES } from "../../constants";
import { Icon } from "../shared/Icon";
import { InlineTestRunsMenu } from "./InlineTestRunsMenu";

/**
 * Why Test run cannot start now, or null when it can. The host re-checks every
 * one of these (it tests only what the parent has committed, at the revision
 * sent), so this only keeps the dashboard from offering what would be refused.
 */
function useTestRunDisabledReason(): string | null {
  const top = useUiStore((s) => s.inlineFrames[s.inlineFrames.length - 1]);
  const readOnly = useUiStore((s) => s.inlineProjectionReadOnly);
  const commitFailed = useUiStore((s) => s.inlineCommitFailure !== null);
  const switching = useUiStore((s) => s.pendingRunViewRequestId !== null);
  const revision = useUiStore((s) => s.displayedDefinitionRevision);
  const launching = useInlineTestRunStore((s) => s.launching);
  const { TEST_RUN_DISABLED_UNCOMMITTED: uncommitted } =
    INLINE_PROJECTION_UI_TEXT;
  if (!top || !top.committed || !top.address || revision === null) {
    return uncommitted;
  }
  if (readOnly) return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_READ_ONLY;
  // A refused commit leaves the parent behind the editor until the host's reload lands.
  if (commitFailed || switching) {
    return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_IN_FLIGHT;
  }
  if (launching) return INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_STARTING;
  return null;
}

/**
 * The header's only execution control inside an inline projection: **Test
 * run**. Run, Pause and Stop are hidden there because the host refuses them
 * (the projection is neither a draft nor a run). It tests the version the
 * parent has committed, so it stays off while the frame is uncommitted,
 * read-only, or waiting on a commit.
 */
export const InlineProjectionTestRunButton: React.FC = () => {
  const isMobile = useIsMobile();
  const btnSize = isMobile
    ? HEADER_BUTTON_SIZES.touch
    : HEADER_BUTTON_SIZES.default;
  const disabledReason = useTestRunDisabledReason();
  const disabled = disabledReason !== null;

  const start = React.useCallback(() => {
    const ui = useUiStore.getState();
    const top = ui.inlineFrames[ui.inlineFrames.length - 1];
    const address = top?.address;
    const revision = ui.displayedDefinitionRevision;
    if (
      !top ||
      !address ||
      address.kind !== WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    ) {
      return;
    }
    if (!top.committed || revision === null) return;
    useInlineTestRunStore.getState().launch(
      { address, expectedDefinitionRevision: revision },
      ui.inlineFrames.map((frame) => frame.label)
    );
  }, []);

  return (
    <div className="header-run-controls flex items-center shrink-0">
      <div
        className={`cy-button-group ${btnSize.groupContainer}`}
        role="group"
        aria-label="Workflow execution controls"
      >
        <button
          type="button"
          className={`control-button flex h-full self-stretch items-center justify-center gap-1.5 ${btnSize.iconButton} rounded-none border-0 bg-btn-bg text-btn-fg transition-colors ${
            disabled ? "opacity-50 cursor-not-allowed" : "hover:bg-btn-hover"
          }`}
          disabled={disabled}
          onClick={start}
          title={disabledReason ?? INLINE_PROJECTION_UI_TEXT.TEST_RUN_TOOLTIP}
          aria-label={INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL}
        >
          <Icon name={INLINE_TEST_RUN_ICON} className={btnSize.icon} />
          <span className="hidden sm:inline">
            {INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL}
          </span>
        </button>
        <div className="cy-button-group-divider" />
        <InlineTestRunsMenu btnSize={btnSize} />
      </div>
    </div>
  );
};
