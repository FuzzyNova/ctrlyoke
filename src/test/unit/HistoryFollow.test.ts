import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import chalk from "chalk";
import { setup, suite, teardown, test } from "mocha";
import {
  showHistoryCommand,
  type HistoryInspectionCommandDependencies,
  type HistoryInspectionCommandIo,
  type HistoryInspectionLineageRepository,
  type HistoryInspectionOutputHistoryManager,
  type HistoryInspectionWorkspace,
} from "../../cli/HistoryInspectionCommands";
import { HistoryFollowSession } from "../../cli/HistoryFollowSession";
import {
  RUN_LOCK_STATES,
  readRunSnapshot,
  watchRun,
  type RunLockState,
  type RunSnapshotSource,
  type WatchRunOptions,
} from "../../core/orchestration/RunStateWatcher";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  CLI_EVENT_TYPES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type { CliEvent } from "../../types/CliOutputTypes";
import type { RunSummary } from "../../types/WorkflowTimelineTypes";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import type { EventsChunk } from "../../core/orchestration/RunStateWatcher";

const KEY = "follow-workflow" as WorkflowKey;
const RUN_REF = "run-2026-12-10T10-00-00-000Z" as RunRef;
const POLL_MS = 5;

class TestIo implements HistoryInspectionCommandIo {
  readonly output: string[] = [];
  readonly errors: string[] = [];
  isErrTty = false;
  writeOut(message: string): void {
    this.output.push(message);
  }
  writeErr(message: string): void {
    this.errors.push(message);
  }
  writeErrProgress(): void {}
}

const queueTarget = (stepIndex: number) =>
  ({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex }) as const;

const text = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text: value },
});
const thinking = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.THINKING,
  data: { text: value },
});

/** A timeline event as the host writes it; `sequence` is added by the caller. */
function timelineEvent(
  eventType: string,
  stepIndex: number,
  payload: Record<string, unknown>
): Record<string, unknown> {
  return {
    eventType,
    timestampMs: 1_000,
    target: queueTarget(stepIndex),
    runIndex: 0,
    attemptIndex: 0,
    definitionRevision: 1,
    payload,
  };
}

const started = (stepIndex: number, prompt: string) =>
  timelineEvent(TIMELINE_EVENT_TYPES.ATTEMPT_STARTED, stepIndex, {
    kind: "ai",
    startReason: "initial",
    prompt,
  });
/** The aggregate a host writes when an attempt begins streaming. */
const begun = (stepIndex: number) =>
  timelineEvent(TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED, stepIndex, {
    cliOutput: { elapsed: 0, isStreaming: true },
  });
const streamed = (stepIndex: number, events: CliEvent[]) =>
  timelineEvent(TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED, stepIndex, {
    events,
  });
const terminated = (stepIndex: number) =>
  timelineEvent(TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED, stepIndex, {
    terminalState: "completed",
  });
const runTerminated = (executionState: ExecutionState) => ({
  eventType: TIMELINE_EVENT_TYPES.RUN_TERMINATED,
  timestampMs: 2_000,
  payload: { executionState, stepCount: 2 },
});

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** Counts snapshots so a writer can pace itself on the follower's own reads. */
class SnapshotCounter {
  private count = 0;
  private waiters: Array<{ target: number; resolve: () => void }> = [];

  note(): void {
    this.count++;
    this.waiters = this.waiters.filter((waiter) => {
      if (this.count < waiter.target) return true;
      waiter.resolve();
      return false;
    });
  }

  /** Resolves after `more` further snapshots were delivered. */
  waitFor(more: number): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push({ target: this.count + more, resolve });
    });
  }
}

/**
 * Redirect everything the terminal formatter prints (`console.log` and
 * `process.stdout.write`) into `sink`. The extension host defines `console`
 * `console` methods are not plain assignable there, so `log` is replaced
 * through its descriptor.
 */
function captureTerminalOutput(sink: string[]): () => void {
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: unknown) => {
    sink.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  const logDescriptor = Object.getOwnPropertyDescriptor(console, "log");
  Object.defineProperty(console, "log", {
    value: (...args: unknown[]) => {
      sink.push(`${args.join(" ")}\n`);
    },
    configurable: true,
    writable: true,
  });
  return () => {
    process.stdout.write = originalWrite;
    if (logDescriptor) Object.defineProperty(console, "log", logDescriptor);
  };
}

suite("history show --follow", () => {
  let root: string;
  let chalkLevel: typeof chalk.level;
  let captured: string[];
  let restoreStdout: () => void;
  let lock: { state: RunLockState };
  let counter: SnapshotCounter;
  let nextSequence: number;

  const runFile = () => WorkflowPaths.runFilePath(root, KEY, RUN_REF);
  /** The timeline appended to; a child test points it at the child's. */
  let eventsPathOverride: string | undefined;
  const eventsFile = () =>
    eventsPathOverride ?? WorkflowPaths.eventsPath(root, KEY, RUN_REF);

  async function writeRunFile(executionState: ExecutionState): Promise<void> {
    await fs.mkdir(path.dirname(runFile()), { recursive: true });
    await fs.writeFile(
      runFile(),
      JSON.stringify({
        steps: [
          { name: "First", prompt: "one" },
          { name: "Second", prompt: "two" },
        ],
        _runtime: { executionState, currentIndex: 0 },
      })
    );
  }

  /** The recorded part of the run: written through the real recorder. */
  async function recordRun(
    events: Array<Record<string, unknown>>,
    initialDefinition?: Parameters<TimelineRecorder["initializeRunAt"]>[6]
  ): Promise<void> {
    const recorder = new TimelineRecorder();
    const manifestPath = await recorder.initializeRunAt(
      path.dirname(runFile()),
      KEY,
      1,
      1,
      EXECUTION_STATES.RUNNING,
      1,
      initialDefinition
    );
    await recorder.appendEvents(manifestPath, events as never);
    // Sequences start at 1.
    nextSequence = events.length + 1;
  }

  /** What the executing host appends later: whole lines, or a torn one. */
  async function appendLive(
    events: Array<Record<string, unknown>>,
    options: { tearLast?: number } = {}
  ): Promise<string> {
    const lines = events.map(
      (event) => JSON.stringify({ ...event, sequence: nextSequence++ }) + "\n"
    );
    if (options.tearLast === undefined) {
      await fs.appendFile(eventsFile(), lines.join(""));
      return "";
    }
    const last = lines.pop() ?? "";
    await fs.appendFile(
      eventsFile(),
      lines.join("") + last.slice(0, options.tearLast)
    );
    return last.slice(options.tearLast);
  }

  function dependencies(): HistoryInspectionCommandDependencies {
    const summary: RunSummary = {
      workflowKey: KEY,
      runRef: RUN_REF,
      runDirectory: path.dirname(runFile()),
      runId: 1,
      startedAt: 1,
      executionState: EXECUTION_STATES.RUNNING,
      definitionRevision: 1,
      stepCount: 2,
      workingFileStepCount: 2,
      hasFinalStep: false,
      hasMixedHarnesses: false,
      hasMixedModels: false,
    };
    const repository: HistoryInspectionLineageRepository = {
      listLineageKeys: async () => [KEY],
      listRunRefs: async () => [RUN_REF],
      tryReadDescriptor: async () => ({ workflowKey: KEY }) as never,
      readWorkflowDisplayName: async () => "Follow",
    };
    const history = {
      getRunSummaries: async () => [summary],
      getRunNavigationSummary: async () => ({ runCount: 1 }),
      findRunWarnings: async () => [],
      getHistoryFilePath: () => "",
    } as HistoryInspectionOutputHistoryManager;
    const workspace: HistoryInspectionWorkspace = {
      workspaceRoot: root,
      createLineageRepository: () => repository,
      createOutputHistoryManager: () => history,
    };
    return {
      bootstrapCliWorkspace: async () => workspace,
      follow: {
        settleDrainMs: 0,
        watch: (source: RunSnapshotSource, handlers) =>
          watchRun({
            ...source,
            ...handlers,
            onSnapshot: (snapshot) => {
              handlers.onSnapshot(snapshot);
              counter.note();
            },
            pollIntervalMs: POLL_MS,
            read: (readSource) =>
              readRunSnapshot(readSource, {
                readLockState: async () => lock.state,
              }),
          } satisfies WatchRunOptions),
      },
    };
  }

  async function follow(
    options: Partial<Parameters<typeof showHistoryCommand>[0]> = {},
    writer: () => Promise<void> = async () => {}
  ): Promise<{ io: TestIo; stdout: string }> {
    const io = new TestIo();
    await Promise.all([
      showHistoryCommand(
        { workflow: KEY, run: RUN_REF, follow: true, ...options },
        io,
        dependencies()
      ),
      writer(),
    ]);
    return { io, stdout: captured.join("") };
  }

  setup(async () => {
    chalkLevel = chalk.level;
    chalk.level = 0;
    root = await makeTempDir("ctrlyoke-history-follow-");
    lock = { state: RUN_LOCK_STATES.ACTIVE };
    eventsPathOverride = undefined;
    counter = new SnapshotCounter();
    captured = [];
    restoreStdout = captureTerminalOutput(captured);
    await writeRunFile(EXECUTION_STATES.RUNNING);
  });

  teardown(async () => {
    restoreStdout();
    chalk.level = chalkLevel;
    await removeTempDir(root);
  });

  const completeRun = async (): Promise<void> => {
    await counter.waitFor(3);
    await writeRunFile(EXECUTION_STATES.COMPLETED);
  };

  test("prints the recorded output, then each new event once, and exits when the run completes", async () => {
    await recordRun([
      started(0, "one"),
      begun(0),
      streamed(0, [text("alpha recorded")]),
      terminated(0),
    ]);
    const { stdout } = await follow({}, async () => {
      await counter.waitFor(2);
      await appendLive([started(1, "two"), streamed(1, [text("beta live")])]);
      await counter.waitFor(3);
      await appendLive([
        streamed(1, [text("gamma live")]),
        terminated(1),
        runTerminated(EXECUTION_STATES.COMPLETED),
      ]);
      await completeRun();
    });
    for (const needle of ["alpha recorded", "beta live", "gamma live"]) {
      assert.strictEqual(occurrences(stdout, needle), 1, needle);
    }
    assert.ok(stdout.indexOf("alpha recorded") < stdout.indexOf("beta live"));
    assert.ok(stdout.indexOf("beta live") < stdout.indexOf("gamma live"));
    assert.match(stdout, /Run terminated: completed/);
  });

  test("a half-written trailing line is rendered once its newline arrives", async () => {
    await recordRun([started(0, "one"), terminated(0)]);
    const { stdout } = await follow({}, async () => {
      await counter.waitFor(2);
      const rest = await appendLive([streamed(0, [text("torn then whole")])], {
        tearLast: 30,
      });
      await counter.waitFor(4);
      await fs.appendFile(eventsFile(), rest);
      await completeRun();
    });
    assert.strictEqual(occurrences(stdout, "torn then whole"), 1);
  });

  test("interleaved events from two parallel members carry their member prefix", async () => {
    await recordRun([started(0, "one"), terminated(0)]);
    const { stdout } = await follow({}, async () => {
      await counter.waitFor(2);
      await appendLive([
        started(0, "lane a"),
        started(1, "lane b"),
        streamed(0, [text("from member a")]),
        streamed(1, [text("from member b")]),
        streamed(0, [text("a again")]),
      ]);
      await counter.waitFor(3);
      await appendLive([terminated(0), terminated(1)]);
      await completeRun();
    });
    // Each member's output starts with its own `[n name]` prefix, as live.
    assert.ok(stdout.includes("[1 Step 1] from member a"), stdout);
    assert.ok(stdout.includes("[2 Step 2] from member b"), stdout);
    assert.strictEqual(occurrences(stdout, "a again"), 1);
  });

  test("a later final-step pass is followed and rendered", async () => {
    const finalPass = (
      eventType: string,
      payload: Record<string, unknown>
    ): Record<string, unknown> => ({
      ...timelineEvent(eventType, 0, payload),
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
    });
    await recordRun([started(0, "one"), terminated(0)]);
    const { stdout } = await follow({}, async () => {
      await counter.waitFor(2);
      await appendLive([
        finalPass(TIMELINE_EVENT_TYPES.ATTEMPT_STARTED, {
          kind: "ai",
          startReason: "initial",
          prompt: "verify",
        }),
        finalPass(TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED, {
          events: [text("pass two verdict")],
        }),
        finalPass(TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED, {
          terminalState: "completed",
        }),
      ]);
      await completeRun();
    });
    assert.strictEqual(occurrences(stdout, "pass two verdict"), 1);
    assert.ok(stdout.includes("(--step final:2)"), stdout);
    assert.ok(
      stdout.includes("[2 Final Step Pass 2] pass two verdict"),
      stdout
    );
  });

  test("--step applies to followed events", async () => {
    await recordRun([started(0, "one"), terminated(0)]);
    const { stdout } = await follow({ step: "1" }, async () => {
      await counter.waitFor(2);
      await appendLive([
        started(0, "one again"),
        streamed(0, [text("from step zero")]),
        started(1, "two"),
        streamed(1, [text("from step one")]),
        terminated(1),
      ]);
      await completeRun();
    });
    assert.strictEqual(occurrences(stdout, "from step one"), 1);
    assert.strictEqual(occurrences(stdout, "from step zero"), 0);
  });

  test("--kind applies to followed events", async () => {
    await recordRun([started(0, "one"), terminated(0)]);
    const { stdout } = await follow({ kind: ["response"] }, async () => {
      await counter.waitFor(2);
      await appendLive([
        streamed(0, [thinking("private musing"), text("public answer")]),
        terminated(0),
      ]);
      await completeRun();
    });
    assert.strictEqual(occurrences(stdout, "public answer"), 1);
    assert.strictEqual(occurrences(stdout, "private musing"), 0);
  });

  test("--json --events writes one record per followed event", async () => {
    await recordRun([
      started(0, "one"),
      begun(0),
      streamed(0, [text("recorded line")]),
      terminated(0),
    ]);
    const { io, stdout } = await follow(
      { json: true, events: true },
      async () => {
        await counter.waitFor(2);
        await appendLive([
          started(1, "two"),
          streamed(1, [text("live one"), text("live two")]),
          terminated(1),
        ]);
        await completeRun();
      }
    );
    assert.strictEqual(stdout, "", "JSON mode writes nothing to stdout");
    const records = io.output.map((line) => JSON.parse(line));
    assert.deepStrictEqual(
      records.map((record) => record.event.data.text),
      ["recorded line", "live one", "live two"]
    );
    assert.deepStrictEqual(records[1].target, queueTarget(1));
    assert.strictEqual(records[2].attemptIndex, 0);
  });

  test("exits when the runner lock is stale while the run file still says running", async () => {
    await recordRun([
      started(0, "one"),
      begun(0),
      streamed(0, [text("last words")]),
    ]);
    lock.state = RUN_LOCK_STATES.STALE;
    const { stdout } = await follow();
    assert.strictEqual(occurrences(stdout, "last words"), 1);
    assert.match(stdout, /Run interrupted: its runner is no longer alive/);
  });

  test("an already settled run prints the recorded output and exits at once", async () => {
    await recordRun([
      started(0, "one"),
      begun(0),
      streamed(0, [text("done long ago")]),
      terminated(0),
      runTerminated(EXECUTION_STATES.COMPLETED),
    ]);
    await writeRunFile(EXECUTION_STATES.COMPLETED);
    lock.state = RUN_LOCK_STATES.ABSENT;
    const { stdout } = await follow();
    assert.strictEqual(occurrences(stdout, "done long ago"), 1);
    assert.strictEqual(occurrences(stdout, "Run terminated: completed"), 1);
  });

  test("events written between the recorded read and the follow are not repeated", async () => {
    await recordRun([started(0, "one"), terminated(0)]);
    await writeRunFile(EXECUTION_STATES.COMPLETED);
    lock.state = RUN_LOCK_STATES.ABSENT;
    // Appended after the session opened, before it was read: seen once, live.
    const session = await HistoryFollowSession.open(
      WorkflowPaths.runAddressManifestPath(root, {
        workflowKey: KEY,
        runRef: RUN_REF,
      })
    );
    assert.strictEqual(session.handoffSequence, 2);
    await appendLive([streamed(0, [text("after open")])]);
    const seen: number[] = [];
    await session.run({
      source: { workspaceRoot: root, workflowKey: KEY, runRef: RUN_REF },
      dependencies: dependencies().follow,
      onEvents: (events) => {
        seen.push(...events.map((event) => event.sequence));
      },
    });
    assert.deepStrictEqual(seen, [3]);
  });

  test("stops without a decision when interrupted", async () => {
    await recordRun([started(0, "one")]);
    const session = await HistoryFollowSession.open(
      WorkflowPaths.runAddressManifestPath(root, {
        workflowKey: KEY,
        runRef: RUN_REF,
      })
    );
    const controller = new AbortController();
    const result = session.run({
      source: { workspaceRoot: root, workflowKey: KEY, runRef: RUN_REF },
      dependencies: dependencies().follow,
      signal: controller.signal,
      onEvents: () => {},
    });
    await counter.waitFor(2);
    controller.abort();
    assert.strictEqual(await result, undefined);
  });

  /** A bounded wait on the follower's snapshots, so a regression fails fast. */
  const snapshotsOrTimeout = (more: number): Promise<void> =>
    Promise.race([
      counter.waitFor(more),
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ]);

  test("keeps the run's current definition across batches, so appended steps keep their names", async () => {
    await recordRun([started(0, "one"), terminated(0)], {
      workflowName: "Follow",
      steps: [{ name: "First", prompt: "one" }],
    } as never);
    const { stdout } = await follow({}, async () => {
      await counter.waitFor(2);
      // A step is appended mid-run; the host commits revision 2 ...
      await appendLive([
        timelineEvent(TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED, 0, {
          definitionRevision: 2,
          definition: {
            workflowName: "Follow",
            steps: [
              { name: "First", prompt: "one" },
              { name: "Appended while following", prompt: "two" },
            ],
          },
        }),
      ]);
      // ... and the step runs in a later batch.
      await counter.waitFor(3);
      await appendLive([
        { ...started(1, "two"), definitionRevision: 2 },
        { ...streamed(1, [text("appended output")]), definitionRevision: 2 },
        terminated(1),
      ]);
      await completeRun();
    });
    assert.match(stdout, /Appended while following/);
    assert.strictEqual(occurrences(stdout, "appended output"), 1);
  });

  test("a timeline rollback re-reads the file and renders each event once", async () => {
    await recordRun([started(0, "one"), terminated(0)]);
    const longText = "x".repeat(400);
    const { stdout } = await follow({}, async () => {
      await counter.waitFor(2);
      await appendLive([streamed(0, [text("kept " + longText)])]);
      await counter.waitFor(3);
      const lines = (await fs.readFile(eventsFile(), "utf8")).split("\n");
      // Roll back to the recorded events, then append the same sequence again
      // (shorter, so the file is smaller than what was read) and a new one.
      const rolledBack =
        lines.slice(0, 2).join("\n") +
        "\n" +
        JSON.stringify({
          ...streamed(0, [text("replayed")]),
          sequence: 3,
        }) +
        "\n" +
        JSON.stringify({
          ...streamed(0, [text("fresh after rollback")]),
          sequence: 4,
        }) +
        "\n";
      await fs.writeFile(eventsFile(), rolledBack);
      await counter.waitFor(3);
      await completeRun();
    });
    assert.strictEqual(occurrences(stdout, "kept "), 1);
    assert.strictEqual(occurrences(stdout, "fresh after rollback"), 1);
    assert.strictEqual(occurrences(stdout, "replayed"), 0);
  });

  suite("the session", () => {
    const manifest = () =>
      WorkflowPaths.runAddressManifestPath(root, {
        workflowKey: KEY,
        runRef: RUN_REF,
      });
    const rootSource = () => ({
      workspaceRoot: root,
      workflowKey: KEY,
      runRef: RUN_REF,
    });

    /** A reader over the real file that serves it in small pieces. */
    function smallChunks(
      bytes: number,
      shouldFail: () => boolean = () => false
    ): (filePath: string, offset: number) => Promise<EventsChunk | undefined> {
      return async (filePath, offset) => {
        if (shouldFail()) throw new Error("EBUSY: simulated");
        const data = await fs.readFile(filePath);
        return {
          data: data.subarray(offset, offset + bytes),
          size: data.length,
        };
      };
    }

    test("a handoff that cannot be read still renders a re-appended sequence once", async () => {
      await fs.mkdir(path.dirname(eventsFile()), { recursive: true });
      await fs.writeFile(eventsFile(), "not json at all\n");
      await writeRunFile(EXECUTION_STATES.COMPLETED);
      lock.state = RUN_LOCK_STATES.ABSENT;
      const session = await HistoryFollowSession.open(manifest());
      assert.strictEqual(session.handoffSequence, undefined);
      const event = (sequence: number) =>
        JSON.stringify({ ...streamed(0, [text("e")]), sequence }) + "\n";
      await fs.appendFile(eventsFile(), event(1) + event(2));
      const seen: number[] = [];
      let appended = false;
      await session.run({
        source: rootSource(),
        dependencies: dependencies().follow,
        onEvents: async (events) => {
          seen.push(...events.map((value) => value.sequence));
          if (appended) return;
          appended = true;
          // The timeline is rolled back and the same sequences come again.
          await fs.writeFile(eventsFile(), event(1) + event(2));
        },
      });
      assert.deepStrictEqual(seen, [1, 2]);
    });

    test("transient timeline read errors are tolerated", async () => {
      await recordRun([started(0, "one")]);
      let armed = false;
      let failures = 2;
      const session = await HistoryFollowSession.open(
        manifest(),
        smallChunks(1 << 20, () => armed && failures-- > 0)
      );
      armed = true;
      await writeRunFile(EXECUTION_STATES.COMPLETED);
      lock.state = RUN_LOCK_STATES.ABSENT;
      await appendLive([streamed(0, [text("after the hiccup")])]);
      const seen: number[] = [];
      const decision = await session.run({
        source: rootSource(),
        dependencies: {
          ...dependencies().follow,
          readErrorToleranceMs: 60_000,
        },
        onEvents: (events) => {
          seen.push(...events.map((value) => value.sequence));
        },
      });
      assert.ok(decision, "the follow settled normally");
      assert.deepStrictEqual(seen, [2]);
    });

    test("timeline read errors that persist fail the follow", async () => {
      await recordRun([started(0, "one")]);
      let armed = false;
      const session = await HistoryFollowSession.open(
        manifest(),
        smallChunks(1 << 20, () => armed)
      );
      armed = true;
      await assert.rejects(
        session.run({
          source: rootSource(),
          dependencies: {
            ...dependencies().follow,
            readErrorToleranceMs: 20,
          },
          onEvents: () => {},
        }),
        /EBUSY/
      );
    });

    test("nothing is rendered after an interrupt that lands mid-batch", async () => {
      await recordRun([started(0, "one")]);
      // Small reads, so the events below arrive in separate batches.
      const session = await HistoryFollowSession.open(
        manifest(),
        smallChunks(64)
      );
      const controller = new AbortController();
      await appendLive([
        streamed(0, [text("a".repeat(100))]),
        streamed(0, [text("b".repeat(100))]),
        streamed(0, [text("c".repeat(100))]),
      ]);
      const seen: number[] = [];
      const result = await session.run({
        source: rootSource(),
        dependencies: dependencies().follow,
        signal: controller.signal,
        onEvents: (events) => {
          seen.push(...events.map((value) => value.sequence));
          controller.abort();
        },
      });
      assert.strictEqual(result, undefined);
      assert.deepStrictEqual(seen, [2], "the batches after the interrupt");
    });
  });

  suite("--child", () => {
    let originalHome: string | undefined;
    let childStatePath: string;

    setup(() => {
      originalHome = process.env.CTRLYOKE_HOME;
      process.env.CTRLYOKE_HOME = path.join(root, "state-home");
    });
    teardown(() => {
      if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
      else process.env.CTRLYOKE_HOME = originalHome;
    });

    async function writeTree(
      rootState: ExecutionState,
      childState: ExecutionState
    ): Promise<void> {
      const wrapper = inlineWrapperStep(
        "p1",
        [{ stepId: "c1", prompt: "child one" }],
        { startedAt: 1, childRun: { attempt: 1 } }
      );
      await writeRootRunFixture({
        stateRoot: root,
        workflowKey: KEY,
        runRef: RUN_REF,
        steps: [wrapper],
        state: rootState,
      });
      const child = await writeJoinedChildRunFixture({
        stateRoot: root,
        workflowKey: KEY,
        runRef: RUN_REF,
        child: [{ segment: childSegmentOfInlineSegment("p1"), attempt: 1 }],
        wrapper,
        state: childState,
        currentIndex: 0,
      });
      childStatePath = child.statePath;
      eventsPathOverride = TimelineRecorder.getEventsPathFromManifestPath(
        child.manifestPath
      );
      nextSequence = 1;
    }

    async function setChildState(state: ExecutionState): Promise<void> {
      const content = JSON.parse(await fs.readFile(childStatePath, "utf8"));
      content.runtime = { ...content.runtime, executionState: state };
      await fs.writeFile(childStatePath, JSON.stringify(content));
    }

    test("follows a child continued on its own while the root stays stopped", async () => {
      await writeTree(EXECUTION_STATES.STOPPED, EXECUTION_STATES.RUNNING);
      const { stdout } = await follow({ child: "p1" }, async () => {
        await snapshotsOrTimeout(3);
        await appendLive([
          started(0, "child one"),
          streamed(0, [text("child output")]),
          terminated(0),
        ]);
        await snapshotsOrTimeout(3);
        await setChildState(EXECUTION_STATES.COMPLETED);
      });
      assert.strictEqual(occurrences(stdout, "child output"), 1);
    });

    test("settles when the child settles, while the root keeps running", async () => {
      await writeTree(EXECUTION_STATES.RUNNING, EXECUTION_STATES.COMPLETED);
      let timer: NodeJS.Timeout | undefined;
      const hung = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("the follow outlived the child")),
          5_000
        );
      });
      try {
        await Promise.race([follow({ child: "p1" }), hung]);
      } finally {
        clearTimeout(timer);
      }
    });
  });

  test("refuses flags that cannot apply to a stream", async () => {
    await recordRun([started(0, "one")]);
    const deps = dependencies();
    const run = (options: Parameters<typeof showHistoryCommand>[0]) =>
      showHistoryCommand(options, new TestIo(), deps);
    await assert.rejects(
      run({ workflow: KEY, follow: true, json: true }),
      /requires --events/
    );
    await assert.rejects(
      run({ workflow: KEY, follow: true, attempt: "latest" }),
      /cannot be combined with --attempt/
    );
    await assert.rejects(
      run({ workflow: KEY, follow: true, tail: "10" }),
      /cannot be combined with --attempt/
    );
    await assert.rejects(
      run({ workflow: KEY, follow: true, step: "running" }),
      /cannot be combined with --step running/
    );
  });
});
