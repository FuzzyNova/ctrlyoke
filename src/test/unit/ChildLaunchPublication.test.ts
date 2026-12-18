import { LIVE_SETTINGS_SOURCE } from "../../core/orchestration/SettingsDefaultsSources";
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
import {
  WorkingFileManager,
  type IWorkingFileQueueAccess,
} from "../../core/WorkingFileManager";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import { getWorkflowStepText } from "../../types/CtrlYokeTypes";

import {
  resolveChildLaunch,
  ChildRunStore,
} from "../../core/orchestration/ChildRunStore";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  inlineWrapperStep,
  writeRootRunFixture,
} from "../helpers/childRunTree";

class TestQueue extends PromptQueue {
  declare manager: TestManager;
  protected override createWorkingFileManager(
    access: IWorkingFileQueueAccess
  ): WorkingFileManager {
    return (this.manager = new TestManager(access));
  }
}

class TestManager extends WorkingFileManager {
  recorder?: TimelineRecorder;
  promote?: WorkingFileManager["promoteChildRun"];
  protected override createChildLaunchRecorder(): TimelineRecorder {
    return this.recorder ?? super.createChildLaunchRecorder();
  }
  override promoteChildRun(
    ...args: Parameters<WorkingFileManager["promoteChildRun"]>
  ): ReturnType<WorkingFileManager["promoteChildRun"]> {
    return this.promote
      ? this.promote(...args)
      : super.promoteChildRun(...args);
  }
}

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
    const { inputs, definition } = resolveChildLaunch(
      { wrapper, inherited: {}, displayName: "child" },
      {},
      LIVE_SETTINGS_SOURCE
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
        if (attempt === 2) {
          const statePath = WorkflowPaths.childRunStatePath(
            root,
            result.address
          );
          const state = JSON.parse(await fs.readFile(statePath, "utf8"));
          state.stepRuntime.c1 = { startedAt: 234, completedAt: 345 };
          await fs.writeFile(statePath, JSON.stringify(state));
        }
        const joined = await ChildRunStore.readJoined(root, result.address);
        assert.strictEqual(joined.trusted, true);
        assert.strictEqual(joined.workingFile.steps?.length, 1);
        assert.strictEqual(
          joined.workingFile.steps?.[0]._runtime?.startedAt,
          attempt === 2 ? 234 : undefined
        );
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
    const { inputs, definition } = resolveChildLaunch(
      { wrapper, inherited: {}, displayName: "child" },
      {},
      LIVE_SETTINGS_SOURCE
    );
    try {
      const fixture = await writeRootRunFixture({
        stateRoot: root,
        ...parent,
        steps: [wrapper],
      });
      const queue = new TestQueue();
      queue.loadPrompts(definition);
      await queue.stageChildRunLaunch(root, { parent, segment: "p1" }, "child");
      let collision = false;
      class CollisionRecorder extends TimelineRecorder {
        override async initializeRunAt(
          ...args: Parameters<TimelineRecorder["initializeRunAt"]>
        ) {
          const manifest = await super.initializeRunAt(...args);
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
        }
      }
      queue.manager.recorder = new CollisionRecorder();
      const result = await queue.promoteChildRun(root, 100, {
        definitionInputs: inputs,
      });
      assert.strictEqual(result.address.child.at(-1)?.attempt, 2);
      const joined = await ChildRunStore.readJoined(root, result.address);
      assert.strictEqual(joined.trusted, true);
      assert.strictEqual(
        joined.launch?.definitionInputs?.wrapperBodyHash,
        resolveChildLaunch(
          { wrapper: updated, inherited: {}, displayName: "child" },
          {},
          LIVE_SETTINGS_SOURCE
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
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  for (const changed of [false, true]) {
    test(`publication preserves stop and runtime when definition changed=${changed}`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "child-publish-"));
      const parent = {
        workflowKey: "test" as WorkflowKey,
        runRef: "run-2026-12-03T12-00-00-000Z" as RunRef,
      };
      const queue = new TestQueue();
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
        queue.manager.promote = async () => {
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
        await fs.rm(root, { recursive: true, force: true });
      }
    });
  }
  test("a changed launch aligns results by step id and initializes added steps", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "child-results-"));
    const parent = {
      workflowKey: "test" as WorkflowKey,
      runRef: "run-2026-12-03T12-00-00-000Z" as RunRef,
    };
    try {
      for (const action of [
        STEP_STATUS.SENT,
        STEP_STATUS.FAILED,
        STEP_STATUS.SKIPPED,
      ] as const) {
        const queue = new TestQueue();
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
        queue.manager.promote = async () => ({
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
        if (action === STEP_STATUS.SENT) await queue.markStepAsSent(1);
        if (action === STEP_STATUS.FAILED) await queue.failStep(1, "failed");
        if (action === STEP_STATUS.SKIPPED) await queue.skipStep(1);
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
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
