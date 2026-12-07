import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import { useEditorConditionCatalog } from "@hooks/useEditorConditionCatalog";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";

const workflowOnly = { script: "echo wf" } as unknown as ConditionPreset;
const shared = { script: "echo workflow" } as unknown as ConditionPreset;
const carriedShared = { script: "echo carried" } as unknown as ConditionPreset;
const carriedOnly = { script: "echo only" } as unknown as ConditionPreset;

beforeEach(() => {
  useEditorStore.getState().resetEditor();
  useSettingsStore.setState({
    workflowProperties: {
      ...useSettingsStore.getState().workflowProperties,
      conditions: { workflowOnly, shared },
    },
  });
});
afterEach(() => {
  useSettingsStore.setState(useSettingsStore.getInitialState());
});

describe("useEditorConditionCatalog", () => {
  it("is the workflow's own map, by reference, outside a preset", () => {
    const { result } = renderHook(() => useEditorConditionCatalog());
    expect(result.current).toBe(
      useSettingsStore.getState().workflowProperties.conditions
    );
  });

  it("adds the open preset's carried conditions, which win a name clash", () => {
    const { result } = renderHook(() => useEditorConditionCatalog());
    act(() =>
      useEditorStore.getState().openPresetEditor("user", "gated", {
        conditions: { shared: carriedShared, carriedOnly },
        step: { prompt: "p" },
      })
    );
    expect(result.current).toEqual({
      workflowOnly,
      shared: carriedShared,
      carriedOnly,
    });
  });

  it("is stable between renders and returns to the workflow's map on leaving", () => {
    const { result, rerender } = renderHook(() => useEditorConditionCatalog());
    act(() =>
      useEditorStore.getState().openPresetEditor("user", "gated", {
        conditions: { carriedOnly },
        step: { prompt: "p" },
      })
    );
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);

    act(() => useEditorStore.getState().cancelEdit());
    expect(result.current).toBe(
      useSettingsStore.getState().workflowProperties.conditions
    );
  });
});
