import * as assert from "assert";
import { suite, test } from "mocha";
import {
  childSegmentOfInlineSegment,
  inlineSegmentOfChildSegment,
} from "../../utils/ChildRunSelector";

suite("ChildRunSelector inline segments", () => {
  test("converts final, positional and UUID segments, rejecting collisions", () => {
    const id = "3f9c2a1b-7d4e-4000-8000-000000000001";
    const steps = [
      { _runtime: { stepId: id } },
      { _runtime: { stepId: "p3.2" } },
    ];
    assert.strictEqual(childSegmentOfInlineSegment(id), "3f9c2a1b7d4e");
    assert.deepStrictEqual(inlineSegmentOfChildSegment("3f9c2a1b7d4e", steps), {
      segment: id,
    });
    assert.deepStrictEqual(inlineSegmentOfChildSegment("p3.2", steps), {
      segment: "p3.2",
    });
    assert.strictEqual(inlineSegmentOfChildSegment("p4", steps), undefined);
    assert.deepStrictEqual(inlineSegmentOfChildSegment("final-2", steps), {
      segment: "finalStep",
      pass: 2,
    });
    assert.throws(() => childSegmentOfInlineSegment("finalStep"));
    assert.strictEqual(
      inlineSegmentOfChildSegment("3f9c2a1b7d4e", [
        ...steps,
        { _runtime: { stepId: "3f9c2a1b-7d4e-4000-8000-000000000002" } },
      ]),
      undefined
    );
  });
});
