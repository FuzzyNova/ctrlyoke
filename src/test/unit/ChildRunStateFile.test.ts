import * as assert from "assert";
import { suite, test } from "mocha";
import { childRunStateOf } from "../../core/orchestration/ChildRunStateFile";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import { INITIAL_TIMELINE_REVISION } from "../../types/DashboardConstants";

function file(
  script: string,
  overrides: Partial<WorkingFile> = {}
): WorkingFile {
  return {
    steps: [{ type: "script", script, _runtime: { stepId: "p1" } }],
    startedAt: 100,
    definitionRevision: 1,
    _runtime: { currentIndex: 0, executionState: "running" },
    ...overrides,
  } as WorkingFile;
}

suite("childRunStateOf (design §5.5)", () => {
  test("starts a child's own timeline counter at the initial revision, whatever the root's", () => {
    const state = childRunStateOf(file("a", { definitionRevision: 7 }));
    assert.strictEqual(state.timelineRevision, INITIAL_TIMELINE_REVISION);
  });

  test("keeps the counter while the built definition's hash is unchanged, however the root moved", () => {
    const first = childRunStateOf(file("a"));
    const afterRootEdits = childRunStateOf(
      file("a", { definitionRevision: 9, startedAt: 500 }),
      first
    );
    assert.strictEqual(afterRootEdits.timelineRevision, first.timelineRevision);
    assert.strictEqual(afterRootEdits.definitionHash, first.definitionHash);
  });

  test("moves the counter, and the recorded hash, only when the definition changes", () => {
    const first = childRunStateOf(file("a"));
    const changed = childRunStateOf(file("b"), first);
    assert.strictEqual(changed.timelineRevision, first.timelineRevision + 1);
    assert.notStrictEqual(changed.definitionHash, first.definitionHash);
    // Execution state never counts as a definition change.
    const runtimeOnly = childRunStateOf(
      file("b", {
        _runtime: { currentIndex: 1, executionState: "completed" },
      }),
      changed
    );
    assert.strictEqual(runtimeOnly.timelineRevision, changed.timelineRevision);
  });
});
