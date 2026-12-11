import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  clearRunWarningsCache,
  getOrScanRunWarnings,
  invalidateRunWarningsFor,
  lookupRunWarnings,
  onRunWarningsChanged,
  recordCommittedTimelineEvents,
  runWarningsCacheSize,
  seedInitializedRunWarnings,
  stampEventsFile,
  storeRunWarnings,
  type RunWarningsChangedEvent,
} from "../../core/orchestration/RunWarningsCache";
import {
  FINAL_STEP_PHASES,
  RUN_WARNING_KINDS,
} from "../../types/DashboardConstants";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_STORAGE_FILES,
  type WorkflowTimelineEvent,
} from "../../types/WorkflowTimelineTypes";
import {
  createEmptyRunWarningFacts,
  foldTimelineEventIntoRunWarningFacts,
} from "../../utils/RunWarningDerivation";

function makeRefusalEvent(
  sequence: number,
  loopIndex: number,
  tool = "append_step",
  reason = "the attached run is no longer executing."
): WorkflowTimelineEvent {
  return {
    eventType: TIMELINE_EVENT_TYPES.MCP_MUTATION_REFUSED,
    workflowId: "wf-1",
    runId: 1,
    sequence,
    timestampMs: 1000 + sequence,
    target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
    payload: { tool, reason },
  };
}

function makeFinalStatusEvent(
  sequence: number,
  loopIndex: number
): WorkflowTimelineEvent {
  return {
    eventType: TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED,
    workflowId: "wf-1",
    runId: 1,
    sequence,
    timestampMs: 1000 + sequence,
    target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
    payload: {
      statusMessage: {
        message: `pass ${loopIndex + 1}`,
        severity: "info",
        timestamp: 1000 + sequence,
      },
    },
  };
}

suite("RunWarningsCache", () => {
  let runDir: string;
  let manifestPath: string;
  let eventsPath: string;

  setup(async () => {
    clearRunWarningsCache();
    runDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-warnings-cache-")
    );
    manifestPath = path.join(runDir, TIMELINE_STORAGE_FILES.MANIFEST);
    eventsPath = path.join(runDir, TIMELINE_STORAGE_FILES.EVENTS);
    await fs.writeFile(manifestPath, '{"runId":1,"nextSequence":1}');
    await fs.writeFile(eventsPath, "");
  });

  teardown(async () => {
    clearRunWarningsCache();
    await fs.rm(runDir, { recursive: true, force: true });
  });

  test("hits while events.jsonl is unchanged and misses when it grows", async () => {
    const stamp1 = await stampEventsFile(manifestPath);
    const facts = createEmptyRunWarningFacts();
    storeRunWarnings(manifestPath, stamp1, facts, 1);

    assert.deepStrictEqual(
      lookupRunWarnings(manifestPath, await stampEventsFile(manifestPath)),
      []
    );

    await fs.appendFile(
      eventsPath,
      `${JSON.stringify(makeRefusalEvent(1, 0))}\n`
    );

    assert.strictEqual(
      lookupRunWarnings(manifestPath, await stampEventsFile(manifestPath)),
      undefined,
      "growing events.jsonl must invalidate the cached entry"
    );
    assert.strictEqual(runWarningsCacheSize(), 0);
  });

  test("coalesces concurrent misses at the same stamp into one scan", async () => {
    const stamp = await stampEventsFile(manifestPath);
    let scans = 0;
    let releaseScan!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });

    const scan = async () => {
      scans += 1;
      await gate;
      return { facts: createEmptyRunWarningFacts(), nextSequence: 1 };
    };

    const first = getOrScanRunWarnings(manifestPath, stamp, scan);
    const second = getOrScanRunWarnings(manifestPath, stamp, scan);
    releaseScan();
    const [a, b] = await Promise.all([first, second]);

    assert.strictEqual(scans, 1);
    assert.deepStrictEqual(a, []);
    assert.deepStrictEqual(b, []);
    assert.notStrictEqual(
      a,
      b,
      "callers must receive independent copies so mutating one cannot corrupt the cache"
    );
  });

  test("folds committed in-process events incrementally and notifies listeners on warning changes", async () => {
    const notifications: RunWarningsChangedEvent[] = [];
    const unsubscribe = onRunWarningsChanged((event) => {
      notifications.push(event);
    });
    try {
      seedInitializedRunWarnings(
        manifestPath,
        await stampEventsFile(manifestPath),
        1
      );

      // Refusal on final pass 1 -> adds one warning and notifies listeners.
      const refusal = makeRefusalEvent(1, 0);
      await fs.appendFile(eventsPath, `${JSON.stringify(refusal)}\n`);
      recordCommittedTimelineEvents(
        manifestPath,
        1,
        2,
        [refusal],
        await stampEventsFile(manifestPath)
      );

      assert.strictEqual(notifications.length, 1);
      assert.strictEqual(notifications[0].manifestPath, manifestPath);
      assert.strictEqual(notifications[0].warnings?.length, 1);
      assert.strictEqual(
        notifications[0].warnings?.[0].kind,
        RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED
      );
      assert.strictEqual(notifications[0].warnings?.[0].step, "final:1");

      // Cache hits without rescanning and returns the incrementally derived warning.
      const cached = lookupRunWarnings(
        manifestPath,
        await stampEventsFile(manifestPath)
      );
      assert.strictEqual(cached?.length, 1);
      assert.strictEqual(cached?.[0].step, "final:1");

      // A subsequent final-step pass supersedes the earlier refusal and clears warnings.
      const pass2 = makeFinalStatusEvent(2, 1);
      await fs.appendFile(eventsPath, `${JSON.stringify(pass2)}\n`);
      recordCommittedTimelineEvents(
        manifestPath,
        2,
        3,
        [pass2],
        await stampEventsFile(manifestPath)
      );

      assert.strictEqual(notifications.length, 2);
      assert.deepStrictEqual(notifications[1].warnings, []);
      assert.deepStrictEqual(
        lookupRunWarnings(manifestPath, await stampEventsFile(manifestPath)),
        []
      );
    } finally {
      unsubscribe();
    }
  });

  test("emits a cold-cache notification when a refusal lands without a prior entry", async () => {
    const notifications: RunWarningsChangedEvent[] = [];
    const unsubscribe = onRunWarningsChanged((event) => {
      notifications.push(event);
    });
    try {
      const refusal = makeRefusalEvent(5, 0);
      await fs.appendFile(eventsPath, `${JSON.stringify(refusal)}\n`);
      recordCommittedTimelineEvents(
        manifestPath,
        5,
        6,
        [refusal],
        await stampEventsFile(manifestPath)
      );

      assert.strictEqual(notifications.length, 1);
      assert.strictEqual(notifications[0].manifestPath, manifestPath);
      assert.strictEqual(notifications[0].warnings, undefined);
    } finally {
      unsubscribe();
    }
  });

  test("refuses to overwrite a newer incremental entry with an older scan", async () => {
    const initialStamp = await stampEventsFile(manifestPath);
    seedInitializedRunWarnings(manifestPath, initialStamp, 1);

    const refusal = makeRefusalEvent(1, 0);
    await fs.appendFile(eventsPath, `${JSON.stringify(refusal)}\n`);
    const newerStamp = await stampEventsFile(manifestPath);
    recordCommittedTimelineEvents(manifestPath, 1, 2, [refusal], newerStamp);

    // An older scan started before the refusal must not clobber sequence 2.
    storeRunWarnings(
      manifestPath,
      initialStamp,
      createEmptyRunWarningFacts(),
      1
    );

    const cached = lookupRunWarnings(manifestPath, newerStamp);
    assert.strictEqual(cached?.length, 1);
    assert.strictEqual(cached?.[0].step, "final:1");

    invalidateRunWarningsFor(manifestPath);
    assert.strictEqual(lookupRunWarnings(manifestPath, newerStamp), undefined);
  });

  test("cold cache notifies only on refusal or higher final-step pass, not repeated pass output", async () => {
    const notifications: RunWarningsChangedEvent[] = [];
    const unsubscribe = onRunWarningsChanged((event) => {
      notifications.push(event);
    });
    try {
      // Non-refusal events on final pass 0 cannot add or supersede warnings.
      const pass0a = makeFinalStatusEvent(1, 0);
      const pass0b = makeFinalStatusEvent(2, 0);
      await fs.appendFile(
        eventsPath,
        `${JSON.stringify(pass0a)}\n${JSON.stringify(pass0b)}\n`
      );
      recordCommittedTimelineEvents(
        manifestPath,
        1,
        3,
        [pass0a, pass0b],
        await stampEventsFile(manifestPath)
      );
      assert.strictEqual(notifications.length, 0);

      // A refusal event on pass 0 notifies.
      const refusal = makeRefusalEvent(3, 0);
      await fs.appendFile(eventsPath, `${JSON.stringify(refusal)}\n`);
      recordCommittedTimelineEvents(
        manifestPath,
        3,
        4,
        [refusal],
        await stampEventsFile(manifestPath)
      );
      assert.strictEqual(notifications.length, 1);
      assert.strictEqual(notifications[0].warnings, undefined);

      // More non-refusal events on pass 0 do not notify.
      const pass0c = makeFinalStatusEvent(4, 0);
      await fs.appendFile(eventsPath, `${JSON.stringify(pass0c)}\n`);
      recordCommittedTimelineEvents(
        manifestPath,
        4,
        5,
        [pass0c],
        await stampEventsFile(manifestPath)
      );
      assert.strictEqual(notifications.length, 1);

      // First event on pass 1 (higher final pass) notifies once; subsequent pass 1 events do not.
      const pass1a = makeFinalStatusEvent(5, 1);
      await fs.appendFile(eventsPath, `${JSON.stringify(pass1a)}\n`);
      recordCommittedTimelineEvents(
        manifestPath,
        5,
        6,
        [pass1a],
        await stampEventsFile(manifestPath)
      );
      assert.strictEqual(notifications.length, 2);

      const pass1b = makeFinalStatusEvent(6, 1);
      await fs.appendFile(eventsPath, `${JSON.stringify(pass1b)}\n`);
      recordCommittedTimelineEvents(
        manifestPath,
        6,
        7,
        [pass1b],
        await stampEventsFile(manifestPath)
      );
      assert.strictEqual(notifications.length, 2);
    } finally {
      unsubscribe();
    }
  });

  test("skips already-counted events when entry.nextSequence lands inside a committed batch", async () => {
    const e1 = makeRefusalEvent(1, 0);
    const e2 = makeFinalStatusEvent(2, 1);
    await fs.appendFile(
      eventsPath,
      `${JSON.stringify(e1)}\n${JSON.stringify(e2)}\n`
    );
    const stampBefore = await stampEventsFile(manifestPath);

    // Simulate a scan that already read sequence 1 (so nextSequence === 2) before
    // batch [1, 2] finishes calling recordCommittedTimelineEvents.
    const scannedFacts = createEmptyRunWarningFacts();
    scannedFacts.refusals.push({
      tool: "append_step",
      reason: "the attached run is no longer executing.",
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
    });
    scannedFacts.lastFinalPassIndex = 0;
    storeRunWarnings(manifestPath, stampBefore, scannedFacts, 2);

    const notifications: RunWarningsChangedEvent[] = [];
    const unsubscribe = onRunWarningsChanged((event) => {
      notifications.push(event);
    });
    try {
      recordCommittedTimelineEvents(manifestPath, 1, 3, [e1, e2], stampBefore);
      // Must not invalidate: folds only e2 (pass 2), clearing the pass 1 warning.
      assert.strictEqual(runWarningsCacheSize(), 1);
      assert.strictEqual(notifications.length, 1);
      assert.deepStrictEqual(notifications[0].warnings, []);
      assert.deepStrictEqual(lookupRunWarnings(manifestPath, stampBefore), []);
    } finally {
      unsubscribe();
    }
  });

  test("coalesces concurrent scans per run across stamps and replays in-flight commits to converge", async () => {
    const initialStamp = await stampEventsFile(manifestPath);
    let scans = 0;
    let releaseScan!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });

    const scanPromise = getOrScanRunWarnings(
      manifestPath,
      initialStamp,
      async () => {
        scans += 1;
        await gate;
        return { facts: createEmptyRunWarningFacts(), nextSequence: 1 };
      }
    );

    // While the scan is in flight, a refusal commits and another caller requests
    // warnings at the newer stamp.
    const refusal = makeRefusalEvent(1, 0);
    await fs.appendFile(eventsPath, `${JSON.stringify(refusal)}\n`);
    const stampAfterRefusal = await stampEventsFile(manifestPath);
    recordCommittedTimelineEvents(
      manifestPath,
      1,
      2,
      [refusal],
      stampAfterRefusal
    );

    const secondPromise = getOrScanRunWarnings(
      manifestPath,
      stampAfterRefusal,
      async () => {
        scans += 1;
        return { facts: createEmptyRunWarningFacts(), nextSequence: 2 };
      }
    );

    releaseScan();
    const [firstWarnings, secondWarnings] = await Promise.all([
      scanPromise,
      secondPromise,
    ]);

    assert.strictEqual(scans, 1, "at most one scan runs for the run");
    assert.strictEqual(firstWarnings.length, 1);
    assert.strictEqual(secondWarnings.length, 1);
    assert.strictEqual(secondWarnings[0].step, "final:1");

    // Subsequent in-process commits continue on the incremental path with 0 scans.
    const pass2 = makeFinalStatusEvent(2, 1);
    await fs.appendFile(eventsPath, `${JSON.stringify(pass2)}\n`);
    const stampAfterPass2 = await stampEventsFile(manifestPath);
    recordCommittedTimelineEvents(manifestPath, 2, 3, [pass2], stampAfterPass2);
    assert.deepStrictEqual(
      lookupRunWarnings(manifestPath, stampAfterPass2),
      []
    );
  });

  test("invalidates a warm entry on shrink and preserves it for an ahead stamp", async () => {
    const initialStamp = await stampEventsFile(manifestPath);
    seedInitializedRunWarnings(manifestPath, initialStamp, 1);

    const refusal = makeRefusalEvent(1, 0);
    await fs.appendFile(eventsPath, `${JSON.stringify(refusal)}\n`);
    const stampAfterRefusal = await stampEventsFile(manifestPath);
    recordCommittedTimelineEvents(
      manifestPath,
      1,
      2,
      [refusal],
      stampAfterRefusal
    );

    // A smaller file may have been repaired or rolled back.
    assert.strictEqual(
      lookupRunWarnings(manifestPath, initialStamp),
      undefined
    );
    seedInitializedRunWarnings(manifestPath, stampAfterRefusal, 2);

    // Lookup with a larger stamp (e.g. racing between appendFile and
    // recordCommittedTimelineEvents) must miss without deleting the warm entry.
    const pass2 = makeFinalStatusEvent(2, 1);
    await fs.appendFile(eventsPath, `${JSON.stringify(pass2)}\n`);
    const aheadStamp = await stampEventsFile(manifestPath);
    assert.strictEqual(lookupRunWarnings(manifestPath, aheadStamp), undefined);
    assert.strictEqual(
      runWarningsCacheSize(),
      1,
      "warm incremental entry must survive a racing ahead-stamp lookup"
    );

    // The in-flight commit still folds incrementally into the preserved entry.
    recordCommittedTimelineEvents(manifestPath, 2, 3, [pass2], aheadStamp);
    assert.deepStrictEqual(lookupRunWarnings(manifestPath, aheadStamp), []);
  });
  test("a waiter after invalidation starts a fresh scan", async () => {
    const stamp = await stampEventsFile(manifestPath);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = getOrScanRunWarnings(manifestPath, stamp, async () => {
      await gate;
      return { facts: createEmptyRunWarningFacts(), nextSequence: 1 };
    });
    invalidateRunWarningsFor(manifestPath);
    let scans = 0;
    const second = getOrScanRunWarnings(manifestPath, stamp, async () => {
      scans++;
      const facts = createEmptyRunWarningFacts();
      facts.lastFinalPassIndex = 0;
      facts.refusals.push({
        tool: "append_step",
        reason: "refused",
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      });
      return { facts, nextSequence: 2 };
    });
    assert.strictEqual((await second).length, 1);
    release();
    assert.strictEqual((await first).length, 1);
    assert.strictEqual(scans, 1);
  });
  test("a scan replacing a warm entry pushes a newly observed refusal", async () => {
    const initial = await stampEventsFile(manifestPath);
    seedInitializedRunWarnings(manifestPath, initial, 1);
    const refusal = makeRefusalEvent(1, 0);
    await fs.appendFile(eventsPath, `${JSON.stringify(refusal)}\n`);
    const stamp = await stampEventsFile(manifestPath);
    const notifications: RunWarningsChangedEvent[] = [];
    const unsubscribe = onRunWarningsChanged((event) =>
      notifications.push(event)
    );
    try {
      await getOrScanRunWarnings(manifestPath, stamp, async () => {
        const facts = createEmptyRunWarningFacts();
        foldTimelineEventIntoRunWarningFacts(facts, refusal);
        return { facts, nextSequence: 2 };
      });
      recordCommittedTimelineEvents(manifestPath, 1, 2, [refusal], stamp);
      assert.strictEqual(notifications.length, 1);
      assert.strictEqual(notifications[0].warnings?.length, 1);
    } finally {
      unsubscribe();
    }
  });
});
