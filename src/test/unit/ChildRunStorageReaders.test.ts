import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  findActiveDescendant,
  listActiveDescendants,
} from "../../core/orchestration/ActiveDescendantScanner";
import { ChildRunRowReader } from "../../core/orchestration/ChildRunRowReader";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { ExternalExecutionResolver } from "../../core/orchestration/ExternalExecutionResolver";
import { GlobalWorkflowStatusService } from "../../core/orchestration/GlobalWorkflowStatusService";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { exportRunBundle } from "../../core/orchestration/RunBundleExporter";
import { RunBundleImporter } from "../../core/orchestration/RunBundleImporter";
import { runFileInFlight } from "../../core/orchestration/RunTreeLockState";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  EXTERNAL_EXECUTION_REASONS,
  EXTERNAL_EXECUTION_RESOLUTION_KINDS,
  type ExecutionState,
  RUNNER_IDS,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";
import { RUN_BUNDLE_FILES } from "../../types/RunBundleTypes";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { readWorkflowLock } from "../../utils/WorkflowLockInspector";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  assertNoDerivedCopy,
  inlineWrapperStep,
  writeChildRunFixture,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const KEY = "storage-readers" as WorkflowKey;
const RUN = "run-2026-09-21T12-00-00-000Z" as RunRef;
const LEVEL1: ChildRunPath = [
  { segment: childSegmentOfInlineSegment("p2"), attempt: 1 },
];
const FILE_CHILD: ChildRunPath = [{ segment: "filechild", attempt: 1 }];
const ROOT = { workflowKey: KEY, runRef: RUN };

/**
 * Step 17a, second half: the scanners, storage readers and runtime readers of a
 * joined child read `run.json` or the join, never its `workflow.ctrlyoke.json`.
 * Every tree here has no derived copy, which is how 17b leaves it.
 */
suite("storage and runtime readers of a joined child (design §5.2)", () => {
  let root: string;
  const originalHome = process.env.CTRLYOKE_HOME;
  const address1 = () =>
    WorkflowPaths.childAddressOf(ROOT, LEVEL1) as ChildRunAddress;
  const runDir = () => WorkflowPaths.runDir(root, KEY, RUN);

  const wrapper = () =>
    inlineWrapperStep(
      "p2",
      [
        { stepId: "c1", prompt: "child one" },
        { stepId: "c2", prompt: "child two" },
      ],
      { startedAt: 1, childRun: { attempt: 1 } }
    );

  async function writeRoot(
    steps: WorkflowStep[],
    state: ExecutionState = EXECUTION_STATES.COMPLETED
  ): Promise<void> {
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      steps,
      state,
    });
  }

  async function writeJoined(
    options: Partial<Parameters<typeof writeJoinedChildRunFixture>[0]> = {}
  ) {
    const child = await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: LEVEL1,
      wrapper: wrapper(),
      ...options,
    });
    await assertNoDerivedCopy(child.dir);
    return child;
  }

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "child-storage-"));
    process.env.CTRLYOKE_HOME = path.join(root, "state-home");
  });
  teardown(async () => {
    if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
    else process.env.CTRLYOKE_HOME = originalHome;
    await fs.rm(root, { recursive: true, force: true });
  });

  test("the scanner takes a joined child's state from run.json and a file child's from its file", async () => {
    await writeRoot([wrapper()]);
    await writeJoined({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 1,
      runtimeById: { c1: { startedAt: 3, completedAt: 4 } },
    });
    await writeChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: FILE_CHILD,
      state: EXECUTION_STATES.PAUSED,
      runFileOnly: true,
    });

    const nodes = await listActiveDescendants(runDir(), []);
    const joined = nodes.find((node) => node.joined);
    const file = nodes.find((node) => !node.joined);
    assert.strictEqual(joined?.executionState, EXECUTION_STATES.RUNNING);
    assert.strictEqual(joined?.file?._runtime?.currentIndex, 1);
    assert.strictEqual(
      joined?.file?.steps,
      undefined,
      "a state carries no steps"
    );
    assert.strictEqual(file?.executionState, EXECUTION_STATES.PAUSED);
    assert.strictEqual(
      file?.file?.steps?.length,
      1,
      "a file child keeps its own file"
    );
    assert.ok(await findActiveDescendant(runDir()));
  });

  test("`ctrlyoke status` reports a joined child's step count and name by joining only the reported row", async () => {
    const repository = new WorkflowLineageRepository();
    await writeRoot([
      {
        name: "Launch",
        prompt: "root first",
        _runtime: { stepId: "p1", startedAt: 1, completedAt: 2 },
      } as WorkflowStep,
      { ...wrapper(), name: "Wrapper step" } as WorkflowStep,
    ]);
    await writeJoined({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 1,
    });
    await fs.writeFile(
      WorkflowPaths.runnerLockPath(root, KEY),
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey: KEY,
        runRef: RUN,
        runner: RUNNER_IDS.VSCODE,
        pid: process.pid,
        hostInstanceId: "status-host",
        executionInstanceId: "status-lease",
        ownerToken: "status",
        startedAt: 1,
        lastHeartbeat: Date.now(),
        executingChildren: [LEVEL1],
      })
    );
    const status = await new GlobalWorkflowStatusService(
      root,
      repository
    ).getStatus({ workflowKey: KEY, runRef: RUN });
    const [row] = status.workflows;
    assert.deepStrictEqual(
      row.children?.map((entry) => [
        entry.stepName,
        entry.executionState,
        entry.currentStep,
        entry.totalSteps,
      ]),
      [["Wrapper step", EXECUTION_STATES.RUNNING, 2, 2]]
    );
  });

  test("ExternalExecutionResolver reads a joined child's persisted state from run.json", async () => {
    await writeRoot([wrapper()]);
    const settled = await writeJoined({ state: EXECUTION_STATES.COMPLETED });
    const resolver = new ExternalExecutionResolver(root, {
      hostInstanceId: "me",
      pid: process.pid,
    } as never);
    const terminal = await resolver.resolve(settled.statePath);
    assert.strictEqual(
      terminal.kind,
      EXTERNAL_EXECUTION_RESOLUTION_KINDS.NOT_EXTERNAL
    );
    assert.strictEqual(
      (terminal as { reason?: string }).reason,
      EXTERNAL_EXECUTION_REASONS.TERMINAL_RUN,
      "a settled child reads as terminal, not as an unreadable file"
    );
  });

  test("readRunRuntime answers from run.json for a joined child, from the file for a file child and a root", async () => {
    await writeRoot([wrapper()], EXECUTION_STATES.PAUSED);
    await writeJoined({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 1,
    });
    await writeChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: FILE_CHILD,
      state: EXECUTION_STATES.STOPPED,
      runFileOnly: true,
    });
    const runtimeOf = async (
      address: Parameters<typeof ChildRunStore.readRunRuntime>[1]
    ) =>
      (await ChildRunStore.readRunRuntime(root, address))._runtime
        ?.executionState;
    assert.strictEqual(await runtimeOf(address1()), EXECUTION_STATES.RUNNING);
    assert.strictEqual(
      await runtimeOf(WorkflowPaths.childAddressOf(ROOT, FILE_CHILD)),
      EXECUTION_STATES.STOPPED
    );
    assert.strictEqual(await runtimeOf(ROOT), EXECUTION_STATES.PAUSED);
  });

  test("the tree lock's in-flight check reads a joined child's run.json", async () => {
    await writeRoot([wrapper()]);
    await writeJoined({ state: EXECUTION_STATES.RUNNING, currentIndex: 1 });
    assert.strictEqual(await runFileInFlight(root, address1()), true);
    await ChildRunStore.writeState(root, address1(), {
      ...(await ChildRunStore.readState(root, address1())),
      runtime: {
        ...(await ChildRunStore.readState(root, address1())).runtime,
        executionState: EXECUTION_STATES.COMPLETED,
      },
    });
    assert.strictEqual(await runFileInFlight(root, address1()), false);
  });

  test("loadHistory reads the worktree from run.json and the summary joins the definition", async () => {
    await writeRoot([wrapper()]);
    const child = await writeJoined({
      runtimeById: {
        c1: { startedAt: 3, completedAt: 4, harness: "claude-cli" },
        c2: { startedAt: 5, completedAt: 6, harness: "claude-cli" },
      },
    });
    const state = await ChildRunStore.readState(root, address1());
    await ChildRunStore.writeState(root, address1(), {
      ...state,
      runtime: {
        ...state.runtime,
        worktreeNotice: "kept on purpose",
        stopReason: { kind: "user" } as never,
      },
    });
    const manager = new OutputHistoryManager(root);
    const history = await manager.loadHistory(
      WorkflowPaths.runAddressManifestPath(root, address1())
    );
    assert.strictEqual(history.worktreeNotice, "kept on purpose");
    assert.deepStrictEqual(history.stopReason, { kind: "user" });
    const summary = await manager.getRunSummaryAtAddress(address1());
    assert.strictEqual(summary?.primaryHarness, "claude-cli");
    assert.strictEqual(summary?.stepCount, 2);
    assert.ok(child.manifestPath);
  });

  test("a row's stamp changes when the root wrapper or run.json changes", async () => {
    await writeRoot([wrapper()]);
    await writeJoined({ currentIndex: 2 });
    const rootFile = JSON.parse(
      await fs.readFile(WorkflowPaths.runFilePath(root, KEY, RUN), "utf8")
    ) as WorkingFile;
    const reader = new ChildRunRowReader();
    const before = await ChildRunStore.stamp(root, address1());
    const first = await reader.read(root, ROOT, rootFile);
    assert.strictEqual(first.length, 1);
    assert.strictEqual(first[0].stepCount, 2);

    // A root-wrapper edit (a body step added by another process).
    const edited = wrapper();
    (edited.workflow as { steps: WorkflowStep[] }).steps.push({
      prompt: "child three",
      _runtime: { stepId: "c3" },
    } as WorkflowStep);
    await writeTrustedRunFile(WorkflowPaths.runFilePath(root, KEY, RUN), {
      ...rootFile,
      steps: [edited],
    });
    assert.notStrictEqual(await ChildRunStore.stamp(root, address1()), before);
    const second = await reader.read(root, ROOT, rootFile);
    assert.strictEqual(second[0].stepCount, 3, "the cached row was dropped");

    // A run.json write.
    const mid = await ChildRunStore.stamp(root, address1());
    const state = await ChildRunStore.readState(root, address1());
    await ChildRunStore.writeState(root, address1(), {
      ...state,
      runtime: { ...state.runtime, currentIndex: 0 },
    });
    assert.notStrictEqual(await ChildRunStore.stamp(root, address1()), mid);
    const third = await reader.read(root, ROOT, rootFile);
    assert.strictEqual(first[0].stepsRun, 2);
    assert.strictEqual(third[0].stepsRun, 0, "the row followed run.json");
  });

  test("a run named as prior context by a joined child's inline step cannot be deleted", async () => {
    await writeRoot([wrapper()]);
    // Another lineage whose joined child's inline step selects KEY/RUN.
    const otherKey = "storage-readers-other" as WorkflowKey;
    const otherRun = "run-2026-09-22T12-00-00-000Z" as RunRef;
    const selecting = wrapper();
    (selecting.workflow as { steps: WorkflowStep[] }).steps[0] = {
      prompt: "uses the other run",
      priorContext: { workflow: KEY, run: RUN },
      _runtime: { stepId: "c1" },
    } as WorkflowStep;
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: otherKey,
      runRef: otherRun,
      steps: [selecting],
    });
    await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: otherKey,
      runRef: otherRun,
      child: LEVEL1,
      wrapper: selecting,
    });
    await assert.rejects(
      new WorkflowLineageRepository().deleteRun(root, KEY, RUN),
      /selected as prior context by another workflow/
    );
  });

  test("a file child's row still reads its own file", async () => {
    await writeRoot([wrapper()]);
    await writeChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: FILE_CHILD,
      state: EXECUTION_STATES.COMPLETED,
    });
    const rootFile = JSON.parse(
      await fs.readFile(WorkflowPaths.runFilePath(root, KEY, RUN), "utf8")
    ) as WorkingFile;
    const rows = await new ChildRunRowReader().read(root, ROOT, rootFile);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].stepCount, 1);
  });

  test("a stale lock whose dead owner ran a joined child settles that child through run.json", async () => {
    await writeRoot([wrapper()]);
    const child = await writeJoined({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
      runtimeById: { c1: { startedAt: 3 } },
    });
    const lockPath = WorkflowLockManager.getLockPath(root, KEY);
    await fs.mkdir(path.dirname(lockPath), { recursive: true });
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey: KEY,
        runRef: RUN,
        runner: RUNNER_IDS.CLI,
        hostInstanceId: "dead",
        executionInstanceId: "dead",
        ownerToken: "dead-owner",
        pid: 999999,
        startedAt: 1,
        lastHeartbeat: Date.now() - 120_000,
        executingChildren: [LEVEL1],
      })
    );

    const result = await WorkflowLockManager.normalizeStaleLocks(root, [KEY]);

    const state = await ChildRunStore.readState(root, address1());
    assert.strictEqual(state.runtime.executionState, EXECUTION_STATES.STOPPED);
    assert.ok(
      state.stepRuntime.c1.completedAt !== undefined,
      "the in-flight step was settled"
    );
    assert.strictEqual(state.runtime.currentIndex, 1);
    assert.deepStrictEqual(result.recoveredRunFiles, [child.statePath]);
    assert.strictEqual(await readWorkflowLock(root, KEY), null);
    await assertNoDerivedCopy(child.dir);
  });

  test("a stale lock still settles a file child through its own file", async () => {
    await writeRoot([wrapper()]);
    const child = await writeChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: FILE_CHILD,
      state: EXECUTION_STATES.RUNNING,
      runFileOnly: true,
    });
    const lockPath = WorkflowLockManager.getLockPath(root, KEY);
    await fs.mkdir(path.dirname(lockPath), { recursive: true });
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey: KEY,
        runRef: RUN,
        runner: RUNNER_IDS.CLI,
        hostInstanceId: "dead",
        executionInstanceId: "dead",
        ownerToken: "dead-owner-2",
        pid: 999999,
        startedAt: 1,
        lastHeartbeat: Date.now() - 120_000,
        executingChildren: [FILE_CHILD],
      })
    );
    const result = await WorkflowLockManager.normalizeStaleLocks(root, [KEY]);
    assert.deepStrictEqual(result.recoveredRunFiles, [child.runFilePath]);
    assert.strictEqual(
      JSON.parse(await fs.readFile(child.runFilePath, "utf8"))._runtime
        .executionState,
      EXECUTION_STATES.STOPPED
    );
  });

  test("the launcher reads a completed joined child's worktree and ran-with from the store", async () => {
    await writeRoot([wrapper()]);
    await writeJoined({
      runtimeById: {
        c1: {
          startedAt: 3,
          completedAt: 4,
          harness: "claude-cli",
          model: "opus",
        },
        c2: {
          startedAt: 5,
          completedAt: 6,
          harness: "claude-cli",
          model: "opus",
        },
      },
    });
    const state = await ChildRunStore.readState(root, address1());
    await ChildRunStore.writeState(root, address1(), {
      ...state,
      runtime: {
        ...state.runtime,
        worktree: {
          schemaVersion: 1,
          mode: WORKTREE_MODES.MANAGED,
          origin: "created",
          branchName: "ctrlyoke/lane/run-1",
          worktreePath: "/tmp/worktree",
          executionRoot: "/tmp/worktree",
          executionCheckoutRoot: "/tmp/worktree",
          sourceCheckoutRoot: "/tmp/source",
          namedWorkspaceRoots: [],
          baseCommit: "abc",
          lifecycleOwner: "ctrlyoke",
          lifecycleState: "settled",
          directoryState: "removed",
          branchState: "present",
          updatedAt: 1,
        } as never,
      },
    });
    const launcher = new SubWorkflowLauncher(() => {
      throw new Error("no instance is created to read a settled child");
    });
    const result = await launcher.readCompletedChild({
      stateRoot: root,
      address: address1(),
    } as never);
    assert.strictEqual(result.worktree?.branchName, "ctrlyoke/lane/run-1");
    assert.deepStrictEqual(result.ranWith, {
      harness: "claude-cli",
      model: "opus",
    });
  });

  test("a bundle with a joined child exports child-state.json, no definition, and imports it back with its follow-up", async () => {
    await writeRoot([wrapper()]);
    // `c2` was appended after the launch: only the child's timeline snapshot
    // (not its `initialDefinition`) records it.
    await writeJoined({
      runtimeById: {
        c1: { startedAt: 3, completedAt: 4 },
        c2: { startedAt: 5, completedAt: 6 },
      },
      followUpStepIds: ["c2"],
      commands: ["child output"],
    });
    await writeChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: FILE_CHILD,
      commands: ["file child output"],
    });
    const bundleDir = path.join(root, "joined.ctrlyokerun");
    const exported = await exportRunBundle({
      stateRoot: root,
      workspaceRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      bundleDir,
      exportedByVersion: "test",
      homeDir: root,
    });
    const entries = async (dir: string) => (await fs.readdir(dir)).sort();
    const childBundle = path.join(
      exported.bundleDir,
      RUN_BUNDLE_FILES.CHILDREN_DIR,
      childSegmentOfInlineSegment("p2"),
      "1"
    );
    const joinedEntries = await entries(childBundle);
    assert.ok(joinedEntries.includes(RUN_BUNDLE_FILES.CHILD_STATE));
    assert.ok(!joinedEntries.includes(RUN_BUNDLE_FILES.RUNTIME));
    assert.ok(!joinedEntries.includes(RUN_BUNDLE_FILES.DEFINITION));
    const fileEntries = await entries(
      path.join(
        exported.bundleDir,
        RUN_BUNDLE_FILES.CHILDREN_DIR,
        FILE_CHILD[0].segment,
        "1"
      )
    );
    assert.ok(fileEntries.includes(RUN_BUNDLE_FILES.RUNTIME));
    assert.ok(!fileEntries.includes(RUN_BUNDLE_FILES.CHILD_STATE));

    const target = path.join(root, "target");
    await fs.mkdir(target, { recursive: true });
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: target,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    const importedRoot = {
      workflowKey: imported.workflowKey,
      runRef: imported.runRef,
    };
    const importedAddress = WorkflowPaths.childAddressOf(
      importedRoot,
      LEVEL1
    ) as ChildRunAddress;
    await assertNoDerivedCopy(
      WorkflowPaths.runAddressDir(target, importedAddress)
    );
    // A settled root imports from its authored definition, which carries no
    // stable step ids (only a continuable run ships its raw run file), so the
    // imported child's wrapper cannot be found again: it reads as an orphan,
    // from its newest id-bearing timeline snapshot joined with the restored
    // state, so the follow-up keeps its step and runtime.
    const joined = await ChildRunStore.readJoined(target, importedAddress);
    assert.strictEqual(joined.orphaned, true);
    assert.strictEqual(joined.trusted, false);
    assert.deepStrictEqual(
      joined.workingFile.steps?.map(
        (step) => (step as { prompt?: string }).prompt
      ),
      ["child one", "child two"]
    );
    assert.strictEqual(joined.workingFile.steps?.[0]._runtime?.completedAt, 4);
    assert.strictEqual(joined.workingFile.steps?.[1]._runtime?.completedAt, 6);
    // A file child imports as its own file, as before.
    const fileAddress = WorkflowPaths.childAddressOf(importedRoot, FILE_CHILD);
    assert.ok(
      (await ChildRunStore.readRunFileForDisplay(target, fileAddress)).steps
    );
  });
});
