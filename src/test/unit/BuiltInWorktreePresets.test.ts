import * as assert from "assert";
import {
  BUILT_IN_WORKTREE_PRESETS,
  effectiveTemplateWorktreePresets,
  getReservedWorktreePresetNames,
} from "../../types/BuiltInWorktreePresets";

suite("Built-in worktree presets", () => {
  test("reserves frozen presets and copies them into templates", () => {
    assert.deepStrictEqual(getReservedWorktreePresetNames(), [
      "isolated",
      "merge-back",
    ]);
    assert.ok(Object.isFrozen(BUILT_IN_WORKTREE_PRESETS));
    for (const preset of Object.values(BUILT_IN_WORKTREE_PRESETS))
      assert.ok(Object.isFrozen(preset));
    const result = effectiveTemplateWorktreePresets({
      _templateMeta: { worktreePresets: ["isolated", "merge-back"] },
    });
    assert.deepStrictEqual(result, {
      isolated: { mode: "managed" },
      "merge-back": { mode: "managed", merge: true },
    });
    assert.notStrictEqual(
      (result as Record<string, unknown>).isolated,
      BUILT_IN_WORKTREE_PRESETS.isolated
    );
  });
});
