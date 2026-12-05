import { promptStep } from "../helpers/workflowStepAssertions";
import * as assert from "assert";
import { suite, setup, teardown, test } from "mocha";
import {
  buildCliPropertyOverrides,
  FORCED_OVERRIDE_COMMIT_ATTEMPTS,
  persistForcedStepOverrides,
} from "../../cli/CliPropertyOverrides";
import { DefinitionRevisionConflictError } from "../../core/orchestration/RevisionPrecondition";
import { PromptQueue } from "../../core/PromptQueue";
import type { WorkflowStep } from "../../types/CtrlYokeTypes";
import { HARNESS_IDS } from "../../types/DashboardConstants";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

/** A queue whose commit always loses to another writer. */
class AlwaysConflictingQueue extends PromptQueue {
  commits = 0;
  public override async commitInPlaceStepEdits(): Promise<void> {
    this.commits++;
    throw new DefinitionRevisionConflictError(1, 2);
  }
}

const harnessOf = (step: WorkflowStep | undefined) =>
  step ? promptStep(step).harness : undefined;

/**
 * `ctrlyoke ... --force harness` writes step overrides in place on the loaded
 * queue. A runtime-only save merges a concurrently committed definition from
 * disk over them and drops them silently, so the save is a definition mutation.
 */
suite("CLI --force step overrides vs a concurrent definition writer", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("cli-forced-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  const forceHarness = () =>
    buildCliPropertyOverrides({
      allowTool: [],
      denyTool: [],
      harness: HARNESS_IDS.CODEX_CLI,
      force: ["harness"],
    });

  async function loaded<T extends PromptQueue>(queue: T) {
    const parent = await createRunParent(
      root,
      [{ prompt: "one" }, { prompt: "two" }],
      0
    );
    await queue.restoreFromWorkingFile(parent.runPath);
    return { queue, parent };
  }

  test("an unrelated definition conflict preserves a memory-only root property", async () => {
    const { queue, parent } = await loaded(new PromptQueue());
    queue.getWorkflowFile().model = "memoryOnly";
    const disk = await readWorkingFile(parent.runPath);
    await writeTrustedRunFile(parent.runPath, {
      ...disk,
      definitionRevision: disk.definitionRevision! + 1,
    });
    await assert.rejects(
      queue.commitInPlaceStepEdits(),
      DefinitionRevisionConflictError
    );
    assert.deepStrictEqual(queue.getWorkflowFile().model, "memoryOnly");
  });

  for (const conflict of [false, true]) {
    test(`forced harness drops an inherited-harness model and reports the saved change (conflict=${conflict})`, async () => {
      const { queue, parent } = await loaded(new PromptQueue());
      const disk = await readWorkingFile(parent.runPath);
      disk.harness = HARNESS_IDS.CLAUDE_CLI;
      disk.steps = [
        { prompt: "one", model: "opus", _runtime: { stepId: "p1" } },
      ];
      await writeTrustedRunFile(parent.runPath, disk);
      await queue.restoreFromWorkingFile(parent.runPath);
      if (conflict) {
        await writeTrustedRunFile(parent.runPath, {
          ...disk,
          steps: [
            {
              prompt: "changed elsewhere",
              model: "opus",
              _runtime: { stepId: "p1" },
            },
          ],
          definitionRevision: disk.definitionRevision! + 1,
        });
      }
      const overrides = forceHarness();
      const notices = await persistForcedStepOverrides(queue, overrides);
      const saved = await readWorkingFile(parent.runPath);
      assert.strictEqual(saved.harness, HARNESS_IDS.CODEX_CLI);
      assert.ok(saved.steps![0] && "prompt" in saved.steps![0]);
      assert.strictEqual(saved.steps![0].model, undefined);
      assert.deepStrictEqual(notices, [
        'step step 1 model "opus" dropped: it was set for claude-cli',
      ]);
      if (conflict)
        assert.strictEqual(saved.steps![0].prompt, "changed elsewhere");
    });
  }

  test("retry notices and model inheritance come from the competing definition", async () => {
    const { queue, parent } = await loaded(new PromptQueue());
    const disk = await readWorkingFile(parent.runPath);
    disk.harness = HARNESS_IDS.CLAUDE_CLI;
    disk.steps = [{ prompt: "one", model: "opus", _runtime: { stepId: "p1" } }];
    await writeTrustedRunFile(parent.runPath, disk);
    await queue.restoreFromWorkingFile(parent.runPath);
    await writeTrustedRunFile(parent.runPath, {
      ...disk,
      harness: HARNESS_IDS.CODEX_CLI,
      steps: [
        {
          prompt: "other writer",
          model: "codex-model",
          _runtime: { stepId: "p1" },
        },
      ],
      definitionRevision: disk.definitionRevision! + 1,
    });
    const notices = await persistForcedStepOverrides(queue, forceHarness());
    const saved = await readWorkingFile(parent.runPath);
    assert.strictEqual(promptStep(saved.steps![0]).model, "codex-model");
    assert.strictEqual(queue.getWorkflowFile().harness, HARNESS_IDS.CODEX_CLI);
    assert.deepStrictEqual(
      notices,
      [],
      "the failed attempt's opus-drop notice must not escape"
    );
  });

  test("root and final-step models are dropped with the same checked save", async () => {
    const { queue, parent } = await loaded(new PromptQueue());
    const disk = await readWorkingFile(parent.runPath);
    disk.harness = HARNESS_IDS.CLAUDE_CLI;
    disk.model = "root-model";
    disk.finalStep = { prompt: "finish", model: "opus" };
    await writeTrustedRunFile(parent.runPath, disk);
    await queue.restoreFromWorkingFile(parent.runPath);
    const notices = await persistForcedStepOverrides(queue, forceHarness());
    const saved = await readWorkingFile(parent.runPath);
    assert.strictEqual(saved.model, undefined);
    assert.strictEqual(promptStep(saved.finalStep).model, undefined);
    assert.strictEqual(
      promptStep(saved.finalStep).harness,
      HARNESS_IDS.CODEX_CLI
    );
    assert.strictEqual(saved.definitionRevision, disk.definitionRevision! + 1);
    assert.strictEqual(notices.length, 2);
  });

  test("with no other writer, the overrides land on disk at a bumped revision", async () => {
    const { queue, parent } = await loaded(new PromptQueue());
    const before = (await readWorkingFile(parent.runPath)).definitionRevision!;
    const overrides = forceHarness();

    await persistForcedStepOverrides(queue, overrides);

    const persisted = await readWorkingFile(parent.runPath);
    assert.deepStrictEqual(persisted.steps!.map(harnessOf), [
      HARNESS_IDS.CODEX_CLI,
      HARNESS_IDS.CODEX_CLI,
    ]);
    assert.strictEqual(persisted.definitionRevision, before + 1);
  });

  test("a step another writer appended since the load is kept and forced too", async () => {
    const { queue, parent } = await loaded(new PromptQueue());
    const overrides = forceHarness();

    // The concurrent writer lands between the CLI's load and its save.
    const disk = await readWorkingFile(parent.runPath);
    await writeTrustedRunFile(parent.runPath, {
      ...disk,
      steps: [
        ...disk.steps!,
        { prompt: "appended elsewhere", _runtime: { stepId: "p-other" } },
      ],
      definitionRevision: (disk.definitionRevision ?? 1) + 1,
    });

    await persistForcedStepOverrides(queue, overrides);

    const persisted = await readWorkingFile(parent.runPath);
    assert.deepStrictEqual(
      persisted.steps!.map((step) => promptStep(step).prompt),
      ["one", "two", "appended elsewhere"],
      "the concurrent append survives"
    );
    assert.deepStrictEqual(
      persisted.steps!.map(harnessOf),
      [HARNESS_IDS.CODEX_CLI, HARNESS_IDS.CODEX_CLI, HARNESS_IDS.CODEX_CLI],
      "the forced override is not dropped by the merge"
    );
  });

  test("a definition that keeps moving is refused after a bounded number of attempts", async () => {
    const { queue } = await loaded(new AlwaysConflictingQueue());
    const overrides = forceHarness();

    await assert.rejects(
      persistForcedStepOverrides(queue, overrides),
      /Cannot apply --force: .*kept changing/
    );
    assert.strictEqual(queue.commits, FORCED_OVERRIDE_COMMIT_ATTEMPTS);
  });

  test("an error that is not a revision conflict is not retried", async () => {
    class FailingQueue extends PromptQueue {
      commits = 0;
      public override async commitInPlaceStepEdits(): Promise<void> {
        this.commits++;
        throw new Error("disk full");
      }
    }
    const { queue } = await loaded(new FailingQueue());
    await assert.rejects(
      persistForcedStepOverrides(queue, forceHarness()),
      /disk full/
    );
    assert.strictEqual(queue.commits, 1);
  });
});
