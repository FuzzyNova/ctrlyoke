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
import { useWorkflowPropertiesHarnessLabel } from "@hooks/useWorkflowEffectiveHarness";
import { HarnessIcon } from "../shared/HarnessIcon";
import { useStepProgress } from "@hooks/useStepProgress";
import {
  StepProgressCount,
  withStepProgressLabel,
} from "../steps/StepProgressCount";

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
 * These are minimums: a step count too wide for the Steps tab (anything past
 * `3/4` at 54px) grows it into the footer's side column, and `PullTabFace`
 * grows the other tab with it. When the tabs leave too little room on the
 * smallest phones, the Run / Pause / Stop buttons shrink instead.
 */
const PULL_TAB_WIDTH = {
  withoutMenu: 54,
  withMenu: 83,
} as const;

/** Edge-anchored drawer pull: flat against the screen edge, rounded inward. */
const pullClass = (open: boolean, edge: "left" | "right"): string =>
  `control-button flex items-center justify-center px-1.5 ${btnSize.mobileToggleButton} ${
    edge === "left"
      ? "rounded-r-button border-y border-r"
      : "rounded-l-button border-y border-l"
  } border-btn-border transition-colors ${
    open
      ? "cy-contrast-active bg-btn-bg text-btn-fg"
      : "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
  }`;

/**
 * The Workflow Properties tab's content, laid over an invisible copy of the
 * Steps tab's content in one grid cell, so it grows with the step count and
 * the pair stays symmetrical without measuring anything. Only this side needs
 * it: its own icons always fit within the tabs' minimum width.
 */
const PullTabFace: React.FC<{
  face: React.ReactNode;
  mirror: React.ReactNode;
}> = ({ face, mirror }) => (
  <span className="grid place-items-center">
    <span className="col-start-1 row-start-1 flex items-center">{face}</span>
    <span
      aria-hidden="true"
      data-pull-tab-mirror
      className="invisible col-start-1 row-start-1 flex items-center"
    >
      {mirror}
    </span>
  </span>
);

/**
 * The narrow layout's bottom bar: the Steps drawer pull on the left, the
 * workflow's Run / Pause / Stop in the centre, and the Workflow Properties
 * pull on the right — each on the side its drawer slides in from. Each pull
 * carries a glance of what its drawer holds: the Steps pull shows the step
 * count (which bumps when a queued prompt lands in the hidden list), the
 * Workflow Properties pull the effective harness.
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
  const { harness: effectiveHarness, label: workflowPropsLabel } =
    useWorkflowPropertiesHarnessLabel();
  const executionControls = useWorkflowExecutionControls();
  const stepProgress = useStepProgress();
  const keyboardOpen = useIsSoftKeyboardLikelyOpen();
  const [footerRef, hasNoMenuRoom] = useElementNarrow(
    EDITOR_FOOTER_SMALL_WIDTH
  );
  const pullTabWidth = {
    minWidth: hasNoMenuRoom
      ? PULL_TAB_WIDTH.withoutMenu
      : PULL_TAB_WIDTH.withMenu,
  };
  const stepsFace = (
    <span className="flex items-center gap-1">
      <Icon name="list-ordered" className={btnSize.icon} />
      <StepProgressCount progress={stepProgress} layout="inline" />
    </span>
  );
  const workflowPropsFace = (
    <span className="flex items-center">
      <Icon name="settings" className={btnSize.icon} />
      <HarnessIcon harnessId={effectiveHarness} size={16} />
    </span>
  );

  return (
    <footer
      ref={footerRef}
      className={`mobile-footer-nav cy-no-select grid shrink-0 grid-cols-[1fr_minmax(0,auto)_1fr] items-end border-t-2 border-panel-border bg-app-bar-bg pt-3 ${
        keyboardOpen ? "hidden" : ""
      }`}
      aria-label="Workflow controls"
    >
      <div className="flex items-center justify-start">
        <button
          type="button"
          className={pullClass(mobileStepsOpen, "left")}
          style={pullTabWidth}
          onClick={onToggleMobileSteps}
          title={withPanelShortcutHint(
            withStepProgressLabel("Steps", stepProgress),
            PANEL_SHORTCUT_TARGETS.STEPS
          )}
          aria-label={withStepProgressLabel("Toggle steps panel", stepProgress)}
          aria-pressed={mobileStepsOpen}
        >
          {stepsFace}
        </button>
      </div>

      <WorkflowExecutionControls
        model={executionControls}
        btnSize={btnSize}
        buttonClassName="w-13"
        shrinkable
      />

      <div className="flex items-center justify-end">
        <button
          type="button"
          className={pullClass(mobileWorkflowPropsOpen, "right")}
          style={pullTabWidth}
          onClick={onToggleMobileWorkflowProps}
          title={withPanelShortcutHint(
            workflowPropsLabel,
            PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES
          )}
          aria-label={workflowPropsLabel}
          aria-pressed={mobileWorkflowPropsOpen}
        >
          <PullTabFace face={workflowPropsFace} mirror={stepsFace} />
        </button>
      </div>
    </footer>
  );
};
