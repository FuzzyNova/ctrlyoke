import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  LIVE_USAGE_WRITE_INTERVAL_MS,
  LiveUsageRecorder,
} from "../../core/orchestration/LiveUsageRecorder";
import {
  LIVE_USAGE_READ_STATUS,
  finalPassLiveUsageKey,
  readLiveUsageEntry,
  readLiveUsageFile,
  type LiveUsageEntry,
} from "../../utils/LiveUsageFile";
import { removeTempDir } from "../helpers/tempWorkspace";

function entry(key: string, used: number, asOf = 1): LiveUsageEntry {
  return {
    target: key,
    attemptIndex: 0,
    contextWindow: { usedTokens: used, size: 100 },
    asOf,
  };
}

/** Manual clock + timer so throttling is deterministic. */
class FakeClock {
  time = 1000;
  private pending: { cb: () => void; at: number; handle: number } | undefined;
  private nextHandle = 1;
  readonly now = () => this.time;
  readonly setTimer = (cb: () => void, ms: number) => {
    const handle = this.nextHandle++;
    this.pending = { cb, at: this.time + ms, handle };
    return handle;
  };
  readonly clearTimer = (handle: unknown) => {
    if (this.pending?.handle === handle) {
      this.pending = undefined;
    }
  };
  get hasTimer(): boolean {
    return this.pending !== undefined;
  }
  advance(ms: number): void {
    this.time += ms;
    if (this.pending && this.pending.at <= this.time) {
      const { cb } = this.pending;
      this.pending = undefined;
      cb();
    }
  }
}

suite("LiveUsageRecorder", () => {
  let dir: string;
  let file: string;
  let clock: FakeClock;

  const makeRecorder = (target = file) =>
    new LiveUsageRecorder(target, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

  setup(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-liveusage-"));
    file = path.join(dir, "live-usage.json");
    clock = new FakeClock();
  });

  teardown(async () => {
    await removeTempDir(dir);
  });

  test("a burst writes once immediately and once more with the last value", async () => {
    const recorder = makeRecorder();
    recorder.record("a", entry("a", 1));
    await recorder.flush();
    // The first reading went out at once; flush above did not wait on a timer.
    assert.strictEqual(
      (await readLiveUsageEntry(file, "a"))?.contextWindow?.usedTokens,
      1
    );

    recorder.record("a", entry("a", 2));
    recorder.record("a", entry("a", 3));
    recorder.record("a", entry("a", 4));
    assert.ok(clock.hasTimer, "trailing write is scheduled");
    assert.strictEqual(
      (await readLiveUsageEntry(file, "a"))?.contextWindow?.usedTokens,
      1,
      "throttled readings are not written yet"
    );

    clock.advance(LIVE_USAGE_WRITE_INTERVAL_MS);
    await recorder.flush();
    assert.strictEqual(
      (await readLiveUsageEntry(file, "a"))?.contextWindow?.usedTokens,
      4
    );
  });

  test("flush lands a pending reading without waiting for the timer", async () => {
    const recorder = makeRecorder();
    recorder.record("a", entry("a", 1));
    await recorder.flush();
    recorder.record("a", entry("a", 9));
    await recorder.flush();
    assert.strictEqual(clock.hasTimer, false);
    assert.strictEqual(
      (await readLiveUsageEntry(file, "a"))?.contextWindow?.usedTokens,
      9
    );
  });

  test("concurrent targets keep separate entries", async () => {
    const recorder = makeRecorder();
    recorder.record("step-1", entry("step-1", 10));
    recorder.record(finalPassLiveUsageKey(2), entry("final:2", 20));
    await recorder.flush();
    const result = await readLiveUsageFile(file);
    assert.strictEqual(result.status, LIVE_USAGE_READ_STATUS.OK);
    if (result.status === LIVE_USAGE_READ_STATUS.OK) {
      assert.deepStrictEqual(Object.keys(result.file.steps).sort(), [
        "final:2",
        "step-1",
      ]);
      assert.strictEqual(
        result.file.steps["step-1"].contextWindow?.usedTokens,
        10
      );
      assert.strictEqual(
        result.file.steps["final:2"].contextWindow?.usedTokens,
        20
      );
    }
  });

  test("a new recorder keeps entries an earlier one wrote", async () => {
    const first = makeRecorder();
    first.record("a", entry("a", 1));
    await first.flush();
    const second = makeRecorder();
    second.record("b", entry("b", 2));
    await second.flush();
    assert.ok(await readLiveUsageEntry(file, "a"));
    assert.ok(await readLiveUsageEntry(file, "b"));
  });

  test("a write failure never throws", async () => {
    const recorder = makeRecorder(
      path.join(dir, "missing-dir", "live-usage.json")
    );
    assert.doesNotThrow(() => recorder.record("a", entry("a", 1)));
    await recorder.flush();
    recorder.record("a", entry("a", 2));
    await recorder.flush();
    assert.strictEqual(
      (
        await readLiveUsageFile(
          path.join(dir, "missing-dir", "live-usage.json")
        )
      ).status,
      "absent"
    );
  });

  test("never overwrites a newer-version file", async () => {
    const newer = JSON.stringify({ schemaVersion: 99, steps: { x: 1 } });
    await fs.writeFile(file, newer);
    const recorder = makeRecorder();
    recorder.record("a", entry("a", 1));
    await recorder.flush();
    assert.strictEqual(await fs.readFile(file, "utf8"), newer);
  });
});

suite("readLiveUsageFile", () => {
  let dir: string;
  let file: string;

  setup(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-liveusage-r-"));
    file = path.join(dir, "live-usage.json");
  });

  teardown(async () => {
    await removeTempDir(dir);
  });

  test("missing file reads as absent", async () => {
    assert.deepStrictEqual(await readLiveUsageFile(file), {
      status: LIVE_USAGE_READ_STATUS.ABSENT,
    });
    assert.strictEqual(await readLiveUsageEntry(file, "a"), undefined);
  });

  test("corrupt or wrongly shaped files read as absent", async () => {
    for (const body of [
      "{not json",
      "null",
      "[]",
      '{"schemaVersion":1}',
      '{"steps":{}}',
    ]) {
      await fs.writeFile(file, body);
      assert.deepStrictEqual(
        await readLiveUsageFile(file),
        { status: LIVE_USAGE_READ_STATUS.ABSENT },
        body
      );
    }
  });

  test("a newer version reads as newer and yields no entry", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ schemaVersion: 2, steps: { a: entry("a", 1) } })
    );
    assert.deepStrictEqual(await readLiveUsageFile(file), {
      status: LIVE_USAGE_READ_STATUS.NEWER,
    });
    assert.strictEqual(await readLiveUsageEntry(file, "a"), undefined);
  });

  test("skips malformed entries and returns valid ones", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({
        schemaVersion: 1,
        steps: { a: entry("a", 5), b: { nope: true } },
      })
    );
    assert.strictEqual(
      (await readLiveUsageEntry(file, "a"))?.contextWindow?.usedTokens,
      5
    );
    assert.strictEqual(await readLiveUsageEntry(file, "b"), undefined);
  });
});
