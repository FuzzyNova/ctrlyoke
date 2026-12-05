import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installTouchPressPreview,
  placePreview,
  MAX_TARGET_PX,
} from "@hooks/useTouchPressPreview";
import { LONG_PRESS_DELAY_MS } from "@hooks/useLongPress";

function rect(left: number, top: number, width: number, height: number) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function addButton(
  attrs: Record<string, string>,
  box = rect(100, 400, 36, 40),
  html = '<i class="codicon codicon-debug-stop"></i>'
): HTMLButtonElement {
  const button = document.createElement("button");
  for (const [name, value] of Object.entries(attrs)) {
    button.setAttribute(name, value);
  }
  button.innerHTML = html;
  button.getBoundingClientRect = () => box;
  document.body.appendChild(button);
  return button;
}

function pointer(
  type: string,
  target: EventTarget,
  init: Partial<PointerEventInit> = {}
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    pointerType: "touch",
    pointerId: 1,
    isPrimary: true,
    clientX: 110,
    clientY: 410,
    ...init,
  });
  target.dispatchEvent(event);
}

const preview = () => document.querySelector(".cy-press-preview");

describe("touch press preview", () => {
  let uninstall: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    uninstall = installTouchPressPreview();
  });

  afterEach(() => {
    uninstall();
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("shows an enlarged copy of the pressed button with its name until the finger lifts", () => {
    const stop = addButton({ "aria-label": "Stop", id: "stop-button" });

    pointer("pointerdown", stop.querySelector("i")!);

    const bubble = preview();
    expect(bubble).not.toBeNull();
    expect(bubble).toHaveAttribute("aria-hidden", "true");
    expect(bubble!.textContent).toContain("Stop");
    expect(bubble!.querySelector(".codicon-debug-stop")).not.toBeNull();
    // The copy is drawn at twice the button's size.
    expect(
      (bubble!.querySelector(".overflow-hidden") as HTMLElement).style.width
    ).toBe("72px");
    expect(document.querySelectorAll("#stop-button")).toHaveLength(1);

    pointer("pointerup", stop);
    expect(preview()).toBeNull();
  });

  it("hides once the finger moves far enough to be a scroll", () => {
    const stop = addButton({ "aria-label": "Stop" });
    pointer("pointerdown", stop);

    pointer("pointermove", stop, { clientX: 113, clientY: 412 });
    expect(preview()).not.toBeNull();

    pointer("pointermove", stop, { clientX: 110, clientY: 440 });
    expect(preview()).toBeNull();
  });

  it("gets out of the way when a long press would open its menu", () => {
    const newButton = addButton({ "aria-label": "Create new workflow" });
    pointer("pointerdown", newButton);

    vi.advanceTimersByTime(LONG_PRESS_DELAY_MS - 1);
    expect(preview()).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(preview()).toBeNull();
  });

  it("hides when the browser takes the touch over", () => {
    const stop = addButton({ "aria-label": "Stop" });
    pointer("pointerdown", stop);

    pointer("pointercancel", stop);

    expect(preview()).toBeNull();
  });

  it.each([
    ["a mouse press", { pointerType: "mouse" }, {}, undefined],
    ["a disabled button", {}, { disabled: "" }, undefined],
    ["an aria-disabled button", {}, { "aria-disabled": "true" }, undefined],
    ["an opted-out control", {}, { "data-cy-press-preview": "off" }, undefined],
    [
      "a control wider than a compact button",
      {},
      {},
      rect(0, 400, MAX_TARGET_PX + 1, 40),
    ],
  ])("shows nothing for %s", (_name, init, attrs, box) => {
    const button = addButton(
      { "aria-label": "Thing", ...attrs },
      box ?? rect(100, 400, 36, 40)
    );

    pointer("pointerdown", button, init);

    expect(preview()).toBeNull();
  });
});

describe("placePreview", () => {
  const viewport = { width: 400, height: 800 };
  const bubble = { width: 80, height: 100 };

  it("centres the bubble above the button when it fits", () => {
    expect(placePreview(rect(180, 700, 40, 40), bubble, viewport)).toEqual({
      left: 160,
      top: 592,
    });
  });

  it("goes beside a header button, towards the middle of the screen", () => {
    // Top-left: to its right.
    expect(placePreview(rect(4, 6, 40, 30), bubble, viewport)).toEqual({
      left: 52,
      top: 8,
    });
    // Top-right: to its left.
    expect(placePreview(rect(356, 6, 40, 30), bubble, viewport).left).toBe(268);
  });

  it("keeps the bubble on screen near an edge", () => {
    expect(placePreview(rect(0, 700, 30, 40), bubble, viewport).left).toBe(8);
  });
});
