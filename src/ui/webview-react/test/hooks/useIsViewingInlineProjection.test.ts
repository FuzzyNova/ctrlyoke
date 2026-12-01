import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  useInlineProjectionReadOnly,
  useIsInlineProjectionReadOnly,
  useIsViewingInlineProjection,
} from "@hooks/useIsViewingInlineProjection";
import { useUiStore } from "@store/uiStore";
import { INLINE_PROJECTION_READ_ONLY_REASONS } from "@root/types/DashboardConstants";

const FRAME = {
  depth: 1,
  address: null,
  committed: true,
  label: "Step 2",
  summary: "Inline workflow",
};
const READ_ONLY = {
  reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
  message: "started",
};

describe("inline projection hooks", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
  });

  it("is true exactly while a frame is open", () => {
    const { result } = renderHook(() => useIsViewingInlineProjection());
    expect(result.current).toBe(false);
    act(() => useUiStore.setState({ inlineFrames: [FRAME] }));
    expect(result.current).toBe(true);
    act(() => useUiStore.setState({ inlineFrames: [] }));
    expect(result.current).toBe(false);
  });

  it("reports the read-only state only inside a projection", () => {
    useUiStore.setState({ inlineProjectionReadOnly: READ_ONLY });
    const { result } = renderHook(() => ({
      state: useInlineProjectionReadOnly(),
      flag: useIsInlineProjectionReadOnly(),
    }));
    // A stale read-only state with no frame open locks nothing.
    expect(result.current).toEqual({ state: null, flag: false });

    act(() => useUiStore.setState({ inlineFrames: [FRAME] }));
    expect(result.current).toEqual({ state: READ_ONLY, flag: true });
  });
});
