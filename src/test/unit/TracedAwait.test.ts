import * as assert from "assert";
import { suite, setup, teardown, test } from "mocha";
import { Log } from "../../utils/Log";
import { tracedAwait } from "../../utils/TracedAwait";

suite("tracedAwait", () => {
  let warnings: string[];
  const originalWarn = Log.warn;

  setup(() => {
    warnings = [];
    Log.warn = (message: string) => {
      warnings.push(message);
    };
  });

  teardown(() => {
    Log.warn = originalWarn;
  });

  test("returns the result and stays silent at warn level when it settles in time", async () => {
    const result = await tracedAwait("Scope", "quick", async () => 7, 5_000);
    assert.strictEqual(result, 7);
    assert.deepStrictEqual(warnings, []);
  });

  test("rethrows the operation's error", async () => {
    await assert.rejects(
      tracedAwait("Scope", "boom", async () => {
        throw new Error("boom");
      }),
      /boom/
    );
  });

  test("names an await still pending after the stall limit, then reports its settlement", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = tracedAwait("Scope", "gated read", () => gate, 20);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.strictEqual(warnings.length, 1, JSON.stringify(warnings));
    assert.match(warnings[0], /\[Scope\] gated read: still pending after 20ms/);
    release();
    await pending;
    assert.strictEqual(warnings.length, 2, JSON.stringify(warnings));
    assert.match(warnings[1], /\[Scope\] gated read: settled after \d+ms/);
  });
});
