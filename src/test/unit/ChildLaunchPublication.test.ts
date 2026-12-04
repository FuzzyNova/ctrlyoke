import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import {
  FINAL_STEP_PHASES,
  PARALLEL_GROUP_ADMISSION,
} from "../../types/DashboardConstants";
import { PromptQueue } from "../../core/PromptQueue";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";

import { buildChildLaunch } from "../../core/orchestration/ChildRunStore";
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
    const store =
      require("../../core/orchestration/ChildRunStore") as typeof import("../../core/orchestration/ChildRunStore");
    const rebuild = store.rebuildChildChain;
    const attempts: number[] = [];
    store.rebuildChildChain = (...args) => {
      attempts.push(args[1].child.at(-1)!.attempt);
      return rebuild(...args);
    };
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
        assert.strictEqual(attempts.at(-1), attempt);
      }
    } finally {
      store.rebuildChildChain = rebuild;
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
        assert.strictEqual(after.results, before.results);
        assert.deepStrictEqual(queue.getFinalStepRuntime(), finalRuntime);
        assert.deepStrictEqual(
          queue.getActiveParallelGroupRuntime(),
          groupRuntime
        );
        assert.strictEqual(after.steps[0]._runtime, before.steps[0]._runtime);
        if (!changed) {
          assert.strictEqual(after.steps, before.steps);
          assert.strictEqual(queue.getWorkflowFile(), definition);
          assert.strictEqual(after.parallelGroups, before.parallelGroups);
        } else {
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
});
