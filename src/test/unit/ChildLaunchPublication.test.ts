import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import {
  FINAL_STEP_PHASES,
  PARALLEL_GROUP_ADMISSION,
  STEP_STATUS,
} from "../../types/DashboardConstants";
import { PromptQueue } from "../../core/PromptQueue";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import { getWorkflowStepText } from "../../types/CtrlYokeTypes";

import {
  buildChildLaunch,
  ChildRunStore,
} from "../../core/orchestration/ChildRunStore";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  inlineWrapperStep,
  writeRootRunFixture,
} from "../helpers/childRunTree";

suite("child launch definition adoption", () => {
  test("a repeated joined launch rebuilds the attempt it publishes", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "child-attempt-"));
    const parent = {
      workflowKey: "test" as WorkflowKey,
      runRef: "run-2026-12-03T12-00-00-000Z" as RunRef,
    };
    const wrapper = inlineWrapperStep("p1", [
      { stepId: "c1", prompt: "child" },
    ]);
    const { inputs, definition } = buildChildLaunch(
      { wrapper, inherited: {}, displayName: "child" },
      {},
      () => ({})
    );
    try {
      await writeRootRunFixture({
        stateRoot: root,
        ...parent,
        steps: [wrapper],
      });
      for (const attempt of [1, 2]) {
        const queue = new PromptQueue();
        queue.loadPrompts(definition);
        await queue.stageChildRunLaunch(
          root,
          { parent, segment: "p1" },
          "child"
        );
        const result = await queue.promoteChildRun(root, 100, {
          definitionInputs: inputs,
        });
        assert.strictEqual(result.address.child.at(-1)!.attempt, attempt);
        const joined = await ChildRunStore.readJoined(root, result.address);
        assert.strictEqual(joined.trusted, true);
        assert.strictEqual(joined.workingFile.steps?.length, 1);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  test("a collision retry publishes the rebuilt launch context and snapshot", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "child-retry-"));
    const parent = {
      workflowKey: "test" as WorkflowKey,
      runRef: "run-2026-12-03T12-00-00-000Z" as RunRef,
    };
    const wrapper = inlineWrapperStep("p1", [{ stepId: "c1", prompt: "old" }]);
    const updated = inlineWrapperStep("p1", [{ stepId: "c1", prompt: "new" }]);
    const { inputs, definition } = buildChildLaunch(
      { wrapper, inherited: {}, displayName: "child" },
      {},
      () => ({})
    );
    const initialize = TimelineRecorder.prototype.initializeRunAt;
    try {
      const fixture = await writeRootRunFixture({
        stateRoot: root,
        ...parent,
        steps: [wrapper],
      });
      const queue = new PromptQueue();
      queue.loadPrompts(definition);
      await queue.stageChildRunLaunch(root, { parent, segment: "p1" }, "child");
      let collision = false;
      TimelineRecorder.prototype.initializeRunAt = async function (...args) {
        const manifest = await initialize.apply(this, args);
        if (!collision) {
          collision = true;
          const first = WorkflowPaths.childAddressOf(parent, [
            { segment: "p1", attempt: 1 },
          ]);
          const occupied = WorkflowPaths.runAddressDir(root, first);
          await fs.mkdir(occupied, { recursive: true });
          await fs.writeFile(path.join(occupied, "occupied"), "collision");
          await writeTrustedRunFile(fixture.runFilePath, {
            steps: [updated],
            startedAt: 1,
            definitionRevision: 2,
          });
        }
        return manifest;
      };
      const result = await queue.promoteChildRun(root, 100, {
        definitionInputs: inputs,
      });
      assert.strictEqual(result.address.child.at(-1)?.attempt, 2);
      const joined = await ChildRunStore.readJoined(root, result.address);
      assert.strictEqual(joined.trusted, true);
      assert.strictEqual(
        joined.launch?.definitionInputs?.wrapperBodyHash,
        buildChildLaunch(
          { wrapper: updated, inherited: {}, displayName: "child" },
          {},
          () => ({})
        ).inputs.wrapperBodyHash
      );
      const manifest = await new TimelineRecorder().readManifest(
        WorkflowPaths.runAddressManifestPath(root, result.address)
      );
      assert.ok(manifest.initialDefinition?.steps?.[0]);
      assert.strictEqual(
        getWorkflowStepText(manifest.initialDefinition.steps[0]),
        "new"
      );
    } finally {
      TimelineRecorder.prototype.initializeRunAt = initialize;
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  for (const changed of [false, true]) {
    test(`publication preserves stop and runtime when definition changed=${changed}`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "child-publish-"));
      const original = WorkingFileManager.prototype.promoteChildRun;
      const parent = {
        workflowKey: "test" as WorkflowKey,
        runRef: "run-2026-12-03T12-00-00-000Z" as RunRef,
      };
      const queue = new PromptQueue();
      queue.loadPrompts({
        steps: [{ prompt: "original", _runtime: { stepId: "p1" } }],
      });
      try {
        await queue.setFinalStepRuntime({
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopCount: 2,
        });
        await queue.setActiveParallelGroupAdmission(
          "group",
          PARALLEL_GROUP_ADMISSION.ACCEPTING
        );
        const finalRuntime = queue.getFinalStepRuntime();
        const groupRuntime = queue.getActiveParallelGroupRuntime();
        await queue.stageChildRunLaunch(
          root,
          { parent, segment: "p1" },
          "child"
        );
        const before = queue.getState();
        const definition = queue.getWorkflowFile();
        WorkingFileManager.prototype.promoteChildRun = async () => {
          queue.getRuntimeStateMachine().requestStop();
          return {
            workingFilePath: path.join(root, "run.json"),
            address: { ...parent, child: [{ segment: "p1", attempt: 2 }] },
            runDir: root,
            runId: 1,
            definitionChanged: changed,
            launchedDefinition: {
              startedAt: 100,
              steps: [{ prompt: "updated", _runtime: { stepId: "p1" } }],
              definitionRevision: 3,
            },
          };
        };
        await queue.promoteChildRun(root, 100);
        const after = queue.getState();
        assert.strictEqual(after.stopped, true);
        assert.deepStrictEqual(queue.getFinalStepRuntime(), finalRuntime);
        assert.deepStrictEqual(
          queue.getActiveParallelGroupRuntime(),
          groupRuntime
        );
        assert.strictEqual(after.steps[0]._runtime, before.steps[0]._runtime);
        if (!changed) {
          assert.strictEqual(after.results, before.results);
          assert.strictEqual(after.steps, before.steps);
          assert.strictEqual(queue.getWorkflowFile(), definition);
          assert.strictEqual(after.parallelGroups, before.parallelGroups);
        } else {
          assert.strictEqual(after.results[0], before.results[0]);
          assert.strictEqual(after.results[0].prompt, "updated");
          assert.strictEqual(
            (after.steps[0] as { prompt: string }).prompt,
            "updated"
          );
        }
      } finally {
        WorkingFileManager.prototype.promoteChildRun = original;
        await fs.rm(root, { recursive: true, force: true });
      }
    });
  }
  test("a changed launch aligns results by step id and initializes added steps", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "child-results-"));
    const original = WorkingFileManager.prototype.promoteChildRun;
    const parent = {
      workflowKey: "test" as WorkflowKey,
      runRef: "run-2026-12-03T12-00-00-000Z" as RunRef,
    };
    try {
      for (const action of ["sent", "failed", "skipped"] as const) {
        const queue = new PromptQueue();
        queue.loadPrompts({
          steps: [
            { prompt: "removed", _runtime: { stepId: "old" } },
            { prompt: "original", _runtime: { stepId: "kept" } },
          ],
        });
        await queue.markStepAsSent(1);
        const kept = queue.getState().results[1];
        await queue.stageChildRunLaunch(
          root,
          { parent, segment: "p1" },
          "child"
        );
        WorkingFileManager.prototype.promoteChildRun = async () => ({
          workingFilePath: path.join(root, "run.json"),
          address: { ...parent, child: [{ segment: "p1", attempt: 1 }] },
          runDir: root,
          runId: 1,
          definitionChanged: true,
          launchedDefinition: {
            startedAt: 100,
            definitionRevision: 1,
            steps: [
              { prompt: "updated", _runtime: { stepId: "kept" } },
              { prompt: "added", _runtime: { stepId: "new" } },
              { prompt: "another", _runtime: { stepId: "another" } },
            ],
          },
        });
        await queue.promoteChildRun(root, 100);
        const state = queue.getState();
        assert.strictEqual(state.results.length, 3);
        assert.strictEqual(state.results[0], kept);
        assert.strictEqual(kept.prompt, "updated");
        assert.strictEqual(kept.status, STEP_STATUS.SENT);
        assert.strictEqual(state.results[1].status, STEP_STATUS.PENDING);
        assert.strictEqual(state.results[1].prompt, "added");
        if (action === "sent") await queue.markStepAsSent(1);
        if (action === "failed") await queue.failStep(1, "failed");
        if (action === "skipped") await queue.skipStep(1);
        assert.strictEqual(
          state.results[1].status,
          {
            sent: STEP_STATUS.SENT,
            failed: STEP_STATUS.FAILED,
            skipped: STEP_STATUS.SKIPPED,
          }[action]
        );
      }
    } finally {
      WorkingFileManager.prototype.promoteChildRun = original;
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
