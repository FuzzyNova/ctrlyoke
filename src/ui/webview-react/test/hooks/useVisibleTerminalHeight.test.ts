import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVisibleTerminalHeight } from "@hooks/useVisibleTerminalHeight";

class FakeVisualViewport extends EventTarget {
  height = 0;
  offsetTop = 0;
}

describe("useVisibleTerminalHeight", () => {
  const PARENT_TOP = 100;
  const PARENT_HEIGHT = 600;

  let viewport: FakeVisualViewport;
  let originalVisualViewportDescriptor: PropertyDescriptor | undefined;
  let parent: HTMLDivElement;
  let container: HTMLDivElement;
  let containerRef: { current: HTMLDivElement | null };
  let parentRectReads: number;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });

    originalVisualViewportDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "visualViewport"
    );
    viewport = new FakeVisualViewport();
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: viewport,
    });

    parent = document.createElement("div");
    container = document.createElement("div");
    parent.appendChild(container);
    document.body.appendChild(parent);
    parentRectReads = 0;
    vi.spyOn(parent, "getBoundingClientRect").mockImplementation(() => {
      parentRectReads += 1;
      return new DOMRect(0, PARENT_TOP, 400, PARENT_HEIGHT);
    });
    containerRef = { current: container };
  });

  afterEach(() => {
    cleanup();
    parent.remove();
    vi.useRealTimers();
    if (originalVisualViewportDescriptor) {
      Object.defineProperty(
        window,
        "visualViewport",
        originalVisualViewportDescriptor
      );
    } else {
      Reflect.deleteProperty(window, "visualViewport");
    }
  });

  const advance = (ms: number) => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };

  it("clamps the terminal to the part of its region above the keyboard", () => {
    viewport.height = 500;
    const { result } = renderHook(() =>
      useVisibleTerminalHeight(containerRef, true)
    );
    advance(20);

    expect(result.current).toBe(500 - PARENT_TOP);
  });

  it("releases the clamp when the viewport settles after the last event", () => {
    viewport.height = 500;
    const { result } = renderHook(() =>
      useVisibleTerminalHeight(containerRef, true)
    );
    advance(20);
    expect(result.current).toBe(400);

    // The keyboard starts closing: focusout (and on iOS, possibly the
    // viewport resize itself) arrives while the viewport still reports the
    // keyboard-shrunk height.
    act(() => {
      window.dispatchEvent(new FocusEvent("focusout"));
    });
    advance(20);
    expect(result.current).toBe(400);

    // The viewport then reaches full height with no further event.
    viewport.height = 900;
    advance(300);

    expect(result.current).toBeNull();
  });

  it("stops measuring once the settle window has passed", () => {
    viewport.height = 900;
    renderHook(() => useVisibleTerminalHeight(containerRef, true));
    advance(2_000);

    const readsAfterSettling = parentRectReads;
    advance(2_000);

    expect(readsAfterSettling).toBeGreaterThan(0);
    expect(parentRectReads).toBe(readsAfterSettling);
  });

  it("never clamps while disabled", () => {
    viewport.height = 300;
    const { result } = renderHook(() =>
      useVisibleTerminalHeight(containerRef, false)
    );
    advance(100);

    expect(result.current).toBeNull();
    expect(parentRectReads).toBe(0);
  });
});
