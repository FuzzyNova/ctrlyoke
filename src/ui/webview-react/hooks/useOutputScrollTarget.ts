import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import {
  areOutputScrollTargetsEqual,
  type OutputScrollTarget,
} from "@store/uiStore";
import {
  OUTPUT_ROW_CONTAINER_SELECTOR,
  captureViewportRowAnchor,
  findRenderedRowElementByKey,
} from "@utils/outputDom";
import {
  getTargetKey,
  type OutputMessageTarget,
} from "@utils/outputProjection";
import {
  getAutoscrollReleaseThresholdPx,
  getDistanceFromBottomPx,
  resolveDeferredScrollTargetApplyDelayMs,
} from "@utils/outputAutoscroll";
import { clamp } from "@utils/number";
import {
  childOutputKeyPrefix,
  filteredRunRowKey,
  getAttemptRowKeyBase,
} from "@utils/outputRows";
import {
  eventKeyOfHiddenStub,
  hiddenEventStubKey,
  outputEventKey,
} from "@utils/hiddenEventKeys";
import {
  isProfilingEnabled,
  logProfilerEvent,
} from "@utils/performanceProfiler";
import { WebviewLog } from "@utils/logger";
import {
  OUTPUT_ROW_KINDS,
  OUTPUT_SCROLL_ANCHOR_MODES,
  OUTPUT_SCROLL_APPLY_PHASES,
  OUTPUT_SCROLL_TARGET_KINDS,
  type OutputRowKind,
} from "@root/types/DashboardConstants";

interface OutputRowLayoutModel {
  rowStartsByKey: Map<string, number>;
  totalSize: number;
}

interface RowMeasurement {
  key: string | number | bigint;
  start: number;
}

interface RowVirtualizerLike {
  measurementsCache: Array<RowMeasurement | null | undefined>;
}

interface ResolvedScrollTop {
  top: number;
  resolved: boolean;
  /**
   * Where the anchor row actually sits in the viewport right now, when it was
   * resolved from live DOM geometry. Diagnostic only: comparing successive
   * values tells whether a correction is compensating movement the browser
   * already painted (`observedOffsetPx` changed by the same amount we are about
   * to apply, so the net effect is invisible) or introducing movement of its
   * own (`observedOffsetPx` unchanged, so the correction *is* the jump).
   */
  observedOffsetPx?: number;
}

interface UseOutputScrollTargetInput {
  applyScrollTargetRef: RefObject<
    (
      phase: string,
      options?: { force?: boolean }
    ) => {
      resolved: boolean;
      appliedDelta: number;
    }
  >;
  autoscrollEnabledRef: RefObject<boolean>;
  commitScrollTargetFromViewportRef: RefObject<(reason: string) => void>;
  defaultTarget: OutputScrollTarget;
  isProgrammaticScrollRef: RefObject<boolean>;
  lastProgrammaticScrollTopRef: RefObject<number | null>;
  lastScrollEventAtRef: RefObject<number | null>;
  lastScrollTopRef: RefObject<number | null>;
  lastUserScrollInputAtRef: RefObject<number | null>;
  outputOverscanRef: RefObject<number>;
  outputRef: RefObject<HTMLDivElement | null>;
  pendingNavigationRef: RefObject<unknown | null>;
  rowLayout: OutputRowLayoutModel;
  rowVirtualizer: RowVirtualizerLike;
  rows?: readonly OutputScrollRow[];
  rowsRef: RefObject<readonly { key: string }[]>;
  restoreTrigger: string;
  savedOutputScrollTarget: OutputScrollTarget | undefined;
  scrollTargetRef: RefObject<OutputScrollTarget>;
  setOutputScrollTarget: (
    workflowId: string,
    target: OutputScrollTarget
  ) => void;
  workflowScrollTargetId: string;
  /**
   * Whether the displayed output can grow. When it starts to (a step appended
   * to a completed run, a resume), a pane at or near the bottom follows it again.
   */
  isOutputLive?: boolean;
  bottomThresholdPx: number;
  commitMaxRetries: number;
  layoutApplyTrigger: string;
  userScrollInputGraceMs: number;
  /** Called after each scrollTop write, with the delta it moved the pane. */
  onScrollTopWritten?: (
    phase: string,
    target: OutputScrollTarget,
    appliedDeltaPx: number
  ) => void;
  /**
   * Ends any visual scroll motion before row geometry is read. Client rects
   * include an in-flight glide's translation, so every rect read outside a
   * pinned-bottom apply must run after this.
   */
  settleScrollMotion?: () => void;
}

interface OutputScrollRow {
  key: string;
  rowKind: OutputRowKind;
  target: OutputMessageTarget;
  runIndex?: number;
  attemptIndex?: number;
  /** A hidden row's attempt, and its label when the step has several. */
  attemptKey?: string;
  attemptLabel?: string;
}

/**
 * The hidden row that now stands for a removed anchor row: the one of the
 * anchor's attempt, else the single row of a step hidden as a whole. A hidden
 * row of another attempt is never a stand-in for an anchor that names its own.
 */
function findHiddenPlaceholder(
  rows: readonly OutputScrollRow[],
  anchor: OutputScrollRow
): OutputScrollRow | undefined {
  const targetKey = getTargetKey(anchor.target);
  const hiddenRows = rows.filter(
    (row) =>
      row.rowKind === OUTPUT_ROW_KINDS.STEP_HIDDEN &&
      getTargetKey(row.target) === targetKey
  );
  if (hiddenRows.length === 0) return undefined;

  const namedKey =
    anchor.attemptKey ??
    (anchor.runIndex === undefined || anchor.attemptIndex === undefined
      ? undefined
      : getAttemptRowKeyBase(
          targetKey,
          anchor.runIndex,
          anchor.attemptIndex,
          undefined
        ));
  // Row keys start with their attempt's key, a child attempt's rows included.
  const ofAnchor = hiddenRows.find(
    ({ attemptKey }) =>
      attemptKey !== undefined &&
      (attemptKey === namedKey ||
        anchor.key === attemptKey ||
        anchor.key.startsWith(`${attemptKey}:`))
  );
  if (ofAnchor) return ofAnchor;
  const namesAttempt =
    namedKey !== undefined ||
    anchor.key.startsWith(childOutputKeyPrefix(targetKey));
  return hiddenRows.find((row) => !namesAttempt || !row.attemptLabel);
}

const EMPTY_OUTPUT_SCROLL_ROWS: readonly OutputScrollRow[] = [];

export function useOutputScrollTarget({
  applyScrollTargetRef,
  autoscrollEnabledRef,
  commitScrollTargetFromViewportRef,
  defaultTarget,
  isProgrammaticScrollRef,
  lastProgrammaticScrollTopRef,
  lastScrollEventAtRef,
  lastScrollTopRef,
  lastUserScrollInputAtRef,
  outputOverscanRef,
  outputRef,
  pendingNavigationRef,
  rowLayout,
  rowVirtualizer,
  rows,
  rowsRef,
  restoreTrigger,
  savedOutputScrollTarget,
  scrollTargetRef,
  setOutputScrollTarget,
  workflowScrollTargetId,
  isOutputLive = false,
  bottomThresholdPx,
  commitMaxRetries,
  layoutApplyTrigger,
  userScrollInputGraceMs,
  onScrollTopWritten,
  settleScrollMotion,
}: UseOutputScrollTargetInput) {
  const scrollTargetCommitTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const deferredScrollTargetApplyTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const scrollTargetCommitRetryCountRef = useRef(0);
  // At most one pending frame per call site. A webview that is not painting
  // (hidden panel, covered or minimized window, display asleep) never runs
  // its animation frames, so a fresh requestAnimationFrame per scroll write
  // queues forever, and each queued closure pins its render's whole scope,
  // row model included — a long run reached 4 GB and crashed the renderer.
  const programmaticScrollResetFrameRef = useRef<number | null>(null);
  const workflowTargetRestoreFrameRef = useRef<number | null>(null);
  // Diagnostics for the apply log only — never read by behaviour.
  const lastObservedAnchorOffsetRef = useRef<number | null>(null);
  const lastApplyAtRef = useRef<number | null>(null);
  const previousRestoreTriggerRef = useRef<string | null>(null);
  const previousWorkflowScrollTargetIdRef = useRef<string | null>(null);
  const previousSavedTargetRef = useRef<OutputScrollTarget | undefined>(
    savedOutputScrollTarget
  );
  const previousRowsRef = useRef<readonly OutputScrollRow[]>(
    rows ?? EMPTY_OUTPUT_SCROLL_ROWS
  );

  // A step click, minimap click or section toggle anchors a row and disarms
  // autoscroll. When that leaves the pane at the bottom without moving it, no
  // scroll event follows to re-arm the latch, so output appended later would
  // land out of sight. Decide again when the displayed run goes live, from what
  // is on screen. A finished run also releases the pin on any small scroll up
  // (see `nextAutoscrollArmed`), so "at the bottom" here is the distance a live
  // run would have tolerated, not the tighter re-arm band. This has to be read
  // during render: the DOM still holds the previous commit here, while a layout
  // effect would already see the new rows.
  const committedLiveViewRef = useRef({
    isOutputLive,
    restoreTrigger,
    workflowScrollTargetId,
  });
  const committedLiveView = committedLiveViewRef.current;
  const didDisplayedRunGoLive =
    isOutputLive &&
    !committedLiveView.isOutputLive &&
    // Switching to a view that is already live restores its own saved target.
    committedLiveView.restoreTrigger === restoreTrigger &&
    committedLiveView.workflowScrollTargetId === workflowScrollTargetId;
  const paneBeforeCommit = outputRef.current;
  const shouldFollowNewOutput =
    didDisplayedRunGoLive &&
    previousRowsRef.current.length > 0 &&
    paneBeforeCommit !== null &&
    // A collapsed pane has no geometry to judge.
    paneBeforeCommit.clientHeight > 0 &&
    getDistanceFromBottomPx(paneBeforeCommit) <=
      getAutoscrollReleaseThresholdPx(paneBeforeCommit.clientHeight);

  const setCurrentScrollTarget = useCallback(
    (target: OutputScrollTarget, reason: string) => {
      const previousTarget = scrollTargetRef.current;
      scrollTargetRef.current = target;
      autoscrollEnabledRef.current =
        target.kind === OUTPUT_SCROLL_TARGET_KINDS.BOTTOM;
      setOutputScrollTarget(workflowScrollTargetId, target);

      if (isProfilingEnabled()) {
        logProfilerEvent("scrollTarget", {
          phase: "set",
          reason,
          target,
          // Re-anchoring the same row at a different offset means the pane
          // settled somewhere other than where the user left it and this commit
          // is accepting that as the new resting place — the signature of a
          // jump that never returns.
          offsetDriftPx:
            previousTarget.kind !== OUTPUT_SCROLL_TARGET_KINDS.BOTTOM &&
            target.kind !== OUTPUT_SCROLL_TARGET_KINDS.BOTTOM &&
            previousTarget.rowKey === target.rowKey
              ? target.viewportOffsetPx - previousTarget.viewportOffsetPx
              : undefined,
          workflowId: workflowScrollTargetId,
        });
      }
    },
    [
      autoscrollEnabledRef,
      scrollTargetRef,
      setOutputScrollTarget,
      workflowScrollTargetId,
    ]
  );

  const resolveScrollTopForTarget = useCallback(
    (target: OutputScrollTarget): ResolvedScrollTop | null => {
      const scrollElement = outputRef.current;
      if (!scrollElement) {
        return null;
      }

      const maxScroll = Math.max(
        0,
        Math.max(rowLayout.totalSize, scrollElement.scrollHeight) -
          scrollElement.clientHeight
      );
      if (target.kind === OUTPUT_SCROLL_TARGET_KINDS.BOTTOM) {
        return { top: maxScroll, resolved: true };
      }

      // The target is normally one of the visible rows. Resolve it from the
      // committed DOM so the lock follows what the user actually sees, rather
      // than a virtualizer start that may still be converging as idle overscan
      // mounts and measures nearby rows. This also preserves the coordinate
      // offset of content rendered before the row canvas (the run banner).
      const renderedTarget = findRenderedRowElementByKey(
        scrollElement,
        target.rowKey
      );
      if (renderedTarget) {
        const scrollRect = scrollElement.getBoundingClientRect();
        const rowRect = renderedTarget.getBoundingClientRect();
        const observedOffsetPx = rowRect.top - scrollRect.top;
        const rawTop =
          scrollElement.scrollTop + observedOffsetPx - target.viewportOffsetPx;
        const top = clamp(rawTop, 0, maxScroll);
        // TEMP DEBUG (scroll-to-top investigation — remove after diagnosis,
        // grep "[scroll-debug]"). Always-on trace, not gated by the
        // performance profiler, so it shows up in a production install's
        // trace log. Fires only when the clamp actually changed the value —
        // i.e. the anchor-lock wanted a scrollTop outside [0, maxScroll],
        // which for rawTop < 0 is exactly the "snapped to the top" symptom.
        if (top !== rawTop) {
          WebviewLog.trace(
            "[scroll-debug] resolveScrollTopForTarget clamped (rendered row)",
            {
              rawTop,
              clampedTop: top,
              maxScroll,
              scrollTop: scrollElement.scrollTop,
              observedOffsetPx,
              viewportOffsetPx: target.viewportOffsetPx,
              rowKey: target.rowKey,
            }
          );
        }
        return {
          top,
          resolved: true,
          observedOffsetPx,
        };
      }

      let rowStart: number | undefined;
      let rowStartSource: "measurementsCache" | "rowLayout" | null = null;
      for (const measurement of rowVirtualizer.measurementsCache) {
        if (measurement != null && String(measurement.key) === target.rowKey) {
          rowStart = measurement.start;
          rowStartSource = "measurementsCache";
          break;
        }
      }
      if (rowStart == null) {
        rowStart = rowLayout.rowStartsByKey.get(target.rowKey);
        if (rowStart != null) {
          rowStartSource = "rowLayout";
        }
      }
      if (rowStart == null) {
        WebviewLog.trace(
          "[scroll-debug] resolveScrollTopForTarget: row not rendered and not in any layout model",
          { rowKey: target.rowKey, maxScroll }
        );
        return { top: maxScroll, resolved: false };
      }

      const rowContainer = scrollElement.querySelector<HTMLElement>(
        OUTPUT_ROW_CONTAINER_SELECTOR
      );
      const rowContainerOffset = rowContainer
        ? scrollElement.scrollTop +
          rowContainer.getBoundingClientRect().top -
          scrollElement.getBoundingClientRect().top
        : 0;

      const rawTop = rowContainerOffset + rowStart - target.viewportOffsetPx;
      const top = clamp(rawTop, 0, maxScroll);
      // TEMP DEBUG (scroll-to-top investigation — remove after diagnosis,
      // grep "[scroll-debug]"). Same always-on trace as above, for the
      // unrendered-row fallback path. `rowStartSource` distinguishes a stale
      // measurementsCache hit (checked first) from the rowLayout estimate.
      if (top !== rawTop) {
        WebviewLog.trace(
          "[scroll-debug] resolveScrollTopForTarget clamped (unrendered row fallback)",
          {
            rawTop,
            clampedTop: top,
            maxScroll,
            rowContainerOffset,
            rowStart,
            rowStartSource,
            viewportOffsetPx: target.viewportOffsetPx,
            rowKey: target.rowKey,
          }
        );
      }

      return {
        top,
        resolved: true,
      };
    },
    [outputRef, rowLayout, rowVirtualizer]
  );

  const commitScrollTargetFromViewport = useCallback(
    (reason: string) => {
      const scrollElement = outputRef.current;
      if (!scrollElement || rowsRef.current.length === 0) {
        return;
      }

      const atBottom =
        scrollElement.scrollHeight -
          scrollElement.scrollTop -
          scrollElement.clientHeight <=
        bottomThresholdPx;
      // The auto-scroll latch outranks raw geometry. While it is armed the view
      // is *meant* to be at the bottom even if streaming content has temporarily
      // outgrown it, so committing a row anchor here would silently unpin the
      // pane (setCurrentScrollTarget disarms on any non-bottom target).
      if (autoscrollEnabledRef.current || atBottom) {
        scrollTargetCommitRetryCountRef.current = 0;
        setCurrentScrollTarget(defaultTarget, reason);
        return;
      }

      settleScrollMotion?.();
      const anchor = captureViewportRowAnchor(
        scrollElement,
        OUTPUT_SCROLL_ANCHOR_MODES.VISIBLE_TOP
      );
      if (!anchor) {
        if (scrollTargetCommitRetryCountRef.current < commitMaxRetries) {
          scrollTargetCommitRetryCountRef.current += 1;
          requestAnimationFrame(() =>
            commitScrollTargetFromViewportRef.current(reason)
          );
        } else {
          scrollTargetCommitRetryCountRef.current = 0;
        }
        return;
      }
      scrollTargetCommitRetryCountRef.current = 0;

      setCurrentScrollTarget(
        {
          kind: OUTPUT_SCROLL_TARGET_KINDS.ROW,
          rowKey: anchor.rowKey,
          viewportOffsetPx: anchor.offsetTop,
        },
        reason
      );
    },
    [
      autoscrollEnabledRef,
      bottomThresholdPx,
      commitMaxRetries,
      commitScrollTargetFromViewportRef,
      defaultTarget,
      outputRef,
      rowsRef,
      setCurrentScrollTarget,
      settleScrollMotion,
    ]
  );

  const applyScrollTarget = useCallback(
    (
      phase: string,
      options?: { force?: boolean }
    ): { resolved: boolean; appliedDelta: number } => {
      const scrollElement = outputRef.current;
      if (!scrollElement || rowsRef.current.length === 0) {
        return { resolved: false, appliedDelta: 0 };
      }

      const now = performance.now();
      const hasRecentUserScrollInput =
        (lastUserScrollInputAtRef.current != null &&
          now - lastUserScrollInputAtRef.current <= userScrollInputGraceMs) ||
        (lastScrollEventAtRef.current != null &&
          now - lastScrollEventAtRef.current <= userScrollInputGraceMs);
      if (
        !options?.force &&
        (hasRecentUserScrollInput || pendingNavigationRef.current !== null)
      ) {
        if (hasRecentUserScrollInput && pendingNavigationRef.current === null) {
          if (deferredScrollTargetApplyTimerRef.current !== null) {
            clearTimeout(deferredScrollTargetApplyTimerRef.current);
          }
          const deferredApplyDelayMs = resolveDeferredScrollTargetApplyDelayMs({
            now,
            lastUserScrollInputAt: lastUserScrollInputAtRef.current,
            lastScrollEventAt: lastScrollEventAtRef.current,
            userScrollInputGraceMs,
          });
          deferredScrollTargetApplyTimerRef.current = setTimeout(() => {
            deferredScrollTargetApplyTimerRef.current = null;
            applyScrollTargetRef.current(`${phase}-deferred`);
          }, deferredApplyDelayMs);
        }
        return { resolved: false, appliedDelta: 0 };
      }

      if (deferredScrollTargetApplyTimerRef.current !== null) {
        clearTimeout(deferredScrollTargetApplyTimerRef.current);
        deferredScrollTargetApplyTimerRef.current = null;
      }

      // Only a pinned-bottom apply resolves without reading row rects, so it
      // is the only one that may run while a glide is still translating them.
      if (
        scrollTargetRef.current.kind !== OUTPUT_SCROLL_TARGET_KINDS.BOTTOM ||
        !autoscrollEnabledRef.current
      ) {
        settleScrollMotion?.();
      }

      if (scrollTargetCommitTimerRef.current !== null) {
        clearTimeout(scrollTargetCommitTimerRef.current);
        scrollTargetCommitTimerRef.current = null;
        commitScrollTargetFromViewportRef.current(
          `${phase}-pending-commit-flush`
        );
      }

      if (
        scrollTargetRef.current.kind === OUTPUT_SCROLL_TARGET_KINDS.BOTTOM &&
        !autoscrollEnabledRef.current
      ) {
        commitScrollTargetFromViewportRef.current(
          `${phase}-stale-bottom-refresh`
        );
      }

      const target = scrollTargetRef.current;
      const resolved = resolveScrollTopForTarget(target);
      if (!resolved) {
        return { resolved: false, appliedDelta: 0 };
      }

      if (
        !resolved.resolved &&
        target.kind !== OUTPUT_SCROLL_TARGET_KINDS.BOTTOM
      ) {
        setCurrentScrollTarget(defaultTarget, "target-missing");
      }

      const previous = scrollElement.scrollTop;
      const appliedDelta = resolved.top - previous;
      // TEMP DEBUG (scroll-to-top investigation — remove after diagnosis,
      // grep "[scroll-debug]"). Always-on trace, not gated by the
      // performance profiler, flagging the exact reported symptom: the pane
      // snapping from a real scroll position down to (near) the very top.
      if (resolved.top <= 1 && previous > 200) {
        WebviewLog.trace("[scroll-debug] applyScrollTarget: jump to top", {
          phase,
          previousScrollTop: previous,
          resolvedTop: resolved.top,
          resolvedResolved: resolved.resolved,
          observedOffsetPx: resolved.observedOffsetPx,
          target,
        });
      }
      if (Math.abs(appliedDelta) >= 1) {
        isProgrammaticScrollRef.current = true;
        scrollElement.scrollTop = resolved.top;
        lastScrollTopRef.current = scrollElement.scrollTop;
        // Record *where* we put the pane, not just that we moved it. The scroll
        // event this write produces can arrive after `isProgrammaticScrollRef`
        // has already been lowered (see the echo guard in OutputSection's
        // handleScroll), and only the position identifies it as ours.
        lastProgrammaticScrollTopRef.current = scrollElement.scrollTop;
        if (programmaticScrollResetFrameRef.current === null) {
          programmaticScrollResetFrameRef.current = requestAnimationFrame(
            () => {
              programmaticScrollResetFrameRef.current = null;
              isProgrammaticScrollRef.current = false;
            }
          );
        }
        onScrollTopWritten?.(phase, target, scrollElement.scrollTop - previous);
      }

      if (
        isProfilingEnabled() &&
        (Math.abs(appliedDelta) >= 1 || !resolved.resolved)
      ) {
        const previousObservedOffsetPx = lastObservedAnchorOffsetRef.current;
        logProfilerEvent("scrollTarget", {
          phase: "apply",
          reason: phase,
          target,
          resolved: resolved.resolved,
          appliedDelta,
          scrollTop: scrollElement.scrollTop,
          // scrollTop is read back after the write: a value that does not match
          // `resolved.top` means the browser refused or clamped it, which makes
          // the next apply resolve a delta that looks like fresh drift.
          scrollTopHonored:
            Math.abs(scrollElement.scrollTop - resolved.top) < 1,
          // Where the anchor row was, and how far it had moved since the last
          // apply. `anchorMovedSinceLastApply ~= appliedDelta` is a correction
          // that cancels a real shift and paints as no movement at all; ~0 with
          // a non-zero appliedDelta means this apply is itself the visible jump.
          observedOffsetPx: resolved.observedOffsetPx,
          anchorMovedSinceLastApply:
            resolved.observedOffsetPx != null &&
            previousObservedOffsetPx != null
              ? resolved.observedOffsetPx - previousObservedOffsetPx
              : undefined,
          msSinceLastApply:
            lastApplyAtRef.current == null
              ? undefined
              : now - lastApplyAtRef.current,
          overscan: outputOverscanRef.current,
        });
      }
      lastObservedAnchorOffsetRef.current = resolved.observedOffsetPx ?? null;
      lastApplyAtRef.current = now;

      return { resolved: resolved.resolved, appliedDelta };
    },
    [
      autoscrollEnabledRef,
      commitScrollTargetFromViewportRef,
      defaultTarget,
      isProgrammaticScrollRef,
      lastProgrammaticScrollTopRef,
      lastScrollEventAtRef,
      lastScrollTopRef,
      lastUserScrollInputAtRef,
      onScrollTopWritten,
      outputOverscanRef,
      outputRef,
      pendingNavigationRef,
      resolveScrollTopForTarget,
      rowsRef,
      scrollTargetRef,
      setCurrentScrollTarget,
      settleScrollMotion,
      userScrollInputGraceMs,
    ]
  );

  applyScrollTargetRef.current = applyScrollTarget;
  commitScrollTargetFromViewportRef.current = commitScrollTargetFromViewport;

  /** A target holding `rowKey` where it sits on screen now, if it is mounted. */
  const holdAtRenderedRow = useCallback(
    (rowKey: string): OutputScrollTarget | null => {
      const scrollElement = outputRef.current;
      const rowElement = scrollElement
        ? findRenderedRowElementByKey(scrollElement, rowKey)
        : null;
      if (!scrollElement || !rowElement) return null;
      settleScrollMotion?.();
      return {
        kind: OUTPUT_SCROLL_TARGET_KINDS.ROW,
        rowKey,
        viewportOffsetPx:
          rowElement.getBoundingClientRect().top -
          scrollElement.getBoundingClientRect().top,
      };
    },
    [outputRef, settleScrollMotion]
  );

  /**
   * Re-points a row target whose row is no longer in `rows`. With
   * `holdAtRenderedPredecessor`, an anchor with no placeholder or stub to move
   * to moves to the nearest earlier row that is still rendered, at the offset
   * that row has on screen now, so the pane holds still. Only the live
   * rows-changed path may do that: a restored target can belong to rows that
   * are not on screen.
   */
  const preserveTargetForRenderedRows = useCallback(
    (
      target: OutputScrollTarget,
      holdAtRenderedPredecessor = false
    ): OutputScrollTarget => {
      if (target.kind === OUTPUT_SCROLL_TARGET_KINDS.BOTTOM) {
        return target;
      }

      if (!rows || rows.some((row) => row.key === target.rowKey)) {
        return target;
      }

      const previousAnchor = previousRowsRef.current.find(
        (row) => row.key === target.rowKey
      );
      if (!previousAnchor?.target) {
        return target;
      }

      const placeholder = findHiddenPlaceholder(rows, previousAnchor);
      if (placeholder) return { ...target, rowKey: placeholder.key };

      const renderedKeys = new Set(rows.map((row) => row.key));
      // One event hidden or shown by itself trades places with its stub.
      const shownEventKey = eventKeyOfHiddenStub(target.rowKey);
      const swappedKey =
        shownEventKey === undefined
          ? hiddenEventStubKey(outputEventKey(target.rowKey))
          : rows.find((row) => outputEventKey(row.key) === shownEventKey)?.key;
      if (swappedKey !== undefined && renderedKeys.has(swappedKey)) {
        return { ...target, rowKey: swappedKey };
      }

      // A kind or subagent filter replaced the anchor with a stub keyed by the
      // first row of its run. Walk back through the rows that used to precede
      // the anchor to the one that opened the run; stop at any row still
      // rendered, since the run cannot reach past a visible row.
      const previousRows = previousRowsRef.current;
      const anchorIndex = previousRows.indexOf(previousAnchor);
      for (let index = anchorIndex; index >= 0; index -= 1) {
        const key = previousRows[index].key;
        if (renderedKeys.has(key)) {
          return holdAtRenderedPredecessor
            ? (holdAtRenderedRow(key) ?? target)
            : target;
        }
        const stubKey = filteredRunRowKey(eventKeyOfHiddenStub(key) ?? key);
        if (renderedKeys.has(stubKey)) return { ...target, rowKey: stubKey };
      }
      return target;
    },
    [holdAtRenderedRow, rows]
  );

  // A filter removes content rows but deliberately leaves the step anchor. If
  // the saved anchor was one of the removed content rows, move it to the
  // step's placeholder before the anchor-lock layout effect runs. This keeps
  // the lock as the only scrollTop writer and preserves the viewport offset.
  // Any other anchor that leaves the rows (a live row replaced by its settled
  // form) holds at the row above it: left alone it resolves as missing, and
  // the lock sends a user reading back in the run to the bottom.
  useLayoutEffect(() => {
    const currentTarget = scrollTargetRef.current;
    const preservedTarget = preserveTargetForRenderedRows(currentTarget, true);
    if (areOutputScrollTargetsEqual(currentTarget, preservedTarget)) {
      return;
    }

    setCurrentScrollTarget(preservedTarget, "hidden-output-placeholder");
  }, [preserveTargetForRenderedRows, scrollTargetRef, setCurrentScrollTarget]);

  // Registered before the anchor-lock layout effect, so the lock scrolls to the
  // bottom in the same commit.
  useLayoutEffect(() => {
    committedLiveViewRef.current = {
      isOutputLive,
      restoreTrigger,
      workflowScrollTargetId,
    };
    if (shouldFollowNewOutput && pendingNavigationRef.current === null) {
      setCurrentScrollTarget(defaultTarget, "output-went-live-near-bottom");
    }
  }, [
    defaultTarget,
    isOutputLive,
    pendingNavigationRef,
    restoreTrigger,
    setCurrentScrollTarget,
    shouldFollowNewOutput,
    workflowScrollTargetId,
  ]);

  const scheduleScrollTargetCommit = useCallback(
    (reason: string) => {
      if (scrollTargetCommitTimerRef.current !== null) {
        clearTimeout(scrollTargetCommitTimerRef.current);
      }
      scrollTargetCommitTimerRef.current = setTimeout(() => {
        scrollTargetCommitTimerRef.current = null;
        commitScrollTargetFromViewport(reason);
      }, userScrollInputGraceMs);
    },
    [commitScrollTargetFromViewport, userScrollInputGraceMs]
  );

  // Restores the stored target when the view changes or the store does. It
  // also re-runs on every rows change (`preserveTargetForRenderedRows`
  // depends on rows), and must then do nothing: the live target routinely
  // runs ahead of the stored one (a scroll before its debounced commit, a
  // toggle pin), and adopting the stored one with a forced apply jumped the
  // pane back to an older position whenever a streamed event landed.
  useEffect(() => {
    void restoreTrigger;
    const restoreContextChanged =
      previousRestoreTriggerRef.current !== restoreTrigger ||
      previousWorkflowScrollTargetIdRef.current !== workflowScrollTargetId;
    const savedTargetChanged = !areOutputScrollTargetsEqual(
      previousSavedTargetRef.current,
      savedOutputScrollTarget
    );
    previousRestoreTriggerRef.current = restoreTrigger;
    previousWorkflowScrollTargetIdRef.current = workflowScrollTargetId;
    previousSavedTargetRef.current = savedOutputScrollTarget;
    if (!restoreContextChanged && !savedTargetChanged) {
      return;
    }
    const nextTarget = preserveTargetForRenderedRows(
      savedOutputScrollTarget ?? defaultTarget
    );
    if (
      !restoreContextChanged &&
      areOutputScrollTargetsEqual(scrollTargetRef.current, nextTarget)
    ) {
      return;
    }

    scrollTargetRef.current = nextTarget;
    autoscrollEnabledRef.current =
      nextTarget.kind === OUTPUT_SCROLL_TARGET_KINDS.BOTTOM;
    if (
      savedOutputScrollTarget &&
      !areOutputScrollTargetsEqual(savedOutputScrollTarget, nextTarget)
    ) {
      setOutputScrollTarget(workflowScrollTargetId, nextTarget);
    }
    if (workflowTargetRestoreFrameRef.current === null) {
      workflowTargetRestoreFrameRef.current = requestAnimationFrame(() => {
        workflowTargetRestoreFrameRef.current = null;
        applyScrollTargetRef.current("workflow-target-restore", {
          force: true,
        });
      });
    }
  }, [
    applyScrollTargetRef,
    autoscrollEnabledRef,
    defaultTarget,
    restoreTrigger,
    savedOutputScrollTarget,
    preserveTargetForRenderedRows,
    scrollTargetRef,
    setOutputScrollTarget,
    workflowScrollTargetId,
  ]);

  useLayoutEffect(() => {
    void layoutApplyTrigger;
    applyScrollTarget(OUTPUT_SCROLL_APPLY_PHASES.LAYOUT_EFFECT);
  }, [applyScrollTarget, layoutApplyTrigger]);

  useEffect(() => {
    if (rows) {
      previousRowsRef.current = rows;
    }
  }, [rows]);

  useEffect(
    () => () => {
      if (scrollTargetCommitTimerRef.current !== null) {
        clearTimeout(scrollTargetCommitTimerRef.current);
        scrollTargetCommitTimerRef.current = null;
      }
      if (deferredScrollTargetApplyTimerRef.current !== null) {
        clearTimeout(deferredScrollTargetApplyTimerRef.current);
        deferredScrollTargetApplyTimerRef.current = null;
      }
      for (const frameRef of [
        programmaticScrollResetFrameRef,
        workflowTargetRestoreFrameRef,
      ]) {
        if (frameRef.current !== null) {
          cancelAnimationFrame(frameRef.current);
          frameRef.current = null;
        }
      }
    },
    []
  );

  return {
    applyScrollTarget,
    commitScrollTargetFromViewport,
    scheduleScrollTargetCommit,
    setCurrentScrollTarget,
  };
}
