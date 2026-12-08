import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  DEFAULT_MAX_CONCURRENT_RUNS,
  ENTRY_STATE,
  STALE_HEARTBEAT_MS,
  acquireTestRunSlot,
  evaluateQueue,
  parseMaxConcurrentRuns,
  readLiveEntries,
} from "./test-run-queue.mjs";

const OTHER_PID = 424242;

function writeEntry(dir, name, record, ageMs = 0) {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify(record));
  if (ageMs > 0) {
    const then = new Date(Date.now() - ageMs);
    utimesSync(file, then, then);
  }
  return file;
}

function entry(file, state, startedAt) {
  return { pid: OTHER_PID, worktree: "/w", startedAt, state, file };
}

describe("parseMaxConcurrentRuns", () => {
  it("defaults when unset or blank", () => {
    assert.deepEqual(parseMaxConcurrentRuns(undefined), {
      max: DEFAULT_MAX_CONCURRENT_RUNS,
      invalid: false,
    });
    assert.equal(parseMaxConcurrentRuns("  ").max, DEFAULT_MAX_CONCURRENT_RUNS);
  });

  it("treats 0 as unlimited", () => {
    assert.equal(parseMaxConcurrentRuns("0").max, Infinity);
  });

  it("accepts a positive whole number", () => {
    assert.deepEqual(parseMaxConcurrentRuns(" 2 "), { max: 2, invalid: false });
  });

  it("flags anything else and falls back to the default", () => {
    for (const raw of ["two", "-1", "1.5"]) {
      assert.deepEqual(parseMaxConcurrentRuns(raw), {
        max: DEFAULT_MAX_CONCURRENT_RUNS,
        invalid: true,
      });
    }
  });
});

describe("evaluateQueue", () => {
  it("lets the first waiter start when nothing is running", () => {
    const entries = [
      entry("b", ENTRY_STATE.WAITING, 2),
      entry("a", ENTRY_STATE.WAITING, 1),
    ];
    assert.equal(evaluateQueue(entries, "a", 1).canStart, true);
    assert.equal(evaluateQueue(entries, "b", 1).canStart, false);
  });

  it("keeps a running entry's slot even if it registered later", () => {
    const entries = [
      entry("mine", ENTRY_STATE.WAITING, 1),
      entry("other", ENTRY_STATE.RUNNING, 5),
    ];
    const decision = evaluateQueue(entries, "mine", 1);
    assert.equal(decision.canStart, false);
    assert.deepEqual(
      decision.running.map((e) => e.file),
      ["other"]
    );
  });

  it("admits up to max runs at once", () => {
    const entries = [
      entry("r", ENTRY_STATE.RUNNING, 0),
      entry("a", ENTRY_STATE.WAITING, 1),
      entry("b", ENTRY_STATE.WAITING, 2),
    ];
    assert.equal(evaluateQueue(entries, "a", 2).canStart, true);
    const b = evaluateQueue(entries, "b", 2);
    assert.equal(b.canStart, false);
    assert.deepEqual(
      b.ahead.map((e) => e.file),
      ["a"]
    );
  });

  it("puts a run whose own entry was pruned at the back of the line", () => {
    const entries = [entry("a", ENTRY_STATE.WAITING, 1)];
    assert.equal(evaluateQueue(entries, "gone", 1).canStart, false);
    assert.equal(evaluateQueue(entries, "gone", 2).canStart, true);
  });
});

describe("queue directory", () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cy-test-run-queue-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("prunes entries whose process is dead or whose heartbeat stopped", () => {
    const alive = writeEntry(dir, "alive", {
      pid: OTHER_PID,
      startedAt: 1,
      state: "running",
    });
    writeEntry(dir, "dead", { pid: 1, startedAt: 1, state: "running" });
    writeEntry(
      dir,
      "silent",
      { pid: OTHER_PID, startedAt: 1, state: "running" },
      STALE_HEARTBEAT_MS + 60_000
    );

    const live = readLiveEntries(dir, { isAlive: (pid) => pid === OTHER_PID });
    assert.deepEqual(
      live.map((e) => e.file),
      [alive]
    );
    assert.deepEqual(readdirSync(dir), ["alive.json"]);
  });

  it("leaves a fresh unreadable entry alone but removes an old one", () => {
    writeFileSync(join(dir, "fresh.json"), "{");
    writeFileSync(join(dir, "old.json"), "{");
    const then = new Date(Date.now() - STALE_HEARTBEAT_MS - 60_000);
    utimesSync(join(dir, "old.json"), then, then);

    assert.deepEqual(readLiveEntries(dir, { isAlive: () => true }), []);
    assert.deepEqual(readdirSync(dir), ["fresh.json"]);
  });

  it("starts at once with an empty queue and marks itself running", async () => {
    const result = await acquireTestRunSlot({ max: 1, worktree: "/me", dir });
    assert.equal(result.queued, true);
    const [name] = readdirSync(dir);
    const record = JSON.parse(readFileSync(join(dir, name), "utf8"));
    assert.equal(record.state, ENTRY_STATE.RUNNING);
    assert.equal(record.worktree, "/me");
    rmSync(join(dir, name));
  });

  it("waits while another run holds the only slot, then starts", async () => {
    const holder = writeEntry(dir, "holder", {
      pid: OTHER_PID,
      worktree: "/other",
      startedAt: 1,
      state: "running",
    });
    const waits = [];
    let polls = 0;
    const result = await acquireTestRunSlot({
      max: 1,
      worktree: "/me",
      dir,
      isAlive: (pid) => pid === OTHER_PID || pid === process.pid,
      onWait: (info) => waits.push(info),
      sleep: async () => {
        polls += 1;
        if (polls === 3) rmSync(holder);
      },
    });
    assert.equal(result.queued, true);
    assert.equal(polls, 3);
    assert.equal(waits.length, 1, "reported once within the report interval");
    assert.deepEqual(
      waits[0].running.map((e) => e.worktree),
      ["/other"]
    );
    for (const name of readdirSync(dir)) rmSync(join(dir, name));
  });

  it("bypasses the queue when unlimited", async () => {
    const result = await acquireTestRunSlot({
      max: Infinity,
      worktree: "/me",
      dir,
    });
    assert.deepEqual(result, { waitedMs: 0, queued: false });
    assert.deepEqual(readdirSync(dir), []);
  });

  it("fails open when the directory cannot be created", async () => {
    const blocker = join(dir, "file");
    writeFileSync(blocker, "");
    const result = await acquireTestRunSlot({
      max: 1,
      worktree: "/me",
      dir: join(blocker, "queue"),
    });
    assert.equal(result.queued, false);
    assert.equal(existsSync(join(blocker, "queue")), false);
  });
});
