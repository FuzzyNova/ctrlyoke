import React from "react";
import { useStepTotalIncreaseCount, type StepProgress } from "@hooks/index";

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

interface StepProgressCountProps {
  /** From `useStepProgress`, which the host also reads for its label. */
  progress: StepProgress;
  /**
   * `inline` reads `3/5` on one line (the narrow layout's Steps pull tab);
   * `stacked` puts the completed count over the total, which stays narrow at
   * any count (the collapsed steps rail's header).
   */
  layout: "inline" | "stacked";
  /**
   * `inherit` takes the host control's color (a button's foreground);
   * `muted` uses the description color beside muted icons. Either gives way to
   * the error color once a step has failed.
   */
  tone?: "inherit" | "muted";
  className?: string;
}

/**
 * A compact step counter for surfaces that hide the step list: `completed/total`
 * while a run is active and just the total otherwise (the same rule as the
 * Steps panel header), in the error color once any step has failed. The number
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
        "inline-flex select-none font-semibold leading-none tabular-nums",
        layout === "stacked"
          ? "flex-col items-center text-xxs"
          : "items-center text-xs",
        color,
        bump,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {progress.isActive ? (
        layout === "stacked" ? (
          <>
            <span>{progress.completed}</span>
            <span className="my-px h-px w-full min-w-2.5 bg-current opacity-60" />
            <span>{progress.total}</span>
          </>
        ) : (
          `${progress.completed}/${progress.total}`
        )
      ) : (
        progress.total
      )}
    </span>
  );
};
