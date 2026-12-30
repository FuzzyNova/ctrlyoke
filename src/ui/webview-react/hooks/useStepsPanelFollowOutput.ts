import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  FINAL_STEP_PHASES,
  KEYBOARD_KEYS,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { isProgrammaticScrollEcho } from "@utils/outputAutoscroll";
import { getActiveOutputNavigationController } from "@utils/outputNavigation";
import { getTargetKey } from "@utils/outputProjection";
import { OUTPUT_USER_SCROLL_INPUT_GRACE_MS } from "@utils/outputScrollConstants";
import { ScrollTopGlide } from "@utils/scrollTopGlide";
import { areWorkflowAddressesEqual } from "@utils/viewAddress";

/** How far inside each end of the list the step being read is kept: about a row. */
export const STEPS_FOLLOW_BAND_INSET_PX = 48;

const SCROLL_KEYS: ReadonlySet<string> = new Set([
  KEYBOARD_KEYS.ARROW_UP,
  KEYBOARD_KEYS.ARROW_DOWN,
  KEYBOARD_KEYS.PAGE_UP,
  KEYBOARD_KEYS.PAGE_DOWN,
  KEYBOARD_KEYS.HOME,
  KEYBOARD_KEYS.END,
  KEYBOARD_KEYS.SPACE,
]);

const STEP_ROW_ATTRIBUTE = "data-workflow-step-index";
const PASS_DIVIDER_ATTRIBUTE = "data-final-pass-divider";

/** A row's position relative to the top of the scroll container's viewport. */
interface ItemOffset {
  top: number;
  height: number;
}

/** The element that shows a target in the list, by the attribute it carries. */
const ITEM_ATTRIBUTES = [
  { kind: FINAL_STEP_PHASES.QUEUE, attribute: STEP_ROW_ATTRIBUTE },
  { kind: FINAL_STEP_PHASES.FINAL_STEP, attribute: PASS_DIVIDER_ATTRIBUTE },
] as const;

/**
 * Null when the list has no row for the target: a final-step pass without a
 * divider, which the footer below the list shows.
 */
function getItemOffset(
  container: HTMLElement,
  targetKey: string
): ItemOffset | null {
  const index = Number(targetKey.slice(targetKey.lastIndexOf(":") + 1));
  const item = ITEM_ATTRIBUTES.find(
    ({ kind }) => getTargetKey({ kind, index }) === targetKey
  );
  const element = item
    ? container.querySelector(`[${item.attribute}="${index}"]`)
    : null;
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return {
    top: rect.top - container.getBoundingClientRect().top - container.clientTop,
    height: rect.height,
  };
}

/** The target of the row an event landed in, if any. */
function findItemKey(eventTarget: EventTarget | null): string | null {
  if (!(eventTarget instanceof Element)) return null;
  for (const { kind, attribute } of ITEM_ATTRIBUTES) {
    const element = eventTarget.closest(`[${attribute}]`);
    if (element) {
      return getTargetKey({
        kind,
        index: Number(element.getAttribute(attribute)),
      });
    }
  }
  return null;
}

function isItemVisible(item: ItemOffset, viewportHeight: number): boolean {
  return item.top + item.height > 0 && item.top < viewportHeight;
}

/**
 * The `scrollTop` that brings the row into the comfort band, or null when it
 * is already there once the list rests at `restingScrollTop`.
 */
function resolveFollowScrollTop(
  container: HTMLElement,
  { top, height }: ItemOffset,
  restingScrollTop: number
): number | null {
  const item = { top: top + container.scrollTop - restingScrollTop, height };
  const viewport = container.clientHeight;
  // A very short list still gets a band half its height.
  const inset = Math.min(STEPS_FOLLOW_BAND_INSET_PX, viewport / 4);
  const bandBottom = viewport - inset;
  const bottom = item.top + item.height;
  let delta: number;
  if (item.height > bandBottom - inset) {
    // Too tall for the band: show where it starts.
    delta = item.top - inset;
  } else {
    if (item.top < inset) delta = item.top - inset;
    else if (bottom > bandBottom) delta = bottom - bandBottom;
    else return null;
    // A long way off: leave room to see what comes after it.
    if (Math.abs(delta) > viewport) delta = item.top - viewport / 3;
  }
  const next = Math.max(
    0,
    Math.min(
      restingScrollTop + delta,
      container.scrollHeight - container.clientHeight
    )
  );
  return Math.abs(next - restingScrollTop) < 1 ? null : next;
}

/**
 * Whether a menu or dialog is open. The dashboard's menus are portaled to
 * `body` and its dialogs are `aria-modal`; a dialog that contains the list
 * (an overlay showing the panel itself) does not count.
 */
function isOverlayOpen(container: HTMLElement): boolean {
  return (
    document.querySelector('body > [role="menu"]') !== null ||
    Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
      (modal) => !modal.contains(container)
    )
  );
}

/**
 * Keeps the step being read in the output pane visible in the steps list.
 *
 * It scrolls only when the step being read changes, gliding there unless the
 * list or its workflow has just appeared. Any input on the list stops the
 * glide. A user scroll that hides that step turns following off until it is
 * visible again. Everything lives in refs and a store subscription, so
 * following never renders the panel.
 *
 * @param isDragging True during a step drag, when the list must not move.
 * @returns A callback ref for the list's scroll container.
 */
export function useStepsPanelFollowOutput(isDragging: boolean) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isFollowingRef = useRef(true);
  const isDraggingRef = useRef(isDragging);
  /** A step change arrived during a drag. */
  const missedDuringDragRef = useRef(false);
  const frameRef = useRef<number | null>(null);
  const overlayObserverRef = useRef<MutationObserver | null>(null);
  const glideRef = useRef<ScrollTopGlide | null>(null);
  /** The list has just appeared, so there is no position to glide from. */
  const landsInstantlyRef = useRef(true);
  const lastUserScrollInputAtRef = useRef<number | null>(null);
  const isPointerScrollingRef = useRef(false);
  const clickedKeyRef = useRef<string | null>(null);

  const stopWatchingOverlay = useCallback(() => {
    overlayObserverRef.current?.disconnect();
    overlayObserverRef.current = null;
  }, []);

  const requestFollow = useCallback(() => {
    if (frameRef.current !== null) return;
    const follow = (now: number) => {
      frameRef.current = null;
      const container = containerRef.current;
      const glide = glideRef.current;
      const key = useUiStore.getState().outputReadingTargetKey;
      if (!container || !glide || key === null || container.clientHeight === 0)
        return;
      if (isDraggingRef.current) {
        missedDuringDragRef.current = true;
        return;
      }
      if (isOverlayOpen(container)) {
        if (!overlayObserverRef.current) {
          overlayObserverRef.current = new MutationObserver(() => {
            if (isOverlayOpen(container)) return;
            stopWatchingOverlay();
            requestFollow();
          });
          overlayObserverRef.current.observe(document.body, {
            childList: true,
          });
        }
        return;
      }
      stopWatchingOverlay();
      if (getActiveOutputNavigationController()?.isNavigationPending()) {
        frameRef.current = requestAnimationFrame(follow);
        return;
      }
      const landsInstantly = landsInstantlyRef.current;
      landsInstantlyRef.current = false;
      const item = getItemOffset(container, key);
      if (!item) return;
      if (!isFollowingRef.current) {
        if (!isItemVisible(item, container.clientHeight)) return;
        isFollowingRef.current = true;
      }
      if (clickedKeyRef.current === key) {
        clickedKeyRef.current = null;
        // The pointer is on the list: don't move a row it can already see.
        if (item.top >= 0 && item.top + item.height <= container.clientHeight) {
          return;
        }
      }
      const scrollTop = resolveFollowScrollTop(
        container,
        item,
        glide.restingScrollTop
      );
      if (scrollTop === null) return;
      if (landsInstantly) glide.jumpTo(scrollTop);
      else glide.glideTo(scrollTop, now);
    };
    frameRef.current = requestAnimationFrame(follow);
  }, [stopWatchingOverlay]);

  useLayoutEffect(() => {
    isDraggingRef.current = isDragging;
    if (isDragging) glideRef.current?.cancel();
    if (!isDragging && missedDuringDragRef.current) {
      missedDuringDragRef.current = false;
      requestFollow();
    }
  }, [isDragging, requestFollow]);

  useEffect(
    () =>
      useUiStore.subscribe((state, previous) => {
        if (
          state.displayedViewAddress !== previous.displayedViewAddress &&
          !areWorkflowAddressesEqual(
            state.displayedViewAddress,
            previous.displayedViewAddress
          )
        ) {
          isFollowingRef.current = true;
          clickedKeyRef.current = null;
          glideRef.current?.cancel();
          landsInstantlyRef.current = true;
        }
        if (state.outputReadingTargetKey !== previous.outputReadingTargetKey) {
          requestFollow();
        }
      }),
    [requestFollow]
  );

  return useCallback(
    (container: HTMLDivElement | null) => {
      if (!container) return;
      containerRef.current = container;
      // A list that has just appeared has no scroll position of the user's.
      isFollowingRef.current = true;
      lastUserScrollInputAtRef.current = null;
      landsInstantlyRef.current = true;
      const glide = new ScrollTopGlide(container, requestFollow);
      glideRef.current = glide;

      const stampInput = () => {
        lastUserScrollInputAtRef.current = performance.now();
      };
      const handleScrollInput = () => {
        glide.cancel();
        stampInput();
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        if (SCROLL_KEYS.has(event.key)) handleScrollInput();
      };
      const handlePointerDown = (event: PointerEvent) => {
        // Rows must not move under a press.
        glide.cancel();
        // The scrollbar belongs to the container itself; rows are children.
        if (event.target === container) isPointerScrollingRef.current = true;
      };
      const endPointerScroll = () => {
        isPointerScrollingRef.current = false;
      };
      const handleClick = (event: MouseEvent) => {
        clickedKeyRef.current = findItemKey(event.target);
      };
      const handleScroll = () => {
        // Input ends a glide, so this scroll is the glide's own, even just
        // after the user scrolled.
        if (glide.isMoving()) return;
        const lastInputAt = lastUserScrollInputAtRef.current;
        const hasRecentUserScrollInput =
          isPointerScrollingRef.current ||
          (lastInputAt !== null &&
            performance.now() - lastInputAt <=
              OUTPUT_USER_SCROLL_INPUT_GRACE_MS);
        const isUserScroll =
          hasRecentUserScrollInput &&
          !isProgrammaticScrollEcho({
            scrollTop: container.scrollTop,
            lastProgrammaticScrollTop: glide.lastWrittenScrollTop,
            hasRecentUserScrollInput,
          });
        // Momentum scrolling outlasts the input that started it.
        if (isUserScroll) stampInput();

        const key = useUiStore.getState().outputReadingTargetKey;
        const item = key === null ? null : getItemOffset(container, key);
        if (!item) return;
        if (isItemVisible(item, container.clientHeight)) {
          isFollowingRef.current = true;
        } else if (isUserScroll) {
          isFollowingRef.current = false;
        }
      };

      const passive = { passive: true } as const;
      container.addEventListener("scroll", handleScroll, passive);
      container.addEventListener("wheel", handleScrollInput, passive);
      container.addEventListener("touchstart", handleScrollInput, passive);
      container.addEventListener("touchmove", handleScrollInput, passive);
      container.addEventListener("keydown", handleKeyDown, passive);
      container.addEventListener("pointerdown", handlePointerDown, passive);
      container.addEventListener("click", handleClick, passive);
      window.addEventListener("pointerup", endPointerScroll, passive);
      window.addEventListener("pointercancel", endPointerScroll, passive);
      // A release outside the webview's frame is never delivered.
      window.addEventListener("blur", endPointerScroll, passive);
      if (useUiStore.getState().outputReadingTargetKey !== null) {
        requestFollow();
      }

      return () => {
        container.removeEventListener("scroll", handleScroll);
        container.removeEventListener("wheel", handleScrollInput);
        container.removeEventListener("touchstart", handleScrollInput);
        container.removeEventListener("touchmove", handleScrollInput);
        container.removeEventListener("keydown", handleKeyDown);
        container.removeEventListener("pointerdown", handlePointerDown);
        container.removeEventListener("click", handleClick);
        window.removeEventListener("pointerup", endPointerScroll);
        window.removeEventListener("pointercancel", endPointerScroll);
        window.removeEventListener("blur", endPointerScroll);
        endPointerScroll();
        stopWatchingOverlay();
        glide.cancel();
        glideRef.current = null;
        if (frameRef.current !== null) {
          cancelAnimationFrame(frameRef.current);
          frameRef.current = null;
        }
        containerRef.current = null;
      };
    },
    [requestFollow, stopWatchingOverlay]
  );
}
