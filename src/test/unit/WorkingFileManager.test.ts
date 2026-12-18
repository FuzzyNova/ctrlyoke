import {
  captureRunSettingsSnapshot,
  LIVE_SETTINGS_SOURCE,
} from "../../core/orchestration/SettingsDefaultsSources";
import {
  ChildRunStore,
  resolveChildLaunch,
} from "../../core/orchestration/ChildRunStore";
import {
  parseChildRunSegment,
  stepMatchesChildSegment,
} from "../../utils/ChildRunSelector";
import type { ChildRunLaunchTarget } from "../../types/SubWorkflowTypes";
import * as assert from "assert";
import { executionRuntime } from "../helpers/stepAssertions";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, afterEach } from "mocha";
import { deleteChildRunAttempt } from "../../core/orchestration/ChildRunDeleter";
import {
  assertNoDerivedCopy,
  inlineWrapperStep,
  writeChildRunFixture,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
  runAddressFilePath,
} from "../helpers/childRunTree";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { removeTempDir } from "../helpers/tempWorkspace";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import {
  readInlineIdentities,
  stripInlineIdentities,
} from "../../core/InlineIdentity";
import { resolveInlinePath } from "../../core/InlineProjection";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type { IWorkingFileQueueAccess } from "../../core/WorkingFileManager";
import { PromptQueue } from "../../core/PromptQueue";
import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { sanitizeClipboardWorkflowStep } from "../../core/WorkflowStepSanitizer";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type {
  PromptFile,
  PromptRuntimeMetadata,
  PromptStep,
  RunRef,
  StepPreset,
  SubWorkflowStep,
  WorkingFile,
  WorkingFileWorktreeRuntime,
  WorkflowKey,
  WorkflowStep,
  WorkflowTokenTotals,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  PERMISSION_MODES,
  RUN_DEFINITION_INTEGRITY,
  STEP_STATUS,
  STEP_TYPES,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  clearRunSummaryCache,
  runSummaryCacheSize,
  stampRunFiles,
  storeRunSummary,
} from "../../core/orchestration/RunSummaryCache";
import type { RunSummaryRecord } from "../../core/orchestration/OutputHistoryManager";
import {
  CURRENT_SCHEMA_VERSIONS,
  isNewerSchemaError,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import type {
  ChildRunLaunchContext,
  SubWorkflowParentLink,
} from "../../types/SubWorkflowTypes";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import {
  anchorRunDefinitionOnDisk,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";

// ─── Minimal mock for IWorkingFileQueueAccess ────────────────────────────────

function makeMockAccess(
  workingFilePath?: string,
  finalStepStepRuntime?: PromptRuntimeMetadata
): IWorkingFileQueueAccess {
  let definitionRevision = 1;
  return {
    getWorkingFilePath: () => workingFilePath,
    getSteps: () => [],
    getCurrentIndex: () => 0,
    getStatus: () => EXECUTION_STATES.IDLE,
    getRuntimeState: () => ({
      status: EXECUTION_STATES.IDLE,
      stopped: false,
      totalPausedDuration: 0,
    }),
    getWorkflowName: () => undefined,
    mergeDiskSteps: () => [],
    emitStateChange: () => {
      /* no-op */
    },
    getFinalStepRuntime: () => undefined,
    getFinalStepExecutionMetadata: () => finalStepStepRuntime,
    updateWorkflowProperty: () => {
      /* no-op */
    },
    getDefinitionRevision: () => definitionRevision,
    setDefinitionRevision: (revision: number) => {
      definitionRevision = revision;
    },
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Asserts the file at `filePath` verifies, and that its anchor covers its
 * settings snapshot: an outside edit of the snapshot is caught. The file is
 * put back afterwards.
 */
async function assertSettingsSnapshotAnchored(filePath: string): Promise<void> {
  const bytes = await fs.readFile(filePath, "utf-8");
  assert.strictEqual(
    (await verifyRunDefinitionFile(filePath))?.verdict.status,
    RUN_DEFINITION_INTEGRITY.TRUSTED,
    "the write anchored the file it wrote"
  );
  const tampered = JSON.parse(bytes) as WorkingFile;
  assert.ok(tampered._runtime?.settingsSnapshot, "the file holds a snapshot");
  tampered._runtime.settingsSnapshot.deniedTools = ["tampered"];
  tampered._runtime.settingsSnapshot.toolPermissionMode =
    PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL;
  await fs.writeFile(filePath, JSON.stringify(tampered), "utf-8");
  assert.strictEqual(
    (await verifyRunDefinitionFile(filePath))?.verdict.status,
    RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE,
    "an outside edit of the snapshot is caught"
  );
  await fs.writeFile(filePath, bytes, "utf-8");
}

async function writeTempJson(filePath: string, data: unknown): Promise<void> {
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
}

function makeMinimalWorkingFile(): WorkingFile {
  return {
    startedAt: Date.now(),
    definitionRevision: 1,
    steps: [{ prompt: "do the thing" }],
    _runtime: {
      currentIndex: 0,
      executionState: EXECUTION_STATES.IDLE,
    },
  };
}

function makeWorktreeRuntime(): WorkingFileWorktreeRuntime {
  const worktreeRoot = path.join(os.tmpdir(), "named-worktree");
  return {
    schemaVersion: 1,
    mode: "named",
    origin: "discovered",
    branchName: "feature/runtime",
    worktreePath: worktreeRoot,
    executionRoot: worktreeRoot,
    executionCheckoutRoot: worktreeRoot,
    sourceCheckoutRoot: path.join(os.tmpdir(), "source-checkout"),
    namedWorkspaceRoots: [{ name: "root", fsPath: worktreeRoot }],
    baseCommit: "abc123",
    lifecycleOwner: "user",
    lifecycleState: "ready",
    setupOutcome: "succeeded",
    directoryState: "present",
    branchState: "present",
    updatedAt: 100,
  };
}

/** Stage a real joined launch, so publication tests exercise the production format. */
async function stageTestChild(root: string, target: ChildRunLaunchTarget) {
  const file = await ChildRunStore.readRunFileForDisplay(root, target.parent);
  const parsed = parseChildRunSegment(target.segment);
  let wrapper = (
    parsed?.pass !== undefined
      ? file.finalStep
      : file.steps?.find(
          (step) =>
            step._runtime?.stepId &&
            stepMatchesChildSegment(step._runtime.stepId, target.segment)
        )
  ) as SubWorkflowStep | undefined;
  if (!wrapper || typeof wrapper.workflow === "string") {
    wrapper = inlineWrapperStep(
      parsed?.pass !== undefined
        ? "final"
        : (wrapper?._runtime?.stepId ?? target.segment),
      [{ stepId: "c1", prompt: "child" }],
      { ...wrapper?._runtime }
    );
    if (parsed?.pass !== undefined) file.finalStep = wrapper;
    else file.steps = [wrapper];
    await writeTrustedRunFile(
      WorkflowPaths.runFilePath(
        root,
        target.parent.workflowKey,
        target.parent.runRef
      ),
      file
    );
  }
  const built = resolveChildLaunch(
    { wrapper, inherited: {}, displayName: "child" },
    {},
    LIVE_SETTINGS_SOURCE
  );
  const stagePath = await new WorkingFileManager(
    makeMockAccess()
  ).stageChildRunLaunch(root, target);
  const manager = new WorkingFileManager(makeMockAccess(stagePath));
  return {
    promote: () =>
      manager.promoteChildRun(
        root,
        target,
        Date.now(),
        { definitionInputs: built.inputs },
        built.definition
      ),
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────
suite("WorkingFileManager", () => {
  const tempPaths: string[] = [];

  function tempFile(name?: string): string {
    const p = path.join(
      os.tmpdir(),
      `cy-wfm-${name ?? Date.now()}-${Math.random().toString(36).slice(2)}.json`
    );
    tempPaths.push(p);
    return p;
  }

  afterEach(async () => {
    for (const p of tempPaths.splice(0)) {
      try {
        await fs.unlink(p);
      } catch {
        // best-effort cleanup
      }
    }
  });

  test("child publication under a joined parent allocates its attempt from the parent's run.json records", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cy-joined-parent-"));
    const originalHome = process.env.CTRLYOKE_HOME;
    process.env.CTRLYOKE_HOME = path.join(root, "state-home");
    try {
      const workflowKey = "joined-parent" as WorkflowKey;
      const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
      const inner = inlineWrapperStep(
        "c2",
        [{ stepId: "g1", prompt: "grand" }],
        { startedAt: 2, childRun: { attempt: 4 } }
      );
      const wrapper = inlineWrapperStep("p2", [inner], {
        startedAt: 1,
        childRun: { attempt: 1 },
      });
      await writeRootRunFixture({
        stateRoot: root,
        workflowKey,
        runRef,
        steps: [wrapper],
        state: EXECUTION_STATES.RUNNING,
      });
      const first = [
        { segment: childSegmentOfInlineSegment("p2"), attempt: 1 },
      ];
      const written = await writeJoinedChildRunFixture({
        stateRoot: root,
        workflowKey,
        runRef,
        child: first,
        wrapper,
        state: EXECUTION_STATES.RUNNING,
        currentIndex: 0,
        runtimeById: { c2: { startedAt: 2, childRun: { attempt: 4 } } },
      });
      await assertNoDerivedCopy(written.dir);
      const parent = WorkflowPaths.childAddressOf(
        { workflowKey, runRef },
        first
      );
      const target = { parent, segment: childSegmentOfInlineSegment("c2") };
      const published = await (await stageTestChild(root, target)).promote();
      // No attempt directory exists; the parent's recorded `childRun` (4) says
      // the next one is 5, and that record lives only in the parent's run.json.
      assert.strictEqual(published.address.child[1].attempt, 5);
    } finally {
      if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
      else process.env.CTRLYOKE_HOME = originalHome;
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("child publication allocates distinct attempts and does not reuse a settled one", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cy-child-attempt-"));
    try {
      const parent = {
        workflowKey: "parent" as WorkflowKey,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      };
      const target = { parent, segment: "p1" };
      const dir = WorkflowPaths.runAddressDir(root, parent);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        runAddressFilePath(root, parent),
        JSON.stringify(makeMinimalWorkingFile())
      );
      await new TimelineRecorder().initializeRunAt(
        dir,
        parent.workflowKey,
        1,
        Date.now(),
        EXECUTION_STATES.RUNNING
      );
      const stage = () => stageTestChild(root, target);
      const first = await stage();
      const second = await stage();
      const published = await Promise.all([first.promote(), second.promote()]);
      assert.deepStrictEqual(
        published.map((value) => value.address.child[0].attempt).sort(),
        [1, 2]
      );
      await fs.rm(
        WorkflowPaths.runAddressDir(
          root,
          published.find((value) => value.address.child[0].attempt === 2)!
            .address
        ),
        { recursive: true }
      );
      await fs.appendFile(
        path.join(dir, "events.jsonl"),
        `{ "eventType": ${JSON.stringify(TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED)}, bad }\n` +
          JSON.stringify({
            eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
            payload: { child: { segment: "p1", attempt: 2 } },
          }) +
          "\n"
      );
      const next = await (await stage()).promote();
      assert.strictEqual(next.address.child[0].attempt, 3);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("allocates attempt 3 after deleting recorded attempt 2", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-child-delete-allocate-")
    );
    try {
      const parent = {
        workflowKey: "parent" as WorkflowKey,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      };
      const stepId = "12345678-1234-0000-0000-000000000001";
      const target = { parent, segment: "123456781234" };
      const dir = WorkflowPaths.runAddressDir(root, parent);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        runAddressFilePath(root, parent),
        JSON.stringify({
          ...makeMinimalWorkingFile(),
          steps: [
            {
              type: STEP_TYPES.WORKFLOW,
              workflow: "child.yaml",
              _runtime: { stepId, childRun: { attempt: 2 } },
            },
          ],
        })
      );
      await new TimelineRecorder().initializeRunAt(
        dir,
        parent.workflowKey,
        1,
        Date.now(),
        EXECUTION_STATES.COMPLETED
      );
      for (const attempt of [1, 2])
        await writeChildRunFixture({
          stateRoot: root,
          ...parent,
          child: [{ segment: target.segment, attempt }],
        });
      await deleteChildRunAttempt(
        { stateRoot: root, isTreeExecuting: async () => false },
        { ...parent, child: [{ segment: target.segment, attempt: 2 }] }
      );
      const result = await (await stageTestChild(root, target)).promote();
      assert.strictEqual(result.address.child[0].attempt, 3);
    } finally {
      await removeTempDir(root);
    }
  });

  test("child publication advances attempts recorded only in the parent", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cy-child-record-"));
    try {
      const parent = {
        workflowKey: "parent" as WorkflowKey,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      };
      const dir = WorkflowPaths.runAddressDir(root, parent);
      await fs.mkdir(dir, { recursive: true });
      const stepId = "12345678-1234-0000-0000-000000000001";
      const parentFile = {
        ...makeMinimalWorkingFile(),
        steps: [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: "child.yaml",
            _runtime: { stepId, childRun: { attempt: 4 } },
          },
        ],
        finalStep: {
          type: STEP_TYPES.WORKFLOW,
          workflow: "child.yaml",
          _runtime: { childRunsByPass: { 2: { attempt: 6 } } },
        },
      };
      await fs.writeFile(
        runAddressFilePath(root, parent),
        JSON.stringify(parentFile)
      );
      await new TimelineRecorder().initializeRunAt(
        dir,
        parent.workflowKey,
        1,
        Date.now(),
        EXECUTION_STATES.RUNNING
      );
      for (const [segment, expected] of [
        ["123456781234", 5],
        ["final-2", 7],
      ] as const) {
        const target = { parent, segment };
        const result = await (await stageTestChild(root, target)).promote();
        assert.strictEqual(result.address.child[0].attempt, expected);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("child publication refuses a corrupt root manifest", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cy-child-corrupt-"));
    try {
      const parent = {
        workflowKey: "parent" as WorkflowKey,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      };
      const target = { parent, segment: "p1" };
      const dir = WorkflowPaths.runAddressDir(root, parent);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        WorkflowPaths.runAddressManifestPath(root, parent),
        "{}"
      );
      const file = await new WorkingFileManager(
        makeMockAccess()
      ).stageChildRunLaunch(root, target);
      await assert.rejects(
        new WorkingFileManager(makeMockAccess(file)).promoteChildRun(
          root,
          target,
          Date.now(),
          {
            definitionInputs: resolveChildLaunch(
              {
                wrapper: inlineWrapperStep("p1", [
                  { stepId: "c1", prompt: "child" },
                ]),
                inherited: {},
                displayName: "child",
              },
              {},
              LIVE_SETTINGS_SOURCE
            ).inputs,
          },
          { steps: [{ prompt: "child" }] }
        ),
        /root run manifest is unreadable or invalid/
      );
      assert.deepStrictEqual(
        await WorkflowPaths.listChildAttempts(dir, target.segment),
        []
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("publishes a promoted run only after all three run artifacts exist", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-staged-run-")
    );
    try {
      const repository = new WorkflowLineageRepository();
      const lineage = await repository.createLineage(
        workspaceRoot,
        "staged-run",
        "Staged run"
      );
      const allocation = await repository.allocateRun(
        workspaceRoot,
        lineage.workflowKey
      );

      await assert.rejects(fs.access(allocation.runDir));
      await fs.writeFile(allocation.stagingRunFilePath, "{}");
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "manifest.json"),
        "{}"
      );
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "events.jsonl"),
        ""
      );
      await repository.finalizeAllocatedRun(
        workspaceRoot,
        lineage.workflowKey,
        allocation
      );

      await Promise.all([
        fs.access(allocation.runFilePath),
        fs.access(path.join(allocation.runDir, "manifest.json")),
        fs.access(path.join(allocation.runDir, "events.jsonl")),
      ]);
      const descriptor = await repository.readDescriptor(
        workspaceRoot,
        lineage.workflowKey
      );
      assert.strictEqual(descriptor.latestRunRef, allocation.runRef);
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("readWorkingFile", () => {
    test("parses valid JSON and returns WorkingFile structure", async () => {
      const manager = new WorkingFileManager(makeMockAccess());
      const workingFile = makeMinimalWorkingFile();
      const filePath = tempFile("valid");
      await writeTempJson(filePath, workingFile);

      const result = await manager.readWorkingFile(filePath);
      assert.strictEqual(result.startedAt, workingFile.startedAt);
      assert.strictEqual(result.steps!.length, 1);
      assert.strictEqual(
        (result.steps![0] as PromptStep).prompt,
        "do the thing"
      );
    });

    test("rejects for a non-existent file path", async () => {
      const manager = new WorkingFileManager(makeMockAccess());
      const missing = path.join(os.tmpdir(), `cy-no-such-${Date.now()}.json`);
      await assert.rejects(
        () => manager.readWorkingFile(missing),
        /failed to read working file/i
      );
    });

    test("rejects for a file containing invalid JSON", async () => {
      const manager = new WorkingFileManager(makeMockAccess());
      const filePath = tempFile("invalid");
      await fs.writeFile(filePath, "{ this is: not valid JSON }", "utf-8");
      await assert.rejects(
        () => manager.readWorkingFile(filePath),
        /failed to read working file/i
      );
    });

    test("returns all prompt items from the file", async () => {
      const manager = new WorkingFileManager(makeMockAccess());
      const wf: WorkingFile = {
        ...makeMinimalWorkingFile(),
        steps: [
          { prompt: "step one" },
          { prompt: "step two" },
          { prompt: "step three" },
        ],
      };
      const filePath = tempFile("multi");
      await writeTempJson(filePath, wf);

      const result = await manager.readWorkingFile(filePath);
      assert.strictEqual(result.steps!.length, 3);
      assert.strictEqual((result.steps![2] as PromptStep).prompt, "step three");
    });

    test("preserves _runtime section", async () => {
      const manager = new WorkingFileManager(makeMockAccess());
      const wf: WorkingFile = {
        ...makeMinimalWorkingFile(),
        _runtime: {
          currentIndex: 2,
          executionState: EXECUTION_STATES.RUNNING,
        },
      };
      const filePath = tempFile("runtime");
      await writeTempJson(filePath, wf);

      const result = await manager.readWorkingFile(filePath);
      assert.strictEqual(result._runtime!.currentIndex, 2);
      assert.strictEqual(
        result._runtime!.executionState,
        EXECUTION_STATES.RUNNING
      );
    });
  });

  test("persists finalStep per-step runtime without replacing its definition", async () => {
    const workingFilePath = tempFile("final-step-runtime");
    const workingFile = makeMinimalWorkingFile();
    workingFile.finalStep = {
      prompt: "disk-authoritative final prompt",
      model: "gpt-5.4-mini",
    };
    await writeTempJson(workingFilePath, workingFile);

    const finalStepRuntime: PromptRuntimeMetadata = {
      startedAt: 123,
      harness: "codex-cli",
      model: "gpt-5.4-mini",
      sessionId: "final-session-id",
    };
    const manager = new WorkingFileManager(
      makeMockAccess(workingFilePath, finalStepRuntime)
    );

    await manager.updateWorkingFile();

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf-8")
    ) as WorkingFile;
    assert.deepStrictEqual(persisted.finalStep, {
      prompt: "disk-authoritative final prompt",
      model: "gpt-5.4-mini",
      _runtime: finalStepRuntime,
    });
  });

  test("preserves unknown runtime metadata and refuses newer run files", async () => {
    const workingFilePath = tempFile("newer-runtime");
    const newerFile = makeMinimalWorkingFile();
    newerFile._runtime = {
      ...newerFile._runtime,
      schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_FILE] + 1,
      executionState: EXECUTION_STATES.RUNNING,
      futureField: "keep me",
    } as typeof newerFile._runtime;
    const initialBytes = JSON.stringify(newerFile, null, 2);
    await fs.writeFile(workingFilePath, initialBytes, "utf8");

    const queue = new PromptQueue();
    await queue.restoreFromWorkingFile(workingFilePath, true);
    assert.strictEqual(
      await fs.readFile(workingFilePath, "utf8"),
      initialBytes
    );
    await assert.rejects(queue.updateWorkingFile(), isNewerSchemaError);
    assert.strictEqual(
      await fs.readFile(workingFilePath, "utf8"),
      initialBytes
    );
  });

  test("does not rewrite an active run held by a live runner lock", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-live-run-restore-")
    );
    try {
      const workflowKey = "live-run-restore" as WorkflowKey;
      const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      const workingFile = makeMinimalWorkingFile();
      workingFile._runtime = {
        ...workingFile._runtime,
        currentIndex: 0,
        executionState: EXECUTION_STATES.RUNNING,
      };
      await writeTrustedRunFile(runFilePath, workingFile);
      const lockPath = WorkflowPaths.runnerLockPath(workspaceRoot, workflowKey);
      await fs.mkdir(path.dirname(lockPath), { recursive: true });
      await fs.writeFile(
        lockPath,
        JSON.stringify({
          schemaVersion: 2,
          workflowKey,
          runRef,
          runner: "cli",
          pid: process.pid,
          hostInstanceId: "restore-test-host",
          executionInstanceId: "restore-test-execution",
          ownerToken: "restore-test-owner",
          startedAt: Date.now(),
          lastHeartbeat: Date.now(),
        })
      );
      const initialBytes = await fs.readFile(runFilePath, "utf8");
      const queue = new PromptQueue();
      queue.setWorkingFileWorkspaceRoot(workspaceRoot);

      await queue.restoreFromWorkingFile(runFilePath, true);

      assert.strictEqual(await fs.readFile(runFilePath, "utf8"), initialBytes);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.RUNNING);
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("forces a run with no live lock to STOPPED and settles its claim", async () => {
    const workingFilePath = tempFile("orphaned-running-restore");
    const workingFile = makeMinimalWorkingFile();
    workingFile._runtime = {
      ...workingFile._runtime,
      currentIndex: 0,
      executionState: EXECUTION_STATES.RUNNING,
    };
    workingFile.steps![0]._runtime = { startedAt: 1, stepId: "step-1" };
    await writeTempJson(workingFilePath, workingFile);

    const queue = new PromptQueue();
    await queue.restoreFromWorkingFile(workingFilePath, true);

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(
      persisted._runtime?.executionState,
      EXECUTION_STATES.STOPPED
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.STOPPED);
  });

  test("preserves non-queue runtime fields and clears absent queue fields", async () => {
    const workingFilePath = tempFile("runtime-field-preservation");
    const workingFile = makeMinimalWorkingFile();
    workingFile._runtime = {
      ...workingFile._runtime,
      worktreeNotice: "Worktree setup needs attention",
      importedFrom: { sourceRoot: "source-run" } as NonNullable<
        NonNullable<WorkingFile["_runtime"]>["importedFrom"]
      >,
      finalStep: {
        phase: "queue",
        loopCount: 1,
        status: STEP_STATUS.COMPLETED,
      },
      activeParallelGroup: { groupId: "group-1", admission: "accepting" },
      pendingRewind: { fromStepIndex: 0, baseDefinitionRevision: 1 },
    } as typeof workingFile._runtime;
    await writeTempJson(workingFilePath, workingFile);

    const access = makeMockAccess(workingFilePath);
    const manager = new WorkingFileManager(access);
    await manager.updateWorkingFile();
    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf8")
    ) as WorkingFile;

    assert.strictEqual(
      persisted._runtime?.worktreeNotice,
      "Worktree setup needs attention"
    );
    assert.deepStrictEqual(persisted._runtime?.importedFrom, {
      sourceRoot: "source-run",
    });
    assert.strictEqual(persisted._runtime?.finalStep, undefined);
    assert.strictEqual(persisted._runtime?.activeParallelGroup, undefined);
    assert.strictEqual(persisted._runtime?.pendingRewind, undefined);
  });

  test("persists the structured run stop reason in workflow runtime metadata", async () => {
    const workingFilePath = tempFile("guardrail-stop-reason");
    await writeTempJson(workingFilePath, makeMinimalWorkingFile());
    const stopReason = {
      code: "workflow-time-limit" as const,
      threshold: 120,
      observed: 121,
      unit: "seconds" as const,
      message: "Workflow time limit reached",
    };
    const access = makeMockAccess(workingFilePath);
    access.getRuntimeState = () => ({
      status: EXECUTION_STATES.ERROR,
      stopped: false,
      totalPausedDuration: 0,
      stopReason,
    });
    const manager = new WorkingFileManager(access);

    await manager.updateWorkingFile();

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf8")
    ) as WorkingFile;
    assert.deepStrictEqual(persisted._runtime?.stopReason, stopReason);
  });

  test("persists the pause reason and restores it on rehydrate; older files load without one", async () => {
    const workingFilePath = tempFile("pause-reason");
    await writeTempJson(workingFilePath, makeMinimalWorkingFile());
    const pauseReason = {
      code: "usage-guard" as const,
      harnessId: "claude-cli",
      windowLabel: "5 hour",
      percentUsed: 93,
      threshold: 90,
      resetAt: 1_000,
      resumeAt: 61_000,
      message: "Paused: claude-cli 5 hour window is 93% used",
    };
    const access = makeMockAccess(workingFilePath);
    access.getStatus = () => EXECUTION_STATES.PAUSED;
    access.getRuntimeState = () => ({
      status: EXECUTION_STATES.PAUSED,
      stopped: false,
      totalPausedDuration: 0,
      pauseReason,
    });
    await new WorkingFileManager(access).updateWorkingFile();

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf8")
    ) as WorkingFile;
    assert.deepStrictEqual(persisted._runtime?.pauseReason, pauseReason);

    const queue = new PromptQueue();
    await queue.restoreFromWorkingFile(workingFilePath);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    assert.deepStrictEqual(queue.getState().pauseReason, pauseReason);

    // The reason is runtime-only: a state without one drops it from disk.
    access.getStatus = () => EXECUTION_STATES.RUNNING;
    access.getRuntimeState = () => ({
      status: EXECUTION_STATES.RUNNING,
      stopped: false,
      totalPausedDuration: 0,
    });
    await new WorkingFileManager(access).updateWorkingFile();
    const cleared = JSON.parse(
      await fs.readFile(workingFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(cleared._runtime?.pauseReason, undefined);

    const older = makeMinimalWorkingFile();
    older._runtime = {
      currentIndex: 0,
      executionState: EXECUTION_STATES.PAUSED,
    };
    await writeTempJson(workingFilePath, older);
    const olderQueue = new PromptQueue();
    await olderQueue.restoreFromWorkingFile(workingFilePath);
    assert.strictEqual(olderQueue.getState().pauseReason, undefined);
  });

  test("persists a finalStep session ID through PromptQueue", async () => {
    const workingFilePath = tempFile("final-step-session");
    const workingFile = makeMinimalWorkingFile();
    workingFile.finalStep = { prompt: "final prompt" };
    await writeTempJson(workingFilePath, workingFile);

    const queue = new PromptQueue();
    queue.loadPrompts(workingFile, workingFilePath);

    await queue.persistSessionId(workingFile.steps!.length, "final-session-id");

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf-8")
    ) as WorkingFile;
    assert.strictEqual(
      executionRuntime(persisted.finalStep)?.sessionId,
      "final-session-id"
    );
    assert.strictEqual(persisted.finalStep?._runtime?.startedAt, undefined);
  });

  test("keeps finalStep runtime writes on finalStep after appends", async () => {
    const workingFilePath = tempFile("final-step-session-after-append");
    const workingFile = makeMinimalWorkingFile();
    workingFile.finalStep = { prompt: "final prompt" };
    await writeTempJson(workingFilePath, workingFile);

    const queue = new PromptQueue();
    queue.loadPrompts(workingFile, workingFilePath);
    await queue.appendSteps([
      { prompt: "appended one" },
      { prompt: "appended two" },
    ]);

    await queue.persistSessionId({ kind: "finalStep" }, "final-session-id");
    await queue.persistRuntimeMetadata(queue.getState().steps.length, {
      contextWindowUsed: 123,
    });

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf-8")
    ) as WorkingFile;
    assert.strictEqual(
      executionRuntime(persisted.finalStep as PromptStep)?.sessionId,
      "final-session-id"
    );
    assert.strictEqual(
      (persisted.finalStep?._runtime as PromptRuntimeMetadata | undefined)
        ?.contextWindowUsed,
      123
    );
    assert.ok(
      persisted.steps?.every(
        (step) =>
          !(step._runtime as PromptRuntimeMetadata | undefined)?.sessionId
      )
    );
  });

  test("projects token totals through a later PromptQueue runtime write", async () => {
    const workingFilePath = tempFile("token-total-runtime");
    const workingFile = makeMinimalWorkingFile();
    await writeTempJson(workingFilePath, workingFile);

    const queue = new PromptQueue();
    queue.loadPrompts(workingFile, workingFilePath);
    queue.setTokenTotals({
      total: 12,
      coverage: "complete",
      reportedAttemptCount: 1,
      attemptCount: 1,
      isFinal: false,
      byHarness: {},
      byLocalDay: {},
    });
    await queue.commitRuntimeTransition();

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf-8")
    ) as WorkingFile;
    assert.strictEqual(persisted._runtime?.tokenTotals?.total, 12);
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("createWorkingFile", () => {
    let tmpWorkspace: string;

    async function makeTmpWorkspace(): Promise<string> {
      const ws = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-"));
      tempPaths.push(ws);
      return ws;
    }

    afterEach(async () => {
      if (tmpWorkspace) {
        await fs
          .rm(tmpWorkspace, { recursive: true, force: true })
          .catch(() => {});
      }
    });

    test("creates a draft file in .ctrlyoke/.runs/<workflowKey>/draft/ and returns its path + workflowKey", async () => {
      tmpWorkspace = await makeTmpWorkspace();

      const manager = new WorkingFileManager(makeMockAccess());
      const { workingFilePath, workflowKey } = await manager.createWorkingFile(
        "my-workflow",
        [{ prompt: "hello" }],
        tmpWorkspace,
        "my-workflow"
      );

      // File should exist
      await assert.doesNotReject(() => fs.access(workingFilePath));
      assert.ok(
        workingFilePath.endsWith("workflow.ctrlyoke.json"),
        `Expected workflow.ctrlyoke.json: ${workingFilePath}`
      );
      assert.ok(
        workingFilePath.includes(path.join(".runs", workflowKey, "draft")),
        `Expected path under .runs/${workflowKey}/draft: ${workingFilePath}`
      );
    });

    test("created file is valid JSON with expected workflow name and definitionRevision", async () => {
      tmpWorkspace = await makeTmpWorkspace();

      const manager = new WorkingFileManager(makeMockAccess());
      const { workingFilePath } = await manager.createWorkingFile(
        "test-run",
        [{ prompt: "step" }],
        tmpWorkspace,
        "test-workflow"
      );

      const content = await fs.readFile(workingFilePath, "utf-8");
      const parsed = JSON.parse(content) as WorkingFile;
      assert.strictEqual(Object.hasOwn(parsed, "workflowName"), false);
      assert.strictEqual(parsed.steps!.length, 1);
      assert.strictEqual(parsed.definitionRevision, 1);
    });

    test("updateWorkingFileDirect serializes the queue's current definitionRevision, not the disk value", async () => {
      tmpWorkspace = await makeTmpWorkspace();

      const { workingFilePath } = await new WorkingFileManager(
        makeMockAccess()
      ).createWorkingFile(
        "test-run",
        [{ prompt: "step" }],
        tmpWorkspace,
        "test-workflow"
      );

      const access = makeMockAccess(workingFilePath);
      access.setDefinitionRevision(3);
      await new WorkingFileManager(access).updateWorkingFileDirect();

      const content = await fs.readFile(workingFilePath, "utf-8");
      const parsed = JSON.parse(content) as WorkingFile;
      assert.strictEqual(parsed.definitionRevision, 3);
    });

    test("runtime-only writes preserve a newer disk definition revision", async () => {
      const workingFilePath = tempFile("runtime-write-after-append");
      const appendedStep = { prompt: "appended by MCP" };
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        definitionRevision: 2,
        steps: [{ prompt: "do the thing" }, appendedStep],
      });

      const access = makeMockAccess(workingFilePath);
      access.setDefinitionRevision(1);
      access.getSteps = () => [{ prompt: "do the thing" }, appendedStep];
      await new WorkingFileManager(access).updateWorkingFileDirect(true);

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.ok(persisted.definitionRevision! >= 2);
      assert.deepStrictEqual(persisted.steps, [
        { prompt: "do the thing" },
        appendedStep,
      ]);
    });

    test("updateWorkingFileDirect strips lineage fields from existing run files", async () => {
      const workingFilePath = tempFile("runtime-timestamp");
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        lastModifiedAt: 1_234,
        definitionRevision: 4,
      });

      const access = makeMockAccess(workingFilePath);
      access.setDefinitionRevision(4);
      await new WorkingFileManager(access).updateWorkingFileDirect();

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(Object.hasOwn(persisted, "lastModifiedAt"), false);
      assert.strictEqual(persisted.definitionRevision, 4);
    });

    test("updateWorkingFileDirect does not persist lineage metadata", async () => {
      const workingFilePath = tempFile("runtime-timestamp-change");
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        lastModifiedAt: 1,
        definitionRevision: 4,
      });

      const access = makeMockAccess(workingFilePath);
      access.setDefinitionRevision(4);
      access.getStatus = () => EXECUTION_STATES.STOPPED;
      await new WorkingFileManager(access).updateWorkingFileDirect();

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(Object.hasOwn(persisted, "lastModifiedAt"), false);
      assert.strictEqual(persisted.definitionRevision, 4);
    });

    test("definition writes leave recency metadata in the descriptor", async () => {
      const workingFilePath = tempFile("definition-timestamp");
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        lastModifiedAt: 1,
        definitionRevision: 4,
      });

      const access = makeMockAccess(workingFilePath);
      access.setDefinitionRevision(5);
      await new WorkingFileManager(access).updateWorkingFileDirect();

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(Object.hasOwn(persisted, "lastModifiedAt"), false);
      assert.strictEqual(persisted.definitionRevision, 5);
    });

    test("updateWorkingFileDirect persists pause-aware execution timing", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workingFilePath } = await new WorkingFileManager(
        makeMockAccess()
      ).createWorkingFile(
        "timed-run",
        [{ prompt: "step" }],
        tmpWorkspace,
        "timed-workflow"
      );
      const access = makeMockAccess(workingFilePath);
      access.getStatus = () => EXECUTION_STATES.PAUSED;
      access.getRuntimeState = () => ({
        status: EXECUTION_STATES.PAUSED,
        stopped: false,
        startTime: 1_000,
        pausedTime: 1_600,
        totalPausedDuration: 200,
        executionEndTime: undefined,
      });

      await new WorkingFileManager(access).updateWorkingFileDirect();

      const parsed = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.deepStrictEqual(parsed._runtime, {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_FILE],
        currentIndex: 0,
        executionState: EXECUTION_STATES.PAUSED,
        // Recorded from creation, as `[]` when no `--var` was given.
        cliVarNames: [],
        startTime: 1_000,
        pausedTime: 1_600,
        totalPausedDuration: 200,
      });
    });

    test("preserves the disk worktree runtime across ordinary runtime writes", async () => {
      const workingFilePath = tempFile("worktree-preserve");
      const worktree = makeWorktreeRuntime();
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        lastModifiedAt: 1_234,
        definitionRevision: 7,
        _runtime: {
          currentIndex: 2,
          executionState: EXECUTION_STATES.RUNNING,
          worktree,
        },
      });

      const access = makeMockAccess(workingFilePath);
      access.getCurrentIndex = () => 3;
      access.getStatus = () => EXECUTION_STATES.PAUSED;
      access.getDefinitionRevision = () => 7;
      await new WorkingFileManager(access).updateWorkingFileDirect();

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.deepStrictEqual(persisted._runtime?.worktree, worktree);
      assert.strictEqual(persisted._runtime?.currentIndex, 3);
      assert.strictEqual(
        persisted._runtime?.executionState,
        EXECUTION_STATES.PAUSED
      );
      assert.strictEqual(persisted.definitionRevision, 7);
      assert.strictEqual(Object.hasOwn(persisted, "lastModifiedAt"), false);
    });

    test("preserves externally stamped lastActivityAt across updateWorkingFile", async () => {
      const workingFilePath = tempFile("activity-stamp-preserve");
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        steps: [{ prompt: "old activity", _runtime: { startedAt: 1_000 } }],
        _runtime: {
          currentIndex: 0,
          executionState: EXECUTION_STATES.RUNNING,
          lastActivityAt: 5_000,
        },
      });

      const access = makeMockAccess(workingFilePath);
      access.getStatus = () => EXECUTION_STATES.PAUSED;
      await new WorkingFileManager(access).updateWorkingFile();

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(persisted._runtime?.lastActivityAt, 5_000);
    });

    test("atomically patches worktree runtime without disturbing queue runtime or definition revision", async () => {
      const workingFilePath = tempFile("worktree-patch");
      const worktree = makeWorktreeRuntime();
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        lastModifiedAt: 1_234,
        definitionRevision: 9,
        _runtime: {
          currentIndex: 4,
          executionState: EXECUTION_STATES.RUNNING,
          startTime: 123,
          worktree,
        },
      });

      const access = makeMockAccess(workingFilePath);
      access.getDefinitionRevision = () => 9;
      const manager = new WorkingFileManager(access);
      await manager.updateWorktreeRuntime({
        lifecycleState: "settled",
        landingOutcome: "no-changes",
        updatedAt: 200,
      });

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.deepStrictEqual(persisted._runtime, {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_FILE],
        currentIndex: 4,
        executionState: EXECUTION_STATES.RUNNING,
        startTime: 123,
        worktree: {
          ...worktree,
          lifecycleState: "settled",
          landingOutcome: "no-changes",
          updatedAt: 200,
        },
      });
      assert.strictEqual(persisted.definitionRevision, 9);
      assert.strictEqual(access.getDefinitionRevision(), 9);
      assert.strictEqual(Object.hasOwn(persisted, "lastModifiedAt"), false);
    });

    test("invalidates the run summary cache when worktree runtime changes", async () => {
      clearRunSummaryCache();
      const workingFilePath = tempFile("worktree-cache-invalidation");
      const baseWorkingFile = makeMinimalWorkingFile();
      await writeTempJson(workingFilePath, {
        ...baseWorkingFile,
        _runtime: {
          ...baseWorkingFile._runtime,
          worktree: makeWorktreeRuntime(),
        },
      });
      const runDirectoryPath = path.dirname(workingFilePath);
      const record = {
        manifestExecutionState: EXECUTION_STATES.COMPLETED,
        summary: {
          workflowKey: "cache-lineage" as WorkflowKey,
          runRef: "run-1" as RunRef,
          runDirectory: runDirectoryPath,
          runId: 1,
          startedAt: 1,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      } satisfies RunSummaryRecord;
      storeRunSummary(
        runDirectoryPath,
        await stampRunFiles(
          path.join(runDirectoryPath, "manifest.json"),
          workingFilePath
        ),
        record
      );
      assert.strictEqual(runSummaryCacheSize(), 1);

      await new WorkingFileManager(
        makeMockAccess(workingFilePath)
      ).updateWorktreeRuntime({ lifecycleState: "settled" });

      assert.strictEqual(runSummaryCacheSize(), 0);
      clearRunSummaryCache();
    });

    test("preserves an externally appended tail's disk revision during a runtime flush", async () => {
      const workingFilePath = tempFile("external-tail-revision");
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        definitionRevision: 5,
        steps: [{ prompt: "first" }, { prompt: "external tail" }],
      });

      const access = makeMockAccess(workingFilePath);
      let memorySteps: PromptStep[] = [{ prompt: "first" }];
      let definitionRevision = 4;
      access.getSteps = () => memorySteps;
      access.getDefinitionRevision = () => definitionRevision;
      access.setDefinitionRevision = (revision: number) => {
        definitionRevision = revision;
      };
      access.mergeDiskSteps = (diskSteps) => {
        memorySteps = diskSteps as PromptStep[];
        return [diskSteps[1]!];
      };

      await new WorkingFileManager(access).updateWorkingFileDirect();

      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(definitionRevision, 5);
      assert.strictEqual(persisted.definitionRevision, 5);
      assert.strictEqual(persisted.steps!.length, 2);
    });

    // The one-definition model for sub-workflows (dev/backlog/
    // SUB_WORKFLOW_CHILD_RUNS_REDESIGN_PLAN.md, "Phase 4 spike") commits a
    // child's follow-up into the parent run's started wrapper step while the
    // parent keeps running later steps. That is only safe while a live
    // parent's runtime flush adopts the disk definition of every step,
    // started ones included, and keeps only its own runtime.
    suite(
      "a trusted write to a started step's definition while the run executes",
      () => {
        async function seedRunningParent(workingFilePath: string) {
          const workingFile = {
            ...makeMinimalWorkingFile(),
            definitionRevision: 3,
            steps: [
              {
                type: STEP_TYPES.WORKFLOW,
                name: "child",
                workflow: { steps: [{ prompt: "child step 1" }] },
                _runtime: { stepId: "wrapper", completedAt: 1 },
              },
              { prompt: "later parent step", _runtime: { stepId: "later" } },
              {
                prompt: "pending parent step",
                _runtime: { stepId: "pending" },
              },
            ],
            _runtime: {
              currentIndex: 1,
              executionState: EXECUTION_STATES.RUNNING,
            },
          } as unknown as WorkingFile;
          await writeTrustedRunFile(workingFilePath, workingFile);
          const queue = new PromptQueue();
          queue.loadPrompts(workingFile, workingFilePath);
          // The queue trusts the file only after its own first read.
          await queue.updateWorkingFile();
          return queue;
        }

        async function appendToWrapperOnDisk(workingFilePath: string) {
          const disk = JSON.parse(
            await fs.readFile(workingFilePath, "utf-8")
          ) as WorkingFile;
          const wrapper = disk.steps![0] as unknown as {
            workflow: { steps: unknown[] };
          };
          wrapper.workflow.steps.push({ prompt: "child follow-up" });
          disk.definitionRevision = (disk.definitionRevision ?? 1) + 1;
          await writeTrustedRunFile(workingFilePath, disk);
          return disk.definitionRevision;
        }

        function wrapperSteps(file: WorkingFile): unknown[] {
          return (
            file.steps![0] as unknown as { workflow: { steps: unknown[] } }
          ).workflow.steps;
        }

        test("the parent's next runtime flush keeps the nested change and its revision", async () => {
          const workingFilePath = tempFile("nested-write-running-parent");
          const queue = await seedRunningParent(workingFilePath);

          const revision = await appendToWrapperOnDisk(workingFilePath);
          await queue.persistSessionId(1, "later-session");

          const persisted = JSON.parse(
            await fs.readFile(workingFilePath, "utf-8")
          ) as WorkingFile;
          assert.strictEqual(wrapperSteps(persisted).length, 2);
          assert.strictEqual(persisted.definitionRevision, revision);
          assert.strictEqual(
            executionRuntime(persisted.steps![1])?.sessionId,
            "later-session"
          );
          // The wrapper keeps its own runtime: it is still a completed step.
          assert.deepStrictEqual(persisted.steps![0]._runtime, {
            stepId: "wrapper",
            completedAt: 1,
          });
          // The live queue adopted it too, so a later write can't put it back.
          assert.strictEqual(
            wrapperSteps({ steps: queue.getState().steps } as WorkingFile)
              .length,
            2
          );
        });

        test("a parent edit made against the old revision is refused and leaves the nested change", async () => {
          const workingFilePath = tempFile("nested-write-stale-parent-edit");
          const queue = await seedRunningParent(workingFilePath);

          await appendToWrapperOnDisk(workingFilePath);
          // The parent hasn't flushed since, so its edit is based on revision 3.
          await assert.rejects(
            queue.replaceStep(2, { prompt: "edited pending step" }),
            /revision/i
          );

          const persisted = JSON.parse(
            await fs.readFile(workingFilePath, "utf-8")
          ) as WorkingFile;
          assert.strictEqual(wrapperSteps(persisted).length, 2);
          assert.strictEqual(
            (persisted.steps![2] as PromptStep).prompt,
            "pending parent step"
          );
          // The refusal resynced the queue, so retrying the edit now lands.
          await queue.replaceStep(2, { prompt: "edited pending step" });
          const retried = JSON.parse(
            await fs.readFile(workingFilePath, "utf-8")
          ) as WorkingFile;
          assert.strictEqual(wrapperSteps(retried).length, 2);
          assert.strictEqual(
            (retried.steps![2] as PromptStep).prompt,
            "edited pending step"
          );
        });
      }
    );

    test("re-writing an object-valued property verbatim does not bump definitionRevision", async () => {
      // Regression: the property writer compared values by reference, so every
      // object-valued property (endCondition/preCondition/toolPermissions/…)
      // counted as changed on every write — the client always posts a freshly
      // deserialized object. Each such no-op write superseded the revision the
      // client was still holding, and its next real action (an edit, or Re-run)
      // was rejected as "Definition revision conflict" against a revision it
      // could not yet have learned.
      const workingFilePath = tempFile("noop-property-revision");
      const preCondition = { script: "exit 0", operator: "eq", expected: "0" };
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        definitionRevision: 3,
        preCondition,
      });

      const manager = new WorkingFileManager(makeMockAccess(workingFilePath));
      const unchanged = await manager.updateWorkingFileProperties({
        // Structurally identical, different object identity — exactly what
        // arrives over postMessage.
        preCondition: { ...preCondition },
      });

      assert.deepStrictEqual(unchanged?.appliedKeys, []);
      let persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(persisted.definitionRevision, 3);

      // A genuine change still advances it.
      const changed = await manager.updateWorkingFileProperties({
        preCondition: { ...preCondition, expected: "1" },
      });
      assert.deepStrictEqual(changed?.appliedKeys, ["preCondition"]);
      persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(persisted.definitionRevision, 4);
    });

    test("saving an edited workflow property leaves the file's conditions untouched", async () => {
      // The dashboard carries `conditions` read-only; a property save posts
      // only the changed keys, so the preset map must come through verbatim.
      const workingFilePath = tempFile("conditions-untouched");
      const conditions = {
        committed: {
          usedAs: "endCondition",
          script: "git status --porcelain",
          operator: "isEmpty",
        },
      };
      await writeTempJson(workingFilePath, {
        ...makeMinimalWorkingFile(),
        conditions,
        worktreePresets: { lane: { mode: "managed", setup: "npm ci" } },
      });

      const manager = new WorkingFileManager(makeMockAccess(workingFilePath));
      const result = await manager.updateWorkingFileProperties({
        harness: "codex-cli",
      });

      assert.deepStrictEqual(result?.appliedKeys, ["harness"]);
      const persisted = JSON.parse(
        await fs.readFile(workingFilePath, "utf-8")
      ) as WorkingFile & { conditions?: unknown };
      assert.strictEqual(persisted.harness, "codex-cli");
      assert.deepStrictEqual(persisted.conditions, conditions);
      assert.deepStrictEqual(persisted.worktreePresets, {
        lane: { mode: "managed", setup: "npm ci" },
      });
    });

    test("rejects a stale expected definition revision without writing", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workingFilePath } = await new WorkingFileManager(
        makeMockAccess()
      ).createWorkingFile(
        "conflict",
        [{ prompt: "disk" }],
        tmpWorkspace,
        "Conflict"
      );
      const access = makeMockAccess(workingFilePath);
      access.getSteps = () => [{ prompt: "stale client" }];
      access.getDefinitionRevision = () => 3;
      const manager = new WorkingFileManager(access);
      const before = await fs.readFile(workingFilePath, "utf8");

      manager.expectDefinitionRevision(2);
      await assert.rejects(
        () => manager.updateWorkingFile(true),
        /definition revision conflict/i
      );

      assert.strictEqual(await fs.readFile(workingFilePath, "utf8"), before);
    });

    test("workflowKey is sanitized — spaces and special chars replaced with hyphens", async () => {
      tmpWorkspace = await makeTmpWorkspace();

      const manager = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await manager.createWorkingFile(
        "My Workflow! With Spaces",
        [],
        tmpWorkspace,
        "My Workflow"
      );

      assert.ok(
        !/\s/.test(workflowKey),
        `workflowKey should not contain whitespace: ${workflowKey}`
      );
      assert.ok(
        !/[!]/.test(workflowKey),
        `workflowKey should not contain special chars: ${workflowKey}`
      );
    });

    test("workflowKey includes a timestamp segment", async () => {
      tmpWorkspace = await makeTmpWorkspace();

      const manager = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await manager.createWorkingFile(
        "timestamped",
        [],
        tmpWorkspace,
        "Timestamped"
      );

      // Format: <sanitized-name>-YYYY-MM-DDTHH-MM-SS
      assert.ok(
        /\d{4}-\d{2}-\d{2}T/.test(workflowKey),
        `Expected timestamp in workflowKey: ${workflowKey}`
      );
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("promoteToNewRun", () => {
    let tmpWorkspace: string;

    afterEach(async () => {
      if (tmpWorkspace) {
        await fs
          .rm(tmpWorkspace, { recursive: true, force: true })
          .catch(() => {});
      }
    });

    // The draft is a session's worth of the user's work and the run is built
    // from it, so publishing must be all-or-nothing: stage the run's files,
    // rename them into place, and only then delete the draft. A promotion that
    // fails anywhere before that rename must leave the draft exactly as it was
    // — there is nowhere else the definition exists yet.
    test("keeps the draft intact when publishing the run fails", async () => {
      tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-promote-"));
      tempPaths.push(tmpWorkspace);

      const creator = new WorkingFileManager(makeMockAccess());
      const { workflowKey, workingFilePath } = await creator.createWorkingFile(
        "doomed-workflow",
        [{ prompt: "an hour of tweaking" }] as PromptStep[],
        tmpWorkspace,
        "Doomed Workflow"
      );
      const draftBefore = await fs.readFile(workingFilePath, "utf-8");

      const failingRepository = new WorkflowLineageRepository();
      failingRepository.finalizeAllocatedRun = async () => {
        throw new Error("publish failed");
      };
      const access = makeMockAccess(workingFilePath);
      access.getSteps = () =>
        [{ prompt: "an hour of tweaking" }] as PromptStep[];

      await assert.rejects(
        new WorkingFileManager(access, failingRepository).promoteToNewRun(
          tmpWorkspace,
          workflowKey as any,
          Date.now()
        ),
        /publish failed/
      );

      assert.strictEqual(
        await fs.readFile(workingFilePath, "utf-8"),
        draftBefore,
        "a failed promotion must not touch the draft it was promoting"
      );
      const runsDir = path.dirname(path.dirname(workingFilePath));
      const published = (await fs.readdir(runsDir)).filter((entry) =>
        entry.startsWith("run-")
      );
      assert.deepStrictEqual(
        published,
        [],
        "no run may be published when finalization failed"
      );
    });

    test("carries the draft's workflow settings into the first run", async () => {
      tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-promote-"));
      tempPaths.push(tmpWorkspace);

      const creator = new WorkingFileManager(makeMockAccess());
      const { workflowKey, workingFilePath } = await creator.createWorkingFile(
        "settings-workflow",
        [],
        tmpWorkspace,
        "Settings Workflow"
      );
      // Workflow-level settings live only in the definition file; the queue
      // knows nothing about them, so promotion must merge the head it is
      // bound to rather than rebuilding the file from queue state alone.
      const draftAccess = makeMockAccess(workingFilePath);
      const draftManager = new WorkingFileManager(draftAccess);
      await draftManager.updateWorkingFileProperties({
        harness: "claude-cli",
        model: "claude-opus-4-8",
        finalStep: { prompt: "wrap up" },
      });

      const steps = [{ prompt: "only step" }] as WorkingFile["steps"];
      const promotingAccess = makeMockAccess(workingFilePath);
      promotingAccess.getSteps = () => steps ?? [];
      const promoted = await new WorkingFileManager(
        promotingAccess
      ).promoteToNewRun(tmpWorkspace, workflowKey as any, Date.now());

      const run = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(run.harness, "claude-cli");
      assert.strictEqual(run.model, "claude-opus-4-8");
      assert.deepStrictEqual(run.finalStep, { prompt: "wrap up" });
      // Queue state still wins for topology and the new run's own revision.
      assert.deepStrictEqual(
        run.steps?.map((step) => (step as { prompt?: string }).prompt),
        ["only step"]
      );
      assert.strictEqual(run.definitionRevision, 1);
    });

    test("a draft's settings snapshot carries into the run it becomes", async () => {
      tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-promote-"));
      tempPaths.push(tmpWorkspace);

      const creator = new WorkingFileManager(makeMockAccess());
      const { workflowKey, workingFilePath } = await creator.createWorkingFile(
        "snapshot-promotion",
        [{ prompt: "step" }],
        tmpWorkspace,
        "Snapshot promotion"
      );
      const snapshot = captureRunSettingsSnapshot();
      await new WorkingFileManager(
        makeMockAccess(workingFilePath)
      ).updateWorkingFileProperties({}, { settingsSnapshot: snapshot });
      await assertSettingsSnapshotAnchored(workingFilePath);

      const promoted = await new WorkingFileManager(
        makeMockAccess(workingFilePath)
      ).promoteToNewRun(tmpWorkspace, workflowKey as any, Date.now());
      const run = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.deepStrictEqual(run._runtime?.settingsSnapshot, snapshot);
      await assertSettingsSnapshotAnchored(promoted.workingFilePath);
    });

    test("preserves the authored worktree definition but starts without old runtime metadata", async () => {
      tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-promote-"));
      tempPaths.push(tmpWorkspace);

      const creator = new WorkingFileManager(makeMockAccess());
      const { workflowKey, workingFilePath } = await creator.createWorkingFile(
        "worktree-promotion",
        [{ prompt: "step" }],
        tmpWorkspace,
        "Worktree promotion"
      );
      const draftManager = new WorkingFileManager(
        makeMockAccess(workingFilePath)
      );
      await draftManager.updateWorkingFileProperties({
        worktree: "feature/runtime",
      });
      await draftManager.updateWorktreeRuntime(makeWorktreeRuntime());

      const promoted = await new WorkingFileManager(
        makeMockAccess(workingFilePath)
      ).promoteToNewRun(tmpWorkspace, workflowKey as any, Date.now());
      const run = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(run.worktree, "feature/runtime");
      assert.strictEqual(run._runtime?.worktree, undefined);
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  suite("seedNewRun", () => {
    let tmpWorkspace: string;

    async function makeTmpWorkspace(): Promise<string> {
      const ws = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-seed-"));
      tempPaths.push(ws);
      return ws;
    }

    afterEach(async () => {
      if (tmpWorkspace) {
        await fs
          .rm(tmpWorkspace, { recursive: true, force: true })
          .catch(() => {});
      }
    });

    /** Creates a lineage and promotes it to a first run with the given steps + status. */
    async function makeSourceRun(
      workspace: string,
      steps: WorkingFile["steps"],
      status: (typeof EXECUTION_STATES)[keyof typeof EXECUTION_STATES],
      launch?: {
        parentRun: SubWorkflowParentLink;
        launchContext: ChildRunLaunchContext;
      }
    ): Promise<{ workflowKey: string; runRef: string }> {
      const access = makeMockAccess();
      const manager = new WorkingFileManager(access);
      const { workflowKey } = await manager.createWorkingFile(
        "source-workflow",
        steps ?? [],
        workspace,
        "Source Workflow"
      );

      const promotingAccess = makeMockAccess();
      promotingAccess.getSteps = () => steps ?? [];
      promotingAccess.getStatus = () => status;
      promotingAccess.getCurrentIndex = () => steps?.length ?? 0;
      const promotingManager = new WorkingFileManager(promotingAccess);
      const { runRef } = await promotingManager.promoteToNewRun(
        workspace,
        workflowKey as any,
        Date.now(),
        launch?.launchContext
      );
      return { workflowKey, runRef };
    }

    test("re-run keeps the settings snapshot its copied defaults came from", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [],
        EXECUTION_STATES.COMPLETED
      );
      const snapshot = captureRunSettingsSnapshot();
      await new WorkingFileManager(
        makeMockAccess(
          WorkflowPaths.runFilePath(
            tmpWorkspace,
            workflowKey as WorkflowKey,
            runRef as RunRef
          )
        )
      ).updateWorkingFileProperties({}, { settingsSnapshot: snapshot });
      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as WorkflowKey,
        runRef as RunRef
      );
      const run = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.deepStrictEqual(run._runtime?.settingsSnapshot, snapshot);
      await assertSettingsSnapshotAnchored(seeded.workingFilePath);
    });

    test("re-run preserves a child source context without its parent", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [],
        EXECUTION_STATES.COMPLETED,
        {
          parentRun: {
            workflowKey: "parent" as WorkflowKey,
            runRef: "run-parent" as RunRef,
            phase: "queue",
            stepId: "step",
          },
          launchContext: {
            sourceDefinitionPath: "flows/a.yaml",
            trustIdentityPath: "flows/trusted.yaml",
            ancestorPaths: ["parent.yaml"],
            executionRoot: "checkout",
          },
        }
      );
      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as WorkflowKey,
        runRef as RunRef
      );
      const result = JSON.parse(
        await fs.readFile(
          WorkflowPaths.manifestPath(
            tmpWorkspace,
            workflowKey as WorkflowKey,
            seeded.runRef
          ),
          "utf8"
        )
      );
      assert.strictEqual(result.parentRun, undefined);
      assert.deepStrictEqual(result.launchContext, {
        sourceDefinitionPath: "flows/a.yaml",
        trustIdentityPath: "flows/trusted.yaml",
      });

      // Re-running the seeded run keeps the same source and trust paths.
      const reseeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as WorkflowKey,
        seeded.runRef
      );
      const second = JSON.parse(
        await fs.readFile(
          WorkflowPaths.manifestPath(
            tmpWorkspace,
            workflowKey as WorkflowKey,
            reseeded.runRef
          ),
          "utf8"
        )
      );
      assert.strictEqual(second.parentRun, undefined);
      assert.deepStrictEqual(second.launchContext, {
        sourceDefinitionPath: "flows/a.yaml",
        trustIdentityPath: "flows/trusted.yaml",
      });
    });

    test("seeds a new run from an existing run's persisted definition", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const steps: WorkingFile["steps"] = [
        { prompt: "first step", _runtime: { startedAt: 1, completedAt: 2 } },
      ] as WorkingFile["steps"];
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        steps,
        EXECUTION_STATES.COMPLETED
      );

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );

      assert.notStrictEqual(seeded.runRef, runRef);
      const content = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(content.steps!.length, 1);
      assert.strictEqual(content.startedAt, seeded.startedAt);
      assert.strictEqual(
        (content.steps![0] as PromptStep).prompt,
        "first step"
      );
    });

    suite("inline body ids", () => {
      const wrapperBody = (): SubWorkflowStep =>
        ({
          type: "workflow",
          workflow: {
            steps: [
              { prompt: "a", _runtime: { stepId: "p7" } },
              {
                parallel: [
                  { prompt: "b", _runtime: { stepId: "p8" } },
                  { prompt: "c", _runtime: { stepId: "p9" } },
                ],
                _runtime: { groupId: "inline-9" },
              },
            ],
          },
        }) as unknown as SubWorkflowStep;

      /** Reads the ids of one wrapper's body, in flat order. */
      async function bodyIds(filePath: string): Promise<{
        steps: unknown[];
        groups: unknown[];
      }> {
        const file = JSON.parse(await fs.readFile(filePath, "utf8")) as {
          steps: SubWorkflowStep[];
        };
        const { stepIds, groupIds } = readInlineIdentities(
          file.steps[0].workflow
        );
        return { steps: [...stepIds], groups: [...groupIds] };
      }

      test("seeding a re-run gives the body fresh positional ids and records none", async () => {
        tmpWorkspace = await makeTmpWorkspace();
        const { workflowKey, runRef } = await makeSourceRun(
          tmpWorkspace,
          [wrapperBody()],
          EXECUTION_STATES.COMPLETED
        );
        const sourcePath = WorkflowPaths.runFilePath(
          tmpWorkspace,
          workflowKey as WorkflowKey,
          runRef as RunRef
        );
        assert.deepStrictEqual((await bodyIds(sourcePath)).groups, [
          "inline-9",
        ]);

        const seeded = await WorkingFileManager.seedNewRun(
          tmpWorkspace,
          workflowKey as WorkflowKey,
          runRef as RunRef
        );

        assert.deepStrictEqual(await bodyIds(seeded.workingFilePath), {
          steps: ["p1", "p2.1", "p2.2"],
          groups: ["inline-1"],
        });
        const manifest = await fs.readFile(
          WorkflowPaths.manifestPath(
            tmpWorkspace,
            workflowKey as WorkflowKey,
            seeded.runRef
          ),
          "utf8"
        );
        assert.strictEqual(manifest.includes("inline-1"), false);
        assert.strictEqual(manifest.includes('"p2.1"'), false);
      });

      test("a seeded re-run anchors the body ids it writes, so its own first write is accepted", async () => {
        tmpWorkspace = await makeTmpWorkspace();
        const { workflowKey, runRef } = await makeSourceRun(
          tmpWorkspace,
          [wrapperBody()],
          EXECUTION_STATES.COMPLETED
        );

        const seeded = await WorkingFileManager.seedNewRun(
          tmpWorkspace,
          workflowKey as WorkflowKey,
          runRef as RunRef
        );

        // The run file holds positional body ids the seed stamped at write
        // time; the anchor must record them too, or the run's first runtime
        // write is refused as "changed outside ctrlyoke".
        assert.deepStrictEqual(
          await WorkingFileManager.inspectDefinitionIntegrity(
            seeded.workingFilePath
          ),
          { status: RUN_DEFINITION_INTEGRITY.TRUSTED }
        );
        const access = makeMockAccess(seeded.workingFilePath);
        const written = JSON.parse(
          await fs.readFile(seeded.workingFilePath, "utf8")
        ) as WorkingFile;
        access.getSteps = () => written.steps ?? [];
        await new WorkingFileManager(access).updateWorkingFile();
        assert.strictEqual(
          (
            await WorkingFileManager.inspectDefinitionIntegrity(
              seeded.workingFilePath
            )
          ).status,
          RUN_DEFINITION_INTEGRITY.TRUSTED
        );
      });

      test("an anchored write gives a body written without ids its positional ones", async () => {
        tmpWorkspace = await makeTmpWorkspace();
        const { workflowKey, runRef } = await makeSourceRun(
          tmpWorkspace,
          [],
          EXECUTION_STATES.COMPLETED
        );
        const filePath = WorkflowPaths.runFilePath(
          tmpWorkspace,
          workflowKey as WorkflowKey,
          runRef as RunRef
        );
        // A run written by phases 2-3: bodies hold no ids.
        const inner = {
          type: "workflow",
          workflow: { steps: [{ prompt: "deep" }] },
        };
        const phase3 = {
          ...(JSON.parse(await fs.readFile(filePath, "utf8")) as WorkingFile),
          steps: [
            {
              type: "workflow",
              _runtime: { stepId: "top" },
              workflow: {
                steps: [
                  { prompt: "a" },
                  inner,
                  { parallel: [{ prompt: "b" }, { prompt: "c" }] },
                ],
              },
            },
          ],
        } as unknown as WorkingFile;
        await writeTrustedRunFile(filePath, phase3);
        assert.strictEqual(
          readInlineIdentities(
            (phase3.steps![0] as SubWorkflowStep).workflow
          ).stepIds.every((id) => id === undefined),
          true
        );
        const grandchildBefore = resolveInlinePath(
          phase3 as unknown as PromptFile,
          ["top", "p2"]
        );
        assert.ok(grandchildBefore);

        await WorkingFileManager.writeWorkingFileAtomic(filePath, phase3);

        assert.deepStrictEqual(await bodyIds(filePath), {
          steps: ["p1", "p2", "p3.1", "p3.2"],
          groups: ["inline-1"],
        });
        const after = JSON.parse(
          await fs.readFile(filePath, "utf8")
        ) as PromptFile;
        const grandchildAfter = resolveInlinePath(after, ["top", "p2"]);
        assert.ok(grandchildAfter);
        assert.strictEqual(
          grandchildAfter._runtime?.stepId,
          grandchildBefore._runtime?.stepId
        );
        assert.deepStrictEqual(
          stripInlineIdentities(grandchildAfter.workflow),
          stripInlineIdentities(grandchildBefore.workflow)
        );
      });
    });

    test("promoting a draft retains its step identities", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const manager = new WorkingFileManager(makeMockAccess());
      const draft = await manager.createWorkingFile(
        "draft",
        [{ prompt: "draft step" }],
        tmpWorkspace,
        "Draft"
      );
      const source = JSON.parse(
        await fs.readFile(draft.workingFilePath, "utf8")
      ) as WorkingFile;
      const access = makeMockAccess(draft.workingFilePath);
      access.getSteps = () => source.steps!;
      const promoted = await new WorkingFileManager(access).promoteToNewRun(
        tmpWorkspace,
        draft.workflowKey,
        Date.now()
      );
      const result = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(
        result.steps![0]._runtime?.stepId,
        source.steps![0]._runtime?.stepId
      );
    });

    test("strips execution runtime from the workflow and every step", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const steps: WorkingFile["steps"] = [
        {
          prompt: "step one",
          _runtime: { startedAt: 1, completedAt: 2 },
        },
      ] as WorkingFile["steps"];
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        steps,
        EXECUTION_STATES.COMPLETED
      );

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const content = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      ) as WorkingFile;

      assert.strictEqual(content._runtime!.currentIndex, 0);
      assert.strictEqual(
        content._runtime!.executionState,
        EXECUTION_STATES.IDLE
      );
      assert.ok((content.steps![0] as PromptStep)._runtime?.stepId);
      assert.strictEqual(
        Object.keys((content.steps![0] as PromptStep)._runtime ?? {}).length,
        1
      );
    });

    test("re-run migrates a format-1 condition preset before writing format 2", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "step one" }],
        EXECUTION_STATES.COMPLETED
      );
      const sourcePath = WorkflowPaths.runFilePath(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const source = JSON.parse(await fs.readFile(sourcePath, "utf8"));
      source.schemaVersion = 1;
      source.conditions = {
        committed: { script: "git status", maxRetries: 2 },
      };
      await fs.writeFile(sourcePath, JSON.stringify(source));
      await anchorRunDefinitionOnDisk(sourcePath);

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const written = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf8")
      );
      assert.strictEqual(written.schemaVersion, 2);
      assert.strictEqual(written.conditions.committed.usedAs, "endCondition");
    });

    test("carries identities from an earlier run while clearing child and execution state", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "first" }, { prompt: "second" }],
        EXECUTION_STATES.COMPLETED
      );
      const sourcePath = WorkflowPaths.runFilePath(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const source = JSON.parse(
        await fs.readFile(sourcePath, "utf8")
      ) as WorkingFile;
      const ids = source.steps!.map((step) => step._runtime!.stepId);
      source.steps = [source.steps![1], { prompt: "new" }, source.steps![0]];
      source.steps[0]._runtime = {
        ...source.steps[0]._runtime,
        startedAt: 1,
        childRun: { attempt: 1 },
      };
      await writeTrustedRunFile(sourcePath, source);

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const result = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(result.steps![0]._runtime, { stepId: ids[1] });
      assert.deepStrictEqual(result.steps![2]._runtime, { stepId: ids[0] });
      assert.ok(result.steps![1]._runtime?.stepId);
      assert.ok(!ids.includes(result.steps![1]._runtime?.stepId));
    });

    test("a same-position replacement in a later run gets a fresh identity", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "A" }],
        EXECUTION_STATES.COMPLETED
      );
      const sourcePath = WorkflowPaths.runFilePath(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const runOne = JSON.parse(
        await fs.readFile(sourcePath, "utf8")
      ) as WorkingFile;
      const idA = runOne.steps![0]._runtime!.stepId;
      runOne.steps = [{ prompt: "B" }];
      await writeTrustedRunFile(sourcePath, runOne);

      const runTwo = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const seeded = JSON.parse(
        await fs.readFile(runTwo.workingFilePath, "utf8")
      ) as WorkingFile;

      assert.strictEqual((seeded.steps![0] as PromptStep).prompt, "B");
      assert.ok(seeded.steps![0]._runtime?.stepId);
      assert.notStrictEqual(seeded.steps![0]._runtime?.stepId, idA);
    });

    test("insertions and reorders carry each surviving identity with its step", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "A" }, { prompt: "B" }, { prompt: "C" }],
        EXECUTION_STATES.COMPLETED
      );
      const sourcePath = WorkflowPaths.runFilePath(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const runOne = JSON.parse(
        await fs.readFile(sourcePath, "utf8")
      ) as WorkingFile;
      const idsByPrompt = new Map(
        runOne.steps!.map((step) => [
          (step as PromptStep).prompt,
          step._runtime!.stepId,
        ])
      );
      runOne.steps = [
        runOne.steps![2],
        { prompt: "inserted" },
        runOne.steps![0],
      ];
      await writeTrustedRunFile(sourcePath, runOne);

      const runTwo = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const seeded = JSON.parse(
        await fs.readFile(runTwo.workingFilePath, "utf8")
      ) as WorkingFile;

      assert.deepStrictEqual(
        seeded.steps!.map((step) => [
          (step as PromptStep).prompt,
          step._runtime?.stepId,
        ]),
        [
          ["C", idsByPrompt.get("C")],
          ["inserted", seeded.steps![1]._runtime?.stepId],
          ["A", idsByPrompt.get("A")],
        ]
      );
      assert.ok(!idsByPrompt.has("inserted"));
      assert.ok(
        ![...idsByPrompt.values()].includes(seeded.steps![1]._runtime?.stepId)
      );
    });

    test("keeps the authored worktree definition but strips worktree runtime on re-run", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "step" }],
        EXECUTION_STATES.COMPLETED
      );
      const sourcePath = WorkflowPaths.runFilePath(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const source = JSON.parse(
        await fs.readFile(sourcePath, "utf8")
      ) as WorkingFile;
      source.worktree = { mode: "named", branch: "feature/runtime" };
      source._runtime = {
        ...(source._runtime ?? {
          currentIndex: 1,
          executionState: EXECUTION_STATES.COMPLETED,
        }),
        worktree: makeWorktreeRuntime(),
      };
      await writeTrustedRunFile(sourcePath, source);

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const content = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.deepStrictEqual(content.worktree, source.worktree);
      assert.strictEqual(content._runtime?.worktree, undefined);
    });

    test("does not copy run token totals into a seeded run", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "step one" }],
        EXECUTION_STATES.COMPLETED
      );
      const sourcePath = WorkflowPaths.runFilePath(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const source = JSON.parse(
        await fs.readFile(sourcePath, "utf8")
      ) as WorkingFile;
      const tokenTotals: WorkflowTokenTotals = {
        total: 7,
        coverage: "complete",
        reportedAttemptCount: 1,
        attemptCount: 1,
        isFinal: true,
        byHarness: {},
        byLocalDay: {},
      };
      source._runtime = { ...source._runtime!, tokenTotals };
      await writeTempJson(sourcePath, source);

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const content = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      ) as WorkingFile;
      assert.strictEqual(content._runtime?.tokenTotals, undefined);
    });

    test("leaves the source run's file byte-for-byte unchanged", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const steps: WorkingFile["steps"] = [
        { prompt: "step one" },
      ] as WorkingFile["steps"];
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        steps,
        EXECUTION_STATES.COMPLETED
      );
      const sourcePath = WorkflowPaths.runFilePath(
        tmpWorkspace,
        workflowKey as WorkflowKey,
        runRef as RunRef
      );
      const before = await fs.readFile(sourcePath, "utf-8");

      await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );

      const after = await fs.readFile(sourcePath, "utf-8");
      assert.strictEqual(after, before);
    });

    test("applies harness/model overrides to the seeded run", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const steps: WorkingFile["steps"] = [
        { prompt: "step one" },
      ] as WorkingFile["steps"];
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        steps,
        EXECUTION_STATES.COMPLETED
      );

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any,
        { harness: "claude-cli" as any, model: "opus" }
      );
      const content = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      ) as WorkingFile;

      assert.strictEqual(content.harness, "claude-cli");
      assert.strictEqual(content.model, "opus");
    });

    test("seeded run starts at definitionRevision 1", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "step" }] as WorkingFile["steps"],
        EXECUTION_STATES.COMPLETED
      );

      const seeded = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      const content = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      ) as WorkingFile;

      assert.strictEqual(content.definitionRevision, 1);
    });

    // The manifest is what the dashboard's run list badges, and
    // `TimelineRecorder.initializeRunAt` is a no-op once manifest+events exist,
    // so an executing caller never gets a second chance to correct this. A seed
    // that is not executed (Set start position on the first step) must not
    // advertise a live run.
    test("records the seeded run's manifest state from the caller", async () => {
      tmpWorkspace = await makeTmpWorkspace();
      const { workflowKey, runRef } = await makeSourceRun(
        tmpWorkspace,
        [{ prompt: "step" }] as WorkingFile["steps"],
        EXECUTION_STATES.COMPLETED
      );
      const readManifestState = async (seededRunRef: string) =>
        (
          JSON.parse(
            await fs.readFile(
              WorkflowPaths.manifestPath(
                tmpWorkspace,
                workflowKey as WorkflowKey,
                seededRunRef as RunRef
              ),
              "utf-8"
            )
          ) as { executionState: string }
        ).executionState;

      const idle = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any
      );
      assert.strictEqual(
        await readManifestState(idle.runRef),
        EXECUTION_STATES.IDLE
      );

      const running = await WorkingFileManager.seedNewRun(
        tmpWorkspace,
        workflowKey as any,
        runRef as any,
        {},
        undefined,
        undefined,
        EXECUTION_STATES.RUNNING
      );
      assert.strictEqual(
        await readManifestState(running.runRef),
        EXECUTION_STATES.RUNNING
      );
    });
  });

  suite("beginPendingRewind", () => {
    let tmpWorkspace: string;

    afterEach(async () => {
      if (tmpWorkspace) {
        await fs
          .rm(tmpWorkspace, { recursive: true, force: true })
          .catch(() => {});
      }
    });

    async function makeCompletedRun(): Promise<{
      workflowKey: import("../../types/CtrlYokeTypes").WorkflowKey;
      runRef: import("../../types/CtrlYokeTypes").RunRef;
      runFilePath: string;
    }> {
      tmpWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-rewind-"));
      const manager = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await manager.createWorkingFile(
        "rewind-source",
        [
          { prompt: "prefix", _runtime: { startedAt: 1, completedAt: 2 } },
          { prompt: "suffix", _runtime: { startedAt: 3, completedAt: 4 } },
          { prompt: "tail", _runtime: { startedAt: 5, completedAt: 6 } },
        ],
        tmpWorkspace,
        "Rewind source"
      );
      const access = makeMockAccess();
      access.getSteps = () => [
        { prompt: "prefix", _runtime: { startedAt: 1, completedAt: 2 } },
        { prompt: "suffix", _runtime: { startedAt: 3, completedAt: 4 } },
        { prompt: "tail", _runtime: { startedAt: 5, completedAt: 6 } },
      ];
      access.getCurrentIndex = () => 3;
      access.getStatus = () => EXECUTION_STATES.COMPLETED;
      const promoted = await new WorkingFileManager(access).promoteToNewRun(
        tmpWorkspace,
        workflowKey,
        Date.now()
      );
      return {
        workflowKey,
        runRef: promoted.runRef,
        runFilePath: promoted.workingFilePath,
      };
    }

    test("atomically snapshots the source and clears only the requested suffix", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      const before = await fs.readFile(runFilePath);

      const result = await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );

      const after = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      const snapshot = await fs.readFile(
        WorkflowPaths.pendingRewindBaseFilePath(
          tmpWorkspace,
          workflowKey,
          runRef
        )
      );
      const descriptor = JSON.parse(
        await fs.readFile(
          WorkflowPaths.descriptorPath(tmpWorkspace, workflowKey),
          "utf8"
        )
      );
      assert.deepStrictEqual(
        snapshot,
        before,
        "recovery snapshot must retain exact source bytes"
      );
      assert.strictEqual(after.definitionRevision, 2);
      assert.ok(after.steps![0]._runtime?.completedAt);
      assert.ok(after.steps![1]._runtime?.stepId);
      assert.ok(after.steps![2]._runtime?.stepId);
      assert.strictEqual(Object.keys(after.steps![1]._runtime ?? {}).length, 1);
      assert.strictEqual(Object.keys(after.steps![2]._runtime ?? {}).length, 1);
      assert.deepStrictEqual(after._runtime?.pendingRewind, {
        fromStepIndex: 1,
        baseDefinitionRevision: 1,
      });
      assert.deepStrictEqual(descriptor.pendingEdit, {
        kind: "rewind",
        runRef,
        fromStepIndex: 1,
        baseDefinitionRevision: 1,
      });
      assert.strictEqual(result.definitionRevision, 2);
      assert.strictEqual(result.descriptorRevision, 3);
    });

    test("rejects stale revision pairs without changing the source run", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      const before = await fs.readFile(runFilePath, "utf8");

      await assert.rejects(
        () =>
          WorkingFileManager.beginPendingRewind(
            tmpWorkspace,
            workflowKey,
            runRef,
            1,
            2,
            2
          ),
        /definition revision conflict/i
      );
      await assert.rejects(
        () =>
          WorkingFileManager.beginPendingRewind(
            tmpWorkspace,
            workflowKey,
            runRef,
            1,
            1,
            1
          ),
        /descriptor revision conflict/i
      );
      assert.strictEqual(await fs.readFile(runFilePath, "utf8"), before);
      await assert.rejects(
        () =>
          WorkingFileManager.seedNewRun(
            tmpWorkspace,
            workflowKey,
            runRef,
            {},
            undefined,
            { definitionRevision: 2, descriptorRevision: 2 }
          ),
        /definition revision conflict/i
      );
    });

    test("newer lineage descriptors block begin, commit, and discard before run writes", async () => {
      const descriptorPath = (workflowKey: WorkflowKey) =>
        WorkflowPaths.descriptorPath(tmpWorkspace, workflowKey);
      const snapshotPath = (workflowKey: WorkflowKey, runRef: RunRef) =>
        WorkflowPaths.pendingRewindBaseFilePath(
          tmpWorkspace,
          workflowKey,
          runRef
        );
      const markDescriptorNewer = async (workflowKey: WorkflowKey) => {
        const descriptor = JSON.parse(
          await fs.readFile(descriptorPath(workflowKey), "utf8")
        );
        descriptor.schemaVersion = 99;
        await fs.writeFile(
          descriptorPath(workflowKey),
          JSON.stringify(descriptor)
        );
      };

      const begin = await makeCompletedRun();
      const beginBefore = await fs.readFile(begin.runFilePath);
      await markDescriptorNewer(begin.workflowKey);
      await assert.rejects(
        WorkingFileManager.beginPendingRewind(
          tmpWorkspace,
          begin.workflowKey,
          begin.runRef,
          1,
          1,
          2
        ),
        isNewerSchemaError
      );
      assert.deepStrictEqual(await fs.readFile(begin.runFilePath), beginBefore);
      await assert.rejects(
        fs.access(snapshotPath(begin.workflowKey, begin.runRef))
      );
      await fs.rm(tmpWorkspace, { recursive: true, force: true });
      tmpWorkspace = "";

      for (const operation of ["commit", "discard"] as const) {
        const run = await makeCompletedRun();
        await WorkingFileManager.beginPendingRewind(
          tmpWorkspace,
          run.workflowKey,
          run.runRef,
          1,
          1,
          2
        );
        const runBefore = await fs.readFile(run.runFilePath);
        const snapshotBefore = await fs.readFile(
          snapshotPath(run.workflowKey, run.runRef)
        );
        await markDescriptorNewer(run.workflowKey);
        await assert.rejects(
          operation === "commit"
            ? WorkingFileManager.commitPendingRewind(
                tmpWorkspace,
                run.workflowKey,
                run.runRef,
                2,
                3
              )
            : WorkingFileManager.discardPendingRewind(
                tmpWorkspace,
                run.workflowKey,
                run.runRef,
                2,
                3,
                true
              ),
          isNewerSchemaError
        );
        assert.deepStrictEqual(await fs.readFile(run.runFilePath), runBefore);
        assert.deepStrictEqual(
          await fs.readFile(snapshotPath(run.workflowKey, run.runRef)),
          snapshotBefore
        );
        // The next fixture needs an independent temporary workspace because its
        // lineage descriptor is intentionally left at schema version 99.
        if (operation === "commit") {
          await fs.rm(tmpWorkspace, { recursive: true, force: true });
          tmpWorkspace = "";
        }
      }
    });

    test("discard refuses a newer run schema without changing the run or snapshot", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      const rewind = await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );
      const snapshotPath = WorkflowPaths.pendingRewindBaseFilePath(
        tmpWorkspace,
        workflowKey,
        runRef
      );
      const snapshotBefore = await fs.readFile(snapshotPath);
      const current = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      Object.assign(current._runtime!, {
        schemaVersion: 99,
        futureField: "keep-me",
      });
      await fs.writeFile(runFilePath, JSON.stringify(current, null, 2));
      const runBefore = await fs.readFile(runFilePath);

      await assert.rejects(
        WorkingFileManager.discardPendingRewind(
          tmpWorkspace,
          workflowKey,
          runRef,
          2,
          rewind.descriptorRevision,
          true
        ),
        isNewerSchemaError
      );
      assert.deepStrictEqual(await fs.readFile(runFilePath), runBefore);
      assert.deepStrictEqual(await fs.readFile(snapshotPath), snapshotBefore);
    });

    test("restores the durable pending rewind state after a process restart", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );

      const restartedQueue = new PromptQueue();
      await restartedQueue.restoreFromWorkingFile(runFilePath);

      assert.deepStrictEqual(restartedQueue.getState().pendingRewind, {
        fromStepIndex: 1,
        baseDefinitionRevision: 1,
      });
      assert.strictEqual(restartedQueue.getState().currentIndex, 1);
      assert.ok(restartedQueue.getState().steps[0]._runtime?.completedAt);
      assert.ok(restartedQueue.getState().steps[1]._runtime?.stepId);
      assert.strictEqual(
        Object.keys(restartedQueue.getState().steps[1]._runtime ?? {}).length,
        1
      );
    });

    test("discards an unedited continuation by restoring the exact base snapshot", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      const before = await fs.readFile(runFilePath, "utf8");
      await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );

      const result = await WorkingFileManager.discardPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        2,
        3
      );
      assert.strictEqual(result.discarded, true);
      assert.strictEqual(await fs.readFile(runFilePath, "utf8"), before);
      await assert.rejects(
        fs.readFile(
          WorkflowPaths.pendingRewindBaseFilePath(
            tmpWorkspace,
            workflowKey,
            runRef
          )
        )
      );
      const descriptor = JSON.parse(
        await fs.readFile(
          WorkflowPaths.descriptorPath(tmpWorkspace, workflowKey),
          "utf8"
        )
      );
      assert.strictEqual(descriptor.pendingEdit, undefined);
    });

    test("clearOrphanedPendingRewind leaves a descriptor-backed rewind alone and strips an orphan", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );

      assert.strictEqual(
        await WorkingFileManager.clearOrphanedPendingRewind(
          tmpWorkspace,
          workflowKey,
          runRef
        ),
        false
      );
      const backed = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.ok(backed._runtime?.pendingRewind, "a real pending rewind stays");

      // Drop the descriptor's pendingEdit, leaving the run-file flag orphaned.
      const descriptorPath = WorkflowPaths.descriptorPath(
        tmpWorkspace,
        workflowKey
      );
      const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8"));
      delete descriptor.pendingEdit;
      await fs.writeFile(descriptorPath, JSON.stringify(descriptor));

      assert.strictEqual(
        await WorkingFileManager.clearOrphanedPendingRewind(
          tmpWorkspace,
          workflowKey,
          runRef
        ),
        true
      );
      const cleared = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.strictEqual(cleared._runtime?.pendingRewind, undefined);
      assert.strictEqual(
        cleared.definitionRevision,
        backed.definitionRevision,
        "clearing the flag is not a definition edit"
      );
    });

    test("resident queue keeps a discarded rewind snapshot and lower revision after a runtime write", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      const residentQueue = new PromptQueue();
      await residentQueue.restoreFromWorkingFile(runFilePath);

      const rewind = await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );
      residentQueue.applyPendingRewind(1, 1, rewind.definitionRevision, false);
      assert.strictEqual(residentQueue.getState().definitionRevision, 2);
      assert.ok(residentQueue.getState().pendingRewind);

      const discarded = await WorkingFileManager.discardPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        rewind.definitionRevision,
        rewind.descriptorRevision
      );
      assert.strictEqual(discarded.discarded, true);

      await residentQueue.resyncFromDisk();
      assert.deepStrictEqual(
        residentQueue
          .getState()
          .steps.map((step) => step._runtime?.completedAt),
        [2, 4, 6]
      );
      assert.strictEqual(residentQueue.getState().currentIndex, 3);
      assert.deepStrictEqual(
        [...residentQueue.getState().completedIndices],
        ["0", "1", "2"]
      );
      assert.deepStrictEqual(
        residentQueue.getState().results.map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED]
      );
      assert.strictEqual(
        residentQueue.getRuntimeStateMachine().status,
        EXECUTION_STATES.COMPLETED
      );
      await residentQueue.updateWorkingFile();

      const persisted = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(persisted.definitionRevision, 1);
      assert.deepStrictEqual(
        persisted.steps?.map((step) =>
          "prompt" in step
            ? step.prompt
            : "script" in step
              ? step.script
              : undefined
        ),
        ["prefix", "suffix", "tail"]
      );
      assert.strictEqual(persisted._runtime?.pendingRewind, undefined);
      assert.strictEqual(persisted._runtime?.currentIndex, 3);
      assert.deepStrictEqual(
        persisted.steps?.map((step) => step._runtime?.completedAt),
        [2, 4, 6]
      );
      assert.strictEqual(
        persisted._runtime?.executionState,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(residentQueue.getState().definitionRevision, 1);
      assert.strictEqual(residentQueue.getState().pendingRewind, undefined);
    });

    test("revision-conflict resync preserves the disk pending rewind", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      const residentQueue = new PromptQueue();
      await residentQueue.restoreFromWorkingFile(runFilePath);

      const rewind = await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );
      residentQueue.applyPendingRewind(1, 1, rewind.definitionRevision, false);
      residentQueue.expectDefinitionRevision(1);
      await assert.rejects(
        residentQueue.updateWorkingFileProperties({ harness: "codex-cli" }),
        /definition revision conflict/i
      );

      await residentQueue.updateWorkingFile();

      const persisted = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(persisted._runtime?.pendingRewind, {
        fromStepIndex: 1,
        baseDefinitionRevision: 1,
      });
      assert.deepStrictEqual(residentQueue.getState().pendingRewind, {
        fromStepIndex: 1,
        baseDefinitionRevision: 1,
      });
    });

    test("requires confirmation before discarding edited suffix content", async () => {
      const { workflowKey, runRef, runFilePath } = await makeCompletedRun();
      await WorkingFileManager.beginPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );
      const edited = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      (edited.steps![1] as { prompt: string }).prompt = "edited suffix";
      edited.definitionRevision = 3;
      await fs.writeFile(runFilePath, JSON.stringify(edited, null, 2));

      const declined = await WorkingFileManager.discardPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        3,
        3
      );
      assert.deepStrictEqual(declined, {
        discarded: false,
        hasSuffixEdits: true,
      });
      const accepted = await WorkingFileManager.discardPendingRewind(
        tmpWorkspace,
        workflowKey,
        runRef,
        3,
        3,
        true
      );
      assert.strictEqual(accepted.discarded, true);
      assert.ok(accepted.hasSuffixEdits);
    });
  });

  suite("appendStepsToRun", () => {
    let workspace: string;

    afterEach(async () => {
      if (workspace) {
        await fs
          .rm(workspace, { recursive: true, force: true })
          .catch(() => {});
      }
    });

    test("preserves the exact executed prefix and appends only a runtime-free tail", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-append-"));
      const draft = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await draft.createWorkingFile(
        "append-source",
        [
          {
            prompt: "prefix",
            _runtime: {
              sessionId: "session-prefix",
              startedAt: 1,
              completedAt: 2,
            },
          },
        ],
        workspace,
        "Append source"
      );
      const access = makeMockAccess();
      access.getSteps = () => [
        {
          prompt: "prefix",
          _runtime: {
            sessionId: "session-prefix",
            startedAt: 1,
            completedAt: 2,
          },
        },
      ];
      access.getCurrentIndex = () => 1;
      access.getStatus = () => EXECUTION_STATES.COMPLETED;
      const promoted = await new WorkingFileManager(access).promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const before = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf8")
      ) as WorkingFile;

      const appended = await WorkingFileManager.appendStepsToRun(
        workspace,
        workflowKey,
        promoted.runRef,
        [
          {
            prompt: "new tail",
            _runtime: { sessionId: "must-not-copy", startedAt: 1 },
          },
        ],
        1,
        100
      );

      const after = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(after.steps![0], before.steps![0]);
      assert.strictEqual(after.steps!.length, 2);
      assert.strictEqual((after.steps![1]! as PromptStep).prompt, "new tail");
      assert.ok(after.steps![1]!._runtime?.stepId);
      assert.strictEqual(
        Object.keys(after.steps![1]!._runtime ?? {}).length,
        1
      );
      assert.strictEqual(appended.definitionRevision, 2);
      await assert.rejects(
        () =>
          WorkingFileManager.appendStepsToRun(
            workspace,
            workflowKey,
            promoted.runRef,
            [{ prompt: "conflict" }],
            1,
            100
          ),
        /Definition revision conflict/
      );
    });
  });

  suite("addressed run-head mutation primitives", () => {
    let workspace: string;

    afterEach(async () => {
      if (workspace) {
        await fs
          .rm(workspace, { recursive: true, force: true })
          .catch(() => {});
      }
    });

    async function makeIdleRun(
      status: (typeof EXECUTION_STATES)[keyof typeof EXECUTION_STATES] = EXECUTION_STATES.COMPLETED,
      pending = false
    ): Promise<{
      workflowKey: import("../../types/CtrlYokeTypes").WorkflowKey;
      runRef: import("../../types/CtrlYokeTypes").RunRef;
      runFilePath: string;
    }> {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-addressed-"));
      const draft = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await draft.createWorkingFile(
        "addressed-source",
        pending
          ? [{ prompt: "first" }, { prompt: "second" }]
          : [
              { prompt: "first", _runtime: { startedAt: 1, completedAt: 2 } },
              { prompt: "second", _runtime: { startedAt: 3, completedAt: 4 } },
            ],
        workspace,
        "Addressed source"
      );
      const access = makeMockAccess();
      access.getSteps = () =>
        pending
          ? [{ prompt: "first" }, { prompt: "second" }]
          : [
              { prompt: "first", _runtime: { startedAt: 1, completedAt: 2 } },
              { prompt: "second", _runtime: { startedAt: 3, completedAt: 4 } },
            ];
      access.getCurrentIndex = () => (pending ? 0 : 2);
      access.getStatus = () => status;
      const promoted = await new WorkingFileManager(access).promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      return {
        workflowKey,
        runRef: promoted.runRef,
        runFilePath: promoted.workingFilePath,
      };
    }

    async function makeGroupedIdleRun(): Promise<{
      workflowKey: WorkflowKey;
      runRef: RunRef;
      runFilePath: string;
    }> {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-grouped-"));
      const steps: WorkingFile["steps"] = [
        { prompt: "before" },
        { prompt: "member-a" },
        { prompt: "member-b" },
        { prompt: "member-c" },
        { prompt: "after" },
      ];
      const parallelGroups = [
        { id: "group-1", startIndex: 1, endIndex: 3, failFast: false },
      ];
      const draft = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await draft.createWorkingFile(
        "grouped-source",
        steps,
        workspace,
        "Grouped source",
        undefined,
        undefined,
        parallelGroups
      );
      const access = makeMockAccess();
      access.getSteps = () => steps;
      access.getParallelGroups = () => parallelGroups;
      access.getCurrentIndex = () => 0;
      const promoted = await new WorkingFileManager(access).promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      return {
        workflowKey,
        runRef: promoted.runRef,
        runFilePath: promoted.workingFilePath,
      };
    }

    test("create, promote, and seed preserve parallel groups", async () => {
      const grouped = await makeGroupedIdleRun();
      const seeded = await WorkingFileManager.seedNewRun(
        workspace,
        grouped.workflowKey,
        grouped.runRef
      );
      const seededFile = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(seededFile.parallelGroups, [
        { id: "group-1", startIndex: 1, endIndex: 3, failFast: false },
      ]);
    });

    test("addressed insert/delete/reorder preserve and update group ranges", async () => {
      const grouped = await makeGroupedIdleRun();
      const inserted = await WorkingFileManager.insertStepAtRun(
        workspace,
        grouped.workflowKey,
        grouped.runRef,
        1,
        { prompt: "inserted" },
        1
      );
      assert.deepStrictEqual(inserted.workingFile.parallelGroups, [
        { id: "group-1", startIndex: 1, endIndex: 3, failFast: false },
      ]);
      const deleted = await RunContinuationService.removeStepsAtRun(
        workspace,
        { workflowKey: grouped.workflowKey, runRef: grouped.runRef },
        [2],
        2
      );
      assert.deepStrictEqual(deleted.workingFile.parallelGroups, [
        { id: "group-1", startIndex: 1, endIndex: 2, failFast: false },
      ]);
      const reordered = await WorkingFileManager.reorderStepsAtRun(
        workspace,
        grouped.workflowKey,
        grouped.runRef,
        [0, 2, 1, 3, 4],
        3
      );
      assert.deepStrictEqual(reordered.workingFile.parallelGroups, [
        { id: "group-1", startIndex: 1, endIndex: 2, failFast: false },
      ]);
    });

    test("addressed append and rewind apply group snapping", async () => {
      const grouped = await makeGroupedIdleRun();
      const appended = await WorkingFileManager.appendStepsToRun(
        workspace,
        grouped.workflowKey,
        grouped.runRef,
        [{ prompt: "tail" }],
        1,
        100
      );
      assert.strictEqual(appended.insertIndex, 5);
      assert.deepStrictEqual(appended.workingFile.parallelGroups, [
        { id: "group-1", startIndex: 1, endIndex: 3, failFast: false },
      ]);
      const rewound = await WorkingFileManager.beginPendingRewind(
        workspace,
        grouped.workflowKey,
        grouped.runRef,
        2,
        2,
        2
      );
      assert.strictEqual(
        rewound.workingFile._runtime?.pendingRewind?.fromStepIndex,
        1
      );
      assert.deepStrictEqual(rewound.workingFile.parallelGroups, [
        { id: "group-1", startIndex: 1, endIndex: 3, failFast: false },
      ]);
    });

    test("insertStepAtRun accepts the empty steps the Add step menu inserts", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();

      let revision = 1;
      for (const step of [
        { prompt: "" },
        { type: "script", script: "" },
        { type: "workflow", workflow: { steps: [] } },
      ] as WorkflowStep[]) {
        const result = await WorkingFileManager.insertStepAtRun(
          workspace,
          workflowKey,
          runRef,
          0,
          sanitizeClipboardWorkflowStep(step),
          revision
        );
        revision = result.definitionRevision;
      }

      const after = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(after.steps!.length, 5);
      assert.deepStrictEqual(
        after.steps!.slice(1, 4).map((step) => (step as any).type ?? "prompt"),
        ["workflow", "script", "prompt"]
      );
      assert.strictEqual((after.steps![3] as PromptStep).prompt, "");
    });

    test("insertStepAtRun keeps a linked step's link only where the run defines the same preset", async () => {
      const preset = {
        step: { prompt: "Review the diff." },
      } as StepPreset;
      const arriving = () =>
        expandStepPresetReferences({
          stepPresets: { review: preset },
          steps: [{ preset: "review" }],
        }).steps[0] as unknown as WorkflowStep;
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();

      // The run lacks the preset: inserted expanded, unlinked.
      const first = await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        arriving(),
        1
      );
      let file = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual((file.steps![1] as any).preset, undefined);
      assert.strictEqual(
        (file.steps![1] as PromptStep).prompt,
        "Review the diff."
      );

      // The same write adds the preset: the link is kept.
      await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        arriving(),
        first.definitionRevision,
        undefined,
        { stepPresets: { review: preset } }
      );
      file = JSON.parse(await fs.readFile(runFilePath, "utf8")) as WorkingFile;
      assert.strictEqual((file.steps![1] as any).preset, "review");
      assert.ok(file.stepPresets?.review);
    });

    test("insertStepAtRun splices the step and shifts currentIndex, bumping the definition revision only", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();

      const result = await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { prompt: "inserted" },
        1
      );

      assert.strictEqual(result.definitionRevision, 2);
      // The descriptor is untouched by an ordinary run-content edit: it stays
      // at whatever it was after `promoteToNewRun` allocated this run.
      assert.strictEqual(result.descriptorRevision, 2);
      const after = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(after.steps!.length, 3);
      assert.strictEqual((after.steps![1] as PromptStep).prompt, "inserted");
      assert.strictEqual(after._runtime?.currentIndex, 3);

      await assert.rejects(
        () =>
          WorkingFileManager.insertStepAtRun(
            workspace,
            workflowKey,
            runRef,
            0,
            { prompt: "stale" },
            1
          ),
        /Definition revision conflict/
      );
    });

    test("insertStepAtRun writes a conditions patch in the same revision as the step", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const gate = { usedAs: "any", script: "npm test" };

      const result = await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { prompt: "inserted" },
        1,
        undefined,
        { conditions: { tests: gate } } as any
      );

      assert.strictEqual(result.definitionRevision, 2);
      const after = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(after.steps!.length, 3);
      assert.deepStrictEqual((after as any).conditions, { tests: gate });

      // The same content again is skipped; the step still lands.
      const again = await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { prompt: "again" },
        2,
        undefined,
        { conditions: { tests: { script: "npm test", usedAs: "any" } } } as any
      );
      assert.strictEqual(again.definitionRevision, 3);
      assert.deepStrictEqual((again.workingFile as any).conditions, {
        tests: gate,
      });
    });

    test("insertStepAtRun refuses a conflicting condition name and writes nothing", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { prompt: "first" },
        1,
        undefined,
        { conditions: { tests: { usedAs: "any", script: "npm test" } } } as any
      );
      const before = await fs.readFile(runFilePath, "utf8");

      await assert.rejects(
        () =>
          WorkingFileManager.insertStepAtRun(
            workspace,
            workflowKey,
            runRef,
            0,
            { prompt: "second" },
            2,
            undefined,
            {
              conditions: {
                fresh: { usedAs: "any", script: "x" },
                tests: { usedAs: "any", script: "npm run other" },
              },
            } as any
          ),
        /different condition preset named 'tests'/
      );
      assert.strictEqual(await fs.readFile(runFilePath, "utf8"), before);
    });

    test("updateStepAtRun, updateFinalStepAtRun and appendStepsToRun write a presets patch in the same revision as the step", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const gate = { usedAs: "any", script: "npm test" } as any;
      const isolated = { mode: "isolated" };
      const read = async () =>
        JSON.parse(await fs.readFile(runFilePath, "utf8")) as any;

      const updated = await WorkingFileManager.updateStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { replace: { prompt: "edited" } as any },
        1,
        undefined,
        { conditions: { tests: gate } }
      );
      assert.strictEqual(updated.definitionRevision, 2);
      let after = await read();
      assert.strictEqual(after.steps[0].prompt, "edited");
      assert.deepStrictEqual(after.conditions, { tests: gate });

      const finalised = await WorkingFileManager.updateFinalStepAtRun(
        workspace,
        workflowKey,
        runRef,
        { prompt: "wrap up" } as any,
        undefined,
        2,
        undefined,
        { worktreePresets: { isolated } as any }
      );
      assert.strictEqual(finalised.definitionRevision, 3);
      after = await read();
      assert.strictEqual(after.finalStep.prompt, "wrap up");
      assert.deepStrictEqual(after.worktreePresets, { isolated });
      assert.deepStrictEqual(after.conditions, { tests: gate });

      const appended = await WorkingFileManager.appendStepsToRun(
        workspace,
        workflowKey,
        runRef,
        [{ prompt: "tail" } as any],
        3,
        100,
        undefined,
        true,
        undefined,
        {
          conditions: {
            tests: gate,
            lint: { usedAs: "any", script: "x" } as any,
          },
        }
      );
      assert.strictEqual(appended.definitionRevision, 4);
      after = await read();
      assert.strictEqual(after.steps.at(-1).prompt, "tail");
      assert.deepStrictEqual(Object.keys(after.conditions), ["tests", "lint"]);
    });

    test("updateStepAtRun, updateFinalStepAtRun and appendStepsToRun refuse a conflicting preset and write nothing", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      await WorkingFileManager.updateStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { replace: { prompt: "seed" } as any },
        1,
        undefined,
        {
          conditions: { tests: { usedAs: "any", script: "npm test" } as any },
          worktreePresets: { isolated: { mode: "isolated" } as any },
        }
      );
      const before = await fs.readFile(runFilePath, "utf8");
      const conflict = {
        conditions: { fresh: { usedAs: "any", script: "x" } as any },
        worktreePresets: { isolated: { mode: "merge-back" } as any },
      };

      await assert.rejects(
        () =>
          WorkingFileManager.updateStepAtRun(
            workspace,
            workflowKey,
            runRef,
            1,
            { replace: { prompt: "nope" } as any },
            2,
            undefined,
            conflict
          ),
        /different worktree preset named 'isolated'/
      );
      await assert.rejects(
        () =>
          WorkingFileManager.updateFinalStepAtRun(
            workspace,
            workflowKey,
            runRef,
            { prompt: "nope" } as any,
            undefined,
            2,
            undefined,
            conflict
          ),
        /different worktree preset named 'isolated'/
      );
      await assert.rejects(
        () =>
          WorkingFileManager.appendStepsToRun(
            workspace,
            workflowKey,
            runRef,
            [{ prompt: "nope" } as any],
            2,
            100,
            undefined,
            true,
            undefined,
            conflict
          ),
        /different worktree preset named 'isolated'/
      );
      assert.strictEqual(await fs.readFile(runFilePath, "utf8"), before);
    });

    test("updateStepsAtRun writes a presets patch with the edited steps and refuses a conflicting one", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun(
        EXECUTION_STATES.IDLE,
        true
      );
      const gate = { usedAs: "any", script: "npm test" } as any;

      const updated = await WorkingFileManager.updateStepsAtRun(
        workspace,
        workflowKey,
        runRef,
        [0],
        { endCondition: { use: "tests" } } as any,
        1,
        undefined,
        undefined,
        { conditions: { tests: gate } }
      );
      assert.strictEqual(updated.definitionRevision, 2);
      const after = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.deepStrictEqual(after.steps[0].endCondition, { use: "tests" });
      assert.deepStrictEqual(after.conditions, { tests: gate });

      const before = await fs.readFile(runFilePath, "utf8");
      await assert.rejects(
        () =>
          WorkingFileManager.updateStepsAtRun(
            workspace,
            workflowKey,
            runRef,
            [0],
            { preCondition: { use: "tests" } } as any,
            2,
            undefined,
            undefined,
            { conditions: { tests: { ...gate, script: "other" } } }
          ),
        /Cannot update the steps: .*different condition preset named 'tests'/
      );
      await assert.rejects(
        () =>
          WorkingFileManager.updateFinalStepAtRun(
            workspace,
            workflowKey,
            runRef,
            { prompt: "wrap up" } as any,
            undefined,
            2,
            undefined,
            { conditions: { tests: { ...gate, script: "other" } } }
          ),
        /Cannot save the final step: /
      );
      assert.strictEqual(await fs.readFile(runFilePath, "utf8"), before);
    });

    test("insertStepAtRun writes worktree and step preset patches too", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const result = await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { prompt: "inserted" },
        1,
        undefined,
        {
          worktreePresets: { isolated: { mode: "isolated" } as any },
          stepPresets: { fix: { step: { prompt: "fix" } } as any },
        }
      );
      assert.strictEqual(result.definitionRevision, 2);
      const after = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.deepStrictEqual(Object.keys(after.worktreePresets), ["isolated"]);
      assert.deepStrictEqual(Object.keys(after.stepPresets), ["fix"]);
    });

    test("updateStepAtRun merges updates and preserves same-kind runtime", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();

      const merged = await WorkingFileManager.updateStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { updates: { prompt: "first (edited)" } },
        1
      );
      assert.strictEqual(
        (merged.workingFile.steps![0] as PromptStep).prompt,
        "first (edited)"
      );
      assert.ok(
        merged.workingFile.steps![0]._runtime?.completedAt,
        "merge must not drop existing runtime"
      );

      const replaced = await WorkingFileManager.updateStepAtRun(
        workspace,
        workflowKey,
        runRef,
        0,
        { replace: { prompt: "replaced entirely" } },
        2
      );
      assert.strictEqual(
        (replaced.workingFile.steps![0] as PromptStep).prompt,
        "replaced entirely"
      );
      assert.ok(
        replaced.workingFile.steps![0]._runtime?.completedAt,
        "same-kind replacement must not drop existing runtime"
      );

      const after = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(after.definitionRevision, 3);
    });

    test("updateFinalStepAtRun replaces across prompt/script type changes", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const seeded = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      seeded.finalStep = {
        prompt: "final prompt",
        model: "old-model",
        _runtime: { startedAt: 10, completedAt: 20 },
      };
      await writeTrustedRunFile(runFilePath, seeded);

      const script = await WorkingFileManager.updateFinalStepAtRun(
        workspace,
        workflowKey,
        runRef,
        { type: "script", script: "npm test", timeoutSec: 0.03 },
        undefined,
        1
      );
      assert.deepStrictEqual(script.workingFile.finalStep, {
        type: "script",
        script: "npm test",
        timeoutSec: 0.03,
      });

      const prompt = await WorkingFileManager.updateFinalStepAtRun(
        workspace,
        workflowKey,
        runRef,
        { prompt: "final prompt again", harness: "codex-cli" },
        undefined,
        2
      );
      assert.deepStrictEqual(prompt.workingFile.finalStep, {
        prompt: "final prompt again",
        harness: "codex-cli",
      });
    });

    test("updateFinalStepAtRun clears a prompt final-step name", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const seeded = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      seeded.finalStep = { prompt: "final prompt", name: "Wrap-up" };
      await writeTrustedRunFile(runFilePath, seeded);

      const result = await WorkingFileManager.updateFinalStepAtRun(
        workspace,
        workflowKey,
        runRef,
        { prompt: "updated final prompt" },
        ["name"],
        1
      );

      assert.ok(result.workingFile.finalStep);
      assert.ok("prompt" in result.workingFile.finalStep);
      assert.strictEqual(
        result.workingFile.finalStep.prompt,
        "updated final prompt"
      );
      assert.strictEqual(result.workingFile.finalStep.name, undefined);
      const persisted = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(persisted.finalStep, {
        prompt: "updated final prompt",
      });
    });

    test("updateFinalStepAtRun deletes the final step on null", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const seeded = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      seeded.finalStep = { prompt: "remove me" };
      await writeTrustedRunFile(runFilePath, seeded);

      const result = await WorkingFileManager.updateFinalStepAtRun(
        workspace,
        workflowKey,
        runRef,
        null,
        undefined,
        1
      );

      assert.strictEqual(result.workingFile.finalStep, undefined);
      const after = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(after.finalStep, undefined);
      assert.strictEqual(after.definitionRevision, 2);
    });

    test("removeStepsAtRun removes pending steps and preserves currentIndex", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun(
        EXECUTION_STATES.IDLE,
        true
      );

      const result = await RunContinuationService.removeStepsAtRun(
        workspace,
        { workflowKey: workflowKey, runRef: runRef },
        [0],
        1
      );

      assert.strictEqual(result.workingFile.steps!.length, 1);
      assert.strictEqual(
        (result.workingFile.steps![0] as PromptStep).prompt,
        "second"
      );
      assert.strictEqual(result.workingFile._runtime?.currentIndex, 0);
      const after = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(after.definitionRevision, 2);
    });

    test("updateStepsAtRun accepts but removeStepsAtRun rejects the terminal failure", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun(
        EXECUTION_STATES.IDLE,
        true
      );
      const seedErroredRun = async () => {
        const seeded = JSON.parse(
          await fs.readFile(runFilePath, "utf8")
        ) as WorkingFile;
        seeded.definitionRevision = 1;
        seeded._runtime = {
          ...seeded._runtime!,
          executionState: EXECUTION_STATES.ERROR,
          currentIndex: 1,
        };
        seeded.steps![0] = {
          ...seeded.steps![0],
          _runtime: {
            ...seeded.steps![0]._runtime,
            startedAt: 1,
            completedAt: 2,
            terminalStatus: STEP_STATUS.FAILED,
            terminalFailure: true,
          },
        } as WorkflowStep;
        await writeTrustedRunFile(runFilePath, seeded);
      };

      await seedErroredRun();
      const disabled = await WorkingFileManager.updateStepsAtRun(
        workspace,
        workflowKey,
        runRef,
        [0],
        { enabled: false },
        1
      );
      assert.strictEqual(disabled.workingFile.steps![0].enabled, false);
      assert.strictEqual(disabled.workingFile._runtime?.currentIndex, 0);
      assert.strictEqual(
        disabled.workingFile.steps![0]._runtime?.startedAt,
        undefined
      );

      await seedErroredRun();
      await assert.rejects(
        RunContinuationService.removeStepsAtRun(
          workspace,
          { workflowKey: workflowKey, runRef: runRef },
          [0],
          1
        ),
        /recorded history and must stay first.*disable it/i
      );
      const afterRejectedDelete = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(afterRejectedDelete.steps!.length, 2);
      assert.strictEqual(afterRejectedDelete._runtime?.currentIndex, 1);
    });

    test("removeStepsAtRun validates atomically and writes one revision", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun(
        EXECUTION_STATES.IDLE,
        true
      );
      await assert.rejects(
        RunContinuationService.removeStepsAtRun(
          workspace,
          { workflowKey: workflowKey, runRef: runRef },
          [0, 4],
          1
        ),
        /Invalid (?:prompt|remove) index/
      );
      const before = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(before.steps?.length, 2);
      const result = await RunContinuationService.removeStepsAtRun(
        workspace,
        { workflowKey: workflowKey, runRef: runRef },
        [0, 1],
        1
      );
      assert.strictEqual(result.workingFile.steps?.length, 0);
      assert.strictEqual(result.definitionRevision, 2);
    });

    test("updateStepColorsAtRun accepts completed steps and bumps once", async () => {
      const { workflowKey, runRef } = await makeIdleRun();
      const result = await WorkingFileManager.updateStepColorsAtRun(
        workspace,
        workflowKey,
        runRef,
        [0, 1],
        "#abcdef",
        1
      );
      assert.deepStrictEqual(
        result.workingFile.steps?.map((step) => step.color),
        ["#abcdef", "#abcdef"]
      );
      assert.strictEqual(result.definitionRevision, 2);
    });

    test("updateStepsAtRun rejects invalid and completed indices atomically", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun(
        EXECUTION_STATES.IDLE,
        true
      );
      await assert.rejects(
        WorkingFileManager.updateStepsAtRun(
          workspace,
          workflowKey,
          runRef,
          [0, 5],
          { enabled: false },
          1
        ),
        /Invalid (?:prompt|remove) index/
      );
      const unchanged = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(unchanged.steps?.[0].enabled, undefined);
      assert.strictEqual(unchanged.definitionRevision, 1);

      const completed = {
        ...unchanged,
        _runtime: { currentIndex: 1, executionState: EXECUTION_STATES.IDLE },
        steps: [
          { prompt: "first", _runtime: { startedAt: 1, completedAt: 2 } },
          { prompt: "second" },
        ],
      } as WorkingFile;
      await fs.writeFile(runFilePath, JSON.stringify(completed), "utf8");
      await assert.rejects(
        WorkingFileManager.updateStepsAtRun(
          workspace,
          workflowKey,
          runRef,
          [0, 1],
          { enabled: false },
          1
        ),
        /Cannot update a step that has already run/
      );
      const stillUnchanged = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(stillUnchanged.steps?.[1].enabled, undefined);
      assert.strictEqual(stillUnchanged.definitionRevision, 1);
    });

    test("updateStepsAtRun rejects prompt-only keys on script steps and bumps once", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun(
        EXECUTION_STATES.IDLE,
        true
      );
      const before = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      before.steps![0] = { type: STEP_TYPES.SCRIPT, script: "echo one" };
      await writeTrustedRunFile(runFilePath, before);
      await assert.rejects(
        WorkingFileManager.updateStepsAtRun(
          workspace,
          workflowKey,
          runRef,
          [0, 1],
          { harness: "codex-cli" },
          1
        ),
        /Cannot bulk update harness on script step 1/
      );
      const unchanged = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(unchanged.steps?.[1].enabled, undefined);
      assert.strictEqual(unchanged.definitionRevision, 1);

      const result = await WorkingFileManager.updateStepsAtRun(
        workspace,
        workflowKey,
        runRef,
        [0, 1],
        { enabled: false },
        1
      );
      assert.deepStrictEqual(
        result.workingFile.steps?.map((step) => step.enabled),
        [false, false]
      );
      assert.strictEqual(result.definitionRevision, 2);
    });

    test("reorderStepsAtRun reorders only the pending suffix", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-addressed-"));
      const draft = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await draft.createWorkingFile(
        "reorder-source",
        [
          { prompt: "done", _runtime: { startedAt: 1, completedAt: 2 } },
          { prompt: "pending-a" },
          { prompt: "pending-b" },
        ],
        workspace,
        "Reorder source"
      );
      const access = makeMockAccess();
      access.getSteps = () => [
        { prompt: "done", _runtime: { startedAt: 1, completedAt: 2 } },
        { prompt: "pending-a" },
        { prompt: "pending-b" },
      ];
      access.getCurrentIndex = () => 1;
      access.getStatus = () => EXECUTION_STATES.PAUSED;
      const promoted = await new WorkingFileManager(access).promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      // Reordering runs against an idle definition head; stop() the runtime
      // marker down to COMPLETED so the addressed-mutation execution-state
      // guard (RUNNING/PAUSING/CANCELLING/PAUSED all rejected) doesn't fire —
      // only the pending-suffix split (currentIndex=1) matters for this test.
      const idleFile = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf8")
      ) as WorkingFile;
      idleFile._runtime = {
        ...idleFile._runtime!,
        executionState: EXECUTION_STATES.STOPPED,
      };
      await fs.writeFile(
        promoted.workingFilePath,
        JSON.stringify(idleFile, null, 2)
      );

      const result = await WorkingFileManager.reorderStepsAtRun(
        workspace,
        workflowKey,
        promoted.runRef,
        [1, 0],
        1
      );

      assert.strictEqual(result.workingFile.steps!.length, 3);
      assert.strictEqual(
        (result.workingFile.steps![0] as PromptStep).prompt,
        "done"
      );
      assert.strictEqual(
        (result.workingFile.steps![1] as PromptStep).prompt,
        "pending-b"
      );
      assert.strictEqual(
        (result.workingFile.steps![2] as PromptStep).prompt,
        "pending-a"
      );
    });

    test("syncStepsForUndoRedoAtRun preserves existing runtime for unchanged-position steps", async () => {
      const { workflowKey, runRef } = await makeIdleRun(
        EXECUTION_STATES.COMPLETED,
        true
      );

      const result = await WorkingFileManager.syncStepsForUndoRedoAtRun(
        workspace,
        workflowKey,
        runRef,
        [{ prompt: "first" }, { prompt: "second (renamed)" }],
        1
      );

      assert.ok(result.workingFile.steps![0]._runtime?.stepId);
      assert.strictEqual(
        (result.workingFile.steps![1] as PromptStep).prompt,
        "second (renamed)"
      );
      assert.ok(result.workingFile.steps![1]._runtime?.stepId);
    });

    test("syncStepsForUndoRedoAtRun rejects changes to stopped executed steps", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const current = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      const executed = current.steps![0];
      const pending = current.steps![1];
      const changed = [{ ...executed, prompt: "rewritten" }, pending];
      await assert.rejects(
        () =>
          WorkingFileManager.syncStepsForUndoRedoAtRun(
            workspace,
            workflowKey,
            runRef,
            changed,
            current.definitionRevision!
          ),
        /already run/
      );
      await assert.rejects(
        () =>
          WorkingFileManager.syncStepsForUndoRedoAtRun(
            workspace,
            workflowKey,
            runRef,
            [pending],
            current.definitionRevision!
          ),
        /already run/
      );
    });

    test("syncStepsForUndoRedoAtRun restores runtime by stepId after deleting a middle pending step", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-undo-id-"));
      const sourceSteps: PromptStep[] = [
        {
          prompt: "done",
          _runtime: { stepId: "done" },
        },
        { prompt: "A" },
        {
          prompt: "B",
          _runtime: { stepId: "step-b" },
        },
      ];
      const draft = new WorkingFileManager(makeMockAccess());
      const { workflowKey } = await draft.createWorkingFile(
        "undo-id-source",
        sourceSteps,
        workspace,
        "Undo ID source"
      );
      const access = makeMockAccess();
      access.getSteps = () => sourceSteps;
      access.getCurrentIndex = () => 1;
      const promoted = await new WorkingFileManager(access).promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const before = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf8")
      ) as WorkingFile;
      const [doneStep, stepA, stepB] = before.steps!;
      assert.ok(doneStep._runtime?.stepId);
      assert.ok(stepA._runtime?.stepId);
      assert.ok(stepB._runtime?.stepId);

      const deleted = await RunContinuationService.removeStepsAtRun(
        workspace,
        { workflowKey: workflowKey, runRef: promoted.runRef },
        [1],
        before.definitionRevision!
      );
      const restored = await WorkingFileManager.syncStepsForUndoRedoAtRun(
        workspace,
        workflowKey,
        promoted.runRef,
        [
          {
            prompt: "done",
            _runtime: {
              ...doneStep._runtime!,
            },
          },
          { prompt: "A", _runtime: { stepId: stepA._runtime!.stepId } },
          { prompt: "B", _runtime: { stepId: stepB._runtime!.stepId } },
        ],
        deleted.definitionRevision
      );

      assert.deepStrictEqual(
        restored.workingFile.steps!.map((step) => step._runtime?.stepId),
        [
          doneStep._runtime!.stepId,
          stepA._runtime!.stepId,
          stepB._runtime!.stepId,
        ]
      );
      assert.strictEqual(
        restored.workingFile.steps![1]._runtime?.completedAt,
        undefined
      );
      assert.strictEqual(
        executionRuntime(restored.workingFile.steps![1])?.sessionId,
        undefined
      );
      assert.strictEqual(
        executionRuntime(restored.workingFile.steps![2])?.sessionId,
        undefined
      );

      const inserted = await WorkingFileManager.insertStepAtRun(
        workspace,
        workflowKey,
        promoted.runRef,
        1,
        { prompt: "inserted" },
        restored.definitionRevision
      );
      assert.strictEqual(inserted.workingFile.steps!.length, 4);
    });

    test("updatePropertiesAtRun applies a diff and updateWorkflowNameAtRun renames", async () => {
      const { workflowKey, runRef } = await makeIdleRun();

      const properties = await WorkingFileManager.updatePropertiesAtRun(
        workspace,
        workflowKey,
        runRef,
        { harness: "claude-cli" },
        1
      );
      assert.deepStrictEqual(properties.appliedKeys, ["harness"]);
      assert.strictEqual(properties.workingFile.harness, "claude-cli");

      const renamed = await WorkingFileManager.updateWorkflowNameAtRun(
        workspace,
        workflowKey,
        runRef,
        "Renamed run",
        2
      );
      assert.strictEqual(renamed.descriptorRevision, 3);
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        workflowKey
      );
      assert.strictEqual(descriptor.workflowName, "Renamed run");
    });

    test("updatePropertiesAtRun leaves definitionRevision alone when nothing changed", async () => {
      // Same regression as the instance-bound path: an addressed write that
      // persists nothing must not supersede the revision the client is holding.
      const { workflowKey, runRef } = await makeIdleRun();
      const endCondition = { script: "exit 0" };

      const first = await WorkingFileManager.updatePropertiesAtRun(
        workspace,
        workflowKey,
        runRef,
        { endCondition },
        1
      );
      assert.strictEqual(first.definitionRevision, 2);

      const repeat = await WorkingFileManager.updatePropertiesAtRun(
        workspace,
        workflowKey,
        runRef,
        { endCondition: { ...endCondition } },
        2
      );
      assert.deepStrictEqual(repeat.appliedKeys, []);
      assert.strictEqual(repeat.definitionRevision, 2);
    });

    test("rejects an addressed edit while the run is RUNNING", async () => {
      const { workflowKey, runRef } = await makeIdleRun(
        EXECUTION_STATES.RUNNING
      );

      await assert.rejects(
        () =>
          WorkingFileManager.insertStepAtRun(
            workspace,
            workflowKey,
            runRef,
            0,
            { prompt: "should not land" },
            1
          ),
        /Cannot edit while run is in state/
      );
    });

    test("property edits pass through a pending rewind on this run; step-topology edits stay blocked", async () => {
      const { workflowKey, runRef } = await makeIdleRun();
      await WorkingFileManager.beginPendingRewind(
        workspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );

      const properties = await WorkingFileManager.updatePropertiesAtRun(
        workspace,
        workflowKey,
        runRef,
        { harness: "codex-cli" },
        2
      );
      assert.strictEqual(properties.workingFile.harness, "codex-cli");

      await assert.rejects(
        () =>
          WorkingFileManager.insertStepAtRun(
            workspace,
            workflowKey,
            runRef,
            0,
            { prompt: "blocked during rewind" },
            3
          ),
        /draft or pending continuation/
      );
    });

    test("instance-bound property edit succeeds during a pending rewind and its value survives (Continue path)", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      await WorkingFileManager.beginPendingRewind(
        workspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );

      const access = makeMockAccess(runFilePath);
      const instanceManager = new WorkingFileManager(access);
      instanceManager.expectDefinitionRevision(2);
      const result = await instanceManager.updateWorkingFileProperties({
        harness: "codex-cli",
      });

      assert.strictEqual(result?.workingFile.harness, "codex-cli");
      const onDisk = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(onDisk.harness, "codex-cli");
      assert.ok(
        onDisk._runtime?.pendingRewind,
        "pending rewind stays active until Continue/Discard explicitly resolves it"
      );
    });

    test("Discard after an instance-bound property edit made during a pending rewind reverts the property, not just the suffix", async () => {
      const { workflowKey, runRef, runFilePath } = await makeIdleRun();
      const beforeRewind = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(beforeRewind.harness, undefined);

      await WorkingFileManager.beginPendingRewind(
        workspace,
        workflowKey,
        runRef,
        1,
        1,
        2
      );

      const access = makeMockAccess(runFilePath);
      const instanceManager = new WorkingFileManager(access);
      instanceManager.expectDefinitionRevision(2);
      await instanceManager.updateWorkingFileProperties({
        harness: "codex-cli",
      });

      const discarded = await WorkingFileManager.discardPendingRewind(
        workspace,
        workflowKey,
        runRef,
        3,
        3
      );

      assert.strictEqual(discarded.discarded, true);
      if (discarded.discarded) {
        assert.strictEqual(discarded.workingFile.harness, beforeRewind.harness);
      }
      const onDisk = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(onDisk.harness, beforeRewind.harness);
    });
  });
});

suite("WorkingFileManager one-shot definition revision expectation", () => {
  let workspace: string;

  afterEach(async () => {
    if (workspace) {
      await fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("does not carry a rejected expectation into the next write", async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-expectation-"));
    const workingFilePath = path.join(workspace, "workflow.ctrlyoke.json");
    await writeTempJson(workingFilePath, makeMinimalWorkingFile());
    const manager = new WorkingFileManager(makeMockAccess(workingFilePath));

    manager.expectDefinitionRevision(9);
    await assert.rejects(
      () => manager.updateWorkingFileProperties({ harness: "claude-cli" }),
      /Definition revision conflict/
    );

    // The stale expectation must not survive to guard an unrelated later write.
    const result = await manager.updateWorkingFileProperties({
      harness: "claude-cli",
    });
    assert.strictEqual(result?.workingFile.harness, "claude-cli");
    assert.strictEqual(result?.workingFile.definitionRevision, 2);
  });

  test("does not carry an expectation past a write that changed nothing", async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-ws-expectation-"));
    const workingFilePath = path.join(workspace, "workflow.ctrlyoke.json");
    await writeTempJson(workingFilePath, {
      ...makeMinimalWorkingFile(),
      harness: "claude-cli",
    });
    const manager = new WorkingFileManager(makeMockAccess(workingFilePath));

    manager.expectDefinitionRevision(1);
    // No-op: the property already holds this value, so nothing is written.
    await manager.updateWorkingFileProperties({ harness: "claude-cli" });

    const result = await manager.updateWorkingFileProperties({
      model: "sonnet",
    });
    assert.strictEqual(result?.workingFile.model, "sonnet");
  });
});

suite("WorkingFileManager persisted write and linked steps", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await removeTempDir(dir);
    dir = "";
  });

  test("a persisted write drops a stale preset marker on the queue's own steps", async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-wfm-links-"));
    const workingFilePath = path.join(dir, "workflow.ctrlyoke.json");
    const authored = {
      stepPresets: {
        review: { step: { prompt: "Review the diff." } },
        tidy: { step: { prompt: "Tidy up." } },
      },
      steps: [{ preset: "review" }, { preset: "tidy" }],
    };
    const queueSteps = expandStepPresetReferences(structuredClone(authored))
      .steps as unknown as WorkflowStep[];
    // The first step was edited without going through its preset; the second
    // still matches its fingerprint.
    (queueSteps[0] as { prompt: string }).prompt = "Edited by hand.";
    const file: WorkingFile = {
      startedAt: 1,
      definitionRevision: 1,
      stepPresets: authored.stepPresets,
      steps: [{ prompt: "placeholder" }],
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.IDLE },
    } as WorkingFile;
    await writeTempJson(workingFilePath, file);

    const access = {
      ...makeMockAccess(workingFilePath),
      getSteps: () => queueSteps,
    };
    await new WorkingFileManager(access).updateWorkingFile();

    const persisted = JSON.parse(
      await fs.readFile(workingFilePath, "utf8")
    ) as WorkingFile;
    const steps = persisted.steps as unknown as Array<Record<string, unknown>>;
    assert.strictEqual(steps[0].prompt, "Edited by hand.");
    assert.strictEqual(steps[0].preset, undefined);
    assert.strictEqual(steps[1].preset, "tidy");
    assert.strictEqual(steps[1].prompt, undefined);
    assert.ok(!JSON.stringify(persisted).includes("presetLink"));
    // The queue's own copy of the edited step no longer claims the link.
    assert.strictEqual(
      (queueSteps[0] as { presetLink?: unknown }).presetLink,
      undefined
    );
    assert.ok(
      (queueSteps[1] as { presetLink?: unknown }).presetLink !== undefined
    );
  });
});
