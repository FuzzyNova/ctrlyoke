import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isInstalledWebApp, isIosDevice } from "@utils/platform";
import {
  installStatusBarOverlap,
  STATUS_BAR_HEIGHT_STORAGE_KEY,
  STATUS_BAR_OVERLAP_CSS_VAR,
} from "@utils/statusBarOverlap";
import { visibleViewportBounds } from "@utils/visibleViewport";

vi.mock("@utils/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@utils/platform")>()),
  isIosDevice: vi.fn(),
  isInstalledWebApp: vi.fn(),
}));

describe("installStatusBarOverlap", () => {
  let cleanup: (() => void) | undefined;
  const root = document.documentElement;
  const overlap = () => root.style.getPropertyValue(STATUS_BAR_OVERLAP_CSS_VAR);

  function setPage(width: number, height: number) {
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", height);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(isIosDevice).mockReturnValue(true);
    vi.mocked(isInstalledWebApp).mockReturnValue(true);
    vi.stubGlobal("screen", { width: 375, height: 812 });
    localStorage.clear();
    setPage(375, 762);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    root.style.removeProperty("--safe-area-top");
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("adds no padding while the page starts below the status bar", () => {
    root.style.setProperty("--safe-area-top", "50px");
    cleanup = installStatusBarOverlap();
    expect(overlap()).toBe("");
    expect(localStorage.getItem(STATUS_BAR_HEIGHT_STORAGE_KEY)).toBe("50");
  });

  it("clears the measured status bar when the page grows under it, and recovers", () => {
    cleanup = installStatusBarOverlap();
    setPage(375, 812);
    window.dispatchEvent(new Event("resize"));
    expect(overlap()).toBe("50px");
    expect(visibleViewportBounds().top).toBe(50);

    setPage(375, 762);
    window.dispatchEvent(new Event("resize"));
    expect(overlap()).toBe("0px");
  });

  it("catches a resize that lands after the resume event", () => {
    cleanup = installStatusBarOverlap();
    document.dispatchEvent(new Event("visibilitychange"));
    setPage(375, 812);
    vi.advanceTimersByTime(500);
    expect(overlap()).toBe("50px");
  });

  it("uses the safe area, then a fallback, before a height was measured", () => {
    setPage(375, 812);
    cleanup = installStatusBarOverlap();
    expect(overlap()).toBe("62px");
    cleanup();

    root.style.setProperty("--safe-area-top", "47px");
    cleanup = installStatusBarOverlap();
    expect(overlap()).toBe("47px");
  });

  it("keeps the padding while the keyboard shortens the page", () => {
    setPage(375, 812);
    cleanup = installStatusBarOverlap();
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    setPage(375, 460);
    window.dispatchEvent(new Event("resize"));
    expect(overlap()).toBe("62px");
  });

  it("ignores landscape", () => {
    setPage(812, 375);
    cleanup = installStatusBarOverlap();
    expect(overlap()).toBe("");
  });

  it("does nothing in a browser tab or on other platforms", () => {
    setPage(375, 812);
    vi.mocked(isInstalledWebApp).mockReturnValue(false);
    cleanup = installStatusBarOverlap();
    expect(overlap()).toBe("");

    vi.mocked(isInstalledWebApp).mockReturnValue(true);
    vi.mocked(isIosDevice).mockReturnValue(false);
    cleanup = installStatusBarOverlap();
    expect(overlap()).toBe("");
  });
});
