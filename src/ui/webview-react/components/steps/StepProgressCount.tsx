import React from "react";
import { useStepTotalIncreaseCount, type StepProgress } from "@hooks/index";
import { formatCompactTokenMagnitude } from "@root/utils/CompactMagnitude";
import {
  COUNT_LAYOUTS,
  type CountLayout,
} from "@root/types/DashboardConstants";

/**
 * The plain-language reading of a step counter, for accessible names and
 * tooltips: "3 of 5 done" while a run is active, "5 steps" otherwise, plus
 * how many failed.
 */
export function describeStepProgress({
  total,
  completed,
  failed,
  isActive,
}: StepProgress): string {
  const base = isActive
    ? `${completed} of ${total} done`
    : `${total} ${total === 1 ? "step" : "steps"}`;
  return failed > 0 ? `${base}, ${failed} failed` : base;
}

/**
 * A label for a control that shows a `StepProgressCount`, with the count's
 * reading appended ("Steps, 3 of 5 done"); the bare label with no steps.
 */
export function withStepProgressLabel(
  label: string,
  progress: StepProgress
): string {
  return progress.total > 0
    ? `${label}, ${describeStepProgress(progress)}`
    : label;
}

export type StepProgressCountLayout = CountLayout;

/**
 * A step count as the pull tab and rail show it: exact up to 999, then compact
 * and rounded down, so it never reads further along than it is (`1.5K`, `12K`,
 * `9.9M`). Three digits at most either way, so `128/250` is as wide as any
 * larger count, and the exact numbers stay in the host's label.
 */
export function formatStepProgressCount(count: number): string {
  return formatCompactTokenMagnitude(count, {
    rounding: "down",
    decimalsBelowTenOnly: true,
    trimTrailingZero: true,
    uppercaseSuffix: true,
  });
}

interface StepProgressCountProps {
  /** From `useStepProgress`, which the host also reads for its label. */
  progress: StepProgress;
  /**
   * `inline` reads `3/5` on one line, beside the narrow layout's Steps pull
   * tab icon; `stacked` puts the completed count over the total, one number
   * wide, for the 32px collapsed steps rail.
   */
  layout: StepProgressCountLayout;
  /**
   * `inherit` takes the host control's color (a button's foreground);
   * `muted` uses the description color beside muted icons. Either gives way to
   * the error color once a step has failed.
   */
  tone?: "inherit" | "muted";
  className?: string;
}

/**
 * A compact step counter for surfaces that hide the step list: completed over
 * total while a run is active, and just the total otherwise (the same rule as
 * the Steps panel header), in the error color once any step has failed. The
 * number
 * bumps whenever a step is added, so a prompt queued from the composer visibly
 * lands somewhere even though its chip or row is out of sight.
 *
 * Decorative to assistive tech: the control it sits in carries the reading in
 * its accessible name instead (`withStepProgressLabel`).
 */
export const StepProgressCount: React.FC<StepProgressCountProps> = ({
  progress,
  layout,
  tone = "inherit",
  className = "",
}) => {
  const increaseCount = useStepTotalIncreaseCount(progress.total);
  if (progress.total === 0) return null;

  const color =
    progress.failed > 0
      ? "text-error-fg"
      : tone === "muted"
        ? "text-description-fg"
        : "";
  const bump = increaseCount > 0 ? "animate-count-bump" : "";
  return (
    <span
      // Remounting on each increase restarts the animation.
      key={increaseCount}
      aria-hidden="true"
      data-testid="step-progress-count"
      data-bump={increaseCount > 0 ? increaseCount : undefined}
      data-failed={progress.failed > 0 ? "true" : undefined}
      className={[
        "inline-flex items-center select-none font-semibold leading-none tabular-nums",
        layout === COUNT_LAYOUTS.STACKED ? "flex-col text-xxs" : "text-xs",
        color,
        bump,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {layout === COUNT_LAYOUTS.STACKED ? (
        <>
          {progress.isActive && (
            <>
              <span>{formatStepProgressCount(progress.completed)}</span>
              <span className="my-px h-px w-full min-w-2.5 bg-current opacity-60" />
            </>
          )}
          <span>{formatStepProgressCount(progress.total)}</span>
        </>
      ) : progress.isActive ? (
        `${formatStepProgressCount(progress.completed)}/${formatStepProgressCount(progress.total)}`
      ) : (
        formatStepProgressCount(progress.total)
      )}
    </span>
  );
};
