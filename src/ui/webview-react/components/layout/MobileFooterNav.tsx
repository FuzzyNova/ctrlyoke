import React from "react";
import { useUiStore } from "@store/uiStore";
import { useIsSoftKeyboardLikelyOpen } from "@hooks/useIsSoftKeyboardLikelyOpen";
import { useWorkflowExecutionControls } from "@hooks/useWorkflowExecutionControls";
import { HEADER_BUTTON_SIZES } from "@/constants";
import { WorkflowExecutionControls } from "../workflow/WorkflowExecutionControls";
import { Icon } from "../shared/Icon";

interface MobileFooterNavProps {
  onToggleMobileSteps: () => void;
  onToggleMobileWorkflowProps: () => void;
}

const btnSize = HEADER_BUTTON_SIZES.footerNav;

/** Edge-anchored drawer pull: flat against the screen edge, rounded inward. */
const pullClass = (open: boolean, edge: "left" | "right"): string =>
  `control-button flex items-center justify-center ${btnSize.mobileToggleButton} ${
    edge === "left"
      ? "pl-3.5 pr-3 rounded-r-button border-y border-r"
      : "pl-3 pr-3.5 rounded-l-button border-y border-l"
  } border-btn-border transition-colors ${
    open
      ? "cy-contrast-active bg-btn-bg text-btn-fg"
      : "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
  }`;

/**
 * The narrow layout's bottom bar: the Steps drawer pull on the left, the
 * workflow's Run / Pause / Stop in the centre, and the Workflow Properties
 * pull on the right — each on the side its drawer slides in from.
 *
 * It hides while the on-screen keyboard is probably up, so it never sits
 * between the content being typed into and the keyboard. Every button acts on
 * `click` (on release, cancelled by a moving finger), so the phone's swipe-up
 * home gesture can't trigger one.
 */
export const MobileFooterNav: React.FC<MobileFooterNavProps> = ({
  onToggleMobileSteps,
  onToggleMobileWorkflowProps,
}) => {
  const mobileStepsOpen = useUiStore((s) => s.mobileStepsOpen);
  const mobileWorkflowPropsOpen = useUiStore((s) => s.mobileWorkflowPropsOpen);
  const executionControls = useWorkflowExecutionControls();
  const keyboardOpen = useIsSoftKeyboardLikelyOpen();

  return (
    <footer
      className={`mobile-footer-nav cy-no-select grid shrink-0 grid-cols-[1fr_auto_1fr] items-center border-t-2 border-panel-border bg-sidebar-bg py-1.5 ${
        keyboardOpen ? "hidden" : ""
      }`}
      aria-label="Workflow controls"
    >
      <div className="flex items-center justify-start">
        <button
          type="button"
          className={pullClass(mobileStepsOpen, "left")}
          onClick={onToggleMobileSteps}
          title="Steps"
          aria-label="Toggle steps panel"
          aria-pressed={mobileStepsOpen}
        >
          <Icon name="list-ordered" className={btnSize.icon} />
        </button>
      </div>

      <WorkflowExecutionControls
        model={executionControls}
        btnSize={btnSize}
        buttonClassName="w-12"
      />

      <div className="flex items-center justify-end">
        <button
          type="button"
          className={pullClass(mobileWorkflowPropsOpen, "right")}
          onClick={onToggleMobileWorkflowProps}
          title="Workflow Properties"
          aria-label="Toggle workflow properties"
          aria-pressed={mobileWorkflowPropsOpen}
        >
          <Icon name="settings" className={btnSize.icon} />
        </button>
      </div>
    </footer>
  );
};
