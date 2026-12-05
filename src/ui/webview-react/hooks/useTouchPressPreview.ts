import { useEffect } from "react";
import {
  LONG_PRESS_DELAY_MS,
  LONG_PRESS_MOVE_THRESHOLD_PX,
  TOUCH_POINTER_TYPE,
} from "@hooks/useLongPress";

/**
 * Touch press preview — the phone keyboard's key pop-up, for the dashboard's
 * small buttons. While a finger is down on a compact button, an enlarged copy
 * of that button (its icon, at 2×) floats clear of the finger, with the
 * button's name underneath. Buttons act on release, so seeing "Stop" before
 * lifting is the chance to slide off and cancel. It also names icon-only
 * buttons, which have no hover tooltip on a touchscreen.
 *
 * One document-level listener covers every button; no button opts in. The
 * copy is a still snapshot of the button's DOM (a live indicator inside it
 * shows but doesn't animate).
 *
 * It stays out of the way of everything else a touch can mean:
 * - **Long-press menus:** it hides at `LONG_PRESS_DELAY_MS`, the moment
 *   `useLongPress` opens its menu, so the bubble never covers one.
 * - **Scrolling:** it hides once the finger travels
 *   `LONG_PRESS_MOVE_THRESHOLD_PX`, or the browser takes the touch over
 *   (`pointercancel`).
 * - **Wide controls:** anything larger than `MAX_TARGET_PX` either way (the
 *   workflow switcher, menu rows, text buttons) is already readable under the
 *   finger and gets no preview.
 * - **Mouse and pen:** touch only.
 */

/** Largest button side, in CSS px, that still gets a preview. */
export const MAX_TARGET_PX = 72;
/** How much larger the copy is drawn than the button. */
const PREVIEW_SCALE = 2;
/** Gap between the button and the bubble, and the bubble and the screen edge. */
const GAP_PX = 8;
/** Opt out a control (or a subtree) with `data-cy-press-preview="off"`. */
export const PRESS_PREVIEW_OPT_OUT_ATTRIBUTE = "data-cy-press-preview";

const PRESSABLE_SELECTOR =
  'button, [role="button"], [role="tab"], [role="menuitem"]';

/** The control a touch at `target` would press, if it should get a preview. */
export function findPreviewTarget(
  target: EventTarget | null
): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const control = target.closest<HTMLElement>(PRESSABLE_SELECTOR);
  if (!control) return null;
  if (control.closest(`[${PRESS_PREVIEW_OPT_OUT_ATTRIBUTE}="off"]`)) {
    return null;
  }
  if (
    (control instanceof HTMLButtonElement && control.disabled) ||
    control.getAttribute("aria-disabled") === "true"
  ) {
    return null;
  }
  const rect = control.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;
  if (rect.width > MAX_TARGET_PX || rect.height > MAX_TARGET_PX) return null;
  return control;
}

/** The name shown under the enlarged copy. */
export function previewLabel(control: HTMLElement): string {
  return (
    control.getAttribute("aria-label") ??
    control.getAttribute("title") ??
    control.textContent ??
    ""
  ).trim();
}

/**
 * Where the bubble goes: centred above the button when it fits; otherwise
 * (the header row, at the top of the screen) beside it, on the side towards
 * the middle of the screen, so it still clears the finger.
 */
export function placePreview(
  anchor: DOMRect,
  bubble: { width: number; height: number },
  viewport: { width: number; height: number }
): { left: number; top: number } {
  const clampLeft = (left: number) =>
    Math.max(GAP_PX, Math.min(left, viewport.width - bubble.width - GAP_PX));
  const clampTop = (top: number) =>
    Math.max(GAP_PX, Math.min(top, viewport.height - bubble.height - GAP_PX));

  const above = anchor.top - GAP_PX - bubble.height;
  if (above >= GAP_PX) {
    return {
      left: clampLeft(anchor.left + anchor.width / 2 - bubble.width / 2),
      top: above,
    };
  }
  const anchorCentre = anchor.left + anchor.width / 2;
  const left =
    anchorCentre <= viewport.width / 2
      ? anchor.right + GAP_PX
      : anchor.left - GAP_PX - bubble.width;
  return {
    left: clampLeft(left),
    top: clampTop(anchor.top + anchor.height / 2 - bubble.height / 2),
  };
}

const TRANSPARENT = new Set(["transparent", "rgba(0, 0, 0, 0)"]);

/** Builds the bubble for `control`; the caller positions and attaches it. */
export function buildPreview(control: HTMLElement): HTMLElement {
  const rect = control.getBoundingClientRect();
  const style = getComputedStyle(control);

  const bubble = document.createElement("div");
  bubble.className =
    "cy-press-preview cy-no-select pointer-events-none fixed z-popover flex flex-col items-center gap-1 rounded-lg border border-dropdown-border bg-dropdown-bg px-2 pt-2 pb-1.5 text-dropdown-fg shadow-lg";
  bubble.setAttribute("aria-hidden", "true");

  // The copy keeps the button's own box, colours and font, then scales up.
  const face = document.createElement("div");
  face.className = "overflow-hidden rounded-md";
  face.style.width = `${rect.width * PREVIEW_SCALE}px`;
  face.style.height = `${rect.height * PREVIEW_SCALE}px`;
  const copy = document.createElement("div");
  copy.className = "flex items-center justify-center";
  copy.style.width = `${rect.width}px`;
  copy.style.height = `${rect.height}px`;
  copy.style.transform = `scale(${PREVIEW_SCALE})`;
  copy.style.transformOrigin = "top left";
  copy.style.color = style.color;
  copy.style.fontSize = style.fontSize;
  copy.style.fontWeight = style.fontWeight;
  if (!TRANSPARENT.has(style.backgroundColor)) {
    copy.style.backgroundColor = style.backgroundColor;
  }
  for (const child of Array.from(control.childNodes)) {
    const clone = child.cloneNode(true);
    // Ids must stay unique in the document.
    if (clone instanceof Element) {
      clone.removeAttribute("id");
      clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    }
    copy.appendChild(clone);
  }
  face.appendChild(copy);
  bubble.appendChild(face);

  const label = previewLabel(control);
  if (label) {
    const caption = document.createElement("div");
    caption.className =
      "max-w-[12rem] text-center text-xs leading-tight line-clamp-2";
    caption.textContent = label;
    bubble.appendChild(caption);
  }
  return bubble;
}

/**
 * Installs the preview on `doc`. Returns the teardown. Exported for tests;
 * the app installs it through {@link useTouchPressPreview}.
 */
export function installTouchPressPreview(doc: Document = document): () => void {
  const win = doc.defaultView ?? window;
  let bubble: HTMLElement | null = null;
  let pointerId: number | null = null;
  let start: { x: number; y: number } | null = null;
  let hideTimer: number | null = null;

  const hide = () => {
    if (hideTimer !== null) {
      win.clearTimeout(hideTimer);
      hideTimer = null;
    }
    bubble?.remove();
    bubble = null;
    pointerId = null;
    start = null;
  };

  const onPointerDown = (event: PointerEvent) => {
    hide();
    if (event.pointerType !== TOUCH_POINTER_TYPE || !event.isPrimary) return;
    const control = findPreviewTarget(event.target);
    if (!control) return;

    const next = buildPreview(control);
    next.style.visibility = "hidden";
    doc.body.appendChild(next);
    const size = next.getBoundingClientRect();
    const { left, top } = placePreview(
      control.getBoundingClientRect(),
      { width: size.width, height: size.height },
      { width: win.innerWidth, height: win.innerHeight }
    );
    next.style.left = `${left}px`;
    next.style.top = `${top}px`;
    next.style.visibility = "";

    bubble = next;
    pointerId = event.pointerId;
    start = { x: event.clientX, y: event.clientY };
    // A long press opens a menu at this moment; get out of its way.
    hideTimer = win.setTimeout(hide, LONG_PRESS_DELAY_MS);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!bubble || event.pointerId !== pointerId || !start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_THRESHOLD_PX) hide();
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (event.pointerId === pointerId) hide();
  };

  const listeners: Array<[string, EventListener]> = [
    ["pointerdown", onPointerDown as EventListener],
    ["pointermove", onPointerMove as EventListener],
    ["pointerup", onPointerEnd as EventListener],
    ["pointercancel", onPointerEnd as EventListener],
    ["contextmenu", hide],
    ["scroll", hide],
  ];
  // Capture phase: a control that stops propagation still gets its preview.
  for (const [type, listener] of listeners) {
    doc.addEventListener(type, listener, { capture: true, passive: true });
  }
  win.addEventListener("blur", hide);
  return () => {
    for (const [type, listener] of listeners) {
      doc.removeEventListener(type, listener, { capture: true });
    }
    win.removeEventListener("blur", hide);
    hide();
  };
}

/** Installs the touch press preview for the app's lifetime. */
export function useTouchPressPreview(): void {
  useEffect(() => installTouchPressPreview(), []);
}
