import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { installServerShutdown } from "../../cli/ServerCommand";
import {
  findExecve,
  formatCommandLine,
  replaceServerProcess,
  type Execve,
  type ProcessReplacementDependencies,
  type ProcessReplacementResult,
  type ReplaceableServerRuntime,
} from "../../cli/ServerProcessReplacement";
import type {
  ShutdownSignal,
  ShutdownSignalSource,
  ShutdownTimers,
} from "../../cli/SignalShutdown";
import {
  PROCESS_REPLACEMENT_STATUSES,
  PROCESS_SIGNALS,
} from "../../types/DashboardConstants";
import { CliProcessManager } from "../../utils/CliProcessManager";
import { lockFilePath, withFileLock } from "../../utils/FileLockUtils";
import {
  allowNewWork,
  ProcessReplacingError,
} from "../../utils/ProcessReplacementGate";
import type { ProcessTableEntry } from "../../utils/ProcessTable";

const SELF = 100;
const PARENT = 50;

function entry(
  pid: number,
  ppid: number,
  pgid = pid,
  startTime = "t0"
): ProcessTableEntry {
  return { pid, ppid, pgid, startTime };
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

class FakeSignals implements ShutdownSignalSource {
  private readonly listeners = new Map<ShutdownSignal, () => void>();

  once(signal: ShutdownSignal, listener: () => void): void {
    this.listeners.set(signal, listener);
  }

  off(signal: ShutdownSignal): void {
    this.listeners.delete(signal);
  }

  get armed(): boolean {
    return this.listeners.size > 0;
  }

  emit(signal: ShutdownSignal): void {
    const listener = this.listeners.get(signal);
    this.listeners.delete(signal);
    listener?.();
  }
}

/** A server, its signal handling, its processes, and everything done to them. */
class Harness {
  readonly events: string[] = [];
  readonly messages: string[] = [];
  readonly exits: number[] = [];
  readonly signals = new FakeSignals();
  readonly execves: Array<Parameters<Execve>> = [];
  deadline: (() => void) | undefined;
  clock = 0;
  /** Unrelated processes: this one's parents and a stranger. */
  table: ProcessTableEntry[] = [
    entry(1, 0),
    entry(PARENT, 1),
    entry(SELF, PARENT, PARENT),
    entry(900, 1),
  ];
  readonly signalled: number[] = [];
  /** Processes that stay in the table however often they are signalled. */
  readonly unkillable = new Set<number>();
  dispose: () => Promise<void> = async () => {};
  terminalsExit = true;
  execveFails: Error | undefined;
  checks: Array<string | undefined> = [];

  readonly runtime: ReplaceableServerRuntime = {
    closeServer: () => this.events.push("close-server"),
    killTerminals: () => this.events.push("kill-terminals"),
    waitForTerminalExits: async () => {
      this.events.push("wait-terminals");
      return this.terminalsExit;
    },
    closeTerminalDescriptors: () => this.events.push("close-descriptors"),
  };

  private readonly timers: ShutdownTimers = {
    setTimeout: (callback) => {
      this.deadline = callback;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: () => {
      this.deadline = undefined;
    },
  };

  readonly shutdown = installServerShutdown(
    {
      dispose: () => {
        this.events.push("dispose");
        return this.dispose();
      },
    },
    {
      signals: this.signals,
      signalNames: [PROCESS_SIGNALS.INTERRUPT, PROCESS_SIGNALS.TERMINATE],
      exit: (code) => this.exits.push(code),
      timers: this.timers,
      isInteractive: true,
      countRunningWorkflows: () => 1,
      onMessage: (message) => this.messages.push(message),
    }
  );

  readonly dependencies: Partial<ProcessReplacementDependencies> = {
    findExecve: () => (file, args, env) => {
      this.events.push("execve");
      this.execves.push([file, args, env]);
      if (this.execveFails) throw this.execveFails;
    },
    readProcessTable: () => {
      this.events.push("list");
      return [...this.table];
    },
    signalProcess: (pid) => {
      this.events.push(`kill ${pid}`);
      this.signalled.push(pid);
      if (!this.unkillable.has(pid)) {
        this.table = this.table.filter((process) => process.pid !== pid);
      }
    },
    selfPid: SELF,
    runExitCleanup: () => this.events.push("exit-cleanup"),
    sleep: async (ms) => {
      this.clock += ms;
    },
    now: () => this.clock,
    nextTurn: async () => {},
    // The real one would close the test host's own files.
    closeFiles: () => this.events.push("close-files"),
    report: (message) => this.messages.push(message),
  };

  replace(
    overrides: Partial<ProcessReplacementDependencies> = {}
  ): Promise<ProcessReplacementResult> {
    return replaceServerProcess(
      {
        runtime: this.runtime,
        shutdown: this.shutdown,
        command: {
          executable: "/opt/node",
          args: ["/opt/ctrlyoke cli.js", "server"],
          env: { KEPT: "yes", DROPPED: undefined },
        },
        check: () => {
          this.events.push("check");
          return this.checks.shift();
        },
      },
      { ...this.dependencies, ...overrides }
    );
  }
}

/** A promise that settles only when the test says so. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

async function assertNewWorkRefused(): Promise<void> {
  await assert.rejects(
    new CliProcessManager(process.cwd()).spawn(process.execPath, ["-v"]),
    ProcessReplacingError
  );
}

suite("Server process replacement", () => {
  let harness: Harness;

  setup(() => {
    harness = new Harness();
  });

  teardown(() => {
    allowNewWork();
  });

  test("checks, records, disposes, kills, waits, checks again, then execves", async () => {
    harness.table.push(entry(200, SELF));
    harness.dispose = async () => {
      await assertNewWorkRefused();
    };

    const result = await harness.replace();

    assert.deepStrictEqual(result, {
      status: PROCESS_REPLACEMENT_STATUSES.REPLACED,
    });
    assert.deepStrictEqual(harness.events, [
      "check",
      "list", // can processes be listed at all
      "list", // the record, before anything is stopped
      "dispose",
      "close-server",
      "kill-terminals",
      "exit-cleanup",
      "list",
      "kill 200",
      "list", // nothing left to reap
      "wait-terminals",
      "check",
      "close-files",
      "execve",
    ]);
    assert.deepStrictEqual(harness.execves, [
      [
        "/opt/node",
        ["/opt/node", "/opt/ctrlyoke cli.js", "server"],
        { KEPT: "yes" },
      ],
    ]);
    assert.strictEqual(harness.signals.armed, false);
  });

  test("releases the file locks a hung shutdown still holds before execve", async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cy-replace-lock-"));
    const target = path.join(folder, "manifest.json");
    const finish = gate();
    const held = gate();
    const holder = withFileLock(target, () => {
      held.open();
      return finish.promise;
    });
    try {
      await held.promise;
      harness.dispose = () => new Promise<never>(() => {});
      let lockedAtExecve: boolean | undefined;

      const result = harness.replace({
        findExecve: () => () => {
          lockedAtExecve = fs.existsSync(lockFilePath(target));
        },
      });
      await flush();
      harness.deadline?.();
      await result;

      assert.strictEqual(lockedAtExecve, false);
    } finally {
      finish.open();
      await holder;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });

  test("does not announce a restart when a called-off shutdown misses its deadline", async () => {
    harness.dispose = () => new Promise<never>(() => {});
    const result = harness.replace();
    await flush();

    harness.signals.emit(PROCESS_SIGNALS.TERMINATE);
    harness.deadline?.();
    await result;

    assert.match(harness.messages.join("\n"), /Shutdown timed out/);
    assert.doesNotMatch(harness.messages.join("\n"), /Restarting anyway/);
    assert.strictEqual(harness.execves.length, 0);
  });

  test("stops nothing when execve is missing", async () => {
    const result = await harness.replace({ findExecve: () => undefined });

    assert.deepStrictEqual(result, {
      status: PROCESS_REPLACEMENT_STATUSES.NOT_SUPPORTED,
    });
    assert.deepStrictEqual(harness.events, []);
    await new CliProcessManager(process.cwd()).spawn(process.execPath, ["-v"]);
  });

  test("stops nothing when the check fails", async () => {
    harness.checks = ["The entry script is missing."];

    const result = await harness.replace();

    assert.deepStrictEqual(result, {
      status: PROCESS_REPLACEMENT_STATUSES.CHECK_FAILED,
      reason: "The entry script is missing.",
    });
    assert.deepStrictEqual(harness.events, ["check"]);
    await new CliProcessManager(process.cwd()).spawn(process.execPath, ["-v"]);
  });

  test("stops nothing when processes cannot be listed", async () => {
    const result = await harness.replace({
      readProcessTable: () => {
        throw new Error("no ps");
      },
    });

    assert.strictEqual(
      result.status,
      PROCESS_REPLACEMENT_STATUSES.CHECK_FAILED
    );
    assert.deepStrictEqual(harness.events, ["check"]);
  });

  test("exits with the command to run when the second check fails", async () => {
    harness.checks = [undefined, "Node.js was removed."];

    const result = await harness.replace();
    await flush();

    assert.deepStrictEqual(result, {
      status: PROCESS_REPLACEMENT_STATUSES.STOPPED,
    });
    assert.deepStrictEqual(harness.exits, [1]);
    assert.strictEqual(harness.execves.length, 0);
    assert.ok(
      harness.messages.includes(
        "ctrlyoke could not restart: Node.js was removed.\nStart the server again with:\n  /opt/node '/opt/ctrlyoke cli.js' server"
      )
    );
  });

  test("exits with the command to run when execve throws", async () => {
    harness.execveFails = new Error("EACCES");

    await harness.replace();
    await flush();

    assert.deepStrictEqual(harness.exits, [1]);
    assert.ok(harness.messages.some((message) => message.includes("EACCES")));
  });

  test("cleans up and replaces when the shutdown misses its deadline", async () => {
    harness.table.push(entry(200, SELF), entry(201, 200));
    harness.dispose = () => new Promise(() => {});

    const replacing = harness.replace();
    await flush();
    assert.strictEqual(harness.execves.length, 0);
    harness.deadline?.();
    const result = await replacing;

    assert.strictEqual(result.status, PROCESS_REPLACEMENT_STATUSES.REPLACED);
    assert.deepStrictEqual(harness.signalled.sort(), [200, 201]);
    assert.ok(harness.events.includes("kill-terminals"));
    assert.ok(harness.events.includes("close-server"));
    assert.ok(
      harness.messages.includes(
        "The shutdown didn't finish in time. Restarting anyway."
      )
    );
  });

  test("replaces once when a late dispose finishes after the deadline", async () => {
    const disposal = gate();
    harness.dispose = () => disposal.promise;

    const replacing = harness.replace();
    await flush();
    harness.deadline?.();
    disposal.open();
    await replacing;
    await flush();

    assert.strictEqual(harness.execves.length, 1);
  });

  test("replaces after a failed dispose", async () => {
    harness.dispose = async () => {
      throw new Error("disk gone");
    };

    const result = await harness.replace();

    assert.strictEqual(result.status, PROCESS_REPLACEMENT_STATUSES.REPLACED);
  });

  test("kills descendants reparented or started during the shutdown", async () => {
    harness.table.push(entry(200, SELF), entry(201, 200));
    harness.dispose = async () => {
      // 200 exits, so 201 is reparented, and a new child appears.
      harness.table = harness.table.filter((process) => process.pid !== 200);
      harness.table = harness.table.map((process) =>
        process.pid === 201 ? entry(201, 1) : process
      );
      harness.table.push(entry(300, SELF, PARENT));
    };

    await harness.replace();

    assert.deepStrictEqual(harness.signalled.sort(), [201, 300]);
  });

  test("never signals a reused process id", async () => {
    harness.table.push(entry(200, SELF));
    harness.dispose = async () => {
      harness.table = harness.table.filter((process) => process.pid !== 200);
      harness.table.push(entry(200, 1, 200, "later"));
    };

    await harness.replace();

    assert.deepStrictEqual(harness.signalled, []);
  });

  test("stops waiting for a process that cannot be reaped", async () => {
    harness.table.push(entry(200, SELF));
    harness.unkillable.add(200);
    harness.terminalsExit = false;

    const result = await harness.replace();

    assert.strictEqual(result.status, PROCESS_REPLACEMENT_STATUSES.REPLACED);
    assert.strictEqual(harness.clock, 3000);
    assert.ok(harness.events.includes("close-descriptors"));
  });

  test("a second request joins the first", async () => {
    const first = harness.replace();
    const second = harness.replace();

    assert.strictEqual(first, second);
    await first;
    await flush();
    assert.strictEqual(harness.execves.length, 1);
    assert.strictEqual(
      harness.events.filter((event) => event === "dispose").length,
      1
    );
  });

  test("is refused while the server is already shutting down", async () => {
    harness.dispose = () => new Promise(() => {});
    harness.signals.emit(PROCESS_SIGNALS.TERMINATE);

    const result = await harness.replace();
    await flush();

    assert.strictEqual(
      result.status,
      PROCESS_REPLACEMENT_STATUSES.SHUTTING_DOWN
    );
    assert.strictEqual(harness.execves.length, 0);
  });

  for (const [signal, during] of [
    [PROCESS_SIGNALS.TERMINATE, "the shutdown"],
    [PROCESS_SIGNALS.INTERRUPT, "the cleanup"],
  ] as const) {
    test(`a ${signal} during ${during} cleans up and exits instead`, async () => {
      harness.table.push(entry(200, SELF));
      const disposal = gate();
      const terminals = gate();
      if (during === "the shutdown") {
        harness.dispose = () => disposal.promise;
      } else {
        harness.runtime.waitForTerminalExits = async () => {
          await terminals.promise;
          return true;
        };
      }

      const replacing = harness.replace();
      await flush();
      harness.signals.emit(signal);
      disposal.open();
      terminals.open();
      const result = await replacing;
      await flush();

      assert.strictEqual(result.status, PROCESS_REPLACEMENT_STATUSES.STOPPED);
      assert.strictEqual(harness.execves.length, 0);
      assert.deepStrictEqual(harness.signalled, [200]);
      assert.deepStrictEqual(harness.exits, [0]);
    });
  }

  test("a second signal forces the exit after a last cleanup", async () => {
    harness.table.push(entry(200, SELF));
    harness.dispose = () => new Promise(() => {});

    const replacing = harness.replace();
    await flush();
    harness.signals.emit(PROCESS_SIGNALS.TERMINATE);
    harness.signals.emit(PROCESS_SIGNALS.TERMINATE);
    const result = await replacing;

    assert.strictEqual(result.status, PROCESS_REPLACEMENT_STATUSES.STOPPED);
    assert.deepStrictEqual(harness.exits, [143]);
    assert.deepStrictEqual(harness.signalled, [200]);
    assert.ok(harness.events.includes("kill-terminals"));
    assert.strictEqual(harness.execves.length, 0);
  });

  test("finds execve only where Node.js offers it", () => {
    const execve = (() => {
      throw new Error("not called");
    }) as NonNullable<NodeJS.Process["execve"]>;
    assert.ok(findExecve({ platform: "linux", execve }));
    assert.strictEqual(findExecve({ platform: "win32", execve }), undefined);
    assert.strictEqual(findExecve({ platform: "linux" }), undefined);
  });

  test("quotes a command for a POSIX shell", () => {
    assert.strictEqual(
      formatCommandLine({
        executable: "/usr/bin/node",
        args: ["it's", "--port", "3000", ""],
      }),
      "/usr/bin/node 'it'\\''s' --port 3000 ''"
    );
  });
});
