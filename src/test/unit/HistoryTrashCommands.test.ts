import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { Command } from "commander";
import { suite, test, setup, teardown } from "mocha";
import {
  deleteHistoryCommand,
  emptyTrashCommand,
  listTrashCommand,
  purgeTrashCommand,
  restoreTrashCommand,
} from "../../cli/HistoryTrashCommands";
import {
  registerHistoryCommands,
  type HistoryDeleteOptions,
  type HistoryTrashListOptions,
  type HistoryTrashPurgeOptions,
} from "../../cli/HistoryCommandDefinitions";
import type { HistoryCommandIo } from "../../cli/HistoryCommands";
import { HistoryTrashRepository } from "../../core/orchestration/HistoryTrashRepository";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { clearRunSummaryCache } from "../../core/orchestration/RunSummaryCache";
import { EXECUTION_STATES, RUNNER_IDS } from "../../types/DashboardConstants";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { removeTempDir } from "../helpers/tempWorkspace";

class RecordingIo implements HistoryCommandIo {
  readonly out: string[] = [];
  readonly err: string[] = [];
  confirmed: string[] = [];
  constructor(
    readonly isInteractive = false,
    private readonly answer = false
  ) {}
  writeOut(message: string): void {
    this.out.push(message);
  }
  writeErr(message: string): void {
    this.err.push(message);
  }
  async confirm(question: string): Promise<boolean> {
    this.confirmed.push(question);
    return this.answer;
  }
}

suite("CLI history trash commands", () => {
  let workspace: string;
  let entryId: string;
  let workflowKey: string;
  const dependencies = () => ({
    bootstrapCliWorkspace: async () => ({ workspaceRoot: workspace }),
  });

  setup(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-trash-cli-"));
    const lineage = await new WorkflowLineageRepository().createLineage(
      workspace,
      "cli-trash",
      "CLI Trash"
    );
    workflowKey = lineage.workflowKey;
    const entry = await new HistoryTrashRepository(workspace).trashLineage(
      lineage.workflowKey,
      "cli"
    );
    assert.ok(entry);
    entryId = entry.id;
  });

  teardown(async () => {
    await fs.rm(path.dirname(WorkflowPaths.runsRoot(workspace)), {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    await fs.rm(workspace, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  test("list prints each entry with its id, and --json is machine readable", async () => {
    const io = new RecordingIo();
    await listTrashCommand({}, io, dependencies());
    assert.match(io.out[0], new RegExp(`^${entryId}  "CLI Trash"`));

    const json = new RecordingIo();
    await listTrashCommand({ json: true }, json, dependencies());
    const parsed = JSON.parse(json.out[0]);
    assert.strictEqual(parsed.entries[0].id, entryId);
  });

  test("restore puts the workflow back", async () => {
    const io = new RecordingIo();
    await restoreTrashCommand(entryId, {}, io, dependencies());
    assert.deepStrictEqual(io.out, ["Restored 1 workflow"]);
    assert.deepStrictEqual(
      await new WorkflowLineageRepository().listLineageKeys(workspace),
      [workflowKey]
    );
  });

  test("purge and empty refuse to run non-interactively without --yes", async () => {
    const io = new RecordingIo(false);
    await assert.rejects(
      purgeTrashCommand(entryId, {}, io, dependencies()),
      /Refusing to delete permanently without --yes/
    );
    await assert.rejects(
      emptyTrashCommand({}, io, dependencies()),
      /Refusing to delete permanently without --yes/
    );
    assert.strictEqual(io.err.length, 0);
    assert.strictEqual(
      (await new HistoryTrashRepository(workspace).list(30)).length,
      1
    );
  });

  test("an interactive decline keeps the entry", async () => {
    const io = new RecordingIo(true, false);
    await emptyTrashCommand({}, io, dependencies());
    assert.strictEqual(io.confirmed.length, 1);
    assert.strictEqual(
      (await new HistoryTrashRepository(workspace).list(30)).length,
      1
    );
  });

  test("an interactive purge decline keeps the entry", async () => {
    const io = new RecordingIo(true, false);
    await purgeTrashCommand(entryId, {}, io, dependencies());
    assert.strictEqual(io.confirmed.length, 1);
    assert.deepStrictEqual(io.out, []);
    assert.strictEqual(
      (await new HistoryTrashRepository(workspace).list(30)).length,
      1
    );
  });

  test("empty --yes permanently deletes everything", async () => {
    const io = new RecordingIo();
    await emptyTrashCommand({ yes: true }, io, dependencies());
    assert.deepStrictEqual(io.out, ["Permanently deleted 1 item."]);
    assert.deepStrictEqual(
      await new HistoryTrashRepository(workspace).list(30),
      []
    );
  });
});

suite("CLI history delete", () => {
  let workspace: string;
  let lineages: WorkflowLineageRepository;
  let ordinal = 0;
  const dependencies = () => ({
    bootstrapCliWorkspace: async () => ({ workspaceRoot: workspace }),
  });

  async function addRun(workflowKey: WorkflowKey, runId: number) {
    const startedAt = Date.UTC(2026, 0, 1) + ordinal++ * 1000;
    const runRef = WorkflowPaths.formatRunRef(startedAt);
    await new TimelineRecorder().initializeRunAt(
      WorkflowPaths.runDir(workspace, workflowKey, runRef),
      workflowKey,
      runId,
      startedAt,
      EXECUTION_STATES.COMPLETED
    );
    await lineages.updateDescriptor(workspace, workflowKey, (descriptor) => ({
      ...descriptor,
      latestRunRef: runRef,
      nextRunId: Math.max(descriptor.nextRunId, runId + 1),
    }));
    return runRef;
  }

  async function holdRunnerLock(workflowKey: WorkflowKey, runRef: RunRef) {
    await WorkflowLockManager.acquireLock(workspace, workflowKey, {
      schemaVersion: 2,
      workflowKey,
      runRef,
      runner: RUNNER_IDS.CLI,
      pid: process.pid,
      ownerToken: WorkflowLockManager.generateOwnerToken(),
      hostInstanceId: "test-host",
      executionInstanceId: "test-execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
  }

  async function runRefs(workflowKey: WorkflowKey): Promise<string[]> {
    return new OutputHistoryManager(workspace).getRunsForWorkflow(workflowKey);
  }

  setup(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-delete-cli-"));
    lineages = new WorkflowLineageRepository();
  });

  teardown(async () => {
    await new OutputHistoryManager(workspace).flushPendingIndexRefresh();
    clearRunSummaryCache();
    removeTempDir(path.dirname(WorkflowPaths.runsRoot(workspace)));
    removeTempDir(workspace);
  });

  test("deletes one run into Recently deleted and restore brings it back", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-run",
      "Del Run"
    );
    const first = await addRun(workflowKey, 1);
    const second = await addRun(workflowKey, 2);
    const io = new RecordingIo();

    await deleteHistoryCommand(
      { workflow: workflowKey, run: first },
      io,
      dependencies()
    );

    assert.deepStrictEqual(await runRefs(workflowKey), [second]);
    assert.match(io.out[0], /Moved .* to Recently deleted\./);
    assert.match(io.out[0], /ctrlyoke history trash restore \S+/);
    const [entry] = await new HistoryTrashRepository(workspace).list(30);
    assert.strictEqual(entry.requestedBy, "cli");
    assert.ok(io.out[0].includes(entry.id));

    const restore = new RecordingIo();
    await restoreTrashCommand(entry.id, {}, restore, dependencies());
    assert.deepStrictEqual(restore.out, ["Restored 1 run"]);
    assert.deepStrictEqual((await runRefs(workflowKey)).sort(), [
      first,
      second,
    ]);
  });

  test("with no --run deletes the whole lineage, and --json has a stable envelope", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-lineage",
      "Del Lineage"
    );
    await addRun(workflowKey, 1);
    const io = new RecordingIo();

    await deleteHistoryCommand(
      { workflow: workflowKey, json: true },
      io,
      dependencies()
    );

    const [entry] = await new HistoryTrashRepository(workspace).list(30);
    assert.deepStrictEqual(JSON.parse(io.out[0]), {
      schemaVersion: 1,
      deleted: {
        kind: "lineage",
        workflowKey,
        trashEntryId: entry.id,
        restoreCommand: `ctrlyoke history trash restore ${entry.id}`,
      },
    });
    assert.deepStrictEqual(await lineages.listLineageKeys(workspace), []);
  });

  test("--json for one run names the run", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-json",
      "Del Json"
    );
    const runRef = await addRun(workflowKey, 1);
    await addRun(workflowKey, 2);
    const io = new RecordingIo();

    await deleteHistoryCommand(
      { workflow: workflowKey, run: runRef, json: true },
      io,
      dependencies()
    );

    const parsed = JSON.parse(io.out[0]);
    assert.strictEqual(parsed.deleted.kind, "run");
    assert.strictEqual(parsed.deleted.runRef, runRef);
  });

  test("refuses a run the runner lock says is executing", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-live",
      "Del Live"
    );
    const runRef = await addRun(workflowKey, 1);
    await addRun(workflowKey, 2);
    await holdRunnerLock(workflowKey, runRef);

    await assert.rejects(
      deleteHistoryCommand(
        { workflow: workflowKey, run: runRef },
        new RecordingIo(),
        dependencies()
      ),
      /Cannot delete an executing run/
    );
    assert.strictEqual((await runRefs(workflowKey)).length, 2);
    assert.deepStrictEqual(
      await new HistoryTrashRepository(workspace).list(30),
      []
    );
  });

  test("refuses a whole lineage with a live runner lock", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-live-lineage",
      "Del Live Lineage"
    );
    const runRef = await addRun(workflowKey, 1);
    await holdRunnerLock(workflowKey, runRef);

    await assert.rejects(
      deleteHistoryCommand(
        { workflow: workflowKey },
        new RecordingIo(),
        dependencies()
      ),
      /is running/
    );
    assert.deepStrictEqual(await lineages.listLineageKeys(workspace), [
      workflowKey,
    ]);
  });

  test("refuses a run with a running child run", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-child",
      "Del Child"
    );
    const runRef = await addRun(workflowKey, 1);
    const statePath = path.join(
      WorkflowPaths.childRunDir(workspace, workflowKey, runRef, [
        { segment: "step-a", attempt: 1 },
      ]),
      WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
    );
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify({
        runtime: { executionState: EXECUTION_STATES.RUNNING },
      })
    );

    await assert.rejects(
      deleteHistoryCommand(
        { workflow: workflowKey, run: runRef },
        new RecordingIo(),
        dependencies()
      ),
      /running or paused/
    );
    assert.deepStrictEqual(await runRefs(workflowKey), [runRef]);
  });

  test("refuses a run with a paused child run", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-paused-child",
      "Del Paused Child"
    );
    const runRef = await addRun(workflowKey, 1);
    const statePath = path.join(
      WorkflowPaths.childRunDir(workspace, workflowKey, runRef, [
        { segment: "step-a", attempt: 1 },
      ]),
      WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
    );
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify({
        runtime: { executionState: EXECUTION_STATES.PAUSED },
      })
    );

    await assert.rejects(
      deleteHistoryCommand(
        { workflow: workflowKey, run: runRef },
        new RecordingIo(),
        dependencies()
      ),
      /running or paused/
    );
    assert.deepStrictEqual(await runRefs(workflowKey), [runRef]);
  });

  test("an unknown run selector is an error", async () => {
    const { workflowKey } = await lineages.createLineage(
      workspace,
      "del-missing",
      "Del Missing"
    );
    await addRun(workflowKey, 1);
    await assert.rejects(
      deleteHistoryCommand(
        { workflow: workflowKey, run: "99" },
        new RecordingIo(),
        dependencies()
      ),
      /was not found/
    );
  });
});

suite("CLI history trash command parser", () => {
  test("registers list, restore, purge, and empty under history trash", async () => {
    const calls: {
      list?: HistoryTrashListOptions;
      restore?: string;
      purge?: { entryId: string; options: HistoryTrashPurgeOptions };
      empty?: boolean;
      delete?: HistoryDeleteOptions;
    } = {};
    const noop = async () => {};
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeErr: () => {} });
    registerHistoryCommands(program, {
      prune: noop,
      relink: noop,
      list: noop,
      runs: noop,
      show: noop,
      steps: noop,
      search: noop,
      delete: async (options) => {
        calls.delete = options;
      },
      trash: {
        list: async (options) => {
          calls.list = options;
        },
        restore: async (entryId) => {
          calls.restore = entryId;
        },
        purge: async (entryId, options) => {
          calls.purge = { entryId, options };
        },
        empty: async (options) => {
          calls.empty = options.yes === true;
        },
      },
    });

    await program.parseAsync(
      ["history", "delete", "--workflow", "wf", "--run", "3", "--json"],
      { from: "user" }
    );
    await program.parseAsync(["history", "trash", "list", "--json"], {
      from: "user",
    });
    await program.parseAsync(["history", "trash", "restore", "abc"], {
      from: "user",
    });
    await program.parseAsync(["history", "trash", "purge", "abc", "--yes"], {
      from: "user",
    });
    await program.parseAsync(["history", "trash", "empty", "-y"], {
      from: "user",
    });

    assert.strictEqual(calls.delete?.workflow, "wf");
    assert.strictEqual(calls.delete?.run, "3");
    assert.strictEqual(calls.delete?.json, true);
    assert.strictEqual(calls.list?.json, true);
    assert.strictEqual(calls.restore, "abc");
    assert.deepStrictEqual(calls.purge, {
      entryId: "abc",
      options: { yes: true },
    });
    assert.strictEqual(calls.empty, true);
  });
});
