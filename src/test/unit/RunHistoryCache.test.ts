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
});
