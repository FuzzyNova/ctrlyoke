import { describe, expect, it } from "vitest";
import { combinePresetLibraries } from "@components/shared/PresetDefaultCheckbox";

describe("combinePresetLibraries", () => {
  it("keeps prototype-named presets from the other scope as own keys", () => {
    const builtIns = {};
    const user = { mine: 1 };
    const workspace = JSON.parse(
      '{"constructor":2,"toString":3,"__proto__":4}'
    ) as Record<string, number>;
    const combined = combinePresetLibraries(
      builtIns,
      { user, workspace },
      "user",
      []
    );

    expect(Object.getPrototypeOf(combined)).toBeNull();
    expect(Object.keys(combined)).toEqual([
      "mine",
      "constructor",
      "toString",
      "__proto__",
    ]);
    expect(Object.prototype.hasOwnProperty.call(combined, "__proto__")).toBe(
      true
    );
    expect(combined.__proto__).toBe(4);
  });
});
