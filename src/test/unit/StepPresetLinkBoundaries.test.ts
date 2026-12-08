import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, suite, teardown, test } from "mocha";
import { PromptQueue } from "../../core/PromptQueue";
import { buildDefinitionSnapshot } from "../../core/WorkflowStepSanitizer";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { standaloneWorkflowDocument } from "../../core/InlineWorkflowExtract";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  INLINE_EXTRACT_TRUST_SCOPES,
  STEP_CLAIM_OUTCOMES,
} from "../../types/DashboardConstants";
import {
  collapseLinkedSteps,
  detachStaleLinks,
  expandStepPresetReferences,
  freezeLinkedStep,
  isLinkedStep,
  reexpandLinkedSteps,
  stripStepPresetLinkMarkers,
} from "../../types/StepPresetLinks";
import { collapseLinkedStepsLogged } from "../../types/LinkedStepWrites";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { captureLog } from "../helpers/logCapture";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

type Json = Record<string, any>;

const PRESETS = {
  changelog: {
    params: { area: { description: "What changed" } },
    step: { prompt: "Add a CHANGELOG entry for {area}." },
  },
  review: { step: { prompt: "Review the diff." } },
};

function authored(): Json {
  return {
    stepPresets: structuredClone(PRESETS),
    steps: [
      { prompt: "Implement it." },
      { preset: "changelog", params: { area: "parser" } },
      { type: "workflow", workflow: { preset: "review" } },
    ],
    finalStep: { preset: "review" },
  };
}

function editPreset(definition: Json): void {
  definition.stepPresets.changelog.step.prompt = "NEW wording for {area}.";
  definition.stepPresets.review.step.prompt = "NEW review.";
}

suite("Step preset links: freeze, lanes and the final step", () => {
  test("freezeLinkedStep stores the full expansion with the preset it came from", () => {
    const file = expandStepPresetReferences(authored());
    const frozen = freezeLinkedStep(file.steps[1]) as Json;
    assert.strictEqual(frozen.prompt, "Add a CHANGELOG entry for parser.");
    assert.strictEqual(frozen.presetLink, undefined);
    assert.deepStrictEqual(frozen._runtime.presetLink, {
      preset: "changelog",
      params: { area: "parser" },
    });
    // Nothing to freeze: the same object back.
    assert.strictEqual(freezeLinkedStep(file.steps[0]), file.steps[0]);
  });

  test("a frozen step is written in full and a later preset edit leaves it alone", () => {
    const file = expandStepPresetReferences(authored());
    file.steps[1] = freezeLinkedStep(file.steps[1]);
    file.steps[1]._runtime = { ...file.steps[1]._runtime, startedAt: 5 };
    editPreset(file);
    const reexpanded = reexpandLinkedSteps(file, "changelog");
    assert.strictEqual(
      reexpanded.steps[1].prompt,
      "Add a CHANGELOG entry for parser."
    );
    const written = collapseLinkedSteps(reexpanded);
    assert.strictEqual(written.steps[1].preset, undefined);
    assert.strictEqual(
      written.steps[1].prompt,
      "Add a CHANGELOG entry for parser."
    );
    assert.strictEqual(
      written.steps[1]._runtime.presetLink.preset,
      "changelog"
    );
  });

  test("a pending linked step picks up a preset edit", () => {
    const file = expandStepPresetReferences(authored());
    editPreset(file);
    const reexpanded = reexpandLinkedSteps(file, "changelog");
    assert.strictEqual(reexpanded.steps[1].prompt, "NEW wording for parser.");
    assert.ok(isLinkedStep(reexpanded.steps[1]));
  });

  test("the final step stays linked once it has run, and each pass expands the current preset", () => {
    const file = expandStepPresetReferences(authored());
    file.finalStep._runtime = { startedAt: 9, completedAt: 10 };
    const written = collapseLinkedSteps(file);
    assert.strictEqual(written.finalStep.preset, "review");
    assert.strictEqual(written.finalStep.prompt, undefined);

    editPreset(file);
    const nextPass = reexpandLinkedSteps(file, "review");
    assert.strictEqual(nextPass.finalStep.prompt, "NEW review.");
    assert.strictEqual(
      freezeLinkedStep(nextPass.finalStep) !== undefined,
      true
    );
  });

  test("a pending lane picks up a preset edit; a launched one does not", () => {
    const pending = expandStepPresetReferences(authored());
    assert.strictEqual(pending.steps[2].workflow.prompt, "Review the diff.");
    editPreset(pending);
    const edited = reexpandLinkedSteps(pending, "review");
    assert.strictEqual(edited.steps[2].workflow.prompt, "NEW review.");
    assert.strictEqual(
      collapseLinkedSteps(edited).steps[2].workflow.preset,
      "review"
    );

    // The wrapper started: its nested root has no `_runtime` of its own, but
    // is as frozen as the step.
    const launched = expandStepPresetReferences(authored());
    launched.steps[2]._runtime = { stepId: "lane", startedAt: 5 };
    const written = collapseLinkedSteps(launched);
    assert.strictEqual(written.steps[2].workflow.preset, undefined);
    assert.strictEqual(written.steps[2].workflow.prompt, "Review the diff.");
    editPreset(launched);
    assert.strictEqual(
      reexpandLinkedSteps(launched, "review").steps[2].workflow.prompt,
      "Review the diff."
    );
  });

  test("freezing a lane wrapper records the preset and drops the root's marker", () => {
    const file = expandStepPresetReferences(authored());
    const frozen = freezeLinkedStep(file.steps[2]) as Json;
    assert.strictEqual(frozen.workflow.presetLink, undefined);
    assert.strictEqual(frozen.workflow.prompt, "Review the diff.");
    assert.strictEqual(frozen._runtime.presetLink.preset, "review");
  });

  test("an unresolved placeholder keeps its marker when frozen", () => {
    const file = expandStepPresetReferences({
      steps: [{ preset: "missing" }],
    });
    assert.strictEqual(freezeLinkedStep(file.steps[0]), file.steps[0]);
  });
});

suite("Step preset links: stale markers and snapshots", () => {
  let capture: ReturnType<typeof captureLog> | undefined;
  teardown(() => capture?.restore());

  test("detachStaleLinks drops an edited step's marker in place", () => {
    const file = expandStepPresetReferences(authored());
    file.steps[1].prompt = "Edited by hand.";
    const seen: string[] = [];
    detachStaleLinks(file, { onDetached: (d) => seen.push(d.preset) });
    assert.deepStrictEqual(seen, ["changelog"]);
    assert.strictEqual(file.steps[1].presetLink, undefined);
    assert.ok(isLinkedStep(file.finalStep));
  });

  test("a detaching write logs at info level once, then the step stays unlinked in memory", () => {
    capture = captureLog();
    const file = expandStepPresetReferences(authored());
    file.steps[1].prompt = "Edited by hand.";
    const first = collapseLinkedStepsLogged(file, "Save");
    assert.strictEqual(first.steps[1].prompt, "Edited by hand.");
    const detaches = () =>
      capture!.lines.filter((line) =>
        /linked to step preset/.test(line.message)
      );
    assert.strictEqual(detaches().length, 1);
    assert.match(detaches()[0].message, /'changelog'.*\(Save\)/);
    assert.strictEqual(detaches()[0].level, 2 /* LogLevel.INFO */);
    assert.strictEqual(file.steps[1].presetLink, undefined);

    collapseLinkedStepsLogged(file, "Save");
    assert.strictEqual(detaches().length, 1);
  });

  test("extracting a lane names the single-step definition, not a missing workflow preset", () => {
    capture = captureLog();
    const file = expandStepPresetReferences(authored());
    const lane = file.steps[2].workflow;
    const document = standaloneWorkflowDocument(lane, {
      scope: INLINE_EXTRACT_TRUST_SCOPES.INHERIT,
    }) as Json;
    // The extracted file has no map for the reference: written in full.
    assert.strictEqual(document.prompt, "Review the diff.");
    assert.strictEqual(document.preset, undefined);
    const lines = capture.lines
      .map((line) => line.message)
      .filter((message) => /linked to step preset/.test(message));
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /the single-step definition's step linked/);
    assert.match(lines[0], /lives in the parent workflow/);
    assert.match(lines[0], /\(Extract\)/);
    assert.doesNotMatch(lines[0], /its workflow no longer defines/);
  });

  test("stripStepPresetLinkMarkers and buildDefinitionSnapshot carry no marker", () => {
    const file = expandStepPresetReferences(authored());
    file.steps.push({
      type: "workflow",
      workflow: {
        steps: [{ preset: "inner" }],
        stepPresets: { inner: { step: { prompt: "In." } } },
      },
    });
    const expanded = expandStepPresetReferences(file);
    assert.ok(JSON.stringify(expanded).includes("presetLink"));
    const snapshot = buildDefinitionSnapshot(
      "wf",
      expanded.steps as WorkflowStep[],
      undefined,
      expanded.finalStep
    );
    assert.ok(!JSON.stringify(snapshot).includes("presetLink"));
    assert.ok(
      !JSON.stringify(stripStepPresetLinkMarkers(expanded.steps)).includes(
        "presetLink"
      )
    );
    // The snapshot is the expansion: it still says what will run.
    assert.strictEqual(
      snapshot.steps[1] && (snapshot.steps[1] as Json).prompt,
      "Add a CHANGELOG entry for parser."
    );
    // The input keeps its markers.
    assert.ok(isLinkedStep(expanded.steps[1]));
  });
});

suite("Step preset links: run file boundaries", () => {
  const workflowKey = "step-links-2026-01-01T00-00-00" as WorkflowKey;
  const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
  let workspace = "";
  let runFilePath = "";

  async function seedRun(definition: Json): Promise<void> {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-links-"));
    const descriptorPath = WorkflowPaths.descriptorPath(workspace, workflowKey);
    await fs.mkdir(path.dirname(descriptorPath), { recursive: true });
    await fs.writeFile(
      descriptorPath,
      JSON.stringify({
        schemaVersion: 1,
        workflowKey,
        workflowName: "Links",
        isFavorite: false,
        createdAt: 0,
        lastModifiedAt: 0,
        latestRunRef: runRef,
        nextRunId: 2,
        revision: 1,
      }),
      "utf8"
    );
    runFilePath = WorkflowPaths.runFilePath(workspace, workflowKey, runRef);
    await writeTrustedRunFile(runFilePath, {
      workflowName: "Links",
      startedAt: 0,
      definitionRevision: 1,
      ...definition,
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.IDLE },
    });
  }

  const readDisk = async (): Promise<Json> =>
    JSON.parse(await fs.readFile(runFilePath, "utf8"));

  const withIds = (definition: Json): Json => {
    definition.steps.forEach((step: Json, index: number) => {
      step._runtime = { stepId: `s${index}` };
    });
    return definition;
  };

  afterEach(async () => {
    if (workspace) await fs.rm(workspace, { recursive: true, force: true });
    workspace = "";
  });

  test("editing a pending linked step on disk detaches it instead of losing the edit", async () => {
    await seedRun(withIds(authored()));
    await RunContinuationService.editStepAtRun(
      workspace,
      { workflowKey, runRef },
      1,
      { updates: { prompt: "Hand-edited." } },
      1,
      new WorkflowLineageRepository(),
      true
    );
    const disk = await readDisk();
    assert.strictEqual(disk.steps[1].prompt, "Hand-edited.");
    assert.strictEqual(disk.steps[1].preset, undefined);
    // Untouched linked steps stay references.
    assert.strictEqual(disk.finalStep.preset, "review");
  });

  test("claiming a linked step freezes it as the run file's full step", async () => {
    await seedRun(withIds(authored()));
    const claim = await RunContinuationService.claimStepAtRun(
      workspace,
      { workflowKey, runRef },
      "s1",
      42,
      new WorkflowLineageRepository()
    );
    assert.strictEqual(claim.status, STEP_CLAIM_OUTCOMES.CLAIMED);
    const disk = await readDisk();
    assert.strictEqual(disk.steps[1].preset, undefined);
    assert.strictEqual(
      disk.steps[1].prompt,
      "Add a CHANGELOG entry for parser."
    );
    assert.deepStrictEqual(disk.steps[1]._runtime.presetLink, {
      preset: "changelog",
      params: { area: "parser" },
    });
    assert.strictEqual(disk.steps[1]._runtime.startedAt, 42);

    // A later preset edit reaches the pending lane but not the frozen step
    // (a retry re-reads the run file and finds the same text).
    disk.stepPresets.changelog.step.prompt = "NEW wording for {area}.";
    disk.stepPresets.review.step.prompt = "NEW review.";
    await writeTrustedRunFile(runFilePath, disk);
    const reread =
      await WorkingFileManager.readWorkingFileFromDisk(runFilePath);
    assert.strictEqual(
      (reread.steps![1] as Json).prompt,
      "Add a CHANGELOG entry for parser."
    );
    assert.strictEqual(
      (reread.steps![2] as Json).workflow.prompt,
      "NEW review."
    );
    assert.strictEqual((reread.finalStep as Json).prompt, "NEW review.");
  });

  test("claiming a lane wrapper writes its nested root in full", async () => {
    await seedRun(withIds(authored()));
    await RunContinuationService.claimStepAtRun(
      workspace,
      { workflowKey, runRef },
      "s2",
      42,
      new WorkflowLineageRepository()
    );
    const disk = await readDisk();
    assert.strictEqual(disk.steps[2].workflow.preset, undefined);
    assert.strictEqual(disk.steps[2].workflow.prompt, "Review the diff.");
    assert.strictEqual(disk.steps[2]._runtime.presetLink.preset, "review");
  });

  test("a resident queue freezes a linked step as it claims it", async () => {
    const queue = new PromptQueue();
    const file = expandStepPresetReferences(withIds(authored()));
    queue.loadPrompts({
      steps: file.steps,
      stepPresets: file.stepPresets,
      finalStep: file.finalStep,
    } as never);
    const claim = await queue.claimStepById("s1", 7);
    assert.strictEqual(claim.status, STEP_CLAIM_OUTCOMES.CLAIMED);
    const step = queue.getState().steps[1] as Json;
    assert.strictEqual(step.presetLink, undefined);
    assert.strictEqual(step._runtime.presetLink.preset, "changelog");
    assert.strictEqual(step.prompt, "Add a CHANGELOG entry for parser.");
  });

  test("readRunFileForDisplay expands a pending linked step and a lane", async () => {
    await seedRun(withIds(authored()));
    const shown = (await ChildRunStore.readRunFileForDisplay(workspace, {
      workflowKey,
      runRef,
    })) as WorkingFile;
    assert.strictEqual(
      (shown.steps![1] as Json).prompt,
      "Add a CHANGELOG entry for parser."
    );
    assert.strictEqual(
      (shown.steps![2] as Json).workflow.prompt,
      "Review the diff."
    );
    assert.strictEqual((shown.finalStep as Json).prompt, "Review the diff.");
  });

  test("a pending rewind keeps a frozen step's preset link and its full text", async () => {
    await seedRun({
      stepPresets: structuredClone(PRESETS),
      steps: [
        {
          prompt: "prefix",
          _runtime: { stepId: "a", startedAt: 1, completedAt: 2 },
        },
        // Frozen when it started: full content, the preset it came from.
        {
          prompt: "Add a CHANGELOG entry for parser.",
          _runtime: {
            stepId: "b",
            startedAt: 3,
            completedAt: 4,
            presetLink: { preset: "changelog", params: { area: "parser" } },
          },
        },
        { preset: "review", _runtime: { stepId: "c" } },
      ],
    });
    const run = await readDisk();
    run._runtime.executionState = EXECUTION_STATES.STOPPED;
    run._runtime.currentIndex = 2;
    await writeTrustedRunFile(runFilePath, run);
    await WorkingFileManager.beginPendingRewind(
      workspace,
      workflowKey,
      runRef,
      1,
      1,
      1
    );
    const rewound = await readDisk();
    assert.strictEqual(rewound.steps[1].preset, undefined);
    assert.strictEqual(
      rewound.steps[1].prompt,
      "Add a CHANGELOG entry for parser."
    );
    assert.deepStrictEqual(rewound.steps[1]._runtime, {
      stepId: "b",
      presetLink: { preset: "changelog", params: { area: "parser" } },
    });
    assert.strictEqual(rewound.steps[2].preset, "review");
  });

  test("discarding a pending rewind is not an edit when the suffix holds linked steps", async () => {
    // A completed run whose suffix holds a linked step; the rewind snapshots
    // the run as it is on disk, references and all.
    await seedRun({
      stepPresets: structuredClone(PRESETS),
      steps: [
        {
          prompt: "prefix",
          _runtime: { stepId: "a", startedAt: 1, completedAt: 2 },
        },
        {
          prompt: "ran",
          _runtime: { stepId: "b", startedAt: 3, completedAt: 4 },
        },
        // Never started, so still a reference on disk.
        {
          preset: "changelog",
          params: { area: "parser" },
          _runtime: { stepId: "c" },
        },
      ],
    });
    const run = await readDisk();
    run._runtime.executionState = EXECUTION_STATES.STOPPED;
    run._runtime.currentIndex = 2;
    await writeTrustedRunFile(runFilePath, run);
    const begun = await WorkingFileManager.beginPendingRewind(
      workspace,
      workflowKey,
      runRef,
      1,
      1,
      1
    );
    const rewound = await readDisk();
    assert.strictEqual(rewound.steps[2].preset, "changelog");
    const discarded = await WorkingFileManager.discardPendingRewind(
      workspace,
      workflowKey,
      runRef,
      begun.definitionRevision,
      begun.descriptorRevision
    );
    assert.strictEqual(discarded.discarded, true);
    assert.strictEqual(discarded.hasSuffixEdits, false);
  });
});
