import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { ChildRunRowReader } from "../../core/orchestration/ChildRunRowReader";
import { scanTimelineLines } from "../../utils/TimelineLineScanner";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import type { WorkingFile, WorkflowStep } from "../../types/CtrlYokeTypes";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_STORAGE_FILES,
} from "../../types/WorkflowTimelineTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { childAddressOf } from "../../utils/WorkflowPaths";
import {
  writeReadableChildRunFixture as writeChildRunFixture,
  writeJoinedChildRunFixture,
  inlineWrapperStep,
  orphanRootWrapper,
} from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { Log } from "../../utils/Log";
import * as WorkflowPaths from "../../utils/WorkflowPaths";

suite("ChildRunRowReader", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("child-rows-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  test("returns no rows when the run has no children directory", async () => {
    const parent = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const working = (await readWorkingFile(parent.runPath)) as WorkingFile;
    await fs.rm(parent.runPath);
    await fs.rm(
      path.join(path.dirname(parent.runPath), TIMELINE_STORAGE_FILES.EVENTS),
      { force: true }
    );
    assert.deepStrictEqual(
      await new ChildRunRowReader().read(root, parent.runAddress, working),
      []
    );
  });

  test("skips a child directory without run.json with a warning and refuses addressed reads", async () => {
    const wrapper = inlineWrapperStep("wrapper", [
      { stepId: "one", prompt: "one" },
    ]);
    const parent = await createRunParent(root, [wrapper], 0);
    const working = await readWorkingFile(parent.runPath);
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: [{ segment, attempt: 1 }],
      wrapper: working.steps![0] as typeof wrapper,
    });
    const address = childAddressOf(parent.runAddress, [
      { segment, attempt: 1 },
    ]);
    await fs.rm(fixture.statePath);
    // A former development layout must not restore display support.
    await fs.writeFile(
      path.join(fixture.dir, WorkflowPaths.WORKING_FILE_NAME),
      JSON.stringify({ steps: [{ prompt: "stale copy" }] })
    );
    const warnings: string[] = [];
    const warn = Log.warn;
    Log.warn = (...args) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      assert.deepStrictEqual(
        await new ChildRunRowReader().read(root, parent.runAddress, working),
        []
      );
      assert.match(
        warnings.join(" "),
        /Skipped unreadable child.*Child run state is missing:.*run.json/
      );
      for (const read of [
        () => ChildRunStore.readRunFileForDisplay(root, address),
        () => ChildRunStore.readRunRuntime(root, address),
      ])
        await assert.rejects(read, /Child run state is missing:.*run.json/);
      assert.strictEqual(await ChildRunStore.runExists(root, address), false);
    } finally {
      Log.warn = warn;
    }
  });

  test("warns once per unreadable child directory and state stamp, not on every listing", async () => {
    const wrapper = inlineWrapperStep("wrapper", [
      { stepId: "one", prompt: "one" },
    ]);
    const parent = await createRunParent(root, [wrapper], 0);
    const working = await readWorkingFile(parent.runPath);
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: [{ segment, attempt: 1 }],
      wrapper: working.steps![0] as typeof wrapper,
    });
    await fs.rm(fixture.statePath);
    const warnings: string[] = [];
    const warn = Log.warn;
    Log.warn = (...args) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const reader = new ChildRunRowReader();
      for (let listing = 0; listing < 3; listing++)
        assert.deepStrictEqual(
          await reader.read(root, parent.runAddress, working),
          []
        );
      assert.strictEqual(warnings.length, 1, warnings.join("\n"));
      // Clearing the caches is not a change to the child.
      reader.clearRun(path.dirname(parent.runPath));
      await reader.read(root, parent.runAddress, working);
      assert.strictEqual(warnings.length, 1);
      // A change to the child's files is a new state: warn again, once.
      const manifest = path.join(fixture.dir, TIMELINE_STORAGE_FILES.MANIFEST);
      const later = new Date(Date.now() + 60_000);
      await fs.utimes(manifest, later, later);
      await reader.read(root, parent.runAddress, working);
      await reader.read(root, parent.runAddress, working);
      assert.strictEqual(warnings.length, 2, warnings.join("\n"));
    } finally {
      Log.warn = warn;
    }
  });

  test("counts joined follow-ups since the latest settlement only", async () => {
    const wrapper = inlineWrapperStep("wrapper", [
      { stepId: "one", prompt: "one" },
    ]);
    const parent = await createRunParent(root, [wrapper], 0);
    const working = await readWorkingFile(parent.runPath);
    const actualWrapper = working.steps![0] as typeof wrapper;
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    await writeJoinedChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 1 }],
      wrapper: actualWrapper,
    });
    // A joined attempt of its own, so settling it resets only its count.
    await writeJoinedChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 2 }],
      wrapper: actualWrapper,
    });
    const events = path.join(
      path.dirname(parent.runPath),
      TIMELINE_STORAGE_FILES.EVENTS
    );
    const settle = async (attempt: number, stepCount?: number) =>
      fs.appendFile(
        events,
        JSON.stringify({
          eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
          payload: {
            child: { segment, attempt },
            outcome: { status: "completed" },
            ...(stepCount === undefined ? {} : { stepCount }),
          },
        }) + "\n"
      );
    const reader = new ChildRunRowReader();
    const rows = () => reader.read(root, parent.runAddress, working);
    await settle(1);
    assert.strictEqual((await rows())[0].followUps, undefined);
    await settle(1, 1);
    const updated = await readWorkingFile(parent.runPath);
    const body = (updated.steps![0] as typeof wrapper).workflow as {
      steps: WorkflowStep[];
    };
    body.steps.push({
      prompt: "follow-up",
      _runtime: { stepId: "two" },
    } as WorkflowStep);
    // Through the anchor, as ctrlyoke writes it: a raw write reads as an edit
    // made outside ctrlyoke, which makes the join untrusted.
    await writeTrustedRunFile(parent.runPath, updated);
    assert.strictEqual((await rows())[0].followUps, 1);
    // Attempt 2 shares the wrapper body: it counts the same follow-up until
    // the parent settles it, and settling it resets only its own count.
    assert.strictEqual((await rows())[1].followUps, undefined);
    await settle(2, 1);
    assert.strictEqual((await rows())[1].followUps, 1);
    await settle(2, 2);
    assert.strictEqual((await rows())[1].followUps, undefined);
    assert.strictEqual((await rows())[0].followUps, 1);
    await settle(1, 2);
    assert.strictEqual((await rows())[0].followUps, undefined);
    // An orphaned (untrusted) joined child's definition is only a snapshot.
    await settle(1, 1);
    assert.strictEqual((await rows())[0].followUps, 1);
    await orphanRootWrapper(parent.runPath, 0);
    assert.strictEqual((await rows())[0].followUps, undefined);
  });

  test("drops overlong incremental lines and resumes after a split CRLF", async () => {
    const file = path.join(root, "large.jsonl");
    const handle = await fs.open(file, "w+");
    const limit = 64 * 1024 * 1024;
    const lines: string[] = [];
    try {
      await handle.truncate(limit);
      await handle.write(Buffer.from("needle"), 0, 6, 0);
      let tail = await scanTimelineLines(
        handle,
        0,
        limit,
        undefined,
        [Buffer.from("needle")],
        (line) => lines.push(line)
      );
      assert.strictEqual(tail.length, limit);
      await handle.write(Buffer.from("x\r"), 0, 2, limit);
      tail = await scanTimelineLines(
        handle,
        limit,
        limit + 1,
        tail,
        [Buffer.from("needle")],
        (line) => lines.push(line)
      );
      assert.strictEqual(tail.length, 0);
      assert.strictEqual(tail.parts.length, 0);
      tail = await scanTimelineLines(
        handle,
        limit + 1,
        limit + 2,
        tail,
        [Buffer.from("needle")],
        (line) => lines.push(line)
      );
      await handle.write(Buffer.from("\nneedle after\n"), 0, 14, limit + 2);
      await scanTimelineLines(
        handle,
        limit + 2,
        limit + 16,
        tail,
        [Buffer.from("needle")],
        (line) => lines.push(line)
      );
      assert.deepStrictEqual(lines, ["needle after"]);
    } finally {
      await handle.close();
    }
  });

  test("projects attempts, descendants, final passes and reuses unchanged rows", async () => {
    const parent = await createRunParent(
      root,
      [
        {
          type: "workflow",
          name: "Wrapper",
          workflow: { steps: [] },
        } as WorkflowStep,
      ],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const first = await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 1 }],
      state: EXECUTION_STATES.RUNNING,
    });
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 2 }],
      state: EXECUTION_STATES.ERROR,
    });
    const nested = await writeChildRunFixture({
      ...fixture,
      child: [
        { segment, attempt: 1 },
        { segment: "nested", attempt: 1 },
      ],
    });
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment: "final-2", attempt: 1 }],
    });
    const running = JSON.parse(await fs.readFile(first.runFilePath, "utf8"));
    running.runtime.currentIndex = 0;
    await fs.writeFile(first.runFilePath, JSON.stringify(running));
    for (const [file, total] of [
      [first.manifestPath!, 10],
      [nested.manifestPath!, 20],
    ] as const) {
      const manifest = JSON.parse(await fs.readFile(file, "utf8"));
      manifest.tokenTotals = {
        total,
        coverage: "complete",
        reportedAttemptCount: 1,
        attemptCount: 1,
        isFinal: true,
        costUsd: total / 100,
        byHarness: {},
        byLocalDay: {},
      };
      await fs.writeFile(file, JSON.stringify(manifest));
    }
    await fs.appendFile(
      path.join(path.dirname(parent.runPath), TIMELINE_STORAGE_FILES.EVENTS),
      `${JSON.stringify({ eventType: "subWorkflowSettled", payload: { outcome: { status: "failed", failureMessage: "failed before launch" } } })}\n`
    );
    await fs.appendFile(
      path.join(path.dirname(parent.runPath), TIMELINE_STORAGE_FILES.EVENTS),
      `${JSON.stringify({ eventType: "subWorkflowSettled", payload: { child: { segment, attempt: 2 }, outcome: { status: "failed", failureMessage: "failure details" } } })}\n`
    );
    const working = (await readWorkingFile(parent.runPath)) as WorkingFile;
    const reader = new ChildRunRowReader();
    const rows = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(rows.length, 3);
    assert.deepStrictEqual(
      rows.map((row) => [row.child.segment, row.child.attempt]),
      [
        [segment, 1],
        [segment, 2],
        ["final-2", 1],
      ]
    );
    assert.strictEqual(rows[0].attemptsTruncated, false);
    assert.strictEqual(
      rows.find((row) => row.child.attempt === 2)?.failureMessage,
      "failure details"
    );
    const firstRow = rows.find(
      (row) => row.child.segment === segment && row.child.attempt === 1
    );
    assert.strictEqual(firstRow?.stepsRun, 1);
    assert.strictEqual(firstRow?.tokenTotals?.total, 30);
    assert.ok(Math.abs((firstRow?.tokenTotals?.costUsd ?? 0) - 0.3) < 0.00001);
    assert.strictEqual(
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.descendantCount,
      1
    );
    assert.strictEqual(
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 2
      )?.executionState,
      EXECUTION_STATES.ERROR
    );
    assert.strictEqual(
      rows.find((row) => row.child.segment === "final-2")?.pass,
      2
    );
    const again = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      again.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      ),
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )
    );
    const childEvents = path.join(first.dir, TIMELINE_STORAGE_FILES.EVENTS);
    const snapshot = (filePath: string) =>
      JSON.stringify({
        eventType: "workspaceSnapshotCaptured",
        payload: { workspaceSnapshot: { changedFiles: [{ path: filePath }] } },
      }) + "\n";
    await fs.appendFile(childEvents, snapshot("one.ts"));
    const one = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      one.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.changeCount?.total,
      1
    );
    await fs.appendFile(childEvents, snapshot("two.ts"));
    const two = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      two.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.changeCount?.total,
      2
    );
    await fs.writeFile(childEvents, snapshot("reset.ts"));
    const reset = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      reset.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.changeCount?.total,
      1
    );
    const manifest = path.join(first.dir, TIMELINE_STORAGE_FILES.MANIFEST);
    const updatedManifest = JSON.parse(await fs.readFile(manifest, "utf8"));
    updatedManifest.stepCount = 2;
    updatedManifest.executionState = EXECUTION_STATES.PAUSED;
    await fs.writeFile(manifest, JSON.stringify(updatedManifest));
    const paused = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      paused.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.executionState,
      EXECUTION_STATES.PAUSED
    );
    assert.notStrictEqual(
      paused.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      ),
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )
    );
  });

  test("reports what a running child's started prompt step runs with", async () => {
    const parent = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      state: EXECUTION_STATES.RUNNING,
    };
    // Attempt 1 is mid-turn; attempt 2's prompt step has not started.
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 1 }],
      runtimeById: {
        s1: { startedAt: 110, harness: "codex-cli", model: "live-model" },
      },
    });
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 2 }],
      runtimeById: { s1: {} },
    });
    const working = (await readWorkingFile(parent.runPath)) as WorkingFile;
    const rows = await new ChildRunRowReader().read(
      root,
      parent.runAddress,
      working
    );
    assert.deepStrictEqual(
      rows.map((row) => [row.child.attempt, row.ranWith]),
      [
        [1, { harness: "codex-cli", model: "live-model" }],
        [2, undefined],
      ]
    );
  });

  test("reads the tail of a child's output incrementally for its latest event", async () => {
    const parent = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const child = await writeChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: [{ segment, attempt: 1 }],
      state: EXECUTION_STATES.RUNNING,
    });
    const events = path.join(child.dir, TIMELINE_STORAGE_FILES.EVENTS);
    let sequence = 0;
    const line = (eventType: string, payload: unknown) =>
      `${JSON.stringify({
        eventType,
        timestampMs: 1000 + ++sequence,
        sequence,
        target: { kind: "queue", stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        payload,
      })}\n`;
    const textSlice = (text: string) =>
      line(TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED, {
        events: [{ type: "text", data: { text } }],
      });
    const working = await readWorkingFile(parent.runPath);
    const reader = new ChildRunRowReader();
    const read = async () =>
      (await reader.read(root, parent.runAddress, working))[0];
    const lastText = (row: Awaited<ReturnType<typeof read>>) =>
      row.latestOutput?.activityEntries.at(-1)?.events?.[0]?.data;

    await fs.writeFile(events, "");
    assert.strictEqual((await read()).latestOutput, undefined);

    await fs.writeFile(
      events,
      line(TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED, {
        cliOutput: { elapsed: 0, isStreaming: true },
      }) +
        textSlice("first") +
        `malformed ${TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED}\n`
    );
    assert.deepStrictEqual(lastText(await read()), { text: "first" });

    // Only the appended bytes are new; a half-written line waits for its end.
    const next = textSlice("second");
    await fs.appendFile(events, next.slice(0, 20));
    assert.deepStrictEqual(lastText(await read()), { text: "first" });
    await fs.appendFile(events, next.slice(20));
    assert.deepStrictEqual(lastText(await read()), { text: "second" });

    // A rewritten timeline is read from the start again.
    await fs.writeFile(
      events,
      line(TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED, {
        cliOutput: { elapsed: 0, isStreaming: true },
      }) + textSlice("rewritten")
    );
    const rewritten = await read();
    assert.deepStrictEqual(lastText(rewritten), { text: "rewritten" });
    assert.strictEqual(
      rewritten.latestOutput?.activityEntries.filter(
        (entry) => entry.events?.length
      ).length,
      1
    );
  });

  test("orders rows by step, pass and attempt and drops the oldest attempts", async () => {
    const parent = await createRunParent(
      root,
      [
        { type: "workflow", workflow: { steps: [] } } as WorkflowStep,
        { type: "workflow", workflow: { steps: [] } } as WorkflowStep,
      ],
      0
    );
    const working = await readWorkingFile(parent.runPath);
    const first = childSegmentOfInlineSegment(
      working.steps![0]._runtime!.stepId!
    );
    const second = childSegmentOfInlineSegment(
      working.steps![1]._runtime!.stepId!
    );
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    for (const [segment, attempt] of [
      [second, 2],
      [second, 1],
      ["final-3", 1],
      ["final-1", 2],
      ["final-1", 1],
      ...Array.from({ length: 52 }, (_, index) => [first, 52 - index] as const),
    ] as const) {
      await writeChildRunFixture({ ...fixture, child: [{ segment, attempt }] });
    }
    const rows = await new ChildRunRowReader().read(
      root,
      parent.runAddress,
      working
    );
    assert.deepStrictEqual(
      rows.map((row) => [row.child.segment, row.child.attempt]),
      [
        ...Array.from({ length: 50 }, (_, index) => [first, index + 3]),
        [second, 1],
        [second, 2],
        ["final-1", 1],
        ["final-1", 2],
        ["final-3", 1],
      ]
    );
    assert.ok(rows.slice(0, 50).every((row) => row.attemptsTruncated));
    assert.ok(rows.slice(50).every((row) => !row.attemptsTruncated));
  });

  test("incrementally reads settlements and changes, including partial records and rewrites", async () => {
    const parent = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const child = await writeChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: [{ segment, attempt: 1 }],
      state: EXECUTION_STATES.PAUSED,
    });
    const parentEvents = path.join(
      path.dirname(parent.runPath),
      TIMELINE_STORAGE_FILES.EVENTS
    );
    const childEvents = path.join(child.dir, TIMELINE_STORAGE_FILES.EVENTS);
    const settlement = (failureMessage: string) =>
      JSON.stringify({
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        payload: {
          child: { segment, attempt: 1 },
          outcome: { status: "failed", failureMessage },
        },
      });
    const snapshot = (filePath: string) =>
      JSON.stringify({
        eventType: TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
        payload: { workspaceSnapshot: { changedFiles: [{ path: filePath }] } },
      });
    const undo = (type: string, filePath: string) =>
      JSON.stringify({
        eventType: type,
        payload: { undoRecord: { restoredFiles: [filePath] } },
      });
    const working = await readWorkingFile(parent.runPath);
    const reader = new ChildRunRowReader();
    const read = async () =>
      (await reader.read(root, parent.runAddress, working))[0];
    const run = JSON.parse(await fs.readFile(child.runFilePath, "utf8"));
    run.runtime.currentIndex = 0;
    await fs.writeFile(child.runFilePath, JSON.stringify(run));

    await fs.writeFile(parentEvents, `${settlement("first")}\n`);
    await fs.writeFile(childEvents, `${snapshot("one.ts")}\n`);
    assert.strictEqual((await read()).failureMessage, "first");
    assert.deepStrictEqual((await read()).changeCount, { total: 1, undone: 0 });

    // Alter the already-consumed prefix in place, then append. The cached
    // projection must survive: an append must not rescan the old bytes.
    for (const [file, original, replacement] of [
      [parentEvents, "first", "other"],
      [childEvents, "one.ts", "bad.ts"],
    ] as const) {
      const contents = await fs.readFile(file);
      const handle = await fs.open(file, "r+");
      try {
        await handle.write(
          Buffer.from(replacement),
          0,
          replacement.length,
          contents.indexOf(original)
        );
      } finally {
        await handle.close();
      }
    }
    const nextSettlement = Buffer.from(settlement("second \u2028 café"));
    const nextSnapshot = Buffer.from(snapshot("two-😀.ts"));
    const settlementSplit = nextSettlement.indexOf(Buffer.from("é")) + 1;
    const snapshotSplit = nextSnapshot.indexOf(Buffer.from("😀")) + 2;
    await fs.appendFile(
      parentEvents,
      Buffer.concat([
        Buffer.from(`malformed ${TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED}\n`),
        nextSettlement.subarray(0, settlementSplit),
      ])
    );
    await fs.appendFile(
      childEvents,
      Buffer.concat([
        Buffer.from(
          `malformed ${TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED}\n`
        ),
        nextSnapshot.subarray(0, snapshotSplit),
      ])
    );
    assert.strictEqual((await read()).failureMessage, "first");
    assert.deepStrictEqual((await read()).changeCount, { total: 1, undone: 0 });
    for (const [file, original, replacement] of [
      [parentEvents, "second", "edited"],
      [childEvents, "two-", "bad-"],
    ] as const) {
      const contents = await fs.readFile(file);
      const handle = await fs.open(file, "r+");
      try {
        await handle.write(
          Buffer.from(replacement),
          0,
          replacement.length,
          contents.indexOf(original)
        );
      } finally {
        await handle.close();
      }
    }
    await fs.appendFile(
      parentEvents,
      Buffer.concat([
        nextSettlement.subarray(settlementSplit),
        Buffer.from("\r"),
      ])
    );
    await fs.appendFile(
      childEvents,
      Buffer.concat([nextSnapshot.subarray(snapshotSplit), Buffer.from("\r")])
    );
    assert.strictEqual((await read()).failureMessage, "second \u2028 café");
    assert.deepStrictEqual((await read()).changeCount, { total: 2, undone: 0 });
    await fs.appendFile(parentEvents, "\n");
    await fs.appendFile(
      childEvents,
      `\n${undo(TIMELINE_EVENT_TYPES.UNDO_APPLIED, "one.ts")}\n${undo(TIMELINE_EVENT_TYPES.UNDO_APPLIED, "two-😀.ts")}\n`
    );
    assert.deepStrictEqual((await read()).changeCount, { total: 2, undone: 2 });
    await fs.appendFile(
      childEvents,
      `${undo(TIMELINE_EVENT_TYPES.REDO_APPLIED, "one.ts")}\n`
    );
    assert.deepStrictEqual((await read()).changeCount, { total: 2, undone: 1 });

    await fs.writeFile(parentEvents, `${settlement("reset")}\n`);
    await fs.writeFile(childEvents, `${snapshot("reset.ts")}\n`);
    assert.strictEqual((await read()).failureMessage, "reset");
    assert.deepStrictEqual((await read()).changeCount, { total: 1, undone: 0 });

    const longSettlement = JSON.stringify({
      padding: "x".repeat(200_000),
      ...JSON.parse(settlement("long line")),
    });
    const longSnapshot = JSON.stringify({
      padding: "x".repeat(200_000),
      ...JSON.parse(snapshot("long.ts")),
    });
    await fs.appendFile(
      parentEvents,
      `${"irrelevant".repeat(20_000)}\n${longSettlement}\n`
    );
    await fs.appendFile(
      childEvents,
      `${"irrelevant".repeat(20_000)}\n${longSnapshot}\n`
    );
    const concurrent = await Promise.all([read(), read(), read()]);
    for (const row of concurrent) {
      assert.strictEqual(row.failureMessage, "long line");
      assert.deepStrictEqual(row.changeCount, { total: 2, undone: 0 });
    }

    // Atomic replacement with a larger file has a new identity, not an append.
    const replacement = `${parentEvents}.replacement`;
    const parentSize = (await fs.stat(parentEvents)).size;
    await fs.writeFile(
      replacement,
      `${settlement("replacement")}\n${" ".repeat(parentSize + 1)}\n`
    );
    await fs.rename(replacement, parentEvents);
    assert.strictEqual((await read()).failureMessage, "replacement");
    const childReplacement = `${childEvents}.replacement`;
    const childSize = (await fs.stat(childEvents)).size;
    await fs.writeFile(
      childReplacement,
      `${snapshot("replacement.ts")}\n${" ".repeat(childSize + 1)}\n`
    );
    await fs.rename(childReplacement, childEvents);
    assert.deepStrictEqual((await read()).changeCount, { total: 1, undone: 0 });
  });

  test("clearRun evicts only that run and its descendants", async () => {
    const parent = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const first = await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 1 }],
    });
    const second = await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 2 }],
    });
    const nestedRuns = [];
    for (const child of [first, second]) {
      nestedRuns.push(
        await writeChildRunFixture({
          ...fixture,
          child: [
            { segment, attempt: child === first ? 1 : 2 },
            { segment: "nested", attempt: 1 },
          ],
        })
      );
      await fs.writeFile(
        path.join(child.dir, TIMELINE_STORAGE_FILES.EVENTS),
        `${JSON.stringify({
          eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
          payload: {
            child: { segment: "nested", attempt: 1 },
            outcome: { status: "failed", failureMessage: "old" },
          },
        })}\n`
      );
    }
    for (const nested of nestedRuns) {
      await fs.writeFile(
        path.join(nested.dir, TIMELINE_STORAGE_FILES.EVENTS),
        `${JSON.stringify({
          eventType: TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
          payload: {
            workspaceSnapshot: { changedFiles: [{ path: "old.ts" }] },
          },
        })}\n`
      );
    }
    const working = await readWorkingFile(parent.runPath);
    const reader = new ChildRunRowReader();
    const firstAddress = childAddressOf(parent.runAddress, [
      { segment, attempt: 1 },
    ]);
    const secondAddress = childAddressOf(parent.runAddress, [
      { segment, attempt: 2 },
    ]);
    const firstWorking = await readWorkingFile(first.runFilePath);
    const secondWorking = await readWorkingFile(second.runFilePath);
    assert.strictEqual(
      (await reader.read(root, firstAddress, firstWorking))[0].failureMessage,
      "old"
    );
    assert.strictEqual(
      (await reader.read(root, secondAddress, secondWorking))[0].failureMessage,
      "old"
    );
    for (const file of [
      ...[first, second].map((child) =>
        path.join(child.dir, TIMELINE_STORAGE_FILES.EVENTS)
      ),
      ...nestedRuns.map((child) =>
        path.join(child.dir, TIMELINE_STORAGE_FILES.EVENTS)
      ),
    ]) {
      const contents = await fs.readFile(file);
      const handle = await fs.open(file, "r+");
      try {
        await handle.write(Buffer.from("new"), 0, 3, contents.indexOf("old"));
      } finally {
        await handle.close();
      }
      const isNested = nestedRuns.some(
        (child) => path.dirname(file) === child.dir
      );
      await fs.appendFile(
        file,
        isNested
          ? `${JSON.stringify({
              eventType: TIMELINE_EVENT_TYPES.UNDO_APPLIED,
              payload: { undoRecord: { restoredFiles: ["old.ts"] } },
            })}\n`
          : "\n"
      );
    }
    const firstRow = (await reader.read(root, firstAddress, firstWorking))[0];
    const secondRow = (
      await reader.read(root, secondAddress, secondWorking)
    )[0];
    assert.strictEqual(firstRow.failureMessage, "old");
    assert.deepStrictEqual(firstRow.changeCount, { total: 1, undone: 1 });
    assert.strictEqual(secondRow.failureMessage, "old");
    assert.deepStrictEqual(secondRow.changeCount, { total: 1, undone: 1 });
    const parentRows = await reader.read(root, parent.runAddress, working);
    reader.clearRun(first.dir);
    const firstAfter = (await reader.read(root, firstAddress, firstWorking))[0];
    assert.notStrictEqual(firstAfter, firstRow);
    assert.strictEqual(firstAfter.failureMessage, "new");
    assert.deepStrictEqual(firstAfter.changeCount, { total: 1, undone: 0 });
    assert.strictEqual(
      (await reader.read(root, secondAddress, secondWorking))[0],
      secondRow
    );
    const after = await reader.read(root, parent.runAddress, working);
    assert.notStrictEqual(after[0], parentRows[0]);
    assert.strictEqual(after[1], parentRows[1]);
    reader.clear();
    assert.notStrictEqual(
      (await reader.read(root, secondAddress, secondWorking))[0],
      secondRow
    );
  });
});
