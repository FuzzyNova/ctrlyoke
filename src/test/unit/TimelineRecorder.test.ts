import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import type {
  ChildRunLaunchContext,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import type { WorkflowKey, RunRef } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  CLI_EVENT_TYPES,
} from "../../types/DashboardConstants";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_SCHEMA_VERSION,
  type WorkflowTimelineEventDraft,
} from "../../types/WorkflowTimelineTypes";
import {
  CURRENT_SCHEMA_VERSIONS,
  isNewerSchemaError,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { buildDefinitionSnapshot } from "../../core/WorkflowStepSanitizer";
import { Log } from "../../utils/Log";
import {
  RunSecretRedactor,
  secretRedactionService,
} from "../../utils/SecretRedactionService";

function createStatusEventDraft(
  timestampMs: number,
  message: string
): WorkflowTimelineEventDraft {
  return {
    eventType: TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED,
    timestampMs,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
    payload: {
      statusMessage: {
        message,
        severity: "info",
        timestamp: timestampMs,
      },
    },
  };
}

suite("TimelineRecorder", () => {
  let tempDir: string;
  let manifestPath: string;
  let recorder: TimelineRecorder;

  setup(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "cy-timeline-"));
    recorder = new TimelineRecorder();
    manifestPath = await recorder.initializeRunAt(
      tempDir,
      "wf-timeline",
      1,
      100,
      EXECUTION_STATES.RUNNING
    );
  });

  teardown(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("serializes concurrent appends with unique ordered sequences and manifest counts", async () => {
    const appendedBatches = await Promise.all([
      recorder.appendEvents(manifestPath, [
        createStatusEventDraft(110, "batch-1-a"),
        createStatusEventDraft(111, "batch-1-b"),
      ]),
      recorder.appendEvents(manifestPath, [
        createStatusEventDraft(120, "batch-2-a"),
      ]),
      recorder.appendEvents(manifestPath, [
        createStatusEventDraft(130, "batch-3-a"),
        createStatusEventDraft(131, "batch-3-b"),
      ]),
    ]);

    const events = await recorder.readEvents(manifestPath);
    const manifest = await recorder.readManifest(manifestPath);

    assert.deepStrictEqual(
      appendedBatches
        .flat()
        .map((event) => event.sequence)
        .sort((left, right) => left - right),
      [1, 2, 3, 4, 5]
    );
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2, 3, 4, 5]
    );
    assert.strictEqual(new Set(events.map((event) => event.sequence)).size, 5);
    assert.deepStrictEqual(
      events.map((event) => {
        if (event.eventType !== TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED) {
          return "";
        }

        return event.payload.statusMessage.message;
      }),
      ["batch-1-a", "batch-1-b", "batch-2-a", "batch-3-a", "batch-3-b"]
    );
    assert.strictEqual(manifest.eventCount, 5);
    assert.strictEqual(manifest.nextSequence, 6);
    assert.strictEqual(manifest.lastUpdatedAt, 131);
  });

  test("writes parentRun only when supplied and preserves it in later writes", async () => {
    const parentRun: SubWorkflowParentLink = {
      workflowKey: "parent-workflow" as WorkflowKey,
      runRef: "parent-run" as RunRef,
      phase: "finalStep",
      loopIndex: 0,
    };
    const parentPath = await recorder.initializeRunAt(
      path.join(tempDir, "child"),
      "child-workflow",
      2,
      200,
      EXECUTION_STATES.RUNNING,
      1,
      undefined,
      parentRun
    );
    await recorder.appendEvents(parentPath, [
      createStatusEventDraft(210, "updated"),
    ]);
    assert.deepStrictEqual(
      (await recorder.readManifest(parentPath)).parentRun,
      parentRun
    );
    assert.ok(!("parentRun" in (await recorder.readManifest(manifestPath))));
  });

  suite("launchContext", () => {
    const parentRun: SubWorkflowParentLink = {
      workflowKey: "parent-workflow" as WorkflowKey,
      runRef: "parent-run" as RunRef,
      phase: "queue",
      stepId: "step-1",
    };
    const launchContext: ChildRunLaunchContext = {
      sourceDefinitionPath: "/repo/child.ctrlyoke.json",
      trustIdentityPath: "/repo/child.ctrlyoke.json",
      sourceCheckoutRoot: "/repo",
      executionRoot: "/repo",
      ancestorPaths: ["/repo/root.ctrlyoke.json"],
      parentScope: {
        queueBoundary: 2,
        finalStepPassesVisible: 0,
        timelineCutoff: 41,
        definitionRevision: 3,
      },
    };

    async function initializeChild(
      withContext: ChildRunLaunchContext | undefined,
      withParent: SubWorkflowParentLink | null = parentRun
    ): Promise<string> {
      return recorder.initializeRunAt(
        path.join(tempDir, `child-${Math.random().toString(36).slice(2)}`),
        "child-workflow",
        2,
        200,
        EXECUTION_STATES.RUNNING,
        1,
        undefined,
        withParent ?? undefined,
        withContext
      );
    }

    test("is written with parentRun and survives every later manifest write", async () => {
      const childPath = await initializeChild(launchContext);
      assert.deepStrictEqual(
        (await recorder.readManifest(childPath)).launchContext,
        launchContext
      );
      await recorder.appendEvents(childPath, [
        createStatusEventDraft(210, "updated"),
      ]);
      await recorder.commitDefinitionRevisionIfNewer(
        childPath,
        2,
        buildDefinitionSnapshot("child", [], undefined, undefined),
        220
      );
      await recorder.reopenRun(childPath, EXECUTION_STATES.RUNNING, 2, 0);
      await recorder.updateManifest(childPath, (manifest) => ({
        ...manifest,
        executionState: EXECUTION_STATES.COMPLETED,
      }));
      assert.deepStrictEqual(
        (await recorder.readManifest(childPath)).launchContext,
        launchContext
      );
    });

    test("a rewrite that spreads an unknown-field manifest keeps it, and a manifest without it still reads", async () => {
      const childPath = await initializeChild(launchContext);
      // An older writer spreads the manifest it read, including fields it
      // does not know, and rewrites it.
      await recorder.updateManifest(childPath, (manifest) => ({
        ...manifest,
        ...({ futureField: "kept" } as object),
      }));
      const rewritten = await recorder.readManifest(childPath);
      assert.deepStrictEqual(rewritten.launchContext, launchContext);
      assert.strictEqual(
        (rewritten as unknown as { futureField?: string }).futureField,
        "kept"
      );

      const bare = await initializeChild(undefined);
      assert.ok(!("launchContext" in (await recorder.readManifest(bare))));
      await recorder.appendEvents(bare, [createStatusEventDraft(210, "x")]);
      assert.strictEqual(
        (await recorder.readManifest(bare)).parentRun?.workflowKey,
        parentRun.workflowKey
      );
    });

    test("a run with no parent retains its supplied context", async () => {
      const rootPath = await initializeChild(launchContext, null);
      const manifest = await recorder.readManifest(rootPath);
      assert.strictEqual(manifest.parentRun, undefined);
      assert.deepStrictEqual(manifest.launchContext, launchContext);
    });
  });

  test("reads legacy cli output events that contain callerType", async () => {
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
        timestampMs: 110,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        payload: {
          events: [
            {
              type: CLI_EVENT_TYPES.TEXT,
              data: { text: "legacy" },
              callerType: "direct",
            } as never,
          ],
        },
      },
    ]);
    const events = await recorder.readEvents(manifestPath);
    const cliOutput = events.find(
      (event) =>
        event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED
    );
    assert.strictEqual(
      cliOutput?.eventType ===
        TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED &&
        (cliOutput.payload.events[0] as unknown as { callerType?: string })
          .callerType,
      "direct"
    );
  });

  test("truncates a torn final line before appending events", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "durable"),
    ]);
    const eventsPath = path.join(tempDir, "events.jsonl");
    await fs.appendFile(eventsPath, '{"eventType":"partial');

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(120, "after recovery"),
    ]);

    const events = await recorder.readEvents(manifestPath);
    const streamed = [];
    for await (const event of recorder.streamEvents(manifestPath)) {
      streamed.push(event);
    }
    const manifest = await recorder.readManifest(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
    assert.deepStrictEqual(streamed, events);
    assert.strictEqual(manifest.eventCount, 2);
    assert.strictEqual(manifest.nextSequence, 3);
  });

  test("truncates a torn final line longer than one tail-scan chunk", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "durable"),
    ]);
    const eventsPath = path.join(tempDir, "events.jsonl");
    await fs.appendFile(
      eventsPath,
      `{"eventType":"partial","text":"${"x".repeat(200 * 1024)}`
    );

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(120, "after recovery"),
    ]);

    const events = await recorder.readEvents(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
  });

  test("truncates a torn final line before committing a definition revision", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "durable"),
    ]);
    const eventsPath = path.join(tempDir, "events.jsonl");
    await fs.appendFile(eventsPath, '{"eventType":"partial');

    const definition = buildDefinitionSnapshot("revision two", [
      { prompt: "step" },
    ]);
    const result = await recorder.commitDefinitionRevisionIfNewer(
      manifestPath,
      2,
      definition,
      120
    );

    assert.strictEqual(result.committed, true);
    const events = await recorder.readEvents(manifestPath);
    const streamed = [];
    for await (const event of recorder.streamEvents(manifestPath)) {
      streamed.push(event);
    }
    const manifest = await recorder.readManifest(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
    assert.deepStrictEqual(streamed, events);
    assert.strictEqual(
      events[1]?.eventType,
      TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
    );
    assert.strictEqual(manifest.eventCount, 2);
    assert.strictEqual(manifest.nextSequence, 3);
  });

  /** Simulate a crash after the events append but before the manifest write. */
  function uncommittedLine(sequence: number, message: string): string {
    return `${JSON.stringify({
      ...createStatusEventDraft(115, message),
      workflowId: "wf-timeline",
      runId: 1,
      sequence,
    })}\n`;
  }

  function statusMessages(
    events: Awaited<ReturnType<TimelineRecorder["readEvents"]>>
  ): string[] {
    return events.map((event) =>
      event.eventType === TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED
        ? event.payload.statusMessage.message
        : event.eventType
    );
  }

  test("drops complete lines the manifest never counted before appending", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "durable"),
    ]);
    const eventsPath = path.join(tempDir, "events.jsonl");
    await fs.appendFile(eventsPath, uncommittedLine(2, "uncommitted"));

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(120, "after restart"),
    ]);

    const events = await recorder.readEvents(manifestPath);
    const manifest = await recorder.readManifest(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
    assert.deepStrictEqual(statusMessages(events), [
      "durable",
      "after restart",
    ]);
    assert.strictEqual(manifest.eventCount, events.length);
    assert.strictEqual(manifest.nextSequence, 3);
  });

  test("rolls back a whole uncommitted batch cut off by a torn final line", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "durable"),
    ]);
    const eventsPath = path.join(tempDir, "events.jsonl");
    await fs.appendFile(
      eventsPath,
      `${uncommittedLine(2, "batch-a")}${uncommittedLine(3, "batch-b")}{"eventType":"par`
    );

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(120, "after restart"),
    ]);

    const events = await recorder.readEvents(manifestPath);
    const manifest = await recorder.readManifest(manifestPath);
    assert.deepStrictEqual(statusMessages(events), [
      "durable",
      "after restart",
    ]);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
    assert.strictEqual(manifest.eventCount, 2);
  });

  test("drops uncommitted lines before committing a definition revision", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "durable"),
    ]);
    const eventsPath = path.join(tempDir, "events.jsonl");
    await fs.appendFile(eventsPath, uncommittedLine(2, "uncommitted"));

    const result = await recorder.commitDefinitionRevisionIfNewer(
      manifestPath,
      2,
      buildDefinitionSnapshot("revision two", [{ prompt: "step" }]),
      120
    );

    assert.strictEqual(result.committed, true);
    const events = await recorder.readEvents(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
    assert.strictEqual(
      events[1]?.eventType,
      TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
    );
  });

  test("never truncates committed records, including ones spanning several tail-scan chunks", async () => {
    // Sizes chosen so committed records straddle 64 KiB chunk boundaries, and a
    // range of padding lengths so some record boundary lands exactly on one.
    const drafts: WorkflowTimelineEventDraft[] = [];
    for (let index = 0; index < 12; index++) {
      drafts.push(
        createStatusEventDraft(110 + index, "y".repeat(20 * 1024 + index * 7))
      );
    }
    drafts.push(createStatusEventDraft(130, "z".repeat(150 * 1024)));
    for (const draft of drafts) {
      await recorder.appendEvents(manifestPath, [draft]);
    }
    const eventsPath = path.join(tempDir, "events.jsonl");
    const before = await fs.readFile(eventsPath);

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(140, "next"),
    ]);

    const after = await fs.readFile(eventsPath);
    assert.ok(after.subarray(0, before.length).equals(before));
    const events = await recorder.readEvents(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      Array.from({ length: drafts.length + 1 }, (_, index) => index + 1)
    );
  });

  test("keeps the committed record before a multi-chunk uncommitted line whose newline sits on a chunk boundary", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "durable"),
    ]);
    const eventsPath = path.join(tempDir, "events.jsonl");
    // An uncommitted line of exactly two chunks minus one byte puts the durable
    // record's newline at byte 0 of the second chunk the scan reads.
    const chunkBytes = 64 * 1024;
    const base = uncommittedLine(2, "");
    const line = uncommittedLine(
      2,
      "u".repeat(2 * chunkBytes - 1 - Buffer.byteLength(base))
    );
    assert.strictEqual(Buffer.byteLength(line), 2 * chunkBytes - 1);
    await fs.appendFile(eventsPath, line);

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(120, "after restart"),
    ]);

    const events = await recorder.readEvents(manifestPath);
    assert.deepStrictEqual(statusMessages(events), [
      "durable",
      "after restart",
    ]);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
  });

  test("reads legacy string versions and stamps the integer baseline on write", async () => {
    const manifest = JSON.parse(
      await fs.readFile(manifestPath, "utf8")
    ) as Record<string, unknown>;
    manifest.schemaVersion = "2.4.0";
    await fs.writeFile(manifestPath, JSON.stringify(manifest));

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "legacy"),
    ]);

    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
      schemaVersion: unknown;
    };
    assert.strictEqual(written.schemaVersion, TIMELINE_SCHEMA_VERSION);
  });

  test("reads newer manifests but refuses every mutation before appending events", async () => {
    const manifest = JSON.parse(
      await fs.readFile(manifestPath, "utf8")
    ) as Record<string, unknown>;
    manifest.schemaVersion =
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.TIMELINE] + 1;
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const eventPath = path.join(tempDir, "events.jsonl");
    const eventsBefore = await fs.readFile(eventPath, "utf8");

    assert.strictEqual(
      (await recorder.readManifest(manifestPath)).schemaVersion,
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.TIMELINE] + 1
    );
    await assert.rejects(
      () =>
        recorder.appendEvents(manifestPath, [
          createStatusEventDraft(110, "newer"),
        ]),
      (error: unknown) =>
        isNewerSchemaError(error) && error.store === PERSISTED_STORES.TIMELINE
    );
    assert.strictEqual(await fs.readFile(eventPath, "utf8"), eventsBefore);
  });

  test("does not replace a newer manifest when initializing a damaged run", async () => {
    const manifest = JSON.parse(
      await fs.readFile(manifestPath, "utf8")
    ) as Record<string, unknown>;
    manifest.schemaVersion =
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.TIMELINE] + 1;
    const original = JSON.stringify(manifest);
    await fs.writeFile(manifestPath, original);
    await fs.rm(path.join(tempDir, "events.jsonl"));

    await assert.rejects(
      () =>
        recorder.initializeRunAt(
          tempDir,
          "wf-timeline",
          1,
          100,
          EXECUTION_STATES.RUNNING
        ),
      (error: unknown) =>
        isNewerSchemaError(error) && error.store === PERSISTED_STORES.TIMELINE
    );
    assert.strictEqual(await fs.readFile(manifestPath, "utf8"), original);
  });

  test("preserves the previous manifest when atomic replacement fails", async () => {
    const original = await fs.readFile(manifestPath, "utf8");
    const fsPromises = require("fs/promises") as typeof import("fs/promises");
    const originalRename = fsPromises.rename;
    Object.defineProperty(fsPromises, "rename", {
      configurable: true,
      value: async () => {
        const error = new Error(
          "injected rename failure"
        ) as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      },
    });

    try {
      await assert.rejects(
        recorder.appendEvents(manifestPath, [
          createStatusEventDraft(110, "failed manifest replacement"),
        ]),
        /injected rename failure/
      );
    } finally {
      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: originalRename,
      });
    }

    assert.strictEqual(await fs.readFile(manifestPath, "utf8"), original);
  });

  test("rolls back the appended events when the manifest write fails, so sequences never repeat", async () => {
    // A history-index rebuild holding manifest.json made its rename fail with
    // EPERM after the event had been appended; the manifest still said
    // nextSequence 5, so the next append wrote a second sequence 5.
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(105, "before"),
    ]);
    const fsPromises = require("fs/promises") as typeof import("fs/promises");
    const originalRename = fsPromises.rename;
    Object.defineProperty(fsPromises, "rename", {
      configurable: true,
      // Only the manifest replacement fails: the file lock releases itself
      // through a rename too, and must keep working for the next append.
      value: async (source: string, destination: string) => {
        if (path.resolve(destination) !== path.resolve(manifestPath)) {
          return originalRename(source, destination);
        }
        const error = new Error(
          "injected rename failure"
        ) as NodeJS.ErrnoException;
        error.code = "EIO";
        throw error;
      },
    });
    try {
      await assert.rejects(
        recorder.appendEvents(manifestPath, [
          createStatusEventDraft(110, "lost-a"),
          createStatusEventDraft(111, "lost-b"),
        ]),
        /injected rename failure/
      );
    } finally {
      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: originalRename,
      });
    }

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(120, "after"),
    ]);

    const events = await recorder.readEvents(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [1, 2]
    );
    assert.deepStrictEqual(
      events.map((event) =>
        event.eventType === TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED
          ? event.payload.statusMessage.message
          : ""
      ),
      ["before", "after"]
    );
    const manifest = await recorder.readManifest(manifestPath);
    assert.strictEqual(manifest.eventCount, 2);
    assert.strictEqual(manifest.nextSequence, 3);
  });

  test("serializes manifest updates with concurrent append operations", async () => {
    await Promise.all([
      recorder.appendEvents(manifestPath, [
        createStatusEventDraft(110, "done"),
      ]),
      recorder.updateManifest(manifestPath, (manifest) => ({
        ...manifest,
        completedAt: 200,
        executionState: EXECUTION_STATES.COMPLETED,
        stepCount: 3,
        lastUpdatedAt: 200,
      })),
    ]);

    const manifest = await recorder.readManifest(manifestPath);
    const events = await recorder.readEvents(manifestPath);

    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0]?.sequence, 1);
    assert.strictEqual(manifest.eventCount, 1);
    assert.strictEqual(manifest.nextSequence, 2);
    assert.strictEqual(manifest.executionState, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(manifest.stepCount, 3);
    assert.strictEqual(manifest.completedAt, 200);
    assert.strictEqual(manifest.lastUpdatedAt, 200);
  });

  test("reopens a completed manifest without resetting its durable identity or event counters", async () => {
    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, "first"),
      createStatusEventDraft(111, "second"),
    ]);
    await recorder.updateManifest(manifestPath, (manifest) => ({
      ...manifest,
      completedAt: 200,
      executionState: EXECUTION_STATES.COMPLETED,
      definitionRevision: 2,
      stepCount: 2,
      lastUpdatedAt: 200,
    }));

    await recorder.reopenRun(manifestPath, EXECUTION_STATES.RUNNING, 3, 4, 210);

    const manifest = await recorder.readManifest(manifestPath);
    assert.strictEqual(manifest.startedAt, 100);
    assert.strictEqual(manifest.completedAt, undefined);
    assert.strictEqual(manifest.executionState, EXECUTION_STATES.RUNNING);
    assert.strictEqual(manifest.definitionRevision, 3);
    assert.strictEqual(manifest.stepCount, 4);
    assert.strictEqual(manifest.eventCount, 2);
    assert.strictEqual(manifest.nextSequence, 3);
    assert.strictEqual(manifest.lastUpdatedAt, 210);
  });

  test("persists parallel groups in a definition revision snapshot", async () => {
    const definition = buildDefinitionSnapshot(
      "grouped revision",
      [{ prompt: "one" }, { prompt: "two" }],
      undefined,
      undefined,
      undefined,
      [
        {
          id: "grouped-revision",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ]
    );

    const first = await recorder.commitDefinitionRevisionIfNewer(
      manifestPath,
      2,
      definition,
      110
    );
    const second = await recorder.commitDefinitionRevisionIfNewer(
      manifestPath,
      2,
      definition,
      111
    );
    const events = await recorder.readEvents(manifestPath);

    assert.strictEqual(first.committed, true);
    assert.strictEqual(second.committed, false);
    assert.strictEqual(events.length, 1);
    assert.strictEqual(
      events[0]?.eventType,
      TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
    );
    if (
      events[0]?.eventType ===
      TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
    ) {
      assert.deepStrictEqual(events[0].payload.definition.parallelGroups, [
        {
          id: "grouped-revision",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ]);
    }
  });

  test("readEvents tolerates blank lines and CRLF, tolerates only a torn last line, and reads a missing file as empty", async () => {
    const eventsPath = path.join(path.dirname(manifestPath), "events.jsonl");
    const line = (sequence: number, message: string) =>
      JSON.stringify({
        sequence,
        timestampMs: sequence,
        eventType: TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED,
        payload: { statusMessage: { message, severity: "info" } },
      });
    await fs.writeFile(
      eventsPath,
      `${line(0, "日本語 ✓")}\r\n\r\n${line(1, "b")}\n{"torn":`,
      "utf8"
    );
    const events = await recorder.readEvents(manifestPath);
    assert.deepStrictEqual(
      events.map((event) => event.sequence),
      [0, 1]
    );

    await fs.writeFile(
      eventsPath,
      `${line(0, "a")}\n{"torn":\n${line(2, "c")}\n`,
      "utf8"
    );
    await assert.rejects(recorder.readEvents(manifestPath), SyntaxError);

    await fs.rm(eventsPath);
    assert.deepStrictEqual(await recorder.readEvents(manifestPath), []);
  });

  test("streams a run whose output contains a raw U+2028 line separator", async () => {
    // JSON.stringify leaves U+2028/U+2029 unescaped, and Node's readline treats
    // both as line terminators -- reading events.jsonl that way splits one valid
    // record into malformed fragments and fails the whole run with
    // "Unterminated string in JSON". Web-fetched page content hits this.
    const lineSeparator = String.fromCharCode(0x2028);
    const response = `compliance summary${lineSeparator}across jurisdictions`;

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, response),
      createStatusEventDraft(120, "after"),
    ]);

    const streamed = [];
    for await (const event of recorder.streamEvents(manifestPath)) {
      streamed.push(event);
    }

    assert.strictEqual(streamed.length, 2);
    assert.strictEqual(
      streamed[0].eventType,
      TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED
    );
    assert.deepStrictEqual(
      streamed.map((event) => event.sequence),
      [1, 2]
    );
    assert.deepStrictEqual(
      streamed,
      await recorder.readEvents(manifestPath),
      "streamEvents and readEvents must agree on record boundaries"
    );
  });

  test("never persists a resolved value in events, manifest, or the session log", async () => {
    const secret = "resolved-value-that-must-not-leak";
    const redactor = new RunSecretRedactor();
    redactor.addResolvedValues({ SERVICE_TOKEN: secret });
    const release = secretRedactionService.register(redactor);

    await recorder.appendEvents(manifestPath, [
      createStatusEventDraft(110, `failure output: ${secret}`),
    ]);
    await recorder.updateManifest(manifestPath, (manifest) => ({
      ...manifest,
      workflowId: secret,
    }));
    // The CLI logs to a file only in an initialized workspace.
    await fs.mkdir(path.join(tempDir, ".ctrlyoke"));
    Log.initializeCli(tempDir, true);
    Log.error(`[TimelineRecorder] session log failure: ${secret}`);
    release();

    const events = await fs.readFile(
      path.join(tempDir, "events.jsonl"),
      "utf8"
    );
    const manifest = await fs.readFile(manifestPath, "utf8");
    const logPath = (await fs.readdir(path.join(tempDir, ".ctrlyoke", "logs")))
      .map((file) => path.join(tempDir, ".ctrlyoke", "logs", file))
      .find((file) => file.endsWith(".log"));
    const sessionLog = logPath ? await fs.readFile(logPath, "utf8") : "";

    assert.ok(!events.includes(secret));
    assert.ok(!manifest.includes(secret));
    assert.ok(!sessionLog.includes(secret));
    assert.ok(events.includes("[REDACTED]"));
    assert.ok(manifest.includes("[REDACTED]"));
    assert.ok(sessionLog.includes("[REDACTED]"));
  });
});
