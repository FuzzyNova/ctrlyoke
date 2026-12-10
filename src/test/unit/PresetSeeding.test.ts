import * as assert from "assert";
import { suite, test } from "mocha";
import { seedPresets, resetPresets } from "../../types/PresetSeeding";
import { settingsPresetLibrary } from "../../types/SettingsDefaultPresets";

suite("Preset seeding", () => {
  test("a library entry replaces a built-in, unknown names are reported, and copies are independent", () => {
    const builtIns = { built: { value: 1 }, other: { value: 5 } };
    const library = { built: { value: 2 }, custom: { value: 3 } };
    const result = seedPresets(builtIns, library, [
      "built",
      "other",
      "custom",
      "missing",
    ]);
    assert.deepStrictEqual(result, {
      presets: {
        built: { value: 2 },
        other: { value: 5 },
        custom: { value: 3 },
      },
      unknownNames: ["missing"],
    });
    assert.notStrictEqual(result.presets.built, library.built);
    assert.notStrictEqual(result.presets.other, builtIns.other);
  });
  test("settings libraries let a library entry replace a built-in in place", () => {
    const builtIns = { first: { value: 1 }, second: { value: 2 } };
    const merged = settingsPresetLibrary(builtIns, {
      second: { value: 20 },
      own: { value: 3 },
    });
    assert.deepStrictEqual(Object.entries(merged), [
      ["first", { value: 1 }],
      ["second", { value: 20 }],
      ["own", { value: 3 }],
    ]);
    // An unreplaced built-in is the built-in object, so pickers can tell
    // the two sources apart by identity.
    assert.strictEqual(merged.first, builtIns.first);
  });
  test("reset preserves referenced copies", () => {
    assert.deepStrictEqual(
      resetPresets({ used: 1, unused: 2 }, { used: 3, fresh: 4 }, { used: 1 }),
      { used: 1, fresh: 4 }
    );
  });
});
