import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import {
  collapseLinkedStepsForWrite,
  writeRunFileAtomic,
} from "../../core/orchestration/RunFileWriter";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

type Json = Record<string, any>;

/** A run file as it sits on disk, with a linked step in every placement. */
function onDisk(): Json {
  return {
    startedAt: 1,
    definitionRevision: 1,
    stepPresets: {
      changelog: {
        params: { area: { description: "What changed" } },
        step: { prompt: "Add a CHANGELOG entry for {area}." },
      },
      review: { step: { prompt: "Review the diff." } },
    },
    steps: [
      { prompt: "Implement it." },
      { preset: "changelog", params: { area: "parser" } },
      {
        parallel: [{ preset: "review", name: "Review A" }, { prompt: "Docs." }],
      },
      {
        type: "workflow",
        workflow: {
          stepPresets: { review: { step: { prompt: "Inline review." } } },
          steps: [{ prompt: "Inline work." }, { preset: "review" }],
        },
      },
      {
        type: "workflow",
        workflow: { preset: "changelog", params: { area: "CLI" } },
      },
      { preset: "missing", name: "Lost" },
    ],
    finalStep: { preset: "review" },
    _runtime: { currentIndex: 0, executionState: "idle" },
  };
}

function expanded(): WorkingFile {
  return expandStepPresetReferences(onDisk() as unknown as WorkingFile);
}

suite("RunFileWriter linked steps", () => {
  let dir: string;
  let filePath: string;

  setup(() => {
    dir = makeTempDir("ctrlyoke-run-file-writer-");
    filePath = path.join(dir, "workflow.ctrlyoke.json");
  });

  teardown(() => {
    removeTempDir(dir);
  });

  /**
   * A reference as written, without the `_runtime.stepId` that
   * `withInlineIdentities` stamps on inline steps.
   */
  function authoredPart(step: Json): Json {
    const { _runtime, ...authored } = step;
    const { stepId: _stepId, ...otherRuntime } = _runtime ?? {};
    assert.deepStrictEqual(otherRuntime, {});
    return authored;
  }

  function assertFinalStepLinked(disk: Json): void {
    assert.deepStrictEqual(authoredPart(disk.finalStep), { preset: "review" });
  }

  async function readDisk(): Promise<Json> {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  }

  function assertReferencesOnDisk(disk: Json): void {
    assert.ok(!JSON.stringify(disk).includes("presetLink"));
    assert.deepStrictEqual(authoredPart(disk.steps[1]), {
      preset: "changelog",
      params: { area: "parser" },
    });
    assert.deepStrictEqual(authoredPart(disk.steps[2].parallel[0]), {
      preset: "review",
      name: "Review A",
    });
    assert.deepStrictEqual(authoredPart(disk.steps[3].workflow.steps[1]), {
      preset: "review",
    });
    assert.strictEqual(disk.steps[4].workflow.preset, "changelog");
    assert.deepStrictEqual(disk.steps[4].workflow.params, { area: "CLI" });
    assert.strictEqual(disk.steps[4].workflow.prompt, undefined);
    // An unresolved reference round-trips untouched.
    assert.deepStrictEqual(disk.steps[5], { preset: "missing", name: "Lost" });
    assertFinalStepLinked(disk);
  }

  test("a working file write collapses linked steps and a read expands them", async () => {
    await WorkingFileManager.writeWorkingFileAtomic(filePath, expanded());
    assertReferencesOnDisk(await readDisk());

    const read = (await WorkingFileManager.readWorkingFileFromDisk(
      filePath
    )) as unknown as Json;
    assert.strictEqual(
      read.steps[1].prompt,
      "Add a CHANGELOG entry for parser."
    );
    assert.strictEqual(read.steps[1].presetLink.preset, "changelog");
    assert.strictEqual(
      read.steps[3].workflow.steps[1].prompt,
      "Inline review."
    );
    assert.strictEqual(
      read.steps[4].workflow.prompt,
      "Add a CHANGELOG entry for CLI."
    );
    assert.strictEqual(read.finalStep.prompt, "Review the diff.");
    assert.ok(read.steps[5].presetLink.unresolved);
  });

  test("a run file transaction write collapses linked steps", async () => {
    await writeRunFileAtomic(filePath, expanded());
    assertReferencesOnDisk(await readDisk());
  });

  test("an edited linked step is written in full", async () => {
    const workingFile = expanded() as unknown as Json;
    workingFile.steps[1].prompt = "Edited.";
    await WorkingFileManager.writeWorkingFileAtomic(
      filePath,
      workingFile as WorkingFile
    );
    const disk = await readDisk();
    assert.deepStrictEqual(disk.steps[1], { prompt: "Edited." });
    // The rest stay linked.
    assertFinalStepLinked(disk);
  });

  test("a started queue step is written in full", () => {
    const workingFile = expanded() as unknown as Json;
    workingFile.steps[1]._runtime = {
      stepId: "s1",
      startedAt: 5,
    };
    const collapsed = collapseLinkedStepsForWrite(
      workingFile as WorkingFile,
      filePath
    ) as unknown as Json;
    assert.strictEqual(
      collapsed.steps[1].prompt,
      "Add a CHANGELOG entry for parser."
    );
    assert.strictEqual(collapsed.steps[1].preset, undefined);
    assert.strictEqual(collapsed.steps[1].presetLink, undefined);
  });
});
