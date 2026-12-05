import { Log } from "../../utils/Log";
import { workflowStep } from "../helpers/workflowStepAssertions";
import { WorkflowInstanceRegistry } from "../../core/orchestration/WorkflowInstanceRegistry";
import { TestWorkflowInstanceRegistryHost } from "../helpers/workflowInstanceRegistryHost";
import { childRunStateOf } from "../../core/orchestration/ChildRunStateFile";
import { withoutChildRunName } from "../../core/WorkingFileManager";
import { DefinitionRevisionConflictError } from "../../core/orchestration/RevisionPrecondition";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { wrapperBodyOf } from "../../core/InlineProjection";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { withFileLock } from "../../utils/FileLockUtils";
import { RUN_CONTINUATION_ACTIONS } from "../../types/DashboardConstants";
import { setup, suite, teardown, test } from "mocha";
import {
  ChildSnapshotRecorder,
  CHILD_SNAPSHOT_WARNING_BYTES,
  type ChildSnapshotOutcome,
  assertOnlySnapshotsAdded,
} from "../../core/orchestration/ChildSnapshotRecorder";
import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
  runAddressFilePath,
} from "../helpers/childRunTree";
import {
  isChildRunAddress,
  type RunAddress,
} from "../../types/SubWorkflowTypes";
import {
  EXECUTION_STATES,
  WORKTREE_EDIT_KINDS,
} from "../../types/DashboardConstants";
import { PromptQueue } from "../../core/PromptQueue";
import type {
  ResolvedWorkflowSnapshot,
  SubWorkflowStep,
  WorkflowTokenTotals,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { STEP_TYPES } from "../../types/DashboardConstants";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

async function registerLiveQueue(address: RunAddress, stateRoot: string) {
  const registry = new WorkflowInstanceRegistry(
    new TestWorkflowInstanceRegistryHost()
  );
  const instance = registry.createExternalWorkflowInstance();
  instance.getRunAddress = () => structuredClone(address);
  instance.getStateRoot = () => stateRoot;
  instance.promptQueue.setWorkingFileWorkspaceRoot(stateRoot);
  await instance.promptQueue.restoreFromWorkingFile(
    runAddressFilePath(stateRoot, address)
  );
  return {
    queue: instance.promptQueue,
    dispose: () => {
      registry.dispose();
      instance.dispose();
    },
  };
}

suite("ChildSnapshotRecorder", () => {
  let root: string;
  setup(() => {
    root = makeTempDir("snapshot-recorder-");
  });
  teardown(() => removeTempDir(root));
  const wrapper = (workflow: string): SubWorkflowStep => ({
    type: STEP_TYPES.WORKFLOW,
    workflow,
  });
  const snapshot = (sourceHash: string): ResolvedWorkflowSnapshot => ({
    definition: { steps: [{ prompt: "child" }] },
    sourcePath: path.join(root, "child.yaml"),
    sourceHash,
    loadedAt: 1,
  });
  test("warns only above 256 KB serialized UTF-8 bytes without capping snapshots", async () => {
    const original = Log.warn;
    const warnings: string[] = [];
    Log.warn = (message, ...args) => {
      if (message.startsWith("[ChildSnapshotRecorder] Snapshot "))
        warnings.push(message);
      original.call(Log, message, ...args);
    };
    try {
      const parent = await createRunParent(
        root,
        [wrapper("a"), wrapper("b")],
        0
      );
      const file = await readWorkingFile(parent.runPath);
      const entries = file.steps!.map((step, index) => {
        const value = snapshot("large");
        value.definition.steps = [{ prompt: "" }];
        const overhead = Buffer.byteLength(JSON.stringify(value), "utf8");
        const payloadBytes = CHILD_SNAPSHOT_WARNING_BYTES + index - overhead;
        value.definition.steps = [
          {
            prompt:
              "é".repeat(Math.floor(payloadBytes / 2)) +
              "x".repeat(payloadBytes % 2),
          },
        ];
        assert.strictEqual(
          Buffer.byteLength(JSON.stringify(value), "utf8"),
          CHILD_SNAPSHOT_WARNING_BYTES + index
        );
        return {
          selector: { stepId: step._runtime!.stepId! },
          workflowRef: index ? "b" : "a",
          snapshot: value,
        };
      });
      const address = {
        workflowKey: parent.workflowKey,
        runRef: parent.runRef,
      };
      const recorded = await ChildSnapshotRecorder.record(
        root,
        address,
        entries
      );
      assert.ok(recorded.every((result) => result.ok));
      assert.strictEqual(warnings.length, 1);
      assert.match(warnings[0], /262145 bytes/);
      const stored = workflowStep(
        (await readWorkingFile(parent.runPath)).steps![1]
      ).resolvedWorkflow!;
      assert.strictEqual(
        (stored.definition.steps![0] as { prompt: string }).prompt,
        (entries[1].snapshot.definition.steps![0] as { prompt: string }).prompt
      );
      assert.strictEqual(stored.sourceHash, entries[1].snapshot.sourceHash);
      await ChildSnapshotRecorder.record(root, address, entries);
      assert.strictEqual(
        warnings.length,
        1,
        "reusing a snapshot does not warn again"
      );
    } finally {
      Log.warn = original;
    }
  });

  test("snapshot guard rejects every change outside the added snapshot", () => {
    const nested: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "a",
    };
    nested._runtime = { stepId: "p1" };
    nested.resolvedWorkflow = undefined;
    const outer = inlineWrapperStep("outer", [
      nested,
      { stepId: "p2", prompt: "tail" },
    ]);
    const before: WorkingFile = {
      steps: [outer],
      definitionRevision: 1,
      startedAt: 1,
    };
    const paths = [["outer", "p1"]];
    const after = structuredClone(before);
    const body = wrapperBodyOf(after.steps![0])!.body;
    assert.ok("steps" in body && body.steps);
    const target = body.steps[0];
    assert.ok("type" in target && target.type === STEP_TYPES.WORKFLOW);
    target.resolvedWorkflow = snapshot("first");
    assert.doesNotThrow(() => assertOnlySnapshotsAdded(before, after, paths));
    for (const change of [
      (file: WorkingFile) => {
        const step = wrapperBodyOf(file.steps![0])!.body;
        assert.ok("steps" in step && step.steps);
        const item = step.steps[0];
        assert.ok("type" in item && item.type === STEP_TYPES.WORKFLOW);
        item.workflow = "changed";
      },
      (file: WorkingFile) => {
        file.vars = { extra: "key" };
      },
      (file: WorkingFile) => {
        const body = wrapperBodyOf(file.steps![0])!.body;
        assert.ok("steps" in body && body.steps);
        const tail = body.steps[1];
        assert.ok("prompt" in tail);
        tail.prompt = "changed";
      },
    ]) {
      const invalid = structuredClone(after);
      change(invalid);
      assert.throws(
        () => assertOnlySnapshotsAdded(before, invalid, paths),
        /outside snapshots/
      );
    }
    const replaced = structuredClone(after);
    const replacedBody = wrapperBodyOf(replaced.steps![0])!.body;
    assert.ok("steps" in replacedBody && replacedBody.steps);
    const replacedStep = replacedBody.steps[0];
    assert.ok(
      "type" in replacedStep && replacedStep.type === STEP_TYPES.WORKFLOW
    );
    replacedStep.resolvedWorkflow = snapshot("second");
    assert.throws(
      () => assertOnlySnapshotsAdded(after, replaced, paths),
      /invalid snapshot change/
    );
  });

  for (const shorthand of [false, true]) {
    test(`records in an authored ${shorthand ? "shorthand" : "queue"} body without stored IDs`, async () => {
      const outer: SubWorkflowStep = {
        type: STEP_TYPES.WORKFLOW,
        workflow: shorthand
          ? wrapper("nested")
          : { steps: [wrapper("nested")] },
      };
      const parent = await createRunParent(root, [outer], 0);
      const file = await readWorkingFile(parent.runPath);
      const actual = file.steps![0];
      assert.ok(actual.type === STEP_TYPES.WORKFLOW);
      // Reproduce a trusted older body before run-file writes filled its IDs.
      actual.workflow = outer.workflow;
      await writeTrustedRunFile(parent.runPath, file);
      const child = [
        { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
      ];
      const address = childAddressOf(parent, child);
      assert.ok(isChildRunAddress(address));
      await writeJoinedChildRunFixture({
        stateRoot: root,
        ...parent,
        child,
        wrapper: actual,
        currentIndex: 0,
        state: EXECUTION_STATES.RUNNING,
      });
      await withFileLock(
        WorkflowPaths.childRunStatePath(root, address),
        async () => {
          await ChildSnapshotRecorder.record(root, address, [
            {
              selector: { stepId: "p1" },
              workflowRef: "nested",
              snapshot: snapshot("first"),
            },
          ]);
        }
      );
      const joined = await ChildRunStore.readJoined(root, address);
      const step = joined.workingFile.steps![0];
      assert.ok(step.type === STEP_TYPES.WORKFLOW);
      assert.strictEqual(step.resolvedWorkflow?.sourceHash, "first");
    });
  }

  test("records a batch once and keeps the first snapshot", async () => {
    const parent = await createRunParent(
      root,
      [wrapper("a"), wrapper("b"), wrapper("c")],
      0
    );
    const file = await readWorkingFile(parent.runPath);
    const entries = file.steps!.map((step, i) => ({
      selector: { stepId: step._runtime!.stepId! },
      workflowRef: ["a", "b", "c"][i],
      snapshot: snapshot("first"),
    }));
    const address = { workflowKey: parent.workflowKey, runRef: parent.runRef };
    const results = await ChildSnapshotRecorder.record(root, address, entries);
    assert.strictEqual(results.length, 3);
    const recorded = await readWorkingFile(parent.runPath);
    assert.strictEqual(
      recorded.definitionRevision,
      (file.definitionRevision ?? 1) + 1
    );
    assert.deepStrictEqual(
      recorded.steps!.map(
        (step) => workflowStep(step).resolvedWorkflow?.sourceHash
      ),
      ["first", "first", "first"]
    );
    const again = await ChildSnapshotRecorder.record(
      root,
      address,
      entries.map((entry) => ({ ...entry, snapshot: snapshot("second") }))
    );
    assert.ok(again[0].ok);
    assert.strictEqual(again[0].snapshot.sourceHash, "first");
    assert.strictEqual(
      (await readWorkingFile(parent.runPath)).definitionRevision,
      recorded.definitionRevision
    );
    const [refused] = await ChildSnapshotRecorder.record(root, address, [
      { ...entries[0], workflowRef: "changed" },
    ]);
    assert.ok(!refused.ok);
    assert.match(refused.failureMessage, /changed since/);
  });
  test("a changed wrapper fails alone while its sibling records in one revision", async () => {
    const parent = await createRunParent(root, [wrapper("a"), wrapper("b")], 0);
    const before = await readWorkingFile(parent.runPath);
    const entries = before.steps!.map((step, i) => ({
      selector: { stepId: step._runtime!.stepId! },
      workflowRef: ["a", "b"][i],
      snapshot: snapshot("first"),
    }));
    const changed = before.steps![0];
    assert.ok(changed.type === STEP_TYPES.WORKFLOW);
    changed.workflow = "other";
    await writeTrustedRunFile(parent.runPath, before);
    const results = await ChildSnapshotRecorder.record(
      root,
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      entries
    );
    assert.ok(!results[0].ok);
    assert.match(results[0].failureMessage, /changed since/);
    assert.ok(results[1].ok);
    const after = await readWorkingFile(parent.runPath);
    assert.strictEqual(
      after.definitionRevision,
      (before.definitionRevision ?? 1) + 1
    );
    assert.strictEqual(
      workflowStep(after.steps![0]).resolvedWorkflow,
      undefined
    );
    assert.strictEqual(
      workflowStep(after.steps![1]).resolvedWorkflow?.sourceHash,
      "first"
    );
  });

  test("a runtime flush preserves a record and stale edits resync", async () => {
    const parent = await createRunParent(
      root,
      [wrapper("a"), { prompt: "tail" }],
      0
    );
    const file = await readWorkingFile(parent.runPath);
    file._runtime!.executionState = EXECUTION_STATES.RUNNING;
    await writeTrustedRunFile(parent.runPath, file);
    const queue = new PromptQueue();
    const staleQueue = new PromptQueue();
    await queue.restoreFromWorkingFile(parent.runPath);
    await staleQueue.restoreFromWorkingFile(parent.runPath);
    await ChildSnapshotRecorder.record(
      root,
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      [
        {
          selector: { stepId: parent.wrapperId },
          workflowRef: "a",
          snapshot: snapshot("first"),
        },
      ]
    );
    const totals: WorkflowTokenTotals = {
      total: 42,
      coverage: "complete",
      reportedAttemptCount: 1,
      attemptCount: 1,
      isFinal: false,
      byHarness: {},
      byLocalDay: {},
    };
    queue.setTokenTotals(totals);
    await queue.updateWorkingFile(true);
    assert.deepStrictEqual(
      (await readWorkingFile(parent.runPath))._runtime?.tokenTotals,
      totals
    );
    await assert.rejects(
      staleQueue.replaceStep(1, { prompt: "edited" }),
      (error: unknown) =>
        error instanceof DefinitionRevisionConflictError &&
        error.expected === file.definitionRevision &&
        error.actual === file.definitionRevision! + 1
    );
    assert.strictEqual(
      workflowStep(staleQueue.getState().steps[0]).resolvedWorkflow?.sourceHash,
      "first"
    );
    assert.strictEqual(
      workflowStep((await readWorkingFile(parent.runPath)).steps![0])
        .resolvedWorkflow?.sourceHash,
      "first"
    );
  });
  test("the registry adopts a root parent record by address value", async () => {
    const parent = await createRunParent(root, [wrapper("a")], 0);
    const file = await readWorkingFile(parent.runPath);
    file._runtime!.executionState = EXECUTION_STATES.RUNNING;
    await writeTrustedRunFile(parent.runPath, file);
    const address = { workflowKey: parent.workflowKey, runRef: parent.runRef };
    const registry = await registerLiveQueue(address, root);
    const { queue } = registry;
    try {
      await ChildSnapshotRecorder.record(root, address, [
        {
          selector: { stepId: parent.wrapperId },
          workflowRef: "a",
          snapshot: snapshot("first"),
        },
      ]);
      assert.strictEqual(
        workflowStep(queue.getState().steps[0]).resolvedWorkflow?.sourceHash,
        "first"
      );
    } finally {
      registry.dispose();
    }
  });

  test("refuses an untrusted root", async () => {
    const parent = await createRunParent(root, [wrapper("a")], 0);
    const file = await readWorkingFile(parent.runPath);
    file.steps![0].name = "outside";
    await fs.writeFile(parent.runPath, JSON.stringify(file));
    await assert.rejects(
      ChildSnapshotRecorder.record(
        root,
        { workflowKey: parent.workflowKey, runRef: parent.runRef },
        [
          {
            selector: { stepId: parent.wrapperId },
            workflowRef: "a",
            snapshot: snapshot("first"),
          },
        ]
      ),
      /outside ctrlyoke/
    );
  });
  test("refuses while the lineage has a draft or pending rewind and writes nothing", async () => {
    const parent = await createRunParent(root, [wrapper("a")], 0);
    const address = { workflowKey: parent.workflowKey, runRef: parent.runRef };
    const repository = new WorkflowLineageRepository();
    const before = await fs.readFile(parent.runPath, "utf8");
    const pendingEdits = [
      { kind: WORKTREE_EDIT_KINDS.DRAFT },
      {
        kind: WORKTREE_EDIT_KINDS.REWIND,
        runRef: parent.runRef,
        fromStepIndex: 0,
        baseDefinitionRevision: 1,
      },
    ] as const;
    for (const pendingEdit of pendingEdits) {
      await repository.updateDescriptor(
        root,
        parent.workflowKey,
        (descriptor) => ({ ...descriptor, pendingEdit })
      );
      await assert.rejects(
        ChildSnapshotRecorder.record(root, address, [
          {
            selector: { stepId: parent.wrapperId },
            workflowRef: "a",
            snapshot: snapshot("first"),
          },
        ]),
        /draft or pending continuation/,
        pendingEdit.kind
      );
      assert.strictEqual(
        await fs.readFile(parent.runPath, "utf8"),
        before,
        `${pendingEdit.kind} left the run file untouched`
      );
    }
  });
  test("racing records use one snapshot", async () => {
    const parent = await createRunParent(root, [wrapper("a")], 0);
    const address = { workflowKey: parent.workflowKey, runRef: parent.runRef };
    const record = (hash: string) =>
      ChildSnapshotRecorder.record(root, address, [
        {
          selector: { stepId: parent.wrapperId },
          workflowRef: "a",
          snapshot: snapshot(hash),
        },
      ]);
    const [first, second] = await Promise.all([
      record("first"),
      record("second"),
    ]);
    assert.ok(first[0].ok && second[0].ok);
    assert.strictEqual(
      first[0].snapshot.sourceHash,
      second[0].snapshot.sourceHash
    );
    assert.strictEqual(
      (await readWorkingFile(parent.runPath)).definitionRevision,
      2
    );
  });
  test("records inside a joined running parent without changing its timeline revision", async () => {
    const nested: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "nested",
      _runtime: { stepId: "p1" },
    };
    const parent = await createRunParent(
      root,
      [
        inlineWrapperStep("outer", [
          nested,
          inlineWrapperStep("p2", [{ stepId: "p1", prompt: "inline" }]),
        ]),
      ],
      0
    );
    const rootFile = await readWorkingFile(parent.runPath);
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ] as const;
    const address = childAddressOf(
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      child
    );
    assert.ok(isChildRunAddress(address));
    await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child,
      wrapper: workflowStep(rootFile.steps![0]),
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
    });
    const before = childRunStateOf(
      withoutChildRunName(
        (await ChildRunStore.readJoined(root, address)).workingFile
      )
    );
    const registry = await registerLiveQueue(address, root);
    const { queue } = registry;
    try {
      await ChildSnapshotRecorder.record(root, address, [
        {
          selector: { stepId: "p1" },
          workflowRef: "nested",
          snapshot: snapshot("first"),
        },
      ]);
      assert.strictEqual(
        workflowStep(queue.getState().steps[0]).resolvedWorkflow?.sourceHash,
        "first"
      );
    } finally {
      registry.dispose();
    }
    const joinedAfter = (await ChildRunStore.readJoined(root, address))
      .workingFile;
    const after = childRunStateOf(withoutChildRunName(joinedAfter), before);
    assert.strictEqual(after.definitionHash, before.definitionHash);
    assert.strictEqual(after.timelineRevision, before.timelineRevision);
    const inlineFollowUp = structuredClone(joinedAfter);
    const inlineBody = wrapperBodyOf(inlineFollowUp.steps![1])!.body;
    assert.ok("steps" in inlineBody && inlineBody.steps);
    inlineBody.steps.push({ prompt: "follow-up" });
    const changed = childRunStateOf(withoutChildRunName(inlineFollowUp), after);
    assert.notStrictEqual(changed.definitionHash, after.definitionHash);
    assert.strictEqual(changed.timelineRevision, after.timelineRevision + 1);
    const joined = await ChildRunStore.readJoined(root, address);
    assert.strictEqual(
      workflowStep(joined.workingFile.steps![0]).resolvedWorkflow?.sourceHash,
      "first"
    );
  });
  test("serializes with a child definition transaction in lock order", async () => {
    const nested: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "nested",
      _runtime: { stepId: "p1" },
    };
    const parent = await createRunParent(
      root,
      [inlineWrapperStep("outer", [nested])],
      0
    );
    const rootFile = await readWorkingFile(parent.runPath);
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ] as const;
    const address = childAddressOf(
      { workflowKey: parent.workflowKey, runRef: parent.runRef },
      child
    );
    assert.ok(isChildRunAddress(address));
    await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child,
      wrapper: workflowStep(rootFile.steps![0]),
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
    });
    let recording!: Promise<ChildSnapshotOutcome[]>;
    let mutation!: Promise<unknown>;
    let release!: () => void;
    const continueRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const atRoot = new Promise<void>((resolve) => {
      entered = resolve;
    });
    class BarrierRepository extends WorkflowLineageRepository {
      override async readDescriptor(
        ...args: Parameters<WorkflowLineageRepository["readDescriptor"]>
      ) {
        entered();
        await continueRead;
        return super.readDescriptor(...args);
      }
    }
    // Holding the root file makes the recorder hold the descriptor while
    // waiting here. Its injected repository signals entry under both locks.
    await withFileLock(parent.runPath, async () => {
      recording = ChildSnapshotRecorder.record(
        root,
        address,
        [
          {
            selector: { stepId: "p1" },
            workflowRef: "nested",
            snapshot: snapshot("first"),
          },
        ],
        { lineageRepository: new BarrierRepository() }
      );
    });
    await atRoot;
    mutation = assert.rejects(
      ChildDefinitionTransaction.mutate(
        root,
        address,
        1,
        (joined) => ({
          workingFile: {
            ...joined,
            steps: [...joined.steps!, { prompt: "added" }],
          },
          result: undefined,
        }),
        { action: RUN_CONTINUATION_ACTIONS.APPEND }
      ),
      DefinitionRevisionConflictError
    );
    release();
    await Promise.all([recording, mutation]);
    const joined = await ChildRunStore.readJoined(root, address);
    assert.strictEqual(
      workflowStep(joined.workingFile.steps![0]).resolvedWorkflow?.sourceHash,
      "first"
    );
  });
});
