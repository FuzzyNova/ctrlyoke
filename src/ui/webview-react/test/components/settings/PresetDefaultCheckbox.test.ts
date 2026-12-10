import { describe, expect, it } from "vitest";
import {
  combinePresetLibraries,
  unreplacedBuiltInNames,
} from "@components/shared/PresetDefaultCheckbox";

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
      "user"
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

  it("lets a library entry replace a built-in in its position", () => {
    const builtIns = { first: 1, second: 2 };
    const combined = combinePresetLibraries(
      builtIns,
      { user: { second: 20, own: 3 }, workspace: { second: 200 } },
      "user"
    );

    expect(Object.entries(combined)).toEqual([
      ["first", 1],
      ["second", 20],
      ["own", 3],
    ]);
    // The other scope's copy shows when the active scope has none.
    expect(
      combinePresetLibraries(
        builtIns,
        { user: {}, workspace: { second: 200 } },
        "user"
      ).second
    ).toBe(200);
  });
});

describe("unreplacedBuiltInNames", () => {
  it("lists only built-ins no library scope replaces", () => {
    expect(
      unreplacedBuiltInNames(
        { a: 1, b: 2, c: 3 },
        { user: { b: 20 }, workspace: { c: 30 } }
      )
    ).toEqual(["a"]);
  });
});
