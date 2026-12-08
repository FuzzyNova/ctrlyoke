import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorktreePreset } from "@root/types/CtrlYokeTypes";
import {
  useEditorConditionCatalog,
  useEditorResolvableConditions,
} from "@hooks/useEditorConditionCatalog";
import { useEditorWorktreeCatalog } from "@hooks/useEditorWorktreeCatalog";
import { useSettingsStore } from "@store/settingsStore";

const own: WorktreePreset = { mode: "named", branch: "own" } as WorktreePreset;
const libraryOnly: WorktreePreset = {
  mode: "named",
  branch: "lib",
} as WorktreePreset;
const libraryShared: WorktreePreset = {
  mode: "named",
  branch: "lib-shared",
} as WorktreePreset;

beforeEach(() => {
  const state = useSettingsStore.getState();
  useSettingsStore.setState({
    globalSettings: {
      ...state.globalSettings,
      worktreePresets: { libraryOnly, own: libraryShared },
      conditionPresets: { gate: { usedAs: "any", script: "gate" } },
    },
    workflowProperties: {
      ...state.workflowProperties,
      worktreePresets: { own },
    },
  });
});
afterEach(() => {
  useSettingsStore.setState(useSettingsStore.getInitialState());
});

describe("editor catalogs resolve library presets until a save copies them in", () => {
  it("worktrees: the workflow's name wins, library and built-ins resolve", () => {
    const { result } = renderHook(() => useEditorWorktreeCatalog());
    expect(result.current.own).toBe(own);
    expect(result.current.libraryOnly).toEqual(libraryOnly);
    expect(result.current.isolated).toBeDefined();
  });

  it("conditions: the pure catalog is unchanged, the resolvable one adds the library", () => {
    const pure = renderHook(() => useEditorConditionCatalog());
    expect(pure.result.current?.gate).toBeUndefined();
    const resolvable = renderHook(() => useEditorResolvableConditions());
    expect(resolvable.result.current.gate).toBeDefined();
    expect(resolvable.result.current.committed).toBeDefined();
  });
});
