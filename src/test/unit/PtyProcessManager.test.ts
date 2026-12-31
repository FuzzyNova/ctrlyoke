import * as assert from "assert";
import * as os from "os";
import * as fs from "fs";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import type { IEvent, IPty } from "node-pty";
import {
  PtyProcessManager,
  PtySession,
  buildTerminalEndedMessage,
  buildTerminalStartedMessage,
  resolveEndedTerminalStatus,
  type PtyDimensionsPersistence,
  type SessionKind,
} from "../../core/harness/PtyProcessManager";
import {
  MESSAGE_TYPES,
  SESSION_KINDS,
  TERMINAL_END_REASONS,
  TERMINAL_SESSION_STATUS,
} from "../../types/DashboardConstants";
import { pollUntil } from "../../utils/RetryUtils";
import { isNoSuchProcessError } from "../../utils/ProcessGroup";
import type { ProcessTableEntry } from "../../utils/ProcessTable";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  allowNewWork,
  ProcessReplacingError,
  refuseNewWork,
} from "../../utils/ProcessReplacementGate";

suite("PtyProcessManager spawn dimensions", () => {
  test("builds started messages from AI CLI and shell sessions", () => {
    const pty = {} as IPty;
    const aiSession = new PtySession(
      "ai",
      "workflow",
      "step",
      2,
      SESSION_KINDS.AI_CLI,
      pty,
      3,
      "claude-cli"
    );
    assert.deepStrictEqual(buildTerminalStartedMessage(aiSession), {
      type: MESSAGE_TYPES.TERMINAL_STARTED,
      workflowId: "workflow",
      sessionId: "ai",
      stepName: "step",
      stepIndex: 2,
      kind: SESSION_KINDS.AI_CLI,
      promptNumber: 3,
      harnessId: "claude-cli",
      parallelGroupId: undefined,
      shellKind: undefined,
      controllerClientId: undefined,
    });
    const shellSession = new PtySession(
      "shell",
      "workflow",
      "terminal",
      -1,
      SESSION_KINDS.SHELL,
      pty,
      undefined,
      undefined,
      undefined,
      "bash"
    );
    assert.strictEqual(
      buildTerminalStartedMessage(shellSession).shellKind,
      "bash"
    );
  });

  test("defaults to 220x50 when no size has been persisted or observed", () => {
    const manager = new PtyProcessManager();
    assert.deepStrictEqual(manager.getSpawnDimensions(), {
      cols: 220,
      rows: 50,
    });
  });

  test("applies a persisted controller size as the spawn size", () => {
    const persistence: PtyDimensionsPersistence = {
      loadDimensions: () => ({ cols: 56, rows: 29 }),
      saveDimensions: () => {},
    };
    const manager = new PtyProcessManager();
    manager.setDimensionsPersistence(persistence);
    assert.deepStrictEqual(manager.getSpawnDimensions(), {
      cols: 56,
      rows: 29,
    });
  });

  test("ignores absent or non-positive persisted dimensions", () => {
    const manager = new PtyProcessManager();
    manager.setDimensionsPersistence({
      loadDimensions: () => undefined,
      saveDimensions: () => {},
    });
    assert.deepStrictEqual(manager.getSpawnDimensions(), {
      cols: 220,
      rows: 50,
    });

    manager.setDimensionsPersistence({
      loadDimensions: () => ({ cols: 0, rows: 0 }),
      saveDimensions: () => {},
    });
    assert.deepStrictEqual(manager.getSpawnDimensions(), {
      cols: 220,
      rows: 50,
    });
  });

  test("setSpawnDimensions updates a client's size and ignores non-positive values", () => {
    const manager = new PtyProcessManager();
    manager.setSpawnDimensions("client-1", 80, 24);
    assert.deepStrictEqual(manager.getSpawnDimensions("client-1"), {
      cols: 80,
      rows: 24,
    });
    // Non-positive dimensions (e.g. a 0×0 collapsed container) are ignored.
    manager.setSpawnDimensions("client-1", 0, 24);
    manager.setSpawnDimensions("client-1", 80, -1);
    assert.deepStrictEqual(manager.getSpawnDimensions("client-1"), {
      cols: 80,
      rows: 24,
    });
  });

  test("keys spawn size by clientId — one client's size never leaks to another", () => {
    const manager = new PtyProcessManager();
    // Thin phone controls workflow A; wide desktop controls workflow B.
    manager.setSpawnDimensions("thin-tab", 40, 20);
    manager.setSpawnDimensions("wide-tab", 200, 50);
    assert.deepStrictEqual(manager.getSpawnDimensions("thin-tab"), {
      cols: 40,
      rows: 20,
    });
    assert.deepStrictEqual(manager.getSpawnDimensions("wide-tab"), {
      cols: 200,
      rows: 50,
    });
    // An unknown/absent client resolves to the cold-start fallback, not another
    // client's size.
    assert.deepStrictEqual(manager.getSpawnDimensions("never-seen"), {
      cols: 200,
      rows: 50, // last-reported fallback
    });
  });

  test("setSpawnDimensions persists the fallback only on an actual change", () => {
    const saved: Array<{ cols: number; rows: number }> = [];
    const manager = new PtyProcessManager();
    manager.setDimensionsPersistence({
      loadDimensions: () => undefined,
      saveDimensions: (dims) => saved.push(dims),
    });
    manager.setSpawnDimensions("c1", 100, 30); // change → persist
    manager.setSpawnDimensions("c1", 100, 30); // no change → no persist
    manager.setSpawnDimensions("c1", 120, 30); // change → persist
    assert.deepStrictEqual(saved, [
      { cols: 100, rows: 30 },
      { cols: 120, rows: 30 },
    ]);
  });
});

suite("PtyProcessManager terminal end status", () => {
  test("a recorded end reason wins over a nonzero exit code", () => {
    assert.strictEqual(
      resolveEndedTerminalStatus(1, TERMINAL_END_REASONS.STOPPED),
      TERMINAL_SESSION_STATUS.STOPPED
    );
    assert.strictEqual(
      resolveEndedTerminalStatus(130, TERMINAL_END_REASONS.WORKTREE_RELEASED),
      TERMINAL_SESSION_STATUS.STOPPED
    );
  });

  test("a timeout kill still resolves to FAILED", () => {
    assert.strictEqual(
      resolveEndedTerminalStatus(1, TERMINAL_END_REASONS.TIMED_OUT),
      TERMINAL_SESSION_STATUS.FAILED
    );
  });

  test("without a reason the exit code decides", () => {
    assert.strictEqual(
      resolveEndedTerminalStatus(0, undefined),
      TERMINAL_SESSION_STATUS.COMPLETED
    );
    assert.strictEqual(
      resolveEndedTerminalStatus(3, undefined),
      TERMINAL_SESSION_STATUS.FAILED
    );
  });

  test("buildTerminalEndedMessage carries status and omits an absent reason", () => {
    const failed = buildTerminalEndedMessage(
      {
        workflowId: "wf",
        id: "sess",
        kind: SESSION_KINDS.AI_CLI,
        status: TERMINAL_SESSION_STATUS.FAILED,
      },
      1
    );
    assert.deepStrictEqual(failed, {
      type: MESSAGE_TYPES.TERMINAL_ENDED,
      workflowId: "wf",
      sessionId: "sess",
      kind: SESSION_KINDS.AI_CLI,
      exitCode: 1,
      status: TERMINAL_SESSION_STATUS.FAILED,
    });
    assert.ok(!("endReason" in failed));

    const stopped = buildTerminalEndedMessage(
      {
        workflowId: "wf",
        id: "sess",
        kind: SESSION_KINDS.AI_CLI,
        status: TERMINAL_SESSION_STATUS.STOPPED,
        endReason: TERMINAL_END_REASONS.STOPPED,
      },
      1
    );
    assert.strictEqual(stopped.endReason, TERMINAL_END_REASONS.STOPPED);
  });
});

/**
 * Stands in for a node-pty process. Like a real CLI, it reports a nonzero
 * exit code when killed or interrupted with Ctrl+C.
 */
class FakePty implements IPty {
  /** Set to make the process outlive Ctrl+C and the hangup. */
  ignoresSignals = false;
  constructor(readonly pid = 1) {}
  readonly cols = 80;
  readonly rows = 24;
  readonly process = "fake";
  handleFlowControl = false;
  readonly written: string[] = [];
  private exitListener?: (e: { exitCode: number }) => void;

  readonly onData: IEvent<string> = () => ({ dispose: () => {} });
  readonly onExit: IEvent<{ exitCode: number; signal?: number }> = (
    listener
  ) => {
    this.exitListener = listener;
    return { dispose: () => {} };
  };

  /** Simulate the process ending, on its own or in response to a signal. */
  exit(exitCode: number): void {
    // A process exits once; later signals reach nothing.
    const listener = this.exitListener;
    this.exitListener = undefined;
    listener?.({ exitCode });
  }

  resize(): void {}
  clear(): void {}
  write(data: string | Buffer): void {
    this.written.push(data.toString());
    // A CLI usually exits on the Ctrl+C itself, before any hard kill.
    if (data === "\x03" && !this.ignoresSignals) this.exit(130);
  }
  kill(): void {
    if (!this.ignoresSignals) this.exit(1);
  }
  pause(): void {}
  resume(): void {}
}

class FakePtyProcessManager extends PtyProcessManager {
  readonly ptys: FakePty[] = [];
  readonly spawnCwds: Array<string | undefined> = [];

  constructor(signalGroup?: (pid: number, signal: NodeJS.Signals) => void) {
    super(signalGroup);
  }

  protected nextPid(): number {
    return 1;
  }

  protected override loadNodePty(): Pick<typeof import("node-pty"), "spawn"> {
    return {
      spawn: (_command, _args, options) => {
        this.spawnCwds.push(options?.cwd);
        const pty = new FakePty(this.nextPid());
        this.ptys.push(pty);
        return pty;
      },
    };
  }
}

suite("PtyProcessManager intentional kills", () => {
  function spawn(manager: PtyProcessManager): {
    session: PtySession;
    exits: number[];
  } {
    const exits: number[] = [];
    const session = manager.spawnPty({
      workflowId: "wf-end-reason",
      stepName: "Step 1",
      stepIndex: 0,
      kind: SESSION_KINDS.AI_CLI,
      command: "fake-cli",
      args: [],
      cwd: process.cwd(),
      onData: () => {},
      onExit: (_session, exitCode) => exits.push(exitCode),
    });
    return { session, exits };
  }

  test("killSession ends a live process as STOPPED despite its exit code", () => {
    const manager = new FakePtyProcessManager();
    const { session, exits } = spawn(manager);
    manager.killSession(session.id, TERMINAL_END_REASONS.STOPPED);
    assert.deepStrictEqual(exits, [1]);
    assert.strictEqual(session.status, TERMINAL_SESSION_STATUS.STOPPED);
    assert.strictEqual(session.endReason, TERMINAL_END_REASONS.STOPPED);
  });

  test("a process-group EPERM does not prevent session retirement", () => {
    const manager = new FakePtyProcessManager(() => {
      const error = new Error(
        "operation not permitted"
      ) as NodeJS.ErrnoException;
      error.code = "EPERM";
      throw error;
    });
    const { session } = spawn(manager);

    assert.doesNotThrow(() =>
      manager.killSession(session.id, TERMINAL_END_REASONS.STOPPED)
    );
    assert.strictEqual(manager.getSession(session.id), undefined);
    assert.deepStrictEqual(manager.getTabsForWorkflow("wf-end-reason"), [
      session,
    ]);
  });

  test("a graceful kill is labelled even when the CLI exits on the Ctrl+C", async () => {
    const manager = new FakePtyProcessManager();
    const { session, exits } = spawn(manager);
    await manager.gracefulKillAiCliSession(
      session.id,
      TERMINAL_END_REASONS.WORKTREE_RELEASED
    );
    assert.deepStrictEqual(exits, [130]);
    assert.strictEqual(session.status, TERMINAL_SESSION_STATUS.STOPPED);
    assert.strictEqual(
      session.endReason,
      TERMINAL_END_REASONS.WORKTREE_RELEASED
    );
  });

  test("a timeout kill is still a failure", () => {
    const manager = new FakePtyProcessManager();
    const { session } = spawn(manager);
    manager.killSession(session.id, TERMINAL_END_REASONS.TIMED_OUT);
    assert.strictEqual(session.status, TERMINAL_SESSION_STATUS.FAILED);
  });

  test("a process failing on its own is still FAILED", () => {
    const manager = new FakePtyProcessManager();
    const { session } = spawn(manager);
    manager.ptys[0].exit(3);
    assert.strictEqual(session.status, TERMINAL_SESSION_STATUS.FAILED);
    assert.strictEqual(session.endReason, undefined);
  });

  test("the first recorded reason wins over a later teardown", () => {
    const session = new PtySession(
      "sess",
      "wf",
      "Step 1",
      0,
      SESSION_KINDS.AI_CLI,
      new FakePty()
    );
    session.markEnding(TERMINAL_END_REASONS.STOPPED);
    session.markEnding(TERMINAL_END_REASONS.STEP_COMPLETE);
    assert.strictEqual(session.endReason, TERMINAL_END_REASONS.STOPPED);
  });

  test("restarts a shell in its original canonicalized cwd", () => {
    const manager = new FakePtyProcessManager();
    const originalCwd = process.cwd();
    const session = manager.spawnShell({
      workflowId: "wf-restart",
      cwd: originalCwd,
      onData: () => {},
      onExit: () => {},
    });

    const restarted = manager.restartShellSession(session.id, {
      onData: () => {},
      onExit: () => {},
    });

    assert.ok(restarted);
    assert.strictEqual(manager.spawnCwds.length, 2);
    assert.strictEqual(manager.spawnCwds[1], manager.spawnCwds[0]);
    assert.strictEqual(restarted?.cwd, manager.spawnCwds[0]);
  });
});

/** Far above any real pid, so a signal that escaped a fake reaches nothing. */
const ROOT_PID = 900_000_000;
const SHELL_JOB_PID = ROOT_PID + 1;
const OTHER_GROUP_PID = ROOT_PID + 2;

/** PTYs that ignore signals, over a process table the test controls. */
class LeftoverPtyProcessManager extends FakePtyProcessManager {
  table: ProcessTableEntry[] = [];
  tableReads = 0;
  readonly signalled: number[] = [];
  readonly groupSignals: Array<[number, NodeJS.Signals]>;

  constructor() {
    const groupSignals: Array<[number, NodeJS.Signals]> = [];
    super((pid, signal) => groupSignals.push([pid, signal]));
    this.groupSignals = groupSignals;
  }

  protected override nextPid(): number {
    return ROOT_PID;
  }

  protected override readProcessTable(): ProcessTableEntry[] {
    this.tableReads += 1;
    return this.table;
  }

  protected override signalProcess(pid: number): void {
    this.signalled.push(pid);
  }

  spawnStubborn(kind: SessionKind = SESSION_KINDS.SHELL): PtySession {
    const session = this.spawnPty({
      workflowId: "wf-leftover",
      stepName: "stubborn",
      stepIndex: -1,
      kind,
      command: "fake-shell",
      args: [],
      cwd: process.cwd(),
      onData: () => {},
      onExit: () => {},
    });
    this.ptys[this.ptys.length - 1].ignoresSignals = true;
    return session;
  }

  killedGroups(): number[] {
    return this.groupSignals
      .filter(([, signal]) => signal === "SIGKILL")
      .map(([pid]) => pid);
  }
}

function entry(
  pid: number,
  ppid: number,
  pgid = pid,
  startTime = "t0"
): ProcessTableEntry {
  return { pid, ppid, pgid, startTime };
}

(process.platform === "win32" ? suite.skip : suite)(
  "PtyProcessManager shutdown leftovers",
  () => {
    const shell = entry(ROOT_PID, process.pid);
    const job = entry(SHELL_JOB_PID, ROOT_PID);
    /** The job after its shell died. */
    const orphanedJob = entry(SHELL_JOB_PID, 1);

    test("sends SIGKILL at shutdown while a stop is still waiting to", () => {
      const manager = new LeftoverPtyProcessManager();
      const session = manager.spawnStubborn(SESSION_KINDS.AI_CLI);
      manager.table = [shell];
      manager.killSession(session.id, TERMINAL_END_REASONS.STOPPED);
      assert.deepStrictEqual(manager.killedGroups(), []);

      manager.dispose();

      assert.deepStrictEqual(manager.killedGroups(), [ROOT_PID]);
      assert.deepStrictEqual(manager.signalled, [ROOT_PID]);
    });

    test("kills the group of an exited process that still has members", () => {
      const manager = new LeftoverPtyProcessManager();
      const session = manager.spawnStubborn(SESSION_KINDS.AI_CLI);
      manager.killSession(session.id, TERMINAL_END_REASONS.STOPPED);
      manager.ptys[0].exit(1);
      manager.table = [entry(SHELL_JOB_PID, 1, ROOT_PID)];

      manager.dispose();

      assert.deepStrictEqual(manager.killedGroups(), [ROOT_PID]);
      assert.deepStrictEqual(manager.signalled, [SHELL_JOB_PID]);
    });

    test("kills a descendant in another process group", () => {
      const manager = new LeftoverPtyProcessManager();
      manager.spawnStubborn();
      manager.table = [shell, job, entry(OTHER_GROUP_PID, SHELL_JOB_PID)];

      manager.dispose();

      assert.deepStrictEqual(manager.killedGroups(), [ROOT_PID]);
      assert.deepStrictEqual(manager.signalled.sort(), [
        ROOT_PID,
        SHELL_JOB_PID,
        OTHER_GROUP_PID,
      ]);
    });

    test("kills a job reparented after graceful shutdown began", async () => {
      const manager = new LeftoverPtyProcessManager();
      manager.spawnStubborn();
      manager.table = [shell, job];
      await manager.gracefulShutdownAllAiCliSessions();
      manager.ptys[0].exit(0);
      manager.table = [orphanedJob];

      manager.dispose();

      assert.deepStrictEqual(manager.signalled, [SHELL_JOB_PID]);
    });

    test("leaves a process that already exited alone", () => {
      const manager = new LeftoverPtyProcessManager();
      manager.spawnStubborn();
      manager.ptys[0].exit(0);

      manager.dispose();

      assert.strictEqual(manager.tableReads, 0);
      assert.deepStrictEqual(manager.groupSignals, []);
      assert.deepStrictEqual(manager.signalled, []);
    });

    test("never signals a reused process id", async () => {
      const manager = new LeftoverPtyProcessManager();
      manager.spawnStubborn();
      manager.table = [shell, job];
      await manager.gracefulShutdownAllAiCliSessions();
      // Both pids now belong to unrelated processes.
      manager.table = [
        entry(ROOT_PID, 1, ROOT_PID, "t1"),
        entry(SHELL_JOB_PID, 1, SHELL_JOB_PID, "t1"),
      ];

      manager.dispose();

      assert.deepStrictEqual(manager.killedGroups(), []);
      assert.deepStrictEqual(manager.signalled, []);
    });

    test("still kills the PTY's group when processes cannot be listed", () => {
      class NoTableManager extends LeftoverPtyProcessManager {
        protected override readProcessTable(): ProcessTableEntry[] {
          throw new Error("ps is unavailable");
        }
      }
      const manager = new NoTableManager();
      manager.spawnStubborn();

      manager.dispose();

      assert.deepStrictEqual(manager.killedGroups(), [ROOT_PID]);
      assert.deepStrictEqual(manager.signalled, []);
    });

    test("a failing signal does not stop the others", () => {
      class FailingManager extends LeftoverPtyProcessManager {
        protected override signalProcess(pid: number): void {
          super.signalProcess(pid);
          throw new Error("operation not permitted");
        }
      }
      const manager = new FailingManager();
      manager.spawnStubborn();
      manager.table = [shell, job];

      assert.doesNotThrow(() => manager.dispose());
      assert.strictEqual(manager.signalled.length, 2);
    });

    test("waits for node-pty to report every process exited", async () => {
      const manager = new LeftoverPtyProcessManager();
      const session = manager.spawnStubborn();
      manager.killSession(session.id, TERMINAL_END_REASONS.STOPPED);
      assert.strictEqual(await manager.waitForProcessExits(30), false);

      const waiting = manager.waitForProcessExits(5000);
      manager.ptys[0].exit(1);

      assert.strictEqual(await waiting, true);
    });
  }
);

suite("PtyProcessManager shutdown on Windows", () => {
  let platform: PropertyDescriptor;
  setup(() => {
    platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
  });
  teardown(() => Object.defineProperty(process, "platform", platform));

  test("neither lists processes nor signals retired sessions", async () => {
    const manager = new LeftoverPtyProcessManager();
    const session = manager.spawnStubborn(SESSION_KINDS.AI_CLI);
    manager.killSession(session.id, TERMINAL_END_REASONS.STOPPED);

    await manager.gracefulShutdownAllAiCliSessions();
    manager.dispose();

    assert.strictEqual(manager.tableReads, 0);
    assert.deepStrictEqual(manager.groupSignals, []);
    assert.deepStrictEqual(manager.signalled, []);
  });
});

suite("PtyProcessManager exit signals", () => {
  (process.platform === "win32" ? test.skip : test)(
    "reports SIGKILL from a spawned sleep process",
    async function () {
      const manager = new PtyProcessManager();
      let finish!: (value: { code: number; signal?: number }) => void;
      const exited = new Promise<{ code: number; signal?: number }>(
        (resolve) => {
          finish = resolve;
        }
      );
      let session: PtySession | undefined;
      try {
        session = manager.spawnPty({
          workflowId: "wf-signal",
          stepName: "sleep",
          stepIndex: 0,
          kind: SESSION_KINDS.AI_CLI,
          command: "/bin/sh",
          args: ["-c", "sleep 30"],
          cwd: os.tmpdir(),
          onData: () => {},
          onExit: (_session, exitCode, signal) =>
            finish({ code: exitCode, signal }),
        });
        process.kill(session.pty.pid, "SIGKILL");
        const result = await exited;
        assert.strictEqual(result.signal, 9);
        assert.strictEqual(result.code, 0);
      } finally {
        if (session)
          manager.killSession(session.id, TERMINAL_END_REASONS.CLOSED);
        manager.dispose();
      }
    }
  );

  (process.platform === "win32" ? test.skip : test)(
    "kills a reparented descendant in the PTY process group",
    async () => {
      const manager = new PtyProcessManager();
      const tempDir = makeTempDir("cy-pty-descendant-");
      const pidFile = path.join(tempDir, "sleeper.pid");
      let session: PtySession | undefined;
      try {
        session = manager.spawnPty({
          workflowId: "wf-descendant",
          stepName: "background sleeper",
          stepIndex: 0,
          kind: SESSION_KINDS.AI_CLI,
          command: "/bin/sh",
          args: ["-c", `(sleep 60 & echo $! > '${pidFile}') ; exec sleep 60`],
          cwd: tempDir,
          onData: () => {},
          onExit: () => {},
        });
        const pidReady = await pollUntil(
          async () =>
            fs.existsSync(pidFile)
              ? fs.readFileSync(pidFile, "utf8").trim()
              : undefined,
          { timeoutMs: 5000, intervalMs: 25 }
        );
        assert.ok(pidReady, "background sleeper did not write its pid");
        const sleeperPid = Number(pidReady);
        assert.ok(Number.isInteger(sleeperPid) && sleeperPid > 0);

        manager.killSession(session.id, TERMINAL_END_REASONS.CLOSED);
        const gone = await pollUntil(
          async () => {
            try {
              process.kill(sleeperPid, 0);
              return undefined;
            } catch (error) {
              if (isNoSuchProcessError(error)) return true;
              throw error;
            }
          },
          { timeoutMs: 5000, intervalMs: 25 }
        );
        assert.strictEqual(gone, true, `sleeper ${sleeperPid} remained alive`);
      } finally {
        if (session)
          manager.killSession(session.id, TERMINAL_END_REASONS.CLOSED);
        manager.dispose();
        await removeTempDir(tempDir);
      }
    }
  );
});

suite("PtyProcessManager terminal tabs", () => {
  function spawn(
    manager: PtyProcessManager,
    workflowId = "wf-tabs",
    kind: (typeof SESSION_KINDS)[keyof typeof SESSION_KINDS] = SESSION_KINDS.AI_CLI
  ): PtySession {
    return manager.spawnPty({
      workflowId,
      stepName: "Step 1",
      stepIndex: 0,
      kind,
      command: "fake-cli",
      args: [],
      cwd: process.cwd(),
      onData: () => {},
      onExit: () => {},
    });
  }

  const tabIds = (manager: PtyProcessManager, workflowId = "wf-tabs") =>
    manager.getTabsForWorkflow(workflowId).map((tab) => tab.id);

  test("keeps an exited session's tab open, replayed as ended", () => {
    const manager = new FakePtyProcessManager();
    const session = spawn(manager);
    manager.killSession(session.id, TERMINAL_END_REASONS.STEP_COMPLETE);

    // The process is gone, so input and steering no longer find it…
    assert.strictEqual(manager.getSession(session.id), undefined);
    // …but its tab is still open for every client.
    assert.deepStrictEqual(tabIds(manager), [session.id]);
    const started = buildTerminalStartedMessage(session);
    assert.strictEqual(started.status, TERMINAL_SESSION_STATUS.STOPPED);
    assert.strictEqual(started.endReason, TERMINAL_END_REASONS.STEP_COMPLETE);
  });

  test("lists tabs in spawn order, live and ended alike", () => {
    const manager = new FakePtyProcessManager();
    const first = spawn(manager);
    const second = spawn(manager);
    manager.killSession(first.id, TERMINAL_END_REASONS.CLOSED);

    assert.deepStrictEqual(tabIds(manager), [first.id, second.id]);
  });

  test("closeTab kills a live session and forgets its tab", async () => {
    const manager = new FakePtyProcessManager();
    const session = spawn(manager);

    const removed = await manager.closeTab("wf-tabs", session.id);

    assert.deepStrictEqual(removed, {
      type: MESSAGE_TYPES.TERMINAL_REMOVED,
      workflowId: "wf-tabs",
      sessionId: session.id,
    });
    assert.strictEqual(session.endReason, TERMINAL_END_REASONS.CLOSED);
    assert.deepStrictEqual(tabIds(manager), []);
  });

  test("closeTab still reports removal for a tab the extension no longer has", async () => {
    const manager = new FakePtyProcessManager();
    const removed = await manager.closeTab("wf-tabs", "unknown-session");
    assert.strictEqual(removed.sessionId, "unknown-session");
  });

  test("a forgotten live session does not reopen its tab when it exits", () => {
    const manager = new FakePtyProcessManager();
    const session = spawn(manager);
    manager.forgetTab(session.id);
    assert.deepStrictEqual(tabIds(manager), []);

    manager.ptys[0].exit(0);

    assert.deepStrictEqual(tabIds(manager), []);
  });

  test("over the output budget, the oldest ended tabs lose output but stay open", () => {
    class SmallBudgetManager extends FakePtyProcessManager {
      protected override endedTabOutputBudget = 10;
    }
    const manager = new SmallBudgetManager();
    const oldest = spawn(manager);
    const newest = spawn(manager);
    oldest.bufferChunk("12345678");
    newest.bufferChunk("abcdefgh");

    manager.killSession(oldest.id, TERMINAL_END_REASONS.STEP_COMPLETE);
    manager.killSession(newest.id, TERMINAL_END_REASONS.STEP_COMPLETE);

    assert.deepStrictEqual(tabIds(manager), [oldest.id, newest.id]);
    assert.deepStrictEqual(oldest.reconnectBuffer, []);
    assert.deepStrictEqual(newest.reconnectBuffer, ["abcdefgh"]);
  });

  test("forgetWorkflowTabs drops only the requested kind of one workflow", () => {
    const manager = new FakePtyProcessManager();
    const ai = spawn(manager);
    const shell = spawn(manager, "wf-tabs", SESSION_KINDS.SHELL);
    const otherWorkflow = spawn(manager, "wf-other");
    manager.killSession(ai.id, TERMINAL_END_REASONS.STEP_COMPLETE);

    manager.forgetWorkflowTabs("wf-tabs", SESSION_KINDS.AI_CLI);

    assert.deepStrictEqual(tabIds(manager), [shell.id]);
    assert.deepStrictEqual(tabIds(manager, "wf-other"), [otherWorkflow.id]);
  });
});

suite("PtyProcessManager while the process is replaced", () => {
  teardown(() => allowNewWork());

  test("refuses new terminals and keeps the shell a restart would end", () => {
    const manager = new FakePtyProcessManager();
    const callbacks = { onData: () => {}, onExit: () => {} };
    const shell = manager.spawnShell({
      workflowId: "wf",
      cwd: process.cwd(),
      ...callbacks,
    });

    refuseNewWork();

    assert.throws(
      () =>
        manager.spawnShell({
          workflowId: "wf",
          cwd: process.cwd(),
          ...callbacks,
        }),
      ProcessReplacingError
    );
    assert.throws(
      () => manager.restartShellSession(shell.id, callbacks),
      ProcessReplacingError
    );
    assert.strictEqual(manager.getSession(shell.id), shell);
    assert.strictEqual(manager.ptys.length, 1);
    manager.dispose();
  });

  test("closes the descriptors only of processes that have not exited", () => {
    const destroyed: FakePty[] = [];
    class DestroyableManager extends FakePtyProcessManager {
      protected override loadNodePty(): Pick<
        typeof import("node-pty"),
        "spawn"
      > {
        const fake = super.loadNodePty();
        return {
          spawn: (command, args, options) => {
            const pty = fake.spawn(command, args, options) as FakePty;
            return Object.assign(pty, {
              destroy: () => void destroyed.push(pty),
            });
          },
        };
      }
    }
    const manager = new DestroyableManager();
    const spawn = () =>
      manager.spawnShell({
        workflowId: "wf",
        cwd: process.cwd(),
        onData: () => {},
        onExit: () => {},
      });
    spawn();
    spawn();
    manager.ptys[0].exit(0);

    manager.closeUnexitedDescriptors();

    assert.deepStrictEqual(destroyed, [manager.ptys[1]]);
    manager.dispose();
  });
});
