import React from "react";
import { useWorkflowStore } from "@store/workflowStore";
import type { WorkflowExecutionControlsModel } from "@hooks/useWorkflowExecutionControls";
import { HEADER_BUTTON_SIZES } from "@/constants";
import { RerunConfirmModal } from "../shared/RerunConfirmModal";
import { Icon } from "../shared/Icon";

type HeaderButtonSizes =
  (typeof HEADER_BUTTON_SIZES)[keyof typeof HEADER_BUTTON_SIZES];

interface WorkflowExecutionControlsProps {
  model: WorkflowExecutionControlsModel;
  btnSize: HeaderButtonSizes;
  /** Extra classes for every slot button (e.g. a wider minimum in the footer). */
  buttonClassName?: string;
  /**
   * Let the buttons shrink below their width (to the touch-target minimum)
   * when the surrounding layout runs out of room, instead of overflowing it.
   */
  shrinkable?: boolean;
}

const SLOT_ENABLED_CLASSES = [
  "bg-btn-bg text-btn-fg hover:bg-btn-hover",
  "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover",
  "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover",
] as const;
const SLOT_DISABLED_CLASS =
  "bg-btn-secondary-bg text-btn-secondary-fg opacity-50 cursor-not-allowed";

/**
 * The workflow's Run / Pause / Stop button group, plus the Re-run
 * confirmation it can open. Rendered by the header on medium and wide layouts
 * and by `MobileFooterNav` on narrow ones, each from its own
 * `useWorkflowExecutionControls()` model.
 *
 * Every slot acts on `click`, which fires on release and is cancelled when the
 * finger moves, so a swipe that starts on a button (the phone's home gesture
 * from the footer) never triggers it. Keep it that way: never act on
 * `pointerdown`/`touchstart` here.
 */
export const WorkflowExecutionControls: React.FC<
  WorkflowExecutionControlsProps
> = ({ model, btnSize, buttonClassName = "", shrinkable = false }) => {
  const workflowName = useWorkflowStore((s) => s.workflowName);

  return (
    <div
      className={`header-run-controls flex items-center ${shrinkable ? "min-w-0" : "shrink-0"}`}
    >
      <div
        className={`cy-button-group ${btnSize.groupContainer} ${shrinkable ? "min-w-0 shrink" : ""}`}
        role="group"
        aria-label="Workflow execution controls"
      >
        {model.slots.map(({ slot, enabled, title }, index) => (
          <React.Fragment key={index}>
            {index > 0 && <div className="cy-button-group-divider" />}
            <button
              type="button"
              className={`control-button flex h-full self-stretch items-center justify-center ${btnSize.iconButton} ${buttonClassName} rounded-none border-0 transition-colors ${
                slot.emphasized ? "font-bold" : ""
              } ${enabled ? SLOT_ENABLED_CLASSES[index] : SLOT_DISABLED_CLASS}`}
              onClick={() => model.onSlotClick(index as 0 | 1 | 2)}
              // Run stays focusable while disabled so its tooltip still
              // explains why (e.g. external roots awaiting approval).
              {...(index === 0
                ? { "aria-disabled": !enabled }
                : { disabled: !enabled })}
              title={title}
              aria-label={slot.label}
            >
              <Icon
                name={slot.icon}
                className={`${index === 1 && model.isPausing ? "animate-pulse-cancelling" : ""} ${btnSize.icon}`}
              />
            </button>
          </React.Fragment>
        ))}
      </div>
      {model.rerunConfirmOpen && (
        <RerunConfirmModal
          workflowName={workflowName}
          onConfirm={model.confirmRerun}
          onCancel={model.cancelRerun}
        />
      )}
    </div>
  );
};
