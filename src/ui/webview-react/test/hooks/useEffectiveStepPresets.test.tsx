import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEffectiveStepPresets } from "@hooks/useEffectiveStepPresets";
import { useSettingsStore } from "@store/settingsStore";
import { normalizeWorkflowProperties } from "@store/settingsStore";
import { STEP_PRESET_SOURCES } from "@root/types/StepPresetMaterializer";
import { BUILT_IN_STEP_PRESETS } from "@root/types/BuiltInStepPresets";
import type { StepPreset } from "@root/types/CtrlYokeTypes";

const preset = (prompt: string): StepPreset => ({ step: { prompt } });

function setLibrary(
  user: Record<string, StepPreset>,
  workspace: Record<string, StepPreset>
) {
  act(() => {
    const { globalSettings } = useSettingsStore.getState();
    useSettingsStore.getState().setGlobalSettings({
      ...globalSettings,
      stepPresetLibrary: { user, workspace },
    });
  });
}

function setWorkflowPresets(stepPresets: Record<string, StepPreset>) {
  act(() => {
    useSettingsStore
      .getState()
      .setWorkflowProperties(normalizeWorkflowProperties({ stepPresets }));
  });
}

describe("useEffectiveStepPresets", () => {
  beforeEach(() => {
    useSettingsStore.getState().resetSettings();
    setLibrary({}, {});
  });
  afterEach(() => cleanup());

  it("lists the built-ins when nothing else is declared", () => {
    const { result } = renderHook(() => useEffectiveStepPresets());
    expect(result.current.map((entry) => entry.name)).toEqual(
      Object.keys(BUILT_IN_STEP_PRESETS)
    );
    expect(
      result.current.every((e) => e.source === STEP_PRESET_SOURCES.BUILT_IN)
    ).toBe(true);
  });

  it("orders workflow, workspace, user, then built-ins", () => {
    setLibrary({ u: preset("u") }, { w: preset("w") });
    setWorkflowPresets({ own: preset("own") });
    const { result } = renderHook(() => useEffectiveStepPresets());
    expect(result.current.slice(0, 3).map((e) => [e.name, e.source])).toEqual([
      ["own", STEP_PRESET_SOURCES.WORKFLOW],
      ["w", STEP_PRESET_SOURCES.WORKSPACE],
      ["u", STEP_PRESET_SOURCES.USER],
    ]);
  });

  it("lets the first catalog holding a name shadow the others", () => {
    setLibrary(
      { "fix-tests": preset("user"), shared: preset("user") },
      { shared: preset("workspace") }
    );
    setWorkflowPresets({ "fix-tests": preset("workflow") });
    const { result } = renderHook(() => useEffectiveStepPresets());
    const byName = new Map(result.current.map((e) => [e.name, e]));
    expect(byName.get("fix-tests")?.source).toBe(STEP_PRESET_SOURCES.WORKFLOW);
    expect(byName.get("fix-tests")?.preset.step).toEqual({
      prompt: "workflow",
    });
    expect(byName.get("shared")?.source).toBe(STEP_PRESET_SOURCES.WORKSPACE);
    expect(result.current.filter((e) => e.name === "fix-tests")).toHaveLength(
      1
    );
  });

  it("reads the displayed target's map, so an inline projection's own map wins", () => {
    setWorkflowPresets({ parent: preset("parent") });
    const { result } = renderHook(() => useEffectiveStepPresets());
    expect(result.current[0].name).toBe("parent");
    // Entering an inline projection replaces the workflow properties with the
    // inline definition's own.
    setWorkflowPresets({ inline: preset("inline") });
    expect(result.current[0].name).toBe("inline");
    expect(result.current.some((e) => e.name === "parent")).toBe(false);
  });

  it("tolerates a settings payload without the library", () => {
    act(() => {
      const { globalSettings } = useSettingsStore.getState();
      useSettingsStore.getState().setGlobalSettings({
        ...globalSettings,
        stepPresetLibrary: undefined,
      });
    });
    const { result } = renderHook(() => useEffectiveStepPresets());
    expect(result.current).toHaveLength(
      Object.keys(BUILT_IN_STEP_PRESETS).length
    );
  });

  it("keeps its result stable across unrelated store writes", () => {
    const { result, rerender } = renderHook(() => useEffectiveStepPresets());
    const first = result.current;
    act(() => useSettingsStore.getState().setServerRunning(true));
    rerender();
    expect(result.current).toBe(first);
  });
});

describe("workflow properties payload", () => {
  it("carries the workflow's own stepPresets", () => {
    const own = { a: preset("a") };
    expect(normalizeWorkflowProperties({ stepPresets: own }).stepPresets).toBe(
      own
    );
  });
});
