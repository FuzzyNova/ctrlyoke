import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, suiteTeardown, suiteSetup, test } from "mocha";
import {
  AwaitingInputTail,
  JsonlTail,
  RUN_LOCK_STATES,
  ReadErrorTolerance,
  diffRunSnapshots,
  readRunLockState,
  readRunSnapshot,
  snapshotFromRunFile,
  watchRun,
  type RunSnapshot,
  type RunSnapshotSource,
  type RunWatchFile,
} from "../../core/orchestration/RunStateWatcher";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  PROMPT_TERMINAL_STATUS,
  RUNNER_IDS,
  STEP_STATUS,
  WAIT_EVENT_KINDS,
  WORKFLOW_RUNTIME_COMMANDS,
} from "../../types/DashboardConstants";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type {
  Disposable,
  FileWatcher,
  FileWatcherFactory,
} from "../../core/HostPorts";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const WORKFLOW_KEY = "watch-workflow-2026-01-01T00-00-00" as WorkflowKey;
const RUN_REF = "run-2026-01-01T00-00-00-000Z" as RunRef;

function file(
  steps: Array<Record<string, unknown>>,
  runtime: Record<string, unknown> = {}
): RunWatchFile {
  return {
    steps: steps.map((_runtime) => ({ _runtime })),
    _runtime: {
      executionState: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
      ...runtime,
    },
  } as RunWatchFile;
}

function snapshot(
  fileContent: RunWatchFile,
  lock: RunSnapshot["lock"] = RUN_LOCK_STATES.ACTIVE
): RunSnapshot {
  return snapshotFromRunFile(fileContent, lock, 1000);
}

suite("RunStateWatcher", () => {
  let root: string;

  suiteSetup(() => {
    root = makeTempDir("ctrlyoke-run-watch-");
  });
  suiteTeardown(() => removeTempDir(root));

  const source = () => ({
    workspaceRoot: root,
    workflowKey: WORKFLOW_KEY,
    runRef: RUN_REF,
  });

  async function writeRun(content: RunWatchFile): Promise<void> {
    const runPath = WorkflowPaths.runFilePath(root, WORKFLOW_KEY, RUN_REF);
    await fs.mkdir(path.dirname(runPath), { recursive: true });
    await fs.writeFile(runPath, JSON.stringify(content));
  }

  async function writeLock(overrides: Record<string, unknown>): Promise<void> {
    await fs.writeFile(
      WorkflowPaths.runnerLockPath(root, WORKFLOW_KEY),
      JSON.stringify({
        schemaVersion: 2,
        workflowKey: WORKFLOW_KEY,
        runRef: RUN_REF,
        runner: RUNNER_IDS.CLI,
        pid: process.pid,
        hostInstanceId: "host",
        executionInstanceId: "execution",
        ownerToken: "token",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
        ...overrides,
      })
    );
  }

  async function removeLock(): Promise<void> {
    await fs.rm(WorkflowPaths.runnerLockPath(root, WORKFLOW_KEY), {
      force: true,
    });
  }

  suite("snapshotFromRunFile", () => {
    test("marks started, ended and failed steps and the final pass", () => {
      const result = snapshot(
        file(
          [
            { startedAt: 1, completedAt: 2, terminalStatus: "completed" },
            { startedAt: 3, terminalStatus: PROMPT_TERMINAL_STATUS.FAILED },
            { startedAt: 4 },
            {},
          ],
          {
            currentIndex: 2,
            finalStep: {
              phase: FINAL_STEP_PHASES.FINAL_STEP,
              loopCount: 1,
              startedAt: 9,
            },
          }
        )
      );
      assert.deepStrictEqual(
        result.steps.map((step) => [step.ended, step.failed]),
        [
          [true, false],
          [true, true],
          [false, false],
          [false, false],
        ]
      );
      assert.strictEqual(result.currentIndex, 2);
      assert.strictEqual(result.final?.selector, "final:2");
      assert.strictEqual(result.final?.ended, false);
    });

    test("an unwritten state is idle", () => {
      assert.strictEqual(
        snapshot({ steps: [] }).executionState,
        EXECUTION_STATES.IDLE
      );
    });
  });

  suite("diffRunSnapshots", () => {
    test("reports a step start and its end", () => {
      const idle = snapshot(file([{}, {}]));
      const started = snapshot(file([{ startedAt: 5 }, {}]));
      const ended = snapshot(
        file([
          { startedAt: 5, completedAt: 6, terminalStatus: "completed" },
          {},
        ])
      );
      assert.deepStrictEqual(diffRunSnapshots(idle, started), [
        { kind: WAIT_EVENT_KINDS.STEP_STARTED, step: "0" },
      ]);
      assert.deepStrictEqual(diffRunSnapshots(started, ended), [
        { kind: WAIT_EVENT_KINDS.STEP_ENDED, step: "0" },
      ]);
      assert.deepStrictEqual(diffRunSnapshots(ended, ended), []);
    });

    test("sees every member of a parallel group start", () => {
      const before = snapshot(file([{}, {}, {}]));
      const after = snapshot(file([{ startedAt: 5 }, { startedAt: 5 }, {}]));
      assert.deepStrictEqual(
        diffRunSnapshots(before, after).map((change) => change.step),
        ["0", "1"]
      );
    });

    test("a retried step ends and starts again", () => {
      const first = snapshot(file([{ startedAt: 5 }]));
      const retried = snapshot(file([{ startedAt: 8 }]));
      assert.deepStrictEqual(
        diffRunSnapshots(first, retried).map((change) => change.kind),
        [WAIT_EVENT_KINDS.STEP_ENDED, WAIT_EVENT_KINDS.STEP_STARTED]
      );
    });

    test("sees a final-step pass start, end and the next pass start", () => {
      const pass = (loopCount: number, extra: Record<string, unknown> = {}) =>
        snapshot(
          file([{}], {
            finalStep: {
              phase: FINAL_STEP_PHASES.FINAL_STEP,
              loopCount,
              ...extra,
            },
          })
        );
      const none = snapshot(file([{}]));
      const one = pass(0, { startedAt: 10, status: STEP_STATUS.RUNNING });
      const oneDone = pass(0, {
        startedAt: 10,
        completedAt: 11,
        status: STEP_STATUS.COMPLETED,
      });
      const two = pass(1, { startedAt: 12, status: STEP_STATUS.RUNNING });
      assert.deepStrictEqual(diffRunSnapshots(none, one), [
        { kind: WAIT_EVENT_KINDS.FINAL_PASS_STARTED, step: "final:1" },
      ]);
      assert.deepStrictEqual(diffRunSnapshots(one, oneDone), [
        { kind: WAIT_EVENT_KINDS.FINAL_PASS_ENDED, step: "final:1" },
      ]);
      assert.deepStrictEqual(diffRunSnapshots(oneDone, two), [
        { kind: WAIT_EVENT_KINDS.FINAL_PASS_STARTED, step: "final:2" },
      ]);
      assert.deepStrictEqual(diffRunSnapshots(two, two), []);
    });
  });

  suite("reading a real run directory", () => {
    test("reads the run file and a live lock", async () => {
      await writeRun(file([{ startedAt: 1 }]));
      await writeLock({});
      const result = await readRunSnapshot(source());
      assert.strictEqual(result.lock, RUN_LOCK_STATES.ACTIVE);
      assert.strictEqual(result.executionState, EXECUTION_STATES.RUNNING);
    });

    test("a lock with a dead heartbeat is stale", async () => {
      await writeLock({ lastHeartbeat: 1, startedAt: 1 });
      assert.strictEqual(
        await readRunLockState(source()),
        RUN_LOCK_STATES.STALE
      );
    });

    test("no lock, or a live lock for another run, is absent", async () => {
      await removeLock();
      assert.strictEqual(
        await readRunLockState(source()),
        RUN_LOCK_STATES.ABSENT
      );
      await writeLock({ runRef: "run-2026-02-02T00-00-00-000Z" });
      assert.strictEqual(
        await readRunLockState(source()),
        RUN_LOCK_STATES.ABSENT
      );
    });

    test("retries a half-written run file, then reads it", async () => {
      await writeRun(file([{}]));
      let reads = 0;
      const result = await readRunSnapshot(source(), {
        readFile: async () => (++reads === 1 ? "{" : '{"steps":[]}'),
        readLockState: async () => RUN_LOCK_STATES.ACTIVE,
      });
      assert.strictEqual(reads, 2);
      assert.strictEqual(result.steps.length, 0);
    });

    test("a missing run file is an error, not a hang", async () => {
      await assert.rejects(
        readRunSnapshot({
          ...source(),
          runRef: "run-2026-03-03T00-00-00-000Z" as RunRef,
        }),
        /ENOENT/
      );
    });
  });

  suite("watchRun", () => {
    test("polls, delivers every read, and never overlaps reads", async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      let reads = 0;
      const seen: RunSnapshot[] = [];
      const done = new Promise<void>((resolve) => {
        const handle = watchRun({
          ...source(),
          pollIntervalMs: 5,
          read: async () => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 12));
            inFlight--;
            reads++;
            return snapshot(file([{}]));
          },
          onSnapshot: (value) => {
            seen.push(value);
            if (seen.length >= 3) {
              handle.dispose();
              resolve();
            }
          },
        });
      });
      await done;
      assert.strictEqual(maxInFlight, 1);
      assert.ok(reads >= 3);
    });

    test("reports a read failure through onError", async () => {
      const message = await new Promise<string>((resolve) => {
        const handle = watchRun({
          ...source(),
          pollIntervalMs: 1000,
          read: async () => {
            throw new Error("gone");
          },
          onSnapshot: () => undefined,
          onError: (value) => {
            handle.dispose();
            resolve(value);
          },
        });
      });
      assert.strictEqual(message, "gone");
    });

    test("a file change triggers a read without waiting for the poll", async () => {
      const listeners: Array<(filePath: string) => void> = [];
      class FakeWatcher implements FileWatcher {
        onDidChange(listener: (filePath: string) => void): Disposable {
          listeners.push(listener);
          return { dispose: () => undefined };
        }
        onDidCreate(): Disposable {
          return { dispose: () => undefined };
        }
        onDidDelete(): Disposable {
          return { dispose: () => undefined };
        }
        dispose(): void {}
      }
      class FakeFactory implements FileWatcherFactory {
        create(): FileWatcher {
          throw new Error("unused");
        }
        createForFile(): FileWatcher {
          return new FakeWatcher();
        }
      }
      const factory = new FakeFactory();
      let reads = 0;
      const second = new Promise<void>((resolve) => {
        const handle = watchRun({
          ...source(),
          pollIntervalMs: 3_600_000,
          fileWatcherFactory: factory,
          read: async () => snapshot(file([{}])),
          onSnapshot: () => {
            reads++;
            if (reads === 1) listeners[0]("");
            if (reads === 2) {
              handle.dispose();
              resolve();
            }
          },
        });
      });
      await second;
      assert.strictEqual(listeners.length, 3);
    });

    suite("read errors", () => {
      /** Runs `watchRun` over scripted reads and a fake clock; resolves on the first error. */
      function drive(options: {
        script: Array<"ok" | "fail">;
        clockStepMs: number;
        toleranceMs?: number;
      }): Promise<{ snapshots: number; error?: string }> {
        return new Promise((resolve) => {
          let call = 0;
          let clock = 0;
          let snapshots = 0;
          const finish = (error?: string) => {
            handle.dispose();
            resolve({ snapshots, error });
          };
          const handle = watchRun({
            ...source(),
            pollIntervalMs: 1,
            errorToleranceMs: options.toleranceMs ?? 30_000,
            now: () => (clock += options.clockStepMs),
            read: async () => {
              const step = options.script[call++] ?? "ok";
              if (step === "fail") throw new Error("EBUSY: resource busy");
              return snapshot(file([{}]));
            },
            onSnapshot: () => {
              snapshots++;
              if (call >= options.script.length) finish();
            },
            onError: (message) => finish(message),
          });
        });
      }

      test("a read that fails a few times after a good one is retried, not reported", async () => {
        const result = await drive({
          script: ["ok", "fail", "fail", "fail", "ok"],
          clockStepMs: 1_000,
        });
        assert.strictEqual(result.error, undefined);
        assert.strictEqual(result.snapshots, 2);
      });

      test("failures past the tolerance are reported", async () => {
        const result = await drive({
          script: ["ok", ...Array<"fail">(50).fill("fail")],
          clockStepMs: 1_000,
          toleranceMs: 5_000,
        });
        assert.strictEqual(result.snapshots, 1);
        assert.match(result.error ?? "", /EBUSY/);
      });

      test("a success resets the failure window", async () => {
        // Two short failure runs, each under the tolerance, split by a success.
        const result = await drive({
          script: ["ok", "fail", "fail", "ok", "fail", "fail", "ok"],
          clockStepMs: 1_000,
          toleranceMs: 4_000,
        });
        assert.strictEqual(result.error, undefined);
      });

      test("a failed first read is reported at once", async () => {
        const result = await drive({
          script: ["fail"],
          clockStepMs: 1,
        });
        assert.match(result.error ?? "", /EBUSY/);
      });
    });
  });

  suite("a child run", () => {
    const child = [{ segment: "step-1", attempt: 1 }] as unknown as NonNullable<
      RunSnapshotSource["child"]
    >;

    test("is read from its own state, with liveness from the root's lock", async () => {
      // The root says it is stopped; only the child's own file says it runs.
      await writeRun(file([{}], { executionState: EXECUTION_STATES.STOPPED }));
      const childState = file([{ startedAt: 1 }]);
      const result = await readRunSnapshot(
        { ...source(), child },
        {
          readChildFile: async () => childState,
          readLockState: async (lockSource) => {
            assert.strictEqual(lockSource.runRef, RUN_REF, "the root's lock");
            return RUN_LOCK_STATES.ACTIVE;
          },
        }
      );
      assert.strictEqual(result.executionState, EXECUTION_STATES.RUNNING);
      assert.strictEqual(result.lock, RUN_LOCK_STATES.ACTIVE);
    });
  });

  suite("ReadErrorTolerance", () => {
    test("reports a failure at once until a read has succeeded", () => {
      const tolerance = new ReadErrorTolerance(1000, () => 0);
      assert.strictEqual(tolerance.failed(), true);
    });

    test("tolerates failures for the window after a good read, then reports", () => {
      let now = 0;
      const tolerance = new ReadErrorTolerance(1000, () => now);
      tolerance.succeeded();
      assert.strictEqual(tolerance.failed(), false);
      now = 999;
      assert.strictEqual(tolerance.failed(), false);
      now = 1000;
      assert.strictEqual(tolerance.failed(), true);
      tolerance.succeeded();
      now = 5000;
      assert.strictEqual(tolerance.failed(), false, "the window restarts");
    });
  });

  suite("JsonlTail", () => {
    const file = () => WorkflowPaths.eventsPath(root, WORKFLOW_KEY, RUN_REF);

    async function reset(content: string): Promise<void> {
      await fs.mkdir(path.dirname(file()), { recursive: true });
      await fs.writeFile(file(), content);
    }

    /** Everything one read delivers, and whether it restarted. */
    async function collect(
      tail: JsonlTail
    ): Promise<{ lines: string[]; restarted: boolean }> {
      const lines: string[] = [];
      const { restarted } = await tail.readNewLines((chunk) => {
        lines.push(...chunk);
      });
      return { lines, restarted };
    }

    test("returns only complete lines and holds a torn one", async () => {
      await reset('{"a":1}\n{"b":');
      const tail = new JsonlTail(file());
      assert.deepStrictEqual((await collect(tail)).lines, ['{"a":1}']);
      await fs.appendFile(file(), "2}\n");
      assert.deepStrictEqual((await collect(tail)).lines, ['{"b":2}']);
      assert.deepStrictEqual((await collect(tail)).lines, []);
    });

    test("skipToEnd keeps only the last lines and continues after them", async () => {
      await reset('{"n":1}\n{"n":2}\n{"n":3}\n{"n"');
      const tail = new JsonlTail(file());
      assert.deepStrictEqual(await tail.skipToEnd(), ['{"n":3}']);
      await fs.appendFile(file(), ":4}\n");
      assert.deepStrictEqual((await collect(tail)).lines, ['{"n":4}']);
      await reset('{"n":1}\n{"n":2}\n{"n":3}\n');
      assert.deepStrictEqual(await new JsonlTail(file()).skipToEnd(2), [
        '{"n":2}',
        '{"n":3}',
      ]);
    });

    test("a multi-byte character split across reads is kept whole", async () => {
      const line = JSON.stringify({ text: "héllo wörld" }) + "\n";
      const bytes = Buffer.from(line);
      const cut = line.indexOf("é") + 1; // splits the two-byte é
      await reset("");
      await fs.writeFile(file(), bytes.subarray(0, cut));
      const tail = new JsonlTail(file());
      assert.deepStrictEqual((await collect(tail)).lines, []);
      await fs.appendFile(file(), bytes.subarray(cut));
      assert.deepStrictEqual((await collect(tail)).lines, [line.trimEnd()]);
    });

    test("reports a replaced file as restarted and reads it from the top", async () => {
      await reset('{"old":1}\n{"old":2}\n');
      const tail = new JsonlTail(file());
      await collect(tail);
      await reset('{"new":1}\n');
      let restartedBeforeLines = false;
      const lines: string[] = [];
      const result = await tail.readNewLines(
        (chunk) => {
          lines.push(...chunk);
        },
        () => {
          restartedBeforeLines = lines.length === 0;
        }
      );
      assert.deepStrictEqual(lines, ['{"new":1}']);
      assert.strictEqual(result.restarted, true);
      assert.ok(restartedBeforeLines, "onRestart runs before the new lines");
    });

    test("a file that does not exist yet is not a restart", async () => {
      await fs.rm(file(), { force: true });
      assert.deepStrictEqual(await collect(new JsonlTail(file())), {
        lines: [],
        restarted: false,
      });
    });

    test("delivers lines a chunk at a time, never the whole file at once", async () => {
      const total = 2000;
      const content = Array.from(
        { length: total },
        (_, index) => JSON.stringify({ n: index }) + "\n"
      ).join("");
      const data = Buffer.from(content);
      const CHUNK = 256;
      let largestRead = 0;
      const tail = new JsonlTail(file(), 0, async (_path, offset) => {
        const slice = data.subarray(offset, offset + CHUNK);
        largestRead = Math.max(largestRead, slice.length);
        return { data: slice, size: data.length };
      });
      let batches = 0;
      let largestBatch = 0;
      let seen = 0;
      await tail.readNewLines((lines) => {
        batches++;
        largestBatch = Math.max(largestBatch, lines.length);
        seen += lines.length;
      });
      assert.strictEqual(seen, total);
      assert.ok(batches > total / 40, `delivered in ${batches} batches`);
      assert.ok(
        largestBatch < 40,
        `a batch held ${largestBatch} of ${total} lines`
      );
    });

    test("a handler that returns false stops the read", async () => {
      await reset('{"a":1}\n{"b":2}\n');
      const tail = new JsonlTail(file(), 0, async (_path, offset) => {
        const data = Buffer.from('{"a":1}\n{"b":2}\n').subarray(
          offset,
          offset + 8
        );
        return { data, size: 16 };
      });
      const lines: string[] = [];
      await tail.readNewLines((chunk) => {
        lines.push(...chunk);
        return false;
      });
      assert.deepStrictEqual(lines, ['{"a":1}']);
    });
  });

  suite("AwaitingInputTail", () => {
    const eventsFile = () =>
      WorkflowPaths.eventsPath(root, WORKFLOW_KEY, RUN_REF);

    const awaitingLine = (
      awaiting: boolean,
      target: Record<string, unknown>,
      timestampMs: number
    ) =>
      JSON.stringify({
        eventType: TIMELINE_EVENT_TYPES.AWAITING_INPUT_CHANGED,
        timestampMs,
        target,
        payload: { awaiting },
      }) + "\n";

    async function reset(content = ""): Promise<void> {
      await fs.mkdir(path.dirname(eventsFile()), { recursive: true });
      await fs.writeFile(eventsFile(), content);
    }

    test("no events file means nothing is waiting", async () => {
      await fs.rm(eventsFile(), { force: true });
      assert.strictEqual(
        await new AwaitingInputTail(eventsFile()).refresh(),
        undefined
      );
    });

    test("follows waiting and stopped-waiting events as they are appended", async () => {
      await reset(
        awaitingLine(true, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 }, 10)
      );
      const tail = new AwaitingInputTail(eventsFile());
      assert.deepStrictEqual(await tail.refresh(), {
        selector: "2",
        since: 10,
      });
      await fs.appendFile(
        eventsFile(),
        awaitingLine(false, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 }, 20)
      );
      assert.strictEqual(await tail.refresh(), undefined);
      await fs.appendFile(
        eventsFile(),
        awaitingLine(
          true,
          { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
          30
        )
      );
      assert.deepStrictEqual(await tail.refresh(), {
        selector: "final:2",
        since: 30,
      });
    });

    test("a half-written last line waits for its newline; other lines are ignored", async () => {
      const line = awaitingLine(
        true,
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        5
      );
      await reset(
        '{"eventType":"cliOutputRecorded","note":"awaitingInputChanged"}\n' +
          line.slice(0, 40)
      );
      const tail = new AwaitingInputTail(eventsFile());
      assert.strictEqual(await tail.refresh(), undefined);
      await fs.appendFile(eventsFile(), line.slice(40));
      assert.deepStrictEqual(await tail.refresh(), { selector: "0", since: 5 });
    });

    test("a new start or resume clears a wait the dead host never ended", async () => {
      await reset(
        awaitingLine(true, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 }, 5)
      );
      const tail = new AwaitingInputTail(eventsFile());
      assert.ok(await tail.refresh());
      await fs.appendFile(
        eventsFile(),
        JSON.stringify({
          eventType: TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED,
          timestampMs: 6,
          payload: {
            transition: { command: WORKFLOW_RUNTIME_COMMANDS.RESUME },
          },
        }) + "\n"
      );
      assert.strictEqual(await tail.refresh(), undefined);
    });

    test("a replaced, shorter file starts over", async () => {
      await reset(
        awaitingLine(true, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 3 }, 5) +
          awaitingLine(true, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 4 }, 6)
      );
      const tail = new AwaitingInputTail(eventsFile());
      assert.strictEqual((await tail.refresh())?.selector, "4");
      await reset("");
      assert.strictEqual(await tail.refresh(), undefined);
    });

    test("reading a large events file does not buffer it as one array", async () => {
      const filler = JSON.stringify({ eventType: "cliOutputRecorded" }) + "\n";
      await reset(
        awaitingLine(true, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 }, 5) +
          filler.repeat(5000)
      );
      const sizes: number[] = [];
      const raw = await fs.readFile(eventsFile());
      const tail = new AwaitingInputTail(eventsFile(), async (_p, offset) => {
        const data = raw.subarray(offset, offset + 4096);
        sizes.push(data.length);
        return { data, size: raw.length };
      });
      assert.deepStrictEqual(await tail.refresh(), { selector: "1", since: 5 });
      assert.ok(Math.max(...sizes) <= 4096);
    });

    test("a snapshot only reports a wait while a live runner holds the run", () => {
      const waiting = { selector: "0", since: 1 };
      assert.deepStrictEqual(
        snapshotFromRunFile(file([{}]), RUN_LOCK_STATES.ACTIVE, 1, waiting)
          .awaitingInput,
        waiting
      );
      assert.strictEqual(
        snapshotFromRunFile(file([{}]), RUN_LOCK_STATES.STALE, 1, waiting)
          .awaitingInput,
        undefined
      );
    });
  });
});
