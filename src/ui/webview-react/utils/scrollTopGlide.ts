import {
  OUTPUT_AUTOSCROLL_GLIDE_CURVE,
  OUTPUT_AUTOSCROLL_GLIDE_DURATION_MS,
  type CubicBezierCurve,
  prefersReducedMotion,
  resolveAutoscrollGlideCurve,
  sampleAutoscrollGlide,
} from "./outputMotion";

interface RunningGlide {
  targetScrollTop: number;
  /** Signed distance from the starting `scrollTop` to the target. */
  distancePx: number;
  curve: CubicBezierCurve;
  startedAt: number;
}

/**
 * Animates a container's `scrollTop`, for a list that scrolls itself.
 *
 * It is used instead of `scrollTo({ behavior: "smooth" })` because the caller
 * has to tell its own scroll events from the user's, which needs every
 * position written, and because a new target must carry on at the current
 * speed instead of starting again from rest.
 *
 * Not for the output pane, whose `scrollTop` belongs to its anchor lock.
 */
export class ScrollTopGlide {
  private running: RunningGlide | null = null;
  private frame: number | null = null;
  private lastWritten: number | null = null;

  /**
   * @param onInterrupted Called when something else moved the container during
   * a glide (scroll anchoring, a clamp, momentum), which ends the glide.
   */
  constructor(
    private readonly container: HTMLElement,
    private readonly onInterrupted: () => void
  ) {}

  /** Where the container is, or will be once the running glide ends. */
  get restingScrollTop(): number {
    return this.running?.targetScrollTop ?? this.container.scrollTop;
  }

  /** The last position written, as the browser stored it. */
  get lastWrittenScrollTop(): number | null {
    return this.lastWritten;
  }

  /** Whether a glide is running and the container is where it was put. */
  isMoving(): boolean {
    return this.running !== null && !this.wasMovedElsewhere();
  }

  /** @param now The timestamp of the animation frame calling this. */
  glideTo(targetScrollTop: number, now: number): void {
    if (prefersReducedMotion()) {
      this.jumpTo(targetScrollTop);
      return;
    }
    const speedPx = this.running ? this.sample(this.running, now).speedPx : 0;
    const distancePx = targetScrollTop - this.container.scrollTop;
    this.lastWritten = this.container.scrollTop;
    this.running = {
      targetScrollTop,
      distancePx,
      // A speed away from the new target is negative here: start from rest.
      curve:
        distancePx === 0
          ? OUTPUT_AUTOSCROLL_GLIDE_CURVE
          : resolveAutoscrollGlideCurve(
              speedPx * Math.sign(distancePx),
              Math.abs(distancePx)
            ),
      startedAt: now,
    };
    this.frame ??= requestAnimationFrame(this.step);
  }

  jumpTo(scrollTop: number): void {
    this.cancel();
    this.write(scrollTop);
  }

  /** Leaves the container where it is. */
  cancel(): void {
    this.running = null;
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }

  private readonly step = (now: number): void => {
    this.frame = null;
    const { running } = this;
    if (!running) return;
    if (this.wasMovedElsewhere()) {
      this.running = null;
      this.onInterrupted();
      return;
    }
    if (now - running.startedAt >= OUTPUT_AUTOSCROLL_GLIDE_DURATION_MS) {
      this.running = null;
      this.write(running.targetScrollTop);
      return;
    }
    this.write(
      running.targetScrollTop - this.sample(running, now).remainingOffsetPx
    );
    this.frame = requestAnimationFrame(this.step);
  };

  private sample({ distancePx, curve, startedAt }: RunningGlide, now: number) {
    return sampleAutoscrollGlide(
      distancePx,
      curve,
      (now - startedAt) / OUTPUT_AUTOSCROLL_GLIDE_DURATION_MS
    );
  }

  private wasMovedElsewhere(): boolean {
    return (
      this.lastWritten !== null &&
      Math.abs(this.container.scrollTop - this.lastWritten) >= 1
    );
  }

  private write(scrollTop: number): void {
    this.container.scrollTop = scrollTop;
    this.lastWritten = this.container.scrollTop;
  }
}
