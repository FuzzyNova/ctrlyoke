import { suite, test } from "mocha";
import * as assert from "assert";
import {
  RunHistoryCache,
  type RunHistoryCacheKeyParts,
} from "../../core/orchestration/RunHistoryCache";
import type { WorkflowOutputHistory } from "../../types/OutputHistoryTypes";
import {
  RunSecretRedactor,
  secretRedactionService,
} from "../../utils/SecretRedactionService";

function parts(name: string, nextSequence = 1): RunHistoryCacheKeyParts {
  return {
    manifestPath: `/state/${name}/manifest.json`,
    nextSequence,
    lastUpdatedAt: 1,
    sourceFilesStamp: "1:1",
    importedFromKey: "null",
  };
}

function history(payload = "x"): WorkflowOutputHistory {
  return { payload } as unknown as WorkflowOutputHistory;
}

suite("RunHistoryCache", () => {
  test("evicts the least recently used entry beyond the entry limit", async () => {
    const cache = new RunHistoryCache({ maxEntries: 2, maxBytes: 1024 * 1024 });
    let builds = 0;
    const build = async () => {
      builds += 1;
      return history();
    };
    await cache.getOrBuild(parts("a"), build);
    await cache.getOrBuild(parts("b"), build);
    // Touch a so b is the least recently used.
    await cache.getOrBuild(parts("a"), build);
    await cache.getOrBuild(parts("c"), build);
    assert.strictEqual(cache.size, 2);
    assert.strictEqual(builds, 3);

    await cache.getOrBuild(parts("a"), build);
    assert.strictEqual(builds, 3, "a survived");
    await cache.getOrBuild(parts("b"), build);
    assert.strictEqual(builds, 4, "b was evicted");
  });

  test("keeps an entry over the byte budget and evicts older entries", async () => {
    const cache = new RunHistoryCache({ maxEntries: 3, maxBytes: 64 });
    let builds = 0;
    const build = async () => {
      builds += 1;
      return history("y".repeat(200));
    };
    await cache.getOrBuild(parts("small"), async () => history());
    const first = await cache.getOrBuild(parts("big"), build);
    const second = await cache.getOrBuild(parts("big"), build);
    assert.ok(first?.history);
    assert.strictEqual(cache.size, 1);
    assert.strictEqual(builds, 1);
    assert.strictEqual(second?.cacheHit, true);
    assert.strictEqual(cache.peek(parts("small")), undefined);
  });

  test("evicts older entries when the byte budget is exceeded in total", async () => {
    const cache = new RunHistoryCache({ maxEntries: 5, maxBytes: 150 });
    const build = async () => history("z".repeat(60));
    await cache.getOrBuild(parts("a"), build);
    await cache.getOrBuild(parts("b"), build);
    assert.strictEqual(cache.size, 2);
    await cache.getOrBuild(parts("c"), build);
    assert.strictEqual(cache.size, 2, "oldest entry dropped to fit the budget");
  });

  test("pins survive entry and byte pressure until moved or dropped", async () => {
    const cache = new RunHistoryCache({ maxEntries: 1, maxBytes: 1 });
    const a = (await cache.getOrBuild(parts("a"), async () => history()))!
      .history;
    cache.pin("client", a);
    const b = (await cache.getOrBuild(parts("b"), async () => history()))!
      .history;
    assert.strictEqual(cache.peek(parts("a")), a);
    assert.strictEqual(
      cache.peekPinned("client", parts("a").manifestPath, 1),
      a
    );
    cache.pin("client", b);
    assert.strictEqual(cache.peek(parts("a")), undefined);
    await cache.getOrBuild(parts("c"), async () => history());
    assert.strictEqual(cache.peek(parts("b")), b);
    cache.unpin("client");
    assert.strictEqual(cache.peek(parts("b")), undefined);
  });

  test("a failed build is not remembered", async () => {
    const cache = new RunHistoryCache();
    await assert.rejects(
      cache.getOrBuild(parts("a"), async () => {
        throw new Error("disk error");
      }),
      /disk error/
    );
    const result = await cache.getOrBuild(parts("a"), async () => history());
    assert.strictEqual(result?.cacheHit, false);
    assert.ok(result?.history);
  });

  test("concurrent requests for one key share one build", async () => {
    const cache = new RunHistoryCache();
    let builds = 0;
    const build = async () => {
      builds += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return history();
    };
    const [a, b] = await Promise.all([
      cache.getOrBuild(parts("a"), build),
      cache.getOrBuild(parts("a"), build),
    ]);
    assert.strictEqual(builds, 1);
    assert.strictEqual(a?.history, b?.history);
  });

  test("a secret registered during a build leaves the result unmarked and uncached", async () => {
    const cache = new RunHistoryCache();
    const redactor = new RunSecretRedactor();
    let dispose: (() => void) | undefined;
    try {
      const result = await cache.getOrBuild(parts("a"), async () => {
        dispose = secretRedactionService.register(redactor);
        return history();
      });
      assert.ok(result?.history);
      assert.strictEqual(cache.size, 0);
      assert.ok(
        !secretRedactionService.isRedactedAtCurrentGeneration(result.history)
      );
    } finally {
      dispose?.();
    }
  });

  test("clear drops every entry and returns null for an address without history", async () => {
    const cache = new RunHistoryCache();
    await cache.getOrBuild(parts("a"), async () => history());
    cache.clear();
    assert.strictEqual(cache.size, 0);
    assert.strictEqual(
      await cache.getOrBuild(parts("b"), async () => null),
      null
    );
  });

  test("accounts bytes exactly as the serialized history would measure", async () => {
    const make = () => history("é😀".repeat(20) + '"\n');
    const bytes = Buffer.byteLength(JSON.stringify(make()), "utf8");
    // Two entries fit a budget of exactly their combined size, and not one byte less.
    const fits = new RunHistoryCache({ maxEntries: 5, maxBytes: bytes * 2 });
    await fits.getOrBuild(parts("a"), async () => make());
    await fits.getOrBuild(parts("b"), async () => make());
    assert.strictEqual(fits.size, 2);
    const tight = new RunHistoryCache({
      maxEntries: 5,
      maxBytes: bytes * 2 - 1,
    });
    await tight.getOrBuild(parts("a"), async () => make());
    await tight.getOrBuild(parts("b"), async () => make());
    assert.strictEqual(tight.size, 1);
  });

  test("a paged delivery never builds the full history JSON", async () => {
    const stringify = JSON.stringify;
    const cache = new RunHistoryCache(undefined, 64);
    const big = history("p".repeat(500));
    const result = await cache.getOrBuild(parts("big"), async () => big);
    assert.ok(result);
    let fullStringifies = 0;
    JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
      if (
        value &&
        typeof value === "object" &&
        (value as { payload?: string }).payload?.length === 500
      ) {
        fullStringifies += 1;
      }
      return (stringify as (...args: unknown[]) => string)(value, ...rest);
    }) as typeof JSON.stringify;
    try {
      assert.strictEqual(cache.getSerializedHistory(result.history), undefined);
    } finally {
      JSON.stringify = stringify;
    }
    assert.strictEqual(fullStringifies, 0);
    assert.strictEqual(cache.getSerializedHistory({}), undefined);
  });

  test("a history under the paging threshold serializes lazily to the same JSON and keeps it", async () => {
    const stringify = JSON.stringify;
    let stringifies = 0;
    const cache = new RunHistoryCache();
    const small = history("tiny-whole-history");
    JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
      if (
        value &&
        (value as { payload?: string }).payload === "tiny-whole-history"
      ) {
        stringifies += 1;
      }
      return (stringify as (...args: unknown[]) => string)(value, ...rest);
    }) as typeof JSON.stringify;
    try {
      const result = await cache.getOrBuild(parts("a"), async () => small);
      assert.ok(result);
      assert.strictEqual(
        stringifies,
        0,
        "building measures without stringifying"
      );
      const first = cache.getSerializedHistory(result.history);
      const second = cache.getSerializedHistory(result.history);
      assert.strictEqual(first, stringify(result.history));
      assert.strictEqual(second, first);
      assert.strictEqual(stringifies, 1, "built once, then reused");
    } finally {
      JSON.stringify = stringify;
    }
  });

  test("a paged history's JSON is registered when its paged form is built", async () => {
    const cache = new RunHistoryCache(undefined, 64);
    const result = await cache.getOrBuild(
      parts("p"),
      async () =>
        ({
          workflowId: "w",
          runId: 1,
          startedAt: 1,
          executionState: "COMPLETED",
          promptOutputs: {},
          orderedEntries: [],
          activityEntries: [],
          padding: "q".repeat(200),
        }) as never
    );
    assert.ok(result);
    const paged = cache.getDelivery(result.history).paged;
    assert.ok(paged);
    assert.strictEqual(
      cache.getSerializedHistory(paged.history),
      JSON.stringify(paged.history)
    );
  });
});
