import { suite, test } from "mocha";
import * as assert from "assert";
import type { WorkflowStep } from "../../types/CtrlYokeTypes";
import { findParentOutputReads } from "../../utils/ParentOutputReads";

suite("findParentOutputReads", () => {
  test("lists $parent: tokens, parent priorContext and the final step, labelled by position", () => {
    const reads = findParentOutputReads({
      priorContext: { parent: "previous" },
      steps: [
        { prompt: "no reads, only $previous" } as WorkflowStep,
        {
          prompt: "Use $parent:previous and $parent:step:1",
          endCondition: { retryPrompt: "again $parent:all" },
        } as WorkflowStep,
        { type: "script", script: "echo $parent:previous" } as WorkflowStep,
        { prompt: "x", priorContext: { parent: [1, 2] } } as WorkflowStep,
      ],
      finalStep: { prompt: "wrap up $parent:all" } as WorkflowStep,
    });
    assert.deepStrictEqual(
      reads.map(({ label }) => label),
      ["Workflow", "Step 2", "Step 4", "Final step"]
    );
    assert.deepStrictEqual(reads[1].reads, [
      "$parent:previous",
      "$parent:step:1",
      "$parent:all",
    ]);
    assert.deepStrictEqual(reads[2].reads, ['priorContext: {"parent":[1,2]}']);
  });

  test("ignores tokens inside code spans and a definition with none", () => {
    assert.deepStrictEqual(
      findParentOutputReads({
        steps: [
          { prompt: "write `$parent:previous` literally" } as WorkflowStep,
        ],
      }),
      []
    );
    assert.deepStrictEqual(findParentOutputReads({ steps: [] }), []);
  });
});
