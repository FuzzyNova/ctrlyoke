import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { buildChildDefinitionSnapshot } from "../../core/ChildDefinitionBuilder";
import { PromptQueue } from "../../core/PromptQueue";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { ChildRunRowReader } from "../../core/orchestration/ChildRunRowReader";
import {
  ChildManifestUnreadableError,
  ChildRunStore,
} from "../../core/orchestration/ChildRunStore";
import {
  ChildRunStateMissingError,
  withRunWriteLock,
} from "../../core/orchestration/ChildRunStateFile";
import { directContinuationOf } from "../../core/orchestration/ChildRunDirectAction";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  PROMPT_TERMINAL_STATUS,
  STEP_CLAIM_OUTCOMES,
} from "../../types/DashboardConstants";
import {
  TIMELINE_ATTEMPT_KINDS,
  TIMELINE_ATTEMPT_START_REASONS,
  TIMELINE_EVENT_TYPES,
} from "../../types/WorkflowTimelineTypes";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { withFileLock } from "../../utils/FileLockUtils";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { captureLog } from "../helpers/logCapture";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  assertNoDerivedCopy,
  inlineWrapperStep,
  orphanRootWrapper,
  tamperJoinedLaunchRecord,
  writeChildRunFixture,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";

const KEY = "no-derived-copy" as WorkflowKey;
const RUN = "run-2026-12-03T12-00-00-000Z" as RunRef;
const LEVEL1: ChildRunPath = [
  { segment: childSegmentOfInlineSegment("p1"), attempt: 1 },
];
const ROOT = { workflowKey: KEY, runRef: RUN };

/** One AI attempt that reported usage, so recovery has totals to repair. */
async function appendTokenUsage(manifestPath: string): Promise<void> {
  const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
  await new TimelineRecorder().appendEvents(manifestPath, [
    {
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
      timestampMs: 150,
      target,
      runIndex: 0,
      attemptIndex: 0,
      definitionRevision: 1,
      payload: {
        kind: TIMELINE_ATTEMPT_KINDS.AI,
        startReason: TIMELINE_ATTEMPT_START_REASONS.INITIAL,
        prompt: "child one",
      },
    },
    {
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 160,
      target,
      runIndex: 0,
      attemptIndex: 0,
      definitionRevision: 1,
      payload: {
        cliOutput: {
          elapsed: 1,
          isStreaming: false,
          tokens: { prompt: 10, completion: 5, total: 15 },
          structured: {
            events: [],
            metadata: { harness: HARNESS_IDS.CLAUDE_CLI },
          },
        },
      },
    },
  ]);
}

/**
 * Round 18's flip prerequisites: a joined child with **no** derived
 * `workflow.ctrlyoke.json`, which is how 17b leaves it, still claims its steps,
 * reads when untrusted or orphaned, and names the real cause when it cannot.
 */
suite("joined child with no derived copy (17b prerequisites)", () => {
  let root: string;
  const originalHome = process.env.CTRLYOKE_HOME;
  const address = () =>
    WorkflowPaths.childAddressOf(ROOT, LEVEL1) as ChildRunAddress;
  const rootFilePath = () => WorkflowPaths.runFilePath(root, KEY, RUN);
  const promptsOf = (file: WorkingFile) =>
    (file.steps ?? []).map((step) => (step as { prompt?: string }).prompt);

  const wrapper = () =>
    inlineWrapperStep(
      "p1",
      [
        { stepId: "c1", prompt: "child one" },
        { stepId: "c2", prompt: "child two" },
        { stepId: "c3", prompt: "child three" },
      ],
      { startedAt: 1, childRun: { attempt: 1 } }
    );

  async function writeTree(
    options: Partial<Parameters<typeof writeJoinedChildRunFixture>[0]> = {}
  ) {
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      steps: [wrapper()],
      state: EXECUTION_STATES.STOPPED,
    });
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
    root = await fs.mkdtemp(path.join(os.tmpdir(), "child-no-copy-"));
    process.env.CTRLYOKE_HOME = path.join(root, "state-home");
  });
  teardown(async () => {
    if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
    else process.env.CTRLYOKE_HOME = originalHome;
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  test("a step claim reads the join and lands in run.json", async () => {
    await writeTree({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 1,
      runtimeById: { c1: { startedAt: 3, completedAt: 4 } },
    });
    const rootBefore = await fs.readFile(rootFilePath(), "utf8");

    const claim = await RunContinuationService.claimStepAtRun(
      root,
      address(),
      "c2",
      500
    );
    assert.strictEqual(claim.status, STEP_CLAIM_OUTCOMES.CLAIMED);
    assert.strictEqual(claim.stepIndex, 1);
    assert.deepStrictEqual(promptsOf(claim.workingFile!), [
      "child one",
      "child two",
      "child three",
    ]);
    assert.strictEqual(claim.workingFile?.name, undefined);
    const state = await ChildRunStore.readState(root, address());
    assert.strictEqual(state.stepRuntime.c2.startedAt, 500);
    assert.strictEqual(state.stepRuntime.c1.completedAt, 4);
    assert.strictEqual(
      await fs.readFile(rootFilePath(), "utf8"),
      rootBefore,
      "a claim is runtime: the root's wrapper is untouched"
    );

    const again = await RunContinuationService.claimStepAtRun(
      root,
      address(),
      "c2",
      600
    );
    assert.strictEqual(again.status, STEP_CLAIM_OUTCOMES.ALREADY_CLAIMED);
    const done = await RunContinuationService.claimStepAtRun(
      root,
      address(),
      "c1"
    );
    assert.strictEqual(done.status, STEP_CLAIM_OUTCOMES.TERMINAL);
  });

  test("an untrusted launch record reads from its snapshot and run.json, and stays refused", async () => {
    const child = await writeTree({
      currentIndex: 1,
      runtimeById: { c1: { startedAt: 3, completedAt: 4 } },
    });
    await tamperJoinedLaunchRecord(child.manifestPath);

    const joined = await ChildRunStore.readJoined(root, address());
    assert.strictEqual(joined.trusted, false);
    assert.match(joined.reason ?? "", /does not match/);
    assert.deepStrictEqual(promptsOf(joined.workingFile), [
      "child one",
      "child two",
      "child three",
    ]);
    assert.strictEqual(joined.workingFile.steps?.[0]._runtime?.completedAt, 4);
    const shown = await ChildRunStore.readRunFileForDisplay(root, address());
    assert.strictEqual(shown.steps?.length, 3);
    const rows = await new ChildRunRowReader().read(
      root,
      ROOT,
      await readRoot()
    );
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].stepCount, 3);

    await assertRefused(/does not match/);
    await assertNoDerivedCopy(child.dir);
  });

  test("an orphan keeps a follow-up appended after its launch, and stays refused", async () => {
    const child = await writeTree({
      runtimeById: {
        c1: { startedAt: 3, completedAt: 4 },
        c2: { startedAt: 5, completedAt: 6 },
        c3: { startedAt: 7, completedAt: 8 },
      },
      followUpStepIds: ["c3"],
    });
    await orphanRootWrapper(rootFilePath(), 0);

    const joined = await ChildRunStore.readJoined(root, address());
    assert.strictEqual(joined.orphaned, true);
    assert.strictEqual(joined.trusted, false);
    assert.deepStrictEqual(promptsOf(joined.workingFile), [
      "child one",
      "child two",
      "child three",
    ]);
    assert.strictEqual(joined.workingFile.steps?.[2]._runtime?.completedAt, 8);
    const rows = await new ChildRunRowReader().read(
      root,
      ROOT,
      await readRoot()
    );
    assert.strictEqual(rows[0]?.stepCount, 3);

    await assertRefused(/wrapper is missing/);
    await assertNoDerivedCopy(child.dir);
  });

  test("an unreadable manifest or a missing run.json is named, not reported as a missing workflow file", async () => {
    const child = await writeTree();
    const state = await ChildRunStore.readState(root, address());
    await fs.rm(child.statePath);
    for (const read of [
      () => ChildRunStore.readJoined(root, address()),
      () => ChildRunStore.readRunFileForDisplay(root, address()),
      () => ChildRunStore.readRunRuntime(root, address()),
    ])
      await assert.rejects(read, /Child run state is missing: .*run\.json/);

    await fs.writeFile(child.manifestPath, "{ not json", "utf8");
    for (const read of [
      () => ChildRunStore.readJoined(root, address()),
      () => ChildRunStore.readRunFileForDisplay(root, address()),
    ])
      await assert.rejects(
        read,
        (error: unknown) =>
          error instanceof ChildManifestUnreadableError &&
          /manifest is unreadable/.test(error.message)
      );
    // The row is left out rather than failing the parent's view.
    assert.deepStrictEqual(
      await new ChildRunRowReader().read(root, ROOT, await readRoot()),
      []
    );
    await assert.rejects(
      RunContinuationService.claimStepAtRun(root, address(), "c1"),
      /manifest is unreadable/
    );
    // A joined child is the one with a run.json: it is there, and a copy left
    // beside it (as before 17b) is never shown in place of the error.
    await ChildRunStore.writeState(root, address(), state);
    assert.strictEqual(await ChildRunStore.runExists(root, address()), true);
    await fs.writeFile(
      path.join(child.dir, WorkflowPaths.WORKING_FILE_NAME),
      JSON.stringify({ steps: [{ prompt: "stale copy" }] }),
      "utf8"
    );
    await assert.rejects(
      ChildRunStore.readRunFileForDisplay(root, address()),
      /manifest is unreadable/
    );
  });

  test("the stamp sees a same-size rewrite within one mtime", async () => {
    const child = await writeTree({ currentIndex: 1 });
    // A whole-second mtime survives `utimes` exactly; a sub-millisecond one
    // would change the old stamp on its own and prove nothing.
    const pinnedSeconds = 1_800_000_000;
    await fs.utimes(child.statePath, pinnedSeconds, pinnedSeconds);
    const before = await fs.stat(child.statePath);
    const stamp = await ChildRunStore.stamp(root, address());
    const content = await fs.readFile(child.statePath, "utf8");
    const rewritten = content.replace('"currentIndex": 1', '"currentIndex": 2');
    assert.notStrictEqual(rewritten, content);
    assert.strictEqual(rewritten.length, content.length);
    await fs.writeFile(child.statePath, rewritten, "utf8");
    await fs.utimes(child.statePath, pinnedSeconds, pinnedSeconds);
    const after = await fs.stat(child.statePath);
    assert.strictEqual(after.size, before.size);
    assert.strictEqual(after.mtimeMs, before.mtimeMs);
    assert.notStrictEqual(await ChildRunStore.stamp(root, address()), stamp);
  });

  test("a join never shares objects with the cached chain", async () => {
    await writeTree({ currentIndex: 1 });
    const first = await ChildRunStore.readJoined(root, address());
    // c2 and c3 have no recorded runtime, so the join used to hand back the
    // cached step objects themselves.
    (first.workingFile.steps![2] as { prompt?: string }).prompt = "mutated";
    first.workingFile.steps!.push({ prompt: "extra" } as WorkflowStep);
    const second = await ChildRunStore.readJoined(root, address());
    assert.deepStrictEqual(promptsOf(second.workingFile), [
      "child one",
      "child two",
      "child three",
    ]);
  });

  test("settling a dead owner's child adds no entry for an unstarted step", async () => {
    await writeTree({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 1,
      runtimeById: {
        c1: { startedAt: 3, completedAt: 4 },
        c2: { startedAt: 5 },
      },
    });
    assert.strictEqual(
      await ChildRunStore.settleInterruptedState(root, address()),
      true
    );
    const state = await ChildRunStore.readState(root, address());
    assert.deepStrictEqual(Object.keys(state.stepRuntime), ["c1", "c2"]);
    assert.strictEqual(
      state.stepRuntime.c2.terminalStatus,
      PROMPT_TERMINAL_STATUS.CANCELLED
    );
    assert.strictEqual(state.runtime.currentIndex, 2);
    assert.strictEqual(state.runtime.executionState, EXECUTION_STATES.STOPPED);
  });

  test("settling without a join keeps run.json's order and its currentIndex", async () => {
    // c2 is in flight while c1, before it, never started (a parallel group).
    await writeTree({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
      runtimeById: { c2: { startedAt: 5 } },
    });
    // Without the root no step's position can be known.
    await fs.rm(rootFilePath());
    const state = await ChildRunStore.settledState(
      root,
      address(),
      await ChildRunStore.readState(root, address())
    );
    assert.deepStrictEqual(Object.keys(state.stepRuntime), ["c2"]);
    assert.strictEqual(
      state.stepRuntime.c2.terminalStatus,
      PROMPT_TERMINAL_STATUS.CANCELLED
    );
    assert.strictEqual(state.runtime.currentIndex, 0);
    assert.strictEqual(state.runtime.executionState, EXECUTION_STATES.STOPPED);
  });

  test("token totals are repaired under the run.json lock", async () => {
    const child = await writeTree({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 1,
    });
    await appendTokenUsage(child.manifestPath);
    const manager = new OutputHistoryManager(root);
    let repair: Promise<void> | undefined;
    await withFileLock(child.statePath, async () => {
      repair = manager.recoverInterruptedRunAt(address(), 3);
      // Let the repair reach the state before this writer changes it.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const state = await ChildRunStore.readState(root, address());
      await ChildRunStore.writeState(
        root,
        address(),
        { ...state, runtime: { ...state.runtime, currentIndex: 2 } },
        { skipLock: true }
      );
    });
    await repair;
    const state = await ChildRunStore.readState(root, address());
    assert.strictEqual(
      state.runtime.tokenTotals?.total,
      15,
      "the totals were repaired"
    );
    assert.strictEqual(
      state.runtime.currentIndex,
      2,
      "the concurrent state write was kept"
    );
  });

  test("a write aimed at a joined child's missing run.json refuses and changes nothing", async () => {
    const child = await writeTree({ currentIndex: 1 });
    const copyPath = WorkflowPaths.runAddressFilePath(root, address());
    const anchorPath =
      WorkflowPaths.childDefinitionAnchorLayout(copyPath)!.anchorPath;
    const anchorBefore = await fs.readFile(anchorPath, "utf8");
    await fs.rm(child.statePath);

    // Every queue write goes through `writeWorkingFileAtomic`; a joined
    // child's queue is addressed by its `run.json`.
    await assert.rejects(
      WorkingFileManager.writeWorkingFileAtomic(child.statePath, {
        steps: [{ prompt: "child one" }],
        definitionRevision: 1,
      } as WorkingFile),
      (error: unknown) =>
        error instanceof ChildRunStateMissingError &&
        error.message.includes(child.statePath)
    );
    await assert.rejects(
      withRunWriteLock(child.statePath, async () => undefined),
      ChildRunStateMissingError
    );
    await assert.rejects(fs.access(child.statePath), { code: "ENOENT" });
    assert.strictEqual(await fs.readFile(anchorPath, "utf8"), anchorBefore);
    await assert.rejects(
      fs.access(path.join(child.dir, WorkflowPaths.WORKING_FILE_NAME)),
      { code: "ENOENT" },
      "no copy appears either"
    );
  });

  test("a file child whose manifest is unreadable still claims from its own run file", async () => {
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      state: EXECUTION_STATES.STOPPED,
    });
    const fileChild = await writeChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: LEVEL1,
      state: EXECUTION_STATES.STOPPED,
    });
    await writeTrustedRunFile(fileChild.runFilePath, {
      steps: [{ prompt: "file child", _runtime: { stepId: "f1" } }],
      startedAt: 100,
      definitionRevision: 1,
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.STOPPED },
    });
    await fs.writeFile(fileChild.manifestPath!, "{ not json", "utf8");
    await assert.rejects(
      ChildRunStore.isJoined(root, address()),
      ChildManifestUnreadableError
    );

    const claim = await RunContinuationService.claimStepAtRun(
      root,
      address(),
      "f1",
      700
    );
    assert.strictEqual(claim.status, STEP_CLAIM_OUTCOMES.CLAIMED);
    const written = JSON.parse(
      await fs.readFile(fileChild.runFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(written.steps?.[0]._runtime?.startedAt, 700);
    await assert.rejects(
      fs.access(
        path.join(fileChild.dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME)
      ),
      { code: "ENOENT" },
      "a file child gains no run.json"
    );
  });

  test("token repair for a file child takes no run.json lock", async () => {
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      state: EXECUTION_STATES.STOPPED,
    });
    const fileChild = await writeChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: LEVEL1,
      state: EXECUTION_STATES.STOPPED,
    });
    await appendTokenUsage(fileChild.manifestPath!);

    // A file child has no run.json, so a lock held on that path must not
    // stand in the way of its repair.
    let finished = false;
    let repair: Promise<void> | undefined;
    await withFileLock(
      path.join(fileChild.dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME),
      async () => {
        repair = new OutputHistoryManager(root).recoverInterruptedRunAt(
          address(),
          1
        );
        finished = await Promise.race([
          repair.then(() => true),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 5_000)
          ),
        ]);
      }
    );
    await repair;
    assert.strictEqual(finished, true, "the repair waited on a run.json lock");
    const repaired = JSON.parse(
      await fs.readFile(fileChild.runFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(repaired._runtime?.tokenTotals?.total, 15);
  });

  test("token repair of a joined child names a missing or unparsable run.json, not the copy it never had", async () => {
    const child = await writeTree({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 1,
    });
    await appendTokenUsage(child.manifestPath);
    const repairWarning = async () => {
      const log = captureLog();
      try {
        await new OutputHistoryManager(root).recoverInterruptedRunAt(
          address(),
          3
        );
      } finally {
        log.restore();
      }
      const warning = log.lines.find((line) =>
        line.message.includes("failed to repair working-file token totals")
      );
      assert.ok(warning, log.lines.map((line) => line.message).join("\n"));
      assert.doesNotMatch(warning.message, /ENOENT|workflow\.ctrlyoke\.json/);
      return warning.message;
    };

    await fs.writeFile(child.statePath, "{ not json", "utf8");
    assert.match(await repairWarning(), /JSON/);
    await fs.rm(child.statePath);
    assert.match(await repairWarning(), /Child run state is missing/);
  });

  test("an orphan's snapshot is scanned once per timeline state, and an append is seen", async () => {
    const child = await writeTree({
      runtimeById: {
        c1: { startedAt: 3, completedAt: 4 },
        c2: { startedAt: 5, completedAt: 6 },
        c3: { startedAt: 7, completedAt: 8 },
      },
      followUpStepIds: ["c3"],
    });
    await orphanRootWrapper(rootFilePath(), 0);
    const streamed: string[] = [];
    const original = TimelineRecorder.prototype.streamEvents;
    TimelineRecorder.prototype.streamEvents = function (manifestPath: string) {
      streamed.push(manifestPath);
      return original.call(this, manifestPath);
    };
    try {
      const first = await ChildRunStore.readJoined(root, address());
      await ChildRunStore.readRunFileForDisplay(root, address());
      await ChildRunStore.readJoined(root, address());
      assert.strictEqual(
        streamed.filter((entry) => entry === child.manifestPath).length,
        1,
        "an unchanged timeline is streamed once"
      );
      assert.strictEqual(first.workingFile.steps?.length, 3);

      // A cached snapshot is not shared: a caller's edit never reaches the next read.
      (first.workingFile.steps![0] as { prompt?: string }).prompt = "mutated";
      const again = await ChildRunStore.readJoined(root, address());
      assert.strictEqual(promptsOf(again.workingFile)[0], "child one");

      // A later snapshot lands in the timeline: the stamp moves, so it is rescanned.
      await new TimelineRecorder().commitDefinitionRevisionIfNewer(
        child.manifestPath,
        3,
        buildChildDefinitionSnapshot("child", {
          ...first.workingFile,
          steps: [
            ...again.workingFile.steps!,
            {
              prompt: "child four",
              _runtime: { stepId: "c4" },
            } as WorkflowStep,
          ],
        }),
        900
      );
      const rescanned = await ChildRunStore.readJoined(root, address());
      assert.deepStrictEqual(promptsOf(rescanned.workingFile).slice(-1), [
        "child four",
      ]);
      assert.strictEqual(
        streamed.filter((entry) => entry === child.manifestPath).length,
        2
      );
    } finally {
      TimelineRecorder.prototype.streamEvents = original;
    }
  });

  async function readRoot(): Promise<WorkingFile> {
    return JSON.parse(await fs.readFile(rootFilePath(), "utf8")) as WorkingFile;
  }

  /** Execution (the engine's load, a step claim) and mutation both refuse. */
  async function assertRefused(reason: RegExp): Promise<void> {
    // Validating a direct continue reads the state from run.json, not the
    // copy: the completed child is refused for having no pending work.
    await assert.rejects(
      RunContinuationService.validateContinuationTarget(
        root,
        directContinuationOf(address())
      ),
      /no pending work to continue/
    );
    const queue = new PromptQueue();
    queue.setWorkingFileWorkspaceRoot(root);
    await assert.rejects(
      queue.readWorkingFile(WorkflowPaths.runAddressFilePath(root, address())),
      reason
    );
    await assert.rejects(
      RunContinuationService.claimStepAtRun(root, address(), "c2"),
      reason
    );
    await assert.rejects(
      RunContinuationService.appendStepsToRun(
        root,
        address(),
        [{ prompt: "more" } as WorkflowStep],
        (await ChildRunStore.readRunFileForDisplay(root, address()))
          .definitionRevision ?? 1,
        100
      ),
      reason
    );
  }
});
