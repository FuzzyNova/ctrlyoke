import type { MouseEvent } from "react";
import { formatFinalPassLabel } from "@root/utils/FinalStepLabels";
import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { getTargetKey } from "@utils/outputProjection";
import { formatClockDuration } from "@utils/time";
import { Icon } from "../shared/Icon";
import { InOutputViewBar } from "./InOutputView";

export interface FinalPassDividerProps {
  loopIndex: number;
  durationSeconds?: number;
  iconClass: string;
  stepColor?: string;
  onSelect: (loopIndex: number) => void;
}

export function FinalPassDivider({
  loopIndex,
  durationSeconds,
  iconClass,
  stepColor,
  onSelect,
}: FinalPassDividerProps) {
  const inView = useUiStore((state) =>
    state.outputInViewTargetKeys.includes(
      getTargetKey({ kind: FINAL_STEP_PHASES.FINAL_STEP, index: loopIndex })
    )
  );
  const stopContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <button
      type="button"
      aria-label={formatFinalPassLabel(loopIndex + 1)}
      className="relative flex min-h-(--cy-step-attempt-row-height) w-full items-center gap-1.5 overflow-hidden border-b border-panel-border px-2 text-left text-xxs text-muted-foreground hover:bg-list-hover-bg"
      onClick={() => onSelect(loopIndex)}
      onContextMenu={stopContextMenu}
      onPointerDown={(event) => {
        if (event.button === 2) stopContextMenu(event);
      }}
      data-final-pass-divider={loopIndex}
    >
      {stepColor && (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 left-0 w-[2px]"
          style={{ backgroundColor: stepColor }}
        />
      )}
      {/* Just inside the identity bar, as in the footer. */}
      {inView && <InOutputViewBar className="left-[2px] w-[3px]" />}
      <Icon name={iconClass} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {formatFinalPassLabel(loopIndex + 1)}
      </span>
      {durationSeconds !== undefined && (
        <span className="shrink-0 text-muted-foreground">
          {formatClockDuration(durationSeconds * 1000)}
        </span>
      )}
    </button>
  );
}
