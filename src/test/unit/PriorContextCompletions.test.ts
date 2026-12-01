import * as assert from "assert";
import { suite, test } from "mocha";
import { getPriorContextCompletionItems } from "../../completions/PriorContextCompletions";

suite("PriorContextCompletions", () => {
  test("offers every summary selector with deterministic detail", () => {
    const items = getPriorContextCompletionItems("").filter((item) =>
      item.label.includes(":summary")
    );
    assert.deepStrictEqual(
      items.map((item) => item.label),
      [
        "previous:summary",
        "previous:summary:",
        "all:summary",
        "finalStep:summary",
        "allFinalStep:summary",
        "step:summary:",
      ]
    );
    assert.ok(
      items.every((item) =>
        item.detail?.includes(
          "deterministic excerpt: head of prompt, files changed, tail of text; no AI call"
        )
      )
    );
  });

  test("without step outputs only the script-output placeholders and the parent scope remain", () => {
    const labels = getPriorContextCompletionItems("", {
      stepOutputs: false,
    }).map((item) => item.label);
    assert.ok(labels.length > 0);
    assert.ok(
      labels.every(
        (label) =>
          label === "parent:" ||
          label.startsWith("preCondition:") ||
          label.startsWith("endCondition:")
      ),
      labels.join(", ")
    );
  });

  test("offers only the parent: stub until it is typed, then every parent form", () => {
    const bare = getPriorContextCompletionItems("").filter((item) =>
      item.label.startsWith("parent")
    );
    assert.deepStrictEqual(
      bare.map((item) => item.label),
      ["parent:"]
    );
    assert.match(bare[0].detail ?? "", /launched this one/);

    const labels = getPriorContextCompletionItems("parent:").map(
      (item) => item.label
    );
    for (const expected of [
      "parent:previous",
      "parent:previous:",
      "parent:all",
      "parent:finalStep",
      "parent:allFinalStep",
      "parent:step:",
      "parent:previous:summary",
      "parent:previous:summary:",
      "parent:all:summary",
      "parent:finalStep:summary",
      "parent:allFinalStep:summary",
      "parent:step:summary:",
    ]) {
      assert.ok(labels.includes(expected), expected);
    }
    // Typing narrows to the parent forms, with the parent in the detail.
    const stepItems = getPriorContextCompletionItems("parent:step");
    assert.ok(stepItems.some((item) => item.label === "parent:step:"));
    const example = getPriorContextCompletionItems("parent:").find(
      (item) => item.label === "parent:previous:"
    );
    assert.match(example?.detail ?? "", /\$parent:previous:3/);
    for (const item of getPriorContextCompletionItems("parent:")) {
      assert.strictEqual(item.insertText, item.label);
    }
  });
});
