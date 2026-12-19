import React from "react";
import { useUiStore } from "@store/uiStore";
import { useIsSoftKeyboardLikelyOpen } from "@hooks/useIsSoftKeyboardLikelyOpen";
import { useWorkflowExecutionControls } from "@hooks/useWorkflowExecutionControls";
import { HEADER_BUTTON_SIZES } from "@/constants";
import { WorkflowExecutionControls } from "../workflow/WorkflowExecutionControls";
import { useElementNarrow } from "@hooks/useElementNarrow";
import { Icon } from "../shared/Icon";
import { withPanelShortcutHint } from "@utils/platform";
import { PANEL_SHORTCUT_TARGETS } from "@root/types/DashboardConstants";
import { EDITOR_FOOTER_SMALL_WIDTH } from "../editor/EditorFooter";
import { useWorkflowEffectiveHarness } from "@hooks/useWorkflowEffectiveHarness";
import { HarnessIcon } from "../shared/HarnessIcon";
import { HARNESS_DISPLAY_NAMES } from "../shared/HarnessDropdown";

interface MobileFooterNavProps {
  onToggleMobileSteps: () => void;
  onToggleMobileWorkflowProps: () => void;
}

const btnSize = HEADER_BUTTON_SIZES.footerNav;

/**
 * Widths (px) of the edge pull tabs. The right tab's inner edge lines up with
 * the left edge of the editor footer's Run button above it (the left tab just
 * matches it): the footer's 12px gutter plus the Run split button's border box.
 * Run is its 40px main button between 1px borders, and with the chevron
 * (shown at `EDITOR_FOOTER_SMALL_WIDTH` and wider) also a 1px divider and the
 * 28px menu button. Re-measure if the Run button's padding or icon changes.
 */
const PULL_TAB_WIDTH = {
  withoutMenu: 54,
  withMenu: 83,
} as const;

/** Edge-anchored drawer pull: flat against the screen edge, rounded inward. */
const pullClass = (open: boolean, edge: "left" | "right"): string =>
  `control-button flex items-center justify-center ${btnSize.mobileToggleButton} ${
    edge === "left"
      ? "rounded-r-button border-y border-r"
      : "rounded-l-button border-y border-l"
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
 * The buttons sit on the bar's bottom edge, and the top padding keeps a wider
 * gap from the editor footer's pickers above, so a tap aimed at one row
 * doesn't land on the other.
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
  const effectiveHarness = useWorkflowEffectiveHarness();
  const harnessName = HARNESS_DISPLAY_NAMES[effectiveHarness] ?? effectiveHarness;
  const executionControls = useWorkflowExecutionControls();
  const keyboardOpen = useIsSoftKeyboardLikelyOpen();
  const [footerRef, hasNoMenuRoom] = useElementNarrow(
    EDITOR_FOOTER_SMALL_WIDTH
  );
  const pullWidth = {
    width: hasNoMenuRoom ? PULL_TAB_WIDTH.withoutMenu : PULL_TAB_WIDTH.withMenu,
  };

  return (
    <footer
      ref={footerRef}
      className={`mobile-footer-nav cy-no-select grid shrink-0 grid-cols-[1fr_auto_1fr] items-end border-t-2 border-panel-border bg-app-bar-bg pt-3 ${
        keyboardOpen ? "hidden" : ""
      }`}
      aria-label="Workflow controls"
    >
      <div className="flex items-center justify-start">
        <button
          type="button"
          className={pullClass(mobileStepsOpen, "left")}
          style={pullWidth}
          onClick={onToggleMobileSteps}
          title={withPanelShortcutHint("Steps", PANEL_SHORTCUT_TARGETS.STEPS)}
          aria-label="Toggle steps panel"
          aria-pressed={mobileStepsOpen}
        >
          <Icon name="list-ordered" className={btnSize.icon} />
        </button>
      </div>

      <WorkflowExecutionControls
        model={executionControls}
        btnSize={btnSize}
        buttonClassName="w-13"
      />

      <div className="flex items-center justify-end">
        <button
          type="button"
          className={pullClass(mobileWorkflowPropsOpen, "right")}
          style={pullWidth}
          onClick={onToggleMobileWorkflowProps}
          title={`Workflow Properties: ${harnessName}`}
          aria-label={`Workflow Properties: ${harnessName}`}
          aria-pressed={mobileWorkflowPropsOpen}
        >
          <Icon name="settings" className={btnSize.icon} />
          <HarnessIcon harnessId={effectiveHarness} size={16} />
        </button>
      </div>
    </footer>
  );
};
