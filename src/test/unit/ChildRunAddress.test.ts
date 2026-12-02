import * as assert from "assert";
import * as path from "path";
import { suite, test } from "mocha";
import * as address from "../../utils/ChildRunAddress";

suite("ChildRunAddress", () => {
  test("round trips segments, selectors, and inline selections", () => {
    assert.deepStrictEqual(
      address.parseChildRunSegment(
        address.formatChildRunSegment("finalStep", 2)
      ),
      { segment: "final-2", pass: 2 }
    );
    const selector = address.parseChildRunSelector("final-2#1/p3.2#2/p4")!;
    assert.strictEqual(
      address.formatChildRunSelector(selector),
      "final-2#1/p3.2#2/p4"
    );
    const inline = address.childRunSelectorToInlinePath(selector);
    assert.deepStrictEqual(inline.inlinePath, ["finalStep", "p3.2", "p4"]);
    assert.deepStrictEqual(
      address.inlinePathToChildRunSelector(inline.inlinePath, inline.levels),
      selector
    );
    assert.strictEqual(
      address.childRunRelativeDir([
        { segment: "p3", attempt: 2 },
        { segment: "final-1", attempt: 1 },
      ]),
      path.join("children", "p3", "2", "children", "final-1", "1")
    );
  });
  test("rejects unsafe and malformed names, passes, and attempts", () => {
    for (const value of [
      "",
      "..",
      "a\\b",
      "CON",
      "final-0",
      "final-1.5",
      "final-9007199254740992",
      "p3#0",
      "p3#1.5",
      "p3#01",
      "p3//p4",
      "p3#1#2",
    ])
      assert.strictEqual(
        address.parseChildRunSelector(value),
        undefined,
        value
      );
    assert.throws(() => address.formatChildRunSelector([{ segment: "p1/p2" }]));
    assert.throws(() =>
      address.inlinePathToChildRunSelector(["finalStep"], [{}])
    );
    assert.throws(() =>
      address.childRunRelativeDir([{ segment: "../bad", attempt: 1 }])
    );
    assert.throws(() =>
      address.childRunRelativeDir([{ segment: "p1", attempt: 0 }])
    );
  });
});
