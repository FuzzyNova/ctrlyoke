import * as assert from "assert";
import { suite, test } from "mocha";
import { seedPresets, resetPresets } from "../../types/PresetSeeding";

suite("Preset seeding", () => {
  test("built-ins win, unknown names are reported, and copies are independent", () => {
    const builtIns = { built: { value: 1 } };
    const result = seedPresets(
      builtIns,
      { built: { value: 2 }, custom: { value: 3 } },
      ["built", "custom", "missing"]
    );
    assert.deepStrictEqual(result, {
      presets: { built: { value: 1 }, custom: { value: 3 } },
      unknownNames: ["missing"],
    });
    assert.notStrictEqual(result.presets.built, builtIns.built);
  });
  test("reset preserves referenced copies", () => {
    assert.deepStrictEqual(
      resetPresets({ used: 1, unused: 2 }, { used: 3, fresh: 4 }, { used: 1 }),
      { used: 1, fresh: 4 }
    );
  });
});
