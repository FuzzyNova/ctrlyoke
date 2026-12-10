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
  const eventsFile = () => WorkflowPaths.eventsPath(root, KEY, RUN_REF);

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
    events: Array<Record<string, unknown>>
  ): Promise<void> {
    const recorder = new TimelineRecorder();
    const manifestPath = await recorder.initializeRunAt(
      path.dirname(runFile()),
      KEY,
      1,
      1,
      EXECUTION_STATES.RUNNING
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
