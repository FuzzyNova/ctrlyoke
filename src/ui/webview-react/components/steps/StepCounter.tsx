import React from "react";
import { useWorkflowStore } from "@store/workflowStore";
import { useStepProgress } from "@hooks/index";
import { STEP_STATUS } from "@/types/messages";
import { useEditorStore, useMultiSelectionCount } from "@store/editorStore";
import { Icon } from "@components/shared/Icon";

interface StepCounterProps {
  className?: string;
  narrow?: boolean;
}

export const StepCounter: React.FC<StepCounterProps> = ({
  className = "",
  narrow = false,
}) => {
  const stepCount = useWorkflowStore((state) => state.steps.length);
  const {
    total: totalSteps,
    completed: completedCount,
    isActive,
    statusCounts,
  } = useStepProgress();
  const selectedCount = useMultiSelectionCount();

  if (stepCount === 0) return null;

  if (selectedCount > 1) {
    return (
      <div
        className={`flex items-center gap-2 h-[22px] px-2 shrink-0 text-xs text-description-fg border-b border-panel-border ${className}`}
      >
        <span>{selectedCount} selected</span>
        <button
          type="button"
          className="text-link-fg hover:underline"
          onClick={() => useEditorStore.getState().clearMultiSelection()}
        >
          Clear
        </button>
      </div>
    );
  }

  const tooltipParts = [
    `Completed: ${statusCounts[STEP_STATUS.COMPLETED]}`,
    `Failed: ${statusCounts[STEP_STATUS.FAILED]}`,
    `Skipped: ${statusCounts[STEP_STATUS.SKIPPED]}`,
    `No turn started: ${statusCounts[STEP_STATUS.NO_TURN_STARTED]}`,
    `Cancelled: ${statusCounts[STEP_STATUS.CANCELLED]}`,
    `Running: ${statusCounts[STEP_STATUS.RUNNING]}`,
    `Sent: ${statusCounts[STEP_STATUS.SENT]}`,
    `Pending: ${statusCounts[STEP_STATUS.PENDING]}`,
  ];
  const tooltip = tooltipParts.join(" | ");

  const chips = [
    {
      icon: "check",
      text: isActive
        ? `${completedCount}/${totalSteps} done`
        : `${totalSteps} ${totalSteps === 1 ? "step" : "steps"}`,
      compact: isActive ? `${completedCount}/${totalSteps}` : `${totalSteps}`,
    },
    {
      icon: "loading",
      text: `Running ${statusCounts[STEP_STATUS.RUNNING]}`,
      compact: `${statusCounts[STEP_STATUS.RUNNING]}`,
      count: statusCounts[STEP_STATUS.RUNNING],
    },
    {
      icon: "error",
      text: `Failed ${statusCounts[STEP_STATUS.FAILED]}`,
      compact: `${statusCounts[STEP_STATUS.FAILED]}`,
      count: statusCounts[STEP_STATUS.FAILED],
    },
    {
      icon: "debug-step-over",
      text: `Skipped ${statusCounts[STEP_STATUS.SKIPPED]}`,
      compact: `${statusCounts[STEP_STATUS.SKIPPED]}`,
      count: statusCounts[STEP_STATUS.SKIPPED],
    },
  ];

  return (
    <div
      aria-label="Step status"
      className={`flex items-center gap-2 h-[22px] px-2 shrink-0 text-xs text-description-fg border-b border-panel-border ${className}`}
      title={tooltip}
    >
      {chips
        .filter((chip) => chip.count === undefined || chip.count > 0)
        .map((chip) => (
          <span
            key={chip.icon}
            className="flex items-center gap-1"
            aria-label={chip.text}
          >
            <Icon name={chip.icon} className="text-xs" />
            {narrow ? chip.compact : chip.text}
          </span>
        ))}
    </div>
  );
};
