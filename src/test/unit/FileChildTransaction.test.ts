import { buildChildDefinitionSnapshot } from "../../core/ChildDefinitionBuilder";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import { captureLog } from "../helpers/logCapture";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import type {
  SubWorkflowStep,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import {
  EXECUTION_STATES,
  RUN_CONTINUATION_ACTIONS,
} from "../../types/DashboardConstants";
import {
  ChildDefinitionTransaction,
  assertOnlyAddressedBodyChanged,
} from "../../core/orchestration/ChildDefinitionTransaction";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { childRunStateOf } from "../../core/orchestration/ChildRunStateFile";
import {
  transformEdit,
  transformReorder,
} from "../../core/orchestration/RunContinuationService";
import { transformUndoRedo } from "../../core/WorkingFileManager";
import {
  projectInlineDefinition,
  withWrapperBody,
  wrapperBodyOf,
} from "../../core/InlineProjection";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import {
  fileWrapperStep,
  inlineWrapperStep,
  writeJoinedChildRunFixture,
} from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

function promptOf(step: WorkflowStep | undefined): string | undefined {
  return step && "prompt" in step ? step.prompt : undefined;
}

suite("joined file child transactions", () => {
  let root: string;
  setup(() => {
    root = makeTempDir("file-child-transaction-");
  });
  teardown(() => removeTempDir(root));

  for (const running of [false, true]) {
    test(`follow-up, edit, reorder and undo reach the snapshot (root executionState set to ${running ? "RUNNING" : "IDLE"} (no live queue))`, async () => {
      const wrapper = fileWrapperStep(
        "wrapper",
        ["p1", "p2", "p3"].map((stepId) => ({ stepId, prompt: stepId })),
        path.join(root, "child.ctrlyoke.yaml")
      );
      const parent = await createRunParent(root, [wrapper], 0);
      const file = await readWorkingFile(parent.runPath);
      file._runtime!.executionState = running
        ? EXECUTION_STATES.RUNNING
        : EXECUTION_STATES.IDLE;
      await writeTrustedRunFile(parent.runPath, file);
      const actual = file.steps![0];
      assert.ok(actual.type === "workflow");
      const child = [
        { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
      ];
      const address: ChildRunAddress = childAddressOf(parent, child);
      await writeJoinedChildRunFixture({
        stateRoot: root,
        ...parent,
        child,
        wrapper: actual,
        currentIndex: 1,
        state: EXECUTION_STATES.STOPPED,
      });
      let revision = file.definitionRevision!;
      const mutate = async (change: (view: WorkingFile) => WorkingFile) => {
        const result = await ChildDefinitionTransaction.mutate(
          root,
          address,
          revision,
          (view) => ({ workingFile: change(view), result: undefined }),
          { action: RUN_CONTINUATION_ACTIONS.EDIT }
        );
        revision = result.definitionRevision;
        return result;
      };
      await mutate((view) => ({
        ...view,
        steps: [
          ...view.steps!,
          { prompt: "follow-up", _runtime: { stepId: "p4" } },
        ],
      }));
      await mutate(
        (view) =>
          transformEdit(
            view,
            1,
            { updates: { prompt: "edited" } },
            { workspaceRoot: root }
          ).workingFile
      );
      const beforeReorder = (await ChildRunStore.readJoined(root, address))
        .workingFile.steps!;
      await mutate((view) => transformReorder(view, [2, 1, 3]).workingFile);
      await mutate(
        (view) => transformUndoRedo(view, beforeReorder).workingFile
      );
      await assert.rejects(
        mutate((view) => ({
          ...view,
          steps: [
            { ...view.steps![0], prompt: "illegal" },
            ...view.steps!.slice(1),
          ],
        })),
        /already run|completed/
      );
      await assert.rejects(
        mutate((view) => ({ ...view, trustedExternalRoots: [root] })),
        /locked workflow properties \(trustedExternalRoots\)/
      );
      await assert.rejects(
        mutate((view) => ({
          ...view,
          sourcePath: path.join(root, "forged.yaml"),
        })),
        /unknown workflow properties \(sourcePath\)/
      );
      await assert.rejects(
        mutate((view) => ({
          ...view,
          steps: [
            ...view.steps!,
            { prompt: "bad $step:99", _runtime: { stepId: "p5" } },
          ],
        })),
        /99|reference/
      );
      const saved = await readWorkingFile(parent.runPath);
      const body = wrapperBodyOf(saved.steps![0])!;
      assert.strictEqual(body.kind, "file");
      assert.strictEqual(
        promptOf(projectInlineDefinition(body.body).steps![1]),
        "edited"
      );
      assert.strictEqual(body.body.steps!.length, 4);
      const tampered = structuredClone(saved);
      const tamperedWrapper = tampered.steps![0];
      assert.ok(tamperedWrapper.type === "workflow");
      tamperedWrapper.resolvedWorkflow = {
        ...actual.resolvedWorkflow!,
        sourcePath: path.join(root, "other.yaml"),
      };
      assert.throws(
        () =>
          assertOnlyAddressedBodyChanged(
            saved,
            tampered,
            [parent.wrapperId],
            RUN_CONTINUATION_ACTIONS.EDIT
          ),
        /outside/
      );
      const trustChanged = structuredClone(saved);
      const trustChangedWrapper = trustChanged.steps![0];
      assert.ok(trustChangedWrapper.type === "workflow");
      trustChangedWrapper.resolvedWorkflow = {
        ...actual.resolvedWorkflow!,
        definition: {
          ...actual.resolvedWorkflow!.definition,
          trustedExternalRoots: [root],
        },
      };
      assert.throws(
        () =>
          assertOnlyAddressedBodyChanged(
            saved,
            trustChanged,
            [parent.wrapperId],
            RUN_CONTINUATION_ACTIONS.EDIT
          ),
        /outside/
      );
      const replaced = structuredClone(saved);
      const replacedWrapper = replaced.steps![0];
      assert.ok(replacedWrapper.type === "workflow");
      replacedWrapper.resolvedWorkflow = {
        ...replacedWrapper.resolvedWorkflow!,
        sourceHash: "b".repeat(64),
      };
      await writeTrustedRunFile(parent.runPath, replaced);
      const orphan = await ChildRunStore.readJoined(root, address);
      assert.strictEqual(orphan.orphaned, true);
      assert.strictEqual(orphan.trusted, false);
      await assert.rejects(
        mutate((view) => view),
        /missing/
      );
      for (const replacement of [
        { ...actual, resolvedWorkflow: undefined },
        {
          ...actual,
          resolvedWorkflow: {
            ...actual.resolvedWorkflow!,
            sourcePath: path.join(root, "new.yaml"),
          },
        },
        inlineWrapperStep(parent.wrapperId, [
          { stepId: "p1", prompt: "inline now" },
        ]),
      ]) {
        await writeTrustedRunFile(parent.runPath, {
          ...saved,
          steps: [replacement],
        });
        assert.strictEqual(
          (await ChildRunStore.readJoined(root, address)).orphaned,
          true
        );
      }
    });
  }

  test("depth-three file/inline/file rebuild and mutation", async () => {
    const deepest = fileWrapperStep(
      "p1",
      [{ stepId: "p1", prompt: "leaf" }],
      path.join(root, "deep.yaml")
    );
    const middle = inlineWrapperStep("p1", [deepest]);
    const outer = fileWrapperStep(
      "wrapper",
      [middle],
      path.join(root, "outer.yaml")
    );
    assert.ok(outer.resolvedWorkflow);
    outer.resolvedWorkflow = {
      ...outer.resolvedWorkflow,
      definition: { ...outer.resolvedWorkflow.definition, parallelGroups: [] },
    };
    const parent = await createRunParent(root, [outer], 0);
    const rootFile = await readWorkingFile(parent.runPath);
    const firstWrapper = rootFile.steps![0];
    assert.ok(firstWrapper.type === "workflow");
    const wrappers = [firstWrapper, middle, deepest];
    const addresses: ChildRunAddress[] = [];
    let address!: ChildRunAddress;
    for (let depth = 1; depth <= 3; depth++) {
      const child = [childSegmentOfInlineSegment(parent.wrapperId), "p1", "p1"]
        .slice(0, depth)
        .map((segment) => ({ segment, attempt: 1 }));
      address = childAddressOf(parent, child);
      addresses.push(address);
      await writeJoinedChildRunFixture({
        stateRoot: root,
        ...parent,
        child,
        wrapper: wrappers[depth - 1],
        currentIndex: 0,
        state: EXECUTION_STATES.STOPPED,
      });
      assert.strictEqual(
        (await ChildRunStore.readJoined(root, address)).trusted,
        true
      );
    }
    let revision = rootFile.definitionRevision!;
    for (const target of addresses.reverse()) {
      const before = (await ChildRunStore.readJoined(root, target)).workingFile;
      const commit = await ChildDefinitionTransaction.mutate(
        root,
        target,
        revision,
        (view) => ({
          workingFile: {
            ...view,
            steps: [
              ...view.steps!,
              {
                prompt: `follow-up at depth ${target.child.length}`,
                _runtime: { stepId: "p2" },
              },
            ],
          },
          result: undefined,
        }),
        { action: RUN_CONTINUATION_ACTIONS.APPEND }
      );
      revision = commit.definitionRevision;
      const after = await ChildRunStore.readJoined(root, target);
      assert.strictEqual(after.trusted, true);
      assert.strictEqual(
        after.workingFile.steps!.length,
        before.steps!.length + 1
      );
      assert.strictEqual(
        promptOf(after.workingFile.steps!.at(-1)),
        `follow-up at depth ${target.child.length}`
      );
      const rootAfter = await readWorkingFile(parent.runPath);
      const outerBody = wrapperBodyOf(rootAfter.steps![0])!.body;
      assert.ok("parallelGroups" in outerBody);
      assert.deepStrictEqual(outerBody.parallelGroups, []);
    }
  });

  test("replacing the depth-two file snapshot orphans it and its descendant, using their newest timeline snapshots", async () => {
    const deepest = fileWrapperStep(
      "p1",
      [{ stepId: "p1", prompt: "leaf" }],
      path.join(root, "leaf.yaml")
    );
    const middle = fileWrapperStep(
      "p1",
      [deepest],
      path.join(root, "middle.yaml")
    );
    const outer = inlineWrapperStep("wrapper", [middle]);
    const parent = await createRunParent(root, [outer], 0);
    const rootFile = await readWorkingFile(parent.runPath);
    const first = rootFile.steps![0];
    assert.ok(first.type === "workflow");
    const wrappers = [first, middle, deepest];
    const addresses: ChildRunAddress[] = [];
    for (let depth = 1; depth <= 3; depth++) {
      const child = [childSegmentOfInlineSegment(parent.wrapperId), "p1", "p1"]
        .slice(0, depth)
        .map((segment) => ({ segment, attempt: 1 }));
      const address: ChildRunAddress = childAddressOf(parent, child);
      addresses.push(address);
      await writeJoinedChildRunFixture({
        stateRoot: root,
        ...parent,
        child,
        wrapper: wrappers[depth - 1],
        currentIndex: 0,
        state: EXECUTION_STATES.STOPPED,
      });
    }
    let revision = rootFile.definitionRevision!;
    const expected = new Map<ChildRunAddress, WorkingFile>();
    // Commit follow-ups after launch so fallback must use a revision snapshot,
    // rather than the initialDefinition, and must keep stable step identities.
    for (const address of addresses.slice(1).reverse()) {
      const result = await ChildDefinitionTransaction.mutate(
        root,
        address,
        revision,
        (view) => ({
          workingFile: {
            ...view,
            steps: [
              ...view.steps!,
              {
                prompt: `saved depth ${address.child.length}`,
                _runtime: { stepId: "p2" },
              },
            ],
          },
          result: undefined,
        }),
        { action: RUN_CONTINUATION_ACTIONS.APPEND }
      );
      revision = result.definitionRevision;
      expected.set(
        address,
        (await ChildRunStore.readJoined(root, address)).workingFile
      );
    }
    const saved = await readWorkingFile(parent.runPath);
    const top = saved.steps![0];
    assert.ok(top.type === "workflow");
    const body = projectInlineDefinition(wrapperBodyOf(top)!.body);
    const nested = body.steps![0];
    assert.ok(nested.type === "workflow" && nested.resolvedWorkflow);
    const replacement: SubWorkflowStep = {
      ...nested,
      resolvedWorkflow: {
        ...nested.resolvedWorkflow,
        sourceHash: "b".repeat(64),
        definition: { steps: [{ prompt: "replacement never executed" }] },
      },
    };
    saved.steps = [withWrapperBody(top, { steps: [replacement] })];
    await writeTrustedRunFile(parent.runPath, saved);
    assert.strictEqual(
      (await ChildRunStore.readJoined(root, addresses[0])).trusted,
      true
    );
    for (const address of addresses.slice(1)) {
      const orphan = await ChildRunStore.readJoined(root, address);
      assert.strictEqual(orphan.orphaned, true);
      assert.strictEqual(orphan.trusted, false);
      assert.deepStrictEqual(
        orphan.workingFile.steps,
        buildChildDefinitionSnapshot("", expected.get(address)!).steps
      );
      assert.ok(
        orphan.workingFile.steps!.some(
          (step) => promptOf(step) === `saved depth ${address.child.length}`
        )
      );
      await assert.rejects(
        ChildDefinitionTransaction.mutate(
          root,
          address,
          revision,
          (view) => ({
            workingFile: {
              ...view,
              steps: [...view.steps!, { prompt: "refused" }],
            },
            result: undefined,
          }),
          { action: RUN_CONTINUATION_ACTIONS.APPEND }
        ),
        /missing|orphan|read.only/
      );
    }
  });

  test("a launch record naming the snapshot's path with a different hash is orphaned, while the unchanged hash stays trusted", async () => {
    const sourcePath = path.join(root, "child.ctrlyoke.yaml");
    const wrapper = fileWrapperStep(
      "wrapper",
      [{ stepId: "p1", prompt: "leaf" }],
      sourcePath
    );
    const parent = await createRunParent(root, [wrapper], 0);
    const file = await readWorkingFile(parent.runPath);
    const actual = file.steps![0];
    assert.ok(actual.type === "workflow" && actual.resolvedWorkflow);
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ];
    const address: ChildRunAddress = childAddressOf(parent, child);
    await writeJoinedChildRunFixture({
      stateRoot: root,
      ...parent,
      child,
      wrapper: actual,
      currentIndex: 0,
      state: EXECUTION_STATES.STOPPED,
    });
    const control = await ChildRunStore.readJoined(root, address);
    assert.strictEqual(control.trusted, true);
    assert.strictEqual(control.orphaned, undefined);

    const changed = structuredClone(file);
    const changedWrapper = changed.steps![0];
    assert.ok(changedWrapper.type === "workflow");
    const recorded = changedWrapper.resolvedWorkflow!;
    assert.notStrictEqual(recorded.sourceHash, "c".repeat(64));
    changedWrapper.resolvedWorkflow = {
      ...recorded,
      sourceHash: "c".repeat(64),
    };
    assert.strictEqual(changedWrapper.resolvedWorkflow.sourcePath, sourcePath);
    await writeTrustedRunFile(parent.runPath, changed);
    const orphan = await ChildRunStore.readJoined(root, address);
    assert.strictEqual(orphan.orphaned, true);
    assert.strictEqual(orphan.trusted, false);

    await writeTrustedRunFile(parent.runPath, file);
    assert.strictEqual(
      (await ChildRunStore.readJoined(root, address)).trusted,
      true,
      "restoring the recorded hash re-adopts the child"
    );
  });

  test("an outside edit of the recorded snapshot leaves the child readable but untrusted and refuses to mutate it", async () => {
    const wrapper = fileWrapperStep(
      "wrapper",
      [{ stepId: "p1", prompt: "leaf" }],
      path.join(root, "child.ctrlyoke.yaml")
    );
    const parent = await createRunParent(root, [wrapper], 0);
    const file = await readWorkingFile(parent.runPath);
    const actual = file.steps![0];
    assert.ok(actual.type === "workflow" && actual.resolvedWorkflow);
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ];
    const address: ChildRunAddress = childAddressOf(parent, child);
    await writeJoinedChildRunFixture({
      stateRoot: root,
      ...parent,
      child,
      wrapper: actual,
      currentIndex: 0,
      state: EXECUTION_STATES.STOPPED,
    });
    assert.strictEqual(
      (await ChildRunStore.readJoined(root, address)).trusted,
      true
    );
    const tampered = structuredClone(file);
    const tamperedWrapper = tampered.steps![0];
    assert.ok(
      tamperedWrapper.type === "workflow" && tamperedWrapper.resolvedWorkflow
    );
    tamperedWrapper.resolvedWorkflow = {
      ...tamperedWrapper.resolvedWorkflow,
      definition: {
        ...tamperedWrapper.resolvedWorkflow.definition,
        steps: [{ prompt: "injected outside ctrlyoke" }],
      },
    };
    // A raw write, not writeTrustedRunFile: the anchor keeps the old hash.
    await fs.writeFile(parent.runPath, JSON.stringify(tampered));
    const joined = await ChildRunStore.readJoined(root, address);
    assert.strictEqual(joined.trusted, false);
    assert.match(joined.reason ?? "", /outside ctrlyoke/);
    await assert.rejects(
      ChildDefinitionTransaction.mutate(
        root,
        address,
        file.definitionRevision!,
        (view) => ({ workingFile: view, result: undefined }),
        { action: RUN_CONTINUATION_ACTIONS.EDIT }
      )
    );
  });

  test("reconcileLaggingChild ignores grandchild snapshot records and file follow-ups but recovers an inline follow-up", async () => {
    const grandchild = fileWrapperStep(
      "p1",
      [{ stepId: "p1", prompt: "file leaf" }],
      path.join(root, "grandchild.yaml")
    );
    const inline = inlineWrapperStep("p2", [
      { stepId: "p1", prompt: "inline leaf" },
    ]);
    const wrapper = fileWrapperStep(
      "wrapper",
      [{ ...grandchild, resolvedWorkflow: undefined }, inline],
      path.join(root, "child.yaml")
    );
    const parent = await createRunParent(root, [wrapper], 0);
    let rootFile = await readWorkingFile(parent.runPath);
    const actual = rootFile.steps![0];
    assert.ok(actual.type === "workflow");
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ];
    const address: ChildRunAddress = childAddressOf(parent, child);
    await writeJoinedChildRunFixture({
      stateRoot: root,
      ...parent,
      child,
      wrapper: actual,
      currentIndex: 0,
      state: EXECUTION_STATES.STOPPED,
    });
    const initial = await ChildRunStore.readState(root, address);
    const mutateNoop = () =>
      ChildDefinitionTransaction.mutate(
        root,
        address,
        rootFile.definitionRevision!,
        (view) => ({ workingFile: view, result: undefined }),
        { action: RUN_CONTINUATION_ACTIONS.EDIT }
      );
    const writeBody = async (steps: NonNullable<WorkingFile["steps"]>) => {
      const top = rootFile.steps![0];
      assert.ok(top.type === "workflow");
      rootFile = {
        ...rootFile,
        steps: [withWrapperBody(top, { steps })],
        definitionRevision: rootFile.definitionRevision! + 1,
      };
      await writeTrustedRunFile(parent.runPath, rootFile);
    };
    const log = captureLog();
    try {
      await writeBody([grandchild, inline]);
      await mutateNoop();
      assert.deepStrictEqual(
        await ChildRunStore.readState(root, address),
        initial
      );
      const editedGrandchild = withWrapperBody(grandchild, {
        steps: [{ prompt: "file leaf" }, { prompt: "file follow-up" }],
      });
      await writeBody([editedGrandchild, inline]);
      await mutateNoop();
      assert.deepStrictEqual(
        await ChildRunStore.readState(root, address),
        initial
      );
      assert.ok(
        !log.lines.some((line) => /lags its parent/.test(line.message))
      );
      const editedInline = withWrapperBody(inline, {
        steps: [{ prompt: "inline leaf" }, { prompt: "inline follow-up" }],
      });
      await writeBody([editedGrandchild, editedInline]);
      // The root is ahead of run.json: the next transaction must repair it.
      await mutateNoop();
      const repaired = await ChildRunStore.readState(root, address);
      assert.strictEqual(
        repaired.timelineRevision,
        initial.timelineRevision + 1
      );
      assert.notStrictEqual(repaired.definitionHash, initial.definitionHash);
      assert.deepStrictEqual(repaired.runtime, initial.runtime);
      assert.ok(
        log.lines.some((line) => /lags its parent/.test(line.message)),
        JSON.stringify(log.lines)
      );
      log.lines.splice(0);
      await mutateNoop();
      assert.deepStrictEqual(
        await ChildRunStore.readState(root, address),
        repaired
      );
      assert.ok(
        !log.lines.some((line) => /lags its parent/.test(line.message))
      );
    } finally {
      log.restore();
    }
  });

  for (const emptyTopology of [false, true]) {
    test(`a transaction preserves ${emptyTopology ? "explicitly empty" : "absent"} file topology`, async () => {
      const wrapper = fileWrapperStep(
        "wrapper",
        [{ stepId: "p1", prompt: "own" }],
        path.join(root, "child.yaml")
      );
      assert.ok(wrapper.resolvedWorkflow);
      if (emptyTopology) {
        wrapper.resolvedWorkflow = {
          ...wrapper.resolvedWorkflow,
          definition: {
            ...wrapper.resolvedWorkflow.definition,
            parallelGroups: [],
          },
        };
      }
      const parent = await createRunParent(root, [wrapper], 0);
      const file = await readWorkingFile(parent.runPath);
      const actual = file.steps![0];
      assert.ok(actual.type === "workflow");
      const child = [
        { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
      ];
      const address = childAddressOf(parent, child);
      await writeJoinedChildRunFixture({
        stateRoot: root,
        ...parent,
        child,
        wrapper: actual,
        currentIndex: 0,
        state: EXECUTION_STATES.STOPPED,
      });
      await ChildDefinitionTransaction.mutate(
        root,
        address,
        file.definitionRevision!,
        (view) => ({
          workingFile: {
            ...view,
            steps: [
              ...view.steps!,
              { prompt: "appended", _runtime: { stepId: "p2" } },
            ],
          },
          result: undefined,
        }),
        { action: RUN_CONTINUATION_ACTIONS.APPEND }
      );
      const joined = (await ChildRunStore.readJoined(root, address))
        .workingFile;
      const { parallelGroups: _groups, ...rest } = joined;
      assert.deepStrictEqual(joined, {
        ...rest,
        ...(emptyTopology ? { parallelGroups: [] } : {}),
      });
      const saved = await readWorkingFile(parent.runPath);
      const body = wrapperBodyOf(saved.steps![0])!.body;
      const { parallelGroups: _snapshotGroups, ...snapshotRest } =
        projectInlineDefinition(body);
      void _snapshotGroups;
      assert.strictEqual("parallelGroups" in body, emptyTopology);
      assert.strictEqual(snapshotRest.steps?.length, 2);
    });
  }

  test("timeline hash ignores file snapshot records and edits, but includes inline follow-ups", () => {
    const file = fileWrapperStep(
      "p1",
      [{ stepId: "p1", prompt: "nested" }],
      path.join(root, "nested.yaml")
    );
    const view: WorkingFile = {
      steps: [{ ...file, resolvedWorkflow: undefined }],
      definitionRevision: 1,
      startedAt: 1,
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.IDLE },
    };
    const initial = childRunStateOf(view);
    view.steps = [file];
    const recorded = childRunStateOf(view, initial);
    assert.strictEqual(recorded.timelineRevision, initial.timelineRevision);
    file.resolvedWorkflow!.definition.steps!.push({ prompt: "file follow-up" });
    assert.strictEqual(
      childRunStateOf(view, recorded).timelineRevision,
      recorded.timelineRevision
    );
    view.steps = [
      inlineWrapperStep("p1", [{ stepId: "p1", prompt: "nested" }]),
    ];
    const inline = childRunStateOf(view);
    const inlineWrapper = view.steps[0];
    assert.ok(inlineWrapper.type === "workflow");
    view.steps[0] = withWrapperBody(inlineWrapper, {
      steps: [{ prompt: "nested" }, { prompt: "inline follow-up" }],
    });
    assert.strictEqual(
      childRunStateOf(view, inline).timelineRevision,
      inline.timelineRevision + 1
    );
  });
});
