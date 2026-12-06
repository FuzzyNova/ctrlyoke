import * as assert from "assert";
import { classifySubWorkflowWorktreeForDisplay } from "../../utils/WorktreeConfigShape";

suite("worktree display classification", () => {
  test("resolves presets and preserves dangling warnings", () => {
    const presets = {
      managed: { mode: "managed" as const },
      named: { mode: "named" as const, branch: "topic" },
    };
    assert.strictEqual(
      classifySubWorkflowWorktreeForDisplay({ use: "managed" }, presets).plan
        ?.placement,
      "managed"
    );
    assert.strictEqual(
      classifySubWorkflowWorktreeForDisplay({ use: "named" }, presets).plan
        ?.namedBranch,
      "topic"
    );
    const missing = classifySubWorkflowWorktreeForDisplay(
      { use: "missing" },
      presets
    );
    assert.strictEqual(missing.plan, undefined);
    assert.match(missing.warning!, /missing/);
  });
});
