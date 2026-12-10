import { describe, expect, it, vi } from "vitest";
import {
  applyPresetLibraryChanges,
  applyScopedPresetEdit,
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

describe("applyScopedPresetEdit", () => {
  const base = (over: Record<string, unknown>) => ({
    write: vi.fn(),
    path: "p",
    defaultsPath: "d",
    activeScope: "user" as const,
    byScope: { user: { a: 1 }, workspace: { w: 2, a: 3 } },
    defaultsByScope: { user: ["a"], workspace: ["w"] },
    builtInNames: ["builtin"],
    combined: { builtin: 0, a: 1, w: 2 },
    next: { builtin: 0, a: 1, w: 2 },
    ...over,
  });
  it("edits the holding scope, the active copy first", () => {
    const edit = base({ next: { builtin: 0, a: 9, w: 8 } });
    applyScopedPresetEdit(edit as never);
    expect(edit.write.mock.calls).toEqual([
      ["p.a", 9],
      ["p.w", 8, "workspace"],
    ]);
  });
  it("deletes the active copy of a shared name, not the other", () => {
    const edit = base({ next: { builtin: 0, w: 2 } });
    applyScopedPresetEdit(edit as never);
    expect(edit.write.mock.calls).toEqual([["p.a", undefined]]);
  });
  it("adds to the active scope and never writes built-ins", () => {
    const edit = base({ next: { builtin: 5, a: 1, w: 2, n: 4 } });
    applyScopedPresetEdit(edit as never);
    expect(edit.write.mock.calls).toEqual([["p.n", 4]]);
  });
  it("routes a withheld workspace name to the replacement confirmation only", () => {
    const edit = base({
      activeScope: "workspace",
      byScope: { user: {}, workspace: {} },
      combined: { builtin: 0 },
      next: { builtin: 0, deploy: { script: "./mine.sh" } },
      withheldWorkspaceNames: ["deploy"],
    });
    applyScopedPresetEdit(edit as never);
    expect(edit.write.mock.calls).toEqual([
      ["p.deploy", { script: "./mine.sh" }],
    ]);
  });
  it("renames in the holding scope and moves that scope's default", () => {
    const edit = base({ next: { builtin: 0, a: 1, x: 2 } });
    applyScopedPresetEdit(edit as never);
    expect(edit.write.mock.calls).toEqual([
      ["p.x", 2, "workspace"],
      ["p.w", undefined, "workspace"],
      ["d", ["x"], "workspace"],
    ]);
  });
  it("leaves the other scope's default when its copy survives a rename", () => {
    const edit = base({ next: { builtin: 0, b: 1, w: 2 } });
    applyScopedPresetEdit(edit as never);
    expect(edit.write.mock.calls).toEqual([
      ["p.b", 1],
      ["p.a", undefined],
      ["d", ["b"]],
    ]);
  });
});
