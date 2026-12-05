import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useExclusiveAppViews } from "@hooks/useExclusiveAppViews";
import { useUiStore } from "@store/uiStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";

describe("useExclusiveAppViews", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
    useWorkspaceViewerStore.getState().reset();
  });

  it("closes Search and Settings when the workspace viewer opens", () => {
    renderHook(() => useExclusiveAppViews());
    act(() => useUiStore.getState().toggleHistorySearch());

    act(() => useWorkspaceViewerStore.getState().open());

    expect(useUiStore.getState().isHistorySearchOpen).toBe(false);
    expect(useWorkspaceViewerStore.getState().isOpen).toBe(true);

    act(() => useWorkspaceViewerStore.getState().close());
    act(() => useUiStore.getState().toggleGlobalSettings());
    act(() => useWorkspaceViewerStore.getState().toggle());

    expect(useUiStore.getState().globalSettingsOpen).toBe(false);
    expect(useWorkspaceViewerStore.getState().isOpen).toBe(true);
  });

  it.each([
    ["Search", () => useUiStore.getState().toggleHistorySearch()],
    ["Settings", () => useUiStore.getState().toggleGlobalSettings()],
  ])("closes the workspace viewer when %s opens", (_name, openView) => {
    renderHook(() => useExclusiveAppViews());
    act(() => useWorkspaceViewerStore.getState().open());

    act(openView);

    expect(useWorkspaceViewerStore.getState().isOpen).toBe(false);
  });

  it.each([
    ["Search", () => useUiStore.getState().toggleHistorySearch()],
    ["Settings", () => useUiStore.getState().toggleGlobalSettings()],
    ["the workspace viewer", () => useWorkspaceViewerStore.getState().open()],
  ])("leaves focus mode when %s opens", (_name, openView) => {
    renderHook(() => useExclusiveAppViews());
    act(() => useUiStore.getState().setFocusModeOpen(true));

    act(openView);

    expect(useUiStore.getState().focusModeOpen).toBe(false);
  });

  it("keeps focus mode when an unrelated UI state changes", () => {
    renderHook(() => useExclusiveAppViews());
    act(() => useUiStore.getState().setFocusModeOpen(true));

    act(() => useUiStore.setState({ outputCollapsed: true }));

    expect(useUiStore.getState().focusModeOpen).toBe(true);
  });

  it("leaves an open view alone when an unrelated UI state changes", () => {
    renderHook(() => useExclusiveAppViews());
    act(() => useWorkspaceViewerStore.getState().open());

    act(() => useUiStore.setState({ mobileStepsOpen: true }));

    expect(useWorkspaceViewerStore.getState().isOpen).toBe(true);
  });

  it("toggles the viewer closed again", () => {
    act(() => useWorkspaceViewerStore.getState().toggle());
    expect(useWorkspaceViewerStore.getState().isOpen).toBe(true);

    act(() => useWorkspaceViewerStore.getState().toggle());
    expect(useWorkspaceViewerStore.getState().isOpen).toBe(false);
  });
});
