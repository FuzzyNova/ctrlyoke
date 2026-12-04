import * as assert from "assert";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import type { SubWorkflowStep, WorkingFile } from "../../types/CtrlYokeTypes";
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
import { wrapperBodyOf } from "../../core/InlineProjection";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { childAddressOf } from "../../utils/ChildRunIdentity";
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

suite("joined file child transactions", () => {
  let root: string;
  setup(() => {
    root = makeTempDir("file-child-transaction-");
  });
  teardown(() => removeTempDir(root));

  for (const running of [false, true]) {
    test(`follow-up, edit, reorder and undo reach the snapshot (root ${running ? "running" : "idle"})`, async () => {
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
      const actual = file.steps![0] as SubWorkflowStep;
      const child = [
        { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
      ];
      const address = childAddressOf(parent, child) as ChildRunAddress;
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
        /settings/
      );
      await assert.rejects(
        mutate((view) => ({
          ...view,
          sourcePath: path.join(root, "forged.yaml"),
        })),
        /settings/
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
        (body.body.steps![1] as { prompt: string }).prompt,
        "edited"
      );
      assert.strictEqual(body.body.steps!.length, 4);
      const tampered = structuredClone(saved);
      (tampered.steps![0] as SubWorkflowStep).resolvedWorkflow = {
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
      (trustChanged.steps![0] as SubWorkflowStep).resolvedWorkflow = {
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
      (replaced.steps![0] as SubWorkflowStep).resolvedWorkflow = {
        ...(replaced.steps![0] as SubWorkflowStep).resolvedWorkflow!,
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
    const parent = await createRunParent(root, [outer], 0);
    const rootFile = await readWorkingFile(parent.runPath);
    const wrappers = [rootFile.steps![0] as SubWorkflowStep, middle, deepest];
    let address!: ChildRunAddress;
    for (let depth = 1; depth <= 3; depth++) {
      const child = [childSegmentOfInlineSegment(parent.wrapperId), "p1", "p1"]
        .slice(0, depth)
        .map((segment) => ({ segment, attempt: 1 }));
      address = childAddressOf(parent, child) as ChildRunAddress;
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
    await ChildDefinitionTransaction.mutate(
      root,
      address,
      rootFile.definitionRevision!,
      (view) => ({
        workingFile: {
          ...view,
          steps: [
            ...view.steps!,
            { prompt: "deep follow-up", _runtime: { stepId: "p2" } },
          ],
        },
        result: undefined,
      }),
      { action: RUN_CONTINUATION_ACTIONS.APPEND }
    );
    assert.strictEqual(
      (await ChildRunStore.readJoined(root, address)).workingFile.steps!.length,
      2
    );
  });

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
    (
      wrapperBodyOf(view.steps[0])!.body as { steps: WorkingFile["steps"] }
    ).steps!.push({
      prompt: "inline follow-up",
    });
    assert.strictEqual(
      childRunStateOf(view, inline).timelineRevision,
      inline.timelineRevision + 1
    );
  });
});
