import * as assert from "assert";
import * as path from "path";
import { suite, test } from "mocha";
import * as address from "../../utils/ChildRunAddress";

suite("ChildRunAddress", () => {
  test("maps UUIDs to short segments and refuses collisions", () => {
    const id = "3F9C2A1B-7D4E-4000-8000-000000000001";
    assert.strictEqual(address.childRunSegmentOfStep(id), "3f9c2a1b7d4e");
    assert.strictEqual(address.childRunSegmentOfStep("p3.2"), "p3.2");
    assert.strictEqual(address.childRunSegmentOfStep("final-2"), "final-2");
    assert.strictEqual(
      address.childRunSegmentOfStep("finalStep", 2),
      "final-2"
    );
    const first = { _runtime: { stepId: id } };
    assert.strictEqual(
      address.resolveChildSegmentStep([first], "3f9c2a1b7d4e"),
      first
    );
    assert.throws(
      () =>
        address.resolveChildSegmentStep(
          [
            first,
            { _runtime: { stepId: "3f9c2a1b-7d4e-4000-8000-000000000002" } },
          ],
          "3f9c2a1b7d4e"
        ),
      address.ChildRunSegmentCollisionError
    );
  });
  test("unformattable step IDs never match a segment", () => {
    for (const stepId of ["final", "finalStep", "bad#id", "bad/id"]) {
      assert.strictEqual(address.stepMatchesChildSegment(stepId, "p1"), false);
    }
  });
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
    assert.deepStrictEqual(
      address.inlinePathToChildRunSelector(
        ["finalStep", "p3.2", "p4"],
        [{ pass: 2, attempt: 1 }, { attempt: 2 }, {}]
      ),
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
