import * as assert from "assert";
import { countWorktreePresetReferences } from "../../types/ConditionPresetUsage";
import { worktreePresetWarnings } from "../../types/WorktreePresetWarnings";

suite("worktree preset usage and warnings", () => {
  test("counts only the root and direct inline roots, including parallel and final", () => {
    const child = {
      type: "workflow",
      workflow: {
        worktree: { use: "shared" },
        steps: [
          { type: "workflow", workflow: { worktree: { use: "nested" } } },
        ],
      },
    };
    assert.deepStrictEqual(
      countWorktreePresetReferences({
        worktree: { use: "shared" },
        steps: [
          child,
          { parallel: [child, { type: "workflow", workflow: "file.yaml" }] },
          { type: "prompt", workflow: { worktree: { use: "copy" } } },
        ],
        finalStep: child,
      }),
      { shared: 4 }
    );
    assert.deepStrictEqual(countWorktreePresetReferences(undefined), {});
  });

  test("warns both rows for normalized duplicate branches and the root conflict", () => {
    const warnings = worktreePresetWarnings(
      {
        one: { mode: "named", branch: " refs/heads/topic " },
        two: { mode: "named", branch: "topic" },
        managed: { mode: "managed" },
      },
      "topic"
    );
    assert.strictEqual(warnings.one.length, 2);
    assert.strictEqual(warnings.two.length, 2);
    assert.strictEqual(warnings.managed, undefined);
    assert.deepStrictEqual(
      worktreePresetWarnings(
        {
          blank: { mode: "named", branch: "" },
          template: { mode: "named", branch: "{{branch}}" },
        },
        ""
      ),
      {}
    );
  });
});
