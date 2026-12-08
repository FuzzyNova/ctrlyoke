import * as assert from "assert";
import { suite, test } from "mocha";
import type { PromptFile, WorktreePresets } from "../../types/CtrlYokeTypes";
import {
  WORKTREE_PRESET_UNRESOLVED_REASONS,
  WorktreePresetUnresolvedError,
  resolveWorktreeConfig,
  resolveWorktreePreset,
  withResolvedWorktreeReference,
  worktreePresetNotDefinedMessage,
} from "../../types/WorktreePresetResolver";

const PRESETS: WorktreePresets = {
  lane: { mode: "managed", merge: true, setup: "npm ci" },
  docs: { mode: "named", branch: "agent/docs", directory: "docs-tree" },
};

suite("WorktreePresetResolver", () => {
  test("resolves a managed or named preset to a copy", () => {
    const managed = resolveWorktreePreset(PRESETS, { use: "lane" });
    assert.deepStrictEqual(managed, {
      resolved: true,
      value: { mode: "managed", merge: true, setup: "npm ci" },
    });
    assert.ok(managed.resolved);
    assert.notStrictEqual(managed.value, PRESETS.lane);
    managed.value.setup = "changed";
    assert.strictEqual(PRESETS.lane.setup, "npm ci");

    assert.deepStrictEqual(resolveWorktreePreset(PRESETS, { use: "docs" }), {
      resolved: true,
      value: { mode: "named", branch: "agent/docs", directory: "docs-tree" },
    });
  });

  test("a preset hidden from agents resolves for an authored reference, without its mcp flag", () => {
    const hidden: WorktreePresets = {
      quiet: { mode: "managed", merge: false, mcp: false },
    };
    assert.deepStrictEqual(resolveWorktreePreset(hidden, { use: "quiet" }), {
      resolved: true,
      value: { mode: "managed", merge: false },
    });
  });

  test("an undefined name, a missing catalog or a prototype name is unresolved", () => {
    for (const [presets, use] of [
      [PRESETS, "missing"],
      [undefined, "lane"],
      [{}, "lane"],
      [PRESETS, "toString"],
      [PRESETS, "constructor"],
    ] as const) {
      assert.deepStrictEqual(resolveWorktreePreset(presets, { use }), {
        resolved: false,
        reason: WORKTREE_PRESET_UNRESOLVED_REASONS.UNKNOWN_PRESET,
        message: `Preset '${use}' isn't defined in this workflow.`,
      });
    }
    assert.strictEqual(
      worktreePresetNotDefinedMessage("x"),
      "Preset 'x' isn't defined in this workflow."
    );
  });

  test("resolveWorktreeConfig passes every non-reference form through", () => {
    for (const value of [
      undefined,
      false,
      true,
      "feature/topic",
      { mode: "managed" as const, keep: true },
      { mode: "named" as const, branch: "b" },
    ]) {
      const result = resolveWorktreeConfig(value, undefined);
      assert.ok(result.resolved);
      assert.strictEqual(result.value, value);
    }
    assert.deepStrictEqual(resolveWorktreeConfig({ use: "lane" }, PRESETS), {
      resolved: true,
      value: PRESETS.lane,
    });
    assert.strictEqual(
      resolveWorktreeConfig({ use: "nope" }, PRESETS).resolved,
      false
    );
  });

  test("withResolvedWorktreeReference replaces only a reference that resolves", () => {
    const authored: PromptFile = {
      worktreePresets: PRESETS,
      worktree: { use: "docs" },
      steps: [{ prompt: "go" }],
    };
    Object.defineProperty(authored, "outerTemplate", {
      value: true,
      enumerable: false,
    });
    const resolved = withResolvedWorktreeReference(
      authored,
      authored.worktreePresets
    );
    assert.deepStrictEqual(resolved.worktree, PRESETS.docs);
    assert.strictEqual(resolved.steps, authored.steps);
    assert.strictEqual(
      (resolved as { outerTemplate?: boolean }).outerTemplate,
      true
    );
    // The authored definition keeps its reference.
    assert.deepStrictEqual(authored.worktree, { use: "docs" });

    const dangling: PromptFile = { worktree: { use: "missing" }, steps: [] };
    assert.strictEqual(
      withResolvedWorktreeReference(dangling, PRESETS),
      dangling
    );
    const plain: PromptFile = { worktree: true, steps: [] };
    assert.strictEqual(withResolvedWorktreeReference(plain, PRESETS), plain);
  });

  test("the unresolved error names the field and the preset", () => {
    assert.strictEqual(
      new WorktreePresetUnresolvedError({ use: "lane" }).message,
      "worktree: Preset 'lane' isn't defined in this workflow."
    );
    assert.strictEqual(
      new WorktreePresetUnresolvedError({ use: "lane" }, "defaults.worktree")
        .message,
      "defaults.worktree: Preset 'lane' isn't defined in this workflow."
    );
  });
});
