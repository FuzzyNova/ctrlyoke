import * as assert from "assert";
import { suite, setup, teardown, test } from "mocha";
import {
  applyCliPropertyOverrides,
  buildCliPropertyOverrides,
  FORCED_OVERRIDE_COMMIT_ATTEMPTS,
  persistForcedStepOverrides,
} from "../../cli/CliPropertyOverrides";
import { DefinitionRevisionConflictError } from "../../core/orchestration/RevisionPrecondition";
import { PromptQueue } from "../../core/PromptQueue";
import type { PromptStep, WorkflowStep } from "../../types/CtrlYokeTypes";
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
  (step as PromptStep | undefined)?.harness;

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

  test("with no other writer, the overrides land on disk at a bumped revision", async () => {
    const { queue, parent } = await loaded(new PromptQueue());
    const before = (await readWorkingFile(parent.runPath)).definitionRevision!;
    const overrides = forceHarness();
    applyCliPropertyOverrides(queue.getWorkflowFile(), overrides);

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
    applyCliPropertyOverrides(queue.getWorkflowFile(), overrides);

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
      persisted.steps!.map((step) => (step as PromptStep).prompt),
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
    applyCliPropertyOverrides(queue.getWorkflowFile(), overrides);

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
