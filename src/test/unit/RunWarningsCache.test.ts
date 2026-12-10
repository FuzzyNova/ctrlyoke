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
import { createEmptyRunWarningFacts } from "../../utils/RunWarningDerivation";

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
});
