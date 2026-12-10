import * as assert from "assert";
import { suite, test } from "mocha";
import { BoundedLruCache } from "../../utils/BoundedLruCache";

suite("BoundedLruCache", () => {
  test("promotes hits on get(), preserves order on peek(), and evicts the least-recently-used entry", () => {
    const cache = new BoundedLruCache<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    assert.strictEqual(cache.size, 2);

    // peek() must not promote "a"
    assert.strictEqual(cache.peek("a"), 1);
    cache.set("c", 3);
    assert.strictEqual(cache.has("a"), false);
    assert.strictEqual(cache.peek("b"), 2);
    assert.strictEqual(cache.peek("c"), 3);

    // get() promotes "b" ahead of "c"
    assert.strictEqual(cache.get("b"), 2);
    cache.set("d", 4);
    assert.strictEqual(cache.has("c"), false);
    assert.strictEqual(cache.get("b"), 2);
    assert.strictEqual(cache.get("d"), 4);

    assert.strictEqual(cache.delete("b"), true);
    assert.strictEqual(cache.delete("b"), false);
    assert.strictEqual(cache.size, 1);

    cache.clear();
    assert.strictEqual(cache.size, 0);
  });

  test("ignores writes when maxEntries is non-positive", () => {
    const cache = new BoundedLruCache<string, number>(0);
    cache.set("a", 1);
    assert.strictEqual(cache.size, 0);
    assert.strictEqual(cache.get("a"), undefined);
  });
});
