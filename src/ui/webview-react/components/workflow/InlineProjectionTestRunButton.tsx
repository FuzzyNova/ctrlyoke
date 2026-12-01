import React from "react";
import { INLINE_PROJECTION_UI_TEXT } from "@root/types/DashboardConstants";
import { useIsMobile } from "@hooks/useMediaQuery";
import { HEADER_BUTTON_SIZES } from "../../constants";
import { Icon } from "../shared/Icon";

/**
 * The header's only execution control inside an inline projection: a disabled
 * **Test run**. Run, Pause and Stop are hidden there because the host refuses
 * them (the projection is neither a draft nor a run); Test run itself ships in
 * a later round, so the button only says so.
 */
export const InlineProjectionTestRunButton: React.FC = () => {
  const isMobile = useIsMobile();
  const btnSize = isMobile
    ? HEADER_BUTTON_SIZES.touch
    : HEADER_BUTTON_SIZES.default;
  return (
    <div className="header-run-controls flex items-center shrink-0">
      <div
        className={`cy-button-group ${btnSize.groupContainer}`}
        role="group"
        aria-label="Workflow execution controls"
      >
        <button
          type="button"
          className={`control-button flex h-full self-stretch items-center justify-center gap-1.5 ${btnSize.iconButton} rounded-none border-0 bg-btn-secondary-bg text-btn-secondary-fg opacity-50 cursor-not-allowed`}
          disabled
          title={INLINE_PROJECTION_UI_TEXT.TEST_RUN_PLACEHOLDER_TOOLTIP}
          aria-label={INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL}
        >
          <Icon name="beaker" className={btnSize.icon} />
          <span className="hidden sm:inline">
            {INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL}
          </span>
        </button>
      </div>
    </div>
  );
};
