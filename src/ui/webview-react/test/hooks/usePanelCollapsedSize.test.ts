import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readPanelCollapsedSizePx,
  usePanelCollapsedSizePx,
} from "@hooks/usePanelCollapsedSize";
import { PANEL_COLLAPSED_SIZE_DEFAULT_PX } from "@/constants";

const VAR = "--cy-section-header-height";

describe("usePanelCollapsedSize", () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    cleanup();
    document.documentElement.style.removeProperty(VAR);
    window.matchMedia = originalMatchMedia;
  });

  it("reads the section header height from the CSS variable", () => {
    document.documentElement.style.setProperty(VAR, "38px");
    expect(readPanelCollapsedSizePx()).toBe(38);
  });

  it("falls back to the default when the variable is unset", () => {
    expect(readPanelCollapsedSizePx()).toBe(PANEL_COLLAPSED_SIZE_DEFAULT_PX);
  });

  it("re-reads the height when the pointer type changes", () => {
    let listener: ((e: MediaQueryListEvent) => void) | undefined;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => {
        listener = fn;
      },
      removeEventListener: vi.fn(),
    }));
    document.documentElement.style.setProperty(VAR, "30px");
    const { result } = renderHook(() => usePanelCollapsedSizePx());
    expect(result.current).toBe(30);

    document.documentElement.style.setProperty(VAR, "38px");
    act(() => listener?.({ matches: true } as MediaQueryListEvent));
    expect(result.current).toBe(38);
  });
});
