import * as assert from "assert";
import { suite, test } from "mocha";
import { ClaudeContextWindowRegistry } from "../../core/harness/claude/ClaudeContextWindowRegistry";

/** Lets the registry's background probe settle. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

suite("ClaudeContextWindowRegistry", () => {
  test("answers with the offline estimate while the probe runs, then the probed window", async () => {
    const asked: string[] = [];
    const registry = new ClaudeContextWindowRegistry(async (model) => {
      asked.push(model);
      return 1_000_000;
    });

    // The name says Haiku 4: the estimate is 200k, but Claude says 1M.
    assert.strictEqual(registry.resolve("claude-haiku-4-5-custom"), 200_000);
    await settle();

    assert.strictEqual(registry.resolve("claude-haiku-4-5-custom"), 1_000_000);
    assert.deepStrictEqual(asked, ["claude-haiku-4-5-custom"]);
  });

  test("asks Claude once per model while a probe is in flight", async () => {
    let calls = 0;
    let release: (size: number) => void = () => undefined;
    const registry = new ClaudeContextWindowRegistry(() => {
      calls++;
      return new Promise<number>((resolve) => {
        release = resolve;
      });
    });

    registry.resolve("haiku");
    registry.resolve("haiku");
    registry.resolve("haiku");
    release(1_000_000);
    await settle();

    assert.strictEqual(calls, 1);
    assert.strictEqual(registry.lookup("haiku"), 1_000_000);
  });

  test("does not respawn a failing probe until the cooldown passes", async () => {
    let clock = 0;
    let calls = 0;
    const registry = new ClaudeContextWindowRegistry(
      async () => {
        calls++;
        throw new Error("claude not installed");
      },
      () => clock
    );

    assert.strictEqual(registry.resolve("haiku"), 1_000_000);
    await settle();
    registry.resolve("haiku");
    await settle();
    assert.strictEqual(calls, 1, "retried inside the cooldown");

    clock += 6 * 60_000;
    registry.resolve("haiku");
    await settle();
    assert.strictEqual(calls, 2, "never retried after the cooldown");
  });

  test("a window Claude reported on a result needs no probe", () => {
    let calls = 0;
    const registry = new ClaudeContextWindowRegistry(async () => {
      calls++;
      return 1;
    });

    registry.record("claude-haiku-5-5", 1_000_000);

    assert.strictEqual(registry.resolve("claude-haiku-5-5"), 1_000_000);
    assert.strictEqual(calls, 0);
  });

  test("ignores empty and synthetic models and nonsense sizes", async () => {
    let calls = 0;
    const registry = new ClaudeContextWindowRegistry(async () => {
      calls++;
      return 1_000_000;
    });

    registry.resolve("");
    registry.resolve("<synthetic>");
    registry.record("haiku", 0);
    registry.record("haiku", Number.NaN);
    await settle();

    assert.strictEqual(calls, 0);
    assert.strictEqual(registry.lookup("haiku"), undefined);
  });
});
