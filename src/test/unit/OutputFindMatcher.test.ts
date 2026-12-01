import * as assert from "assert";
import { findOccurrences } from "../../utils/OutputFindMatcher";

suite("OutputFindMatcher", () => {
  test("finds non-overlapping literal matches with optional case sensitivity", () => {
    assert.deepStrictEqual(
      findOccurrences("Alpha alpha ALPHA", "alpha", false),
      [0, 6, 12]
    );
    assert.deepStrictEqual(
      findOccurrences("Alpha alpha ALPHA", "alpha", true),
      [6]
    );
    assert.deepStrictEqual(findOccurrences("aaaa", "aa", true), [0, 2]);
    assert.deepStrictEqual(findOccurrences("a.b aab", ".", true), [1]);
    assert.deepStrictEqual(findOccurrences("anything", "", false), []);
  });
});
