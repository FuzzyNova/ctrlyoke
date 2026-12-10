import { describe, expect, it } from "vitest";
import {
  presetPickerDescription,
  presetPickerEntries,
  presetToCopyIn,
} from "@utils/presetPickerOptions";
import { PRESET_PICKER_SOURCES } from "@root/types/DashboardConstants";

interface Fake {
  tag: string;
  ok?: boolean;
}

const builtIns = { builtin: { tag: "builtin-lib" } };
// `library` is the `settingsPresetLibrary` merge, so an unreplaced built-in
// is the built-in object itself.
const library: Record<string, Fake> = {
  libA: { tag: "libA" },
  builtin: builtIns.builtin,
  libBad: { tag: "libBad", ok: false },
  shared: { tag: "library shared" },
};
const workflow: Record<string, Fake> = {
  own: { tag: "own" },
  ownBad: { tag: "ownBad", ok: false },
  shared: { tag: "workflow shared", ok: false },
};
const fits = (preset: Fake) => preset.ok !== false;

describe("presetPickerEntries", () => {
  it("lists the workflow's presets first, then library and built-in ones in library order", () => {
    expect(
      presetPickerEntries(workflow, library, builtIns).map((e) => e.name)
    ).toEqual(["own", "ownBad", "shared", "libA", "builtin", "libBad"]);
  });

  it("tags each entry with its source", () => {
    const sources = Object.fromEntries(
      presetPickerEntries(workflow, library, builtIns).map((e) => [
        e.name,
        e.source,
      ])
    );
    expect(sources).toMatchObject({
      own: PRESET_PICKER_SOURCES.WORKFLOW,
      libA: PRESET_PICKER_SOURCES.LIBRARY,
      builtin: PRESET_PICKER_SOURCES.BUILT_IN,
    });
  });

  it("labels a library entry that replaces a built-in as the library's", () => {
    const replaced = presetPickerEntries(
      undefined,
      { builtin: { tag: "mine" } },
      builtIns
    );
    expect(replaced).toEqual([
      {
        name: "builtin",
        preset: { tag: "mine" },
        source: PRESET_PICKER_SOURCES.LIBRARY,
      },
    ]);
  });

  it("filters every source by fit", () => {
    expect(
      presetPickerEntries(workflow, library, builtIns, fits).map((e) => e.name)
    ).toEqual(["own", "libA", "builtin"]);
  });

  it("lets a workflow name shadow the library entry even when the workflow's does not fit", () => {
    // `shared` is a misfit in the workflow, so it is not offered at all; the
    // library copy would collide with it.
    const names = presetPickerEntries(workflow, library, builtIns, fits).map(
      (e) => e.name
    );
    expect(names).not.toContain("shared");
    const shadowing = presetPickerEntries(
      { shared: { tag: "w" } },
      library,
      builtIns
    ).filter((e) => e.name === "shared");
    expect(shadowing).toEqual([
      {
        name: "shared",
        preset: { tag: "w" },
        source: PRESET_PICKER_SOURCES.WORKFLOW,
      },
    ]);
  });

  it("copes with missing maps", () => {
    expect(presetPickerEntries<Fake>(undefined, undefined, {})).toEqual([]);
    expect(
      presetPickerEntries(undefined, library, builtIns).map((e) => e.name)
    ).toEqual(["libA", "builtin", "libBad", "shared"]);
  });

  it("offers only what the library holds, so withheld untrusted entries never appear", () => {
    expect(
      presetPickerEntries(undefined, { libA: library.libA! }, builtIns).map(
        (e) => e.name
      )
    ).toEqual(["libA"]);
  });
});

describe("presetPickerDescription", () => {
  it("prefixes library and built-in sources and leaves the workflow's plain", () => {
    expect(
      presetPickerDescription(PRESET_PICKER_SOURCES.LIBRARY, "npm test")
    ).toBe("From your library · npm test");
    expect(
      presetPickerDescription(PRESET_PICKER_SOURCES.BUILT_IN, "git status")
    ).toBe("Built-in · git status");
    expect(
      presetPickerDescription(PRESET_PICKER_SOURCES.WORKFLOW, "npm test")
    ).toBe("npm test");
    expect(presetPickerDescription(PRESET_PICKER_SOURCES.WORKFLOW)).toBe(
      undefined
    );
    expect(presetPickerDescription(PRESET_PICKER_SOURCES.LIBRARY)).toBe(
      "From your library"
    );
  });
});

describe("presetToCopyIn", () => {
  it("returns a library preset the workflow lacks", () => {
    expect(presetToCopyIn("libA", workflow, library)).toBe(library.libA);
  });

  it("returns nothing when the workflow defines the name or the library lacks it", () => {
    expect(presetToCopyIn("shared", workflow, library)).toBeUndefined();
    expect(presetToCopyIn("ghost", workflow, library)).toBeUndefined();
    expect(presetToCopyIn("libA", undefined, undefined)).toBeUndefined();
  });
});
