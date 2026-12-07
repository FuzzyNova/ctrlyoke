import { describe, expect, it, vi } from "vitest";
import {
  applyPresetLibraryChanges,
  deletePresetLibraryEntry,
  setPresetLibraryEntry,
} from "@utils/presetLibraryWrites";

describe("preset library writes", () => {
  it("sets and deletes one entry", () => {
    const write = vi.fn();
    setPresetLibraryEntry(write, "presets", "one", { x: 1 });
    deletePresetLibraryEntry(write, "presets", "two");
    expect(write.mock.calls).toEqual([
      ["presets.one", { x: 1 }],
      ["presets.two", undefined],
    ]);
  });
  it("renames with a set and a delete", () => {
    const write = vi.fn();
    applyPresetLibraryChanges(write, "presets", { old: 1 }, { renamed: 1 });
    expect(write.mock.calls).toEqual([
      ["presets.renamed", 1],
      ["presets.old", undefined],
    ]);
  });
  it("writes only added, changed and removed entries", () => {
    const write = vi.fn();
    applyPresetLibraryChanges(
      write,
      "presets",
      { same: { x: 1 }, changed: { x: 1 }, removed: { x: 1 } },
      { same: { x: 1 }, changed: { x: 2 }, added: { x: 3 } }
    );
    expect(write.mock.calls).toEqual([
      ["presets.changed", { x: 2 }],
      ["presets.added", { x: 3 }],
      ["presets.removed", undefined],
    ]);
  });
  it("refuses dotted names before writing anything", () => {
    const write = vi.fn();
    expect(() =>
      applyPresetLibraryChanges(
        write,
        "presets",
        {},
        { valid: 1, "bad.name": 2 }
      )
    ).toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(() =>
      deletePresetLibraryEntry(write, "presets", "bad.name")
    ).toThrow();
  });
});
