import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, suite, test } from "mocha";
import { PromptQueue } from "../../core/PromptQueue";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type { StepPreset } from "../../types/CtrlYokeTypes";
import {
  STEP_CLAIM_OUTCOMES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import { WorkflowStepHandlers } from "../../ui/WorkflowStepHandlers";
import { WorkflowMutationCoordinator } from "../../ui/WorkflowMutationCoordinator";
import type { DashboardClientContext } from "../../ui/DashboardClientContext";
import type { DashboardSettingsSync } from "../../ui/DashboardSettingsSync";
import {
  applyStepPresetMapChange,
  expandStepPresetReferences,
} from "../../types/StepPresetLinks";
import { captureLog } from "../helpers/logCapture";
import {
  bindDraftInstance,
  createDraftParent,
  createInlineTestOrchestrator,
  createRunParent,
  inlineMutation,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

type Json = Record<string, any>;

const CLIENT = "browser:preset-edits";

const PRESETS = (): Record<string, StepPreset> => ({
  changelog: {
    params: { area: { description: "What changed" } },
    step: { prompt: "Add a CHANGELOG entry for {area}." },
  },
  review: { step: { prompt: "Review the diff." } },
});

/**
 * A definition holding linked steps: two pending references, a step that
 * already ran (frozen as a full step), and a linked final step.
 */
function linkedDefinition(): Json {
  return {
    stepPresets: PRESETS(),
    steps: [
      { prompt: "first" },
      { preset: "changelog", params: { area: "parser" } },
      { preset: "review" },
      {
        prompt: "Add a CHANGELOG entry for old.",
        _runtime: {
          startedAt: 1,
          completedAt: 2,
          presetLink: { preset: "changelog", params: { area: "old" } },
        },
      },
    ],
    finalStep: { preset: "review" },
  };
}

/** Put `definition` into a stored file, keeping each step's stable id. */
async function seedDefinition(
  filePath: string,
  definition: Json
): Promise<void> {
  const file = await readWorkingFile(filePath);
  const ids = (file.steps ?? []).map((step) => step._runtime?.stepId);
  const steps = (definition.steps as Json[]).map((step, index) => ({
    ...step,
    _runtime: { ...(step._runtime ?? {}), stepId: ids[index] ?? `s${index}` },
  }));
  await writeTrustedRunFile(filePath, {
    ...file,
    ...definition,
    steps,
  } as never);
}

const FOUR_STEPS = [
  { prompt: "first" },
  { prompt: "b" },
  { prompt: "c" },
  { prompt: "d" },
] as never[];

suite("Step preset edits reach pending linked steps", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let capture: ReturnType<typeof captureLog> | undefined;

  beforeEach(async () => {
    workspace = await makeTempDir("ctrlyoke-preset-edits-");
    orchestrator = createInlineTestOrchestrator(workspace, "preset-edits-test");
  });

  afterEach(async () => {
    capture?.restore();
    capture = undefined;
    await removeTempDir(workspace);
  });

  async function seedRun(definition: Json = linkedDefinition()) {
    const parent = await createRunParent(workspace, FOUR_STEPS, 1);
    await seedDefinition(parent.runPath, definition);
    viewClientsAs(orchestrator, [[CLIENT, parent.runAddress]]);
    return parent;
  }

  const readExpanded = async (runPath: string): Promise<Json> =>
    (await WorkingFileManager.readWorkingFileFromDisk(runPath)) as Json;

  async function setPreset(
    parent: Awaited<ReturnType<typeof seedRun>>,
    change: Parameters<WorkflowOrchestrator["setWorkflowStepPreset"]>[1]
  ) {
    const revision = (await readWorkingFile(parent.runPath)).definitionRevision;
    return orchestrator.setWorkflowStepPreset(
      inlineMutation(parent.runAddress, revision ?? 1),
      change,
      CLIENT
    );
  }

  suite("an on-disk run", () => {
    test("a preset edit changes pending linked steps and the final step, and leaves a started step", async () => {
      const parent = await seedRun();
      const presets = PRESETS();
      presets.changelog.step = { prompt: "NEW wording for {area}." };
      assert.strictEqual(
        await setPreset(parent, {
          name: "changelog",
          preset: presets.changelog,
        }),
        true
      );

      const disk = await readWorkingFile(parent.runPath);
      // Written back as references, so the next edit reaches them too.
      assert.strictEqual((disk.steps![1] as Json).preset, "changelog");
      assert.strictEqual((disk.steps![1] as Json).prompt, undefined);

      const read = await readExpanded(parent.runPath);
      assert.strictEqual(read.steps[1].prompt, "NEW wording for parser.");
      assert.strictEqual(read.steps[2].prompt, "Review the diff.");
      assert.strictEqual(
        read.steps[3].prompt,
        "Add a CHANGELOG entry for old."
      );

      presets.review.step = { prompt: "NEW review." };
      await setPreset(parent, { name: "review", preset: presets.review });
      const again = await readExpanded(parent.runPath);
      assert.strictEqual(again.steps[2].prompt, "NEW review.");
      assert.strictEqual(again.finalStep.prompt, "NEW review.");
      assert.strictEqual(again.steps[1].prompt, "NEW wording for parser.");
    });

    test("a rename retargets pending linked steps and keeps them linked", async () => {
      const parent = await seedRun();
      await setPreset(parent, {
        name: "log",
        preset: PRESETS().changelog,
        renameFrom: "changelog",
      });
      const disk = await readWorkingFile(parent.runPath);
      assert.strictEqual((disk.steps![1] as Json).preset, "log");
      assert.deepStrictEqual((disk.steps![1] as Json).params, {
        area: "parser",
      });
      assert.deepStrictEqual(Object.keys(disk.stepPresets!).sort(), [
        "log",
        "review",
      ]);
      const read = await readExpanded(parent.runPath);
      assert.strictEqual(
        read.steps[1].prompt,
        "Add a CHANGELOG entry for parser."
      );
    });

    test("a delete writes pending linked steps in full and logs each once", async () => {
      capture = captureLog();
      const parent = await seedRun();
      await setPreset(parent, { name: "changelog", preset: null });
      const disk = await readWorkingFile(parent.runPath);
      assert.strictEqual((disk.steps![1] as Json).preset, undefined);
      assert.strictEqual(
        (disk.steps![1] as Json).prompt,
        "Add a CHANGELOG entry for parser."
      );
      // Still linked to the preset that remains.
      assert.strictEqual((disk.steps![2] as Json).preset, "review");
      const detaches = capture.lines.filter((line) =>
        /was unlinked and kept in full/.test(line.message)
      );
      assert.strictEqual(detaches.length, 1);
      assert.match(detaches[0].message, /'changelog'/);
    });

    test("adding a missing preset resolves an unresolved placeholder", async () => {
      const definition = linkedDefinition();
      definition.steps[2] = { preset: "late" };
      const parent = await seedRun(definition);
      const before = await readExpanded(parent.runPath);
      assert.ok(before.steps[2].presetLink.unresolved);

      await setPreset(parent, {
        name: "late",
        preset: { step: { prompt: "Arrived late." } },
      });

      const disk = await readWorkingFile(parent.runPath);
      assert.strictEqual((disk.steps![2] as Json).preset, "late");
      const after = await readExpanded(parent.runPath);
      assert.strictEqual(after.steps[2].prompt, "Arrived late.");
      assert.strictEqual(after.steps[2].presetLink.unresolved, undefined);
    });

    test("a properties update carrying stepPresets (reset-all) reaches linked steps too", async () => {
      const parent = await seedRun();
      const presets = PRESETS();
      presets.review.step = { prompt: "Reset review." };
      const revision =
        (await readWorkingFile(parent.runPath)).definitionRevision ?? 1;
      await orchestrator.updateWorkingFileProperties(
        inlineMutation(parent.runAddress, revision),
        { stepPresets: presets },
        {},
        CLIENT
      );
      const read = await readExpanded(parent.runPath);
      assert.strictEqual(read.steps[2].prompt, "Reset review.");
      assert.strictEqual(read.finalStep.prompt, "Reset review.");
    });

    test("an unchanged map rewrites nothing", async () => {
      const parent = await seedRun();
      const before = (await readWorkingFile(parent.runPath)).definitionRevision;
      assert.strictEqual(
        await setPreset(parent, {
          name: "review",
          preset: PRESETS().review,
        }),
        false
      );
      assert.strictEqual(
        (await readWorkingFile(parent.runPath)).definitionRevision,
        before
      );
    });

    test("undo's restored map re-expands the steps back", async () => {
      const parent = await seedRun();
      const edited = PRESETS();
      edited.review.step = { prompt: "Edited review." };
      await setPreset(parent, { name: "review", preset: edited.review });
      assert.strictEqual(
        (await readExpanded(parent.runPath)).steps[2].prompt,
        "Edited review."
      );
      // What UNDO_REDO_SYNC writes: the snapshot's map as a property update.
      const revision =
        (await readWorkingFile(parent.runPath)).definitionRevision ?? 1;
      await orchestrator.updateWorkingFileProperties(
        inlineMutation(parent.runAddress, revision),
        { stepPresets: PRESETS() },
        {},
        CLIENT
      );
      const read = await readExpanded(parent.runPath);
      assert.strictEqual(read.steps[2].prompt, "Review the diff.");
      assert.strictEqual(
        read.stepPresets.review.step.prompt,
        "Review the diff."
      );
    });
  });

  suite("a lineage's draft", () => {
    test("a preset edit re-expands the pending linked steps and the write keeps them as references", async () => {
      // A draft is `draft/workflow.ctrlyoke.json` before the lineage's first
      // run: the orchestrator edits it through the client's bound instance.
      const { workflowKey, workingFilePath } = await createDraftParent(
        workspace,
        FOUR_STEPS
      );
      await seedDefinition(workingFilePath, linkedDefinition());
      assert.match(workingFilePath, /draft[\\/]workflow\.ctrlyoke\.json$/);
      const queue = await bindDraftInstance(orchestrator, workingFilePath);
      const draftAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      } as const;
      viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);

      const presets = PRESETS();
      presets.changelog.step = { prompt: "NEW wording for {area}." };
      const revision =
        (await readWorkingFile(workingFilePath)).definitionRevision ?? 1;
      assert.strictEqual(
        await orchestrator.setWorkflowStepPreset(
          inlineMutation(draftAddress, revision),
          { name: "changelog", preset: presets.changelog },
          CLIENT
        ),
        true
      );

      // In memory, the pending linked step shows the new text and the started
      // one keeps what it ran.
      const steps = queue.getState().steps as Json[];
      assert.strictEqual(steps[1].prompt, "NEW wording for parser.");
      assert.strictEqual(steps[1].presetLink.preset, "changelog");
      assert.strictEqual(steps[3].prompt, "Add a CHANGELOG entry for old.");

      // On disk it is still the reference, so the next edit reaches it too.
      const disk = await readWorkingFile(workingFilePath);
      assert.strictEqual((disk.steps![1] as Json).preset, "changelog");
      assert.deepStrictEqual((disk.steps![1] as Json).params, {
        area: "parser",
      });
      assert.strictEqual((disk.steps![1] as Json).prompt, undefined);
      assert.strictEqual((disk.finalStep as Json).preset, "review");
      assert.strictEqual(
        (disk.stepPresets as Json).changelog.step.prompt,
        "NEW wording for {area}."
      );
      const read = await readExpanded(workingFilePath);
      assert.strictEqual(read.steps[1].prompt, "NEW wording for parser.");
    });
  });

  suite("a single-step inline root", () => {
    test("a parent map edit re-expands a lane's root through the containing map", async () => {
      const definition = linkedDefinition();
      definition.steps[2] = {
        type: "workflow",
        workflow: { preset: "review" },
      };
      const parent = await seedRun(definition);
      const before = await readExpanded(parent.runPath);
      assert.strictEqual(before.steps[2].workflow.prompt, "Review the diff.");

      const presets = PRESETS();
      presets.review.step = { prompt: "Lane NEW review." };
      assert.strictEqual(
        await setPreset(parent, { name: "review", preset: presets.review }),
        true
      );

      const disk = await readWorkingFile(parent.runPath);
      // Still written as the reference, resolved against the parent's map.
      assert.strictEqual((disk.steps![2] as Json).workflow.preset, "review");
      assert.strictEqual((disk.steps![2] as Json).workflow.prompt, undefined);
      const read = await readExpanded(parent.runPath);
      assert.strictEqual(read.steps[2].workflow.prompt, "Lane NEW review.");
      assert.strictEqual(read.finalStep.prompt, "Lane NEW review.");
    });
  });

  suite("undo of a preset edit", () => {
    class QuietCoordinator extends WorkflowMutationCoordinator {
      constructor() {
        super(() => undefined);
      }
      override async prepareDefinitionMutation(): Promise<void> {}
      override async publishViewIdentity(): Promise<void> {}
      override async refreshDefinitionMutationView(): Promise<void> {}
    }

    test("UNDO_REDO_SYNC restores the preset and the linked step's text", async () => {
      const parent = await seedRun();
      // What the client holds before the edit: the expanded steps (markers
      // included) and the map.
      const snapshot = await readExpanded(parent.runPath);
      const snapshotSteps = structuredClone(snapshot.steps);
      const snapshotFinal = structuredClone(snapshot.finalStep);

      const edited = PRESETS();
      edited.review.step = { prompt: "Edited review." };
      await setPreset(parent, { name: "review", preset: edited.review });
      assert.strictEqual(
        (await readExpanded(parent.runPath)).steps[2].prompt,
        "Edited review."
      );

      const settingsSync = {
        handleUpdateWorkflowProperties: async (
          mutation: Parameters<
            WorkflowOrchestrator["updateWorkingFileProperties"]
          >[0],
          properties: Record<string, unknown>,
          _post: unknown,
          clientId: string
        ) => {
          await orchestrator.updateWorkingFileProperties(
            mutation,
            properties,
            {},
            clientId
          );
          return false;
        },
      } as unknown as DashboardSettingsSync;
      const handlers = new WorkflowStepHandlers(
        () => orchestrator,
        settingsSync,
        new QuietCoordinator()
      );
      const revision =
        (await readWorkingFile(parent.runPath)).definitionRevision ?? 1;
      const ctx = {
        clientId: CLIENT,
        postMessage: () => undefined,
        emit: () => undefined,
      } as unknown as DashboardClientContext;

      await handlers.handleUndoRedoSync(ctx, {
        mutation: inlineMutation(parent.runAddress, revision),
        steps: snapshotSteps,
        finalStep: snapshotFinal,
        workflowProperties: { stepPresets: PRESETS() },
      });

      const read = await readExpanded(parent.runPath);
      assert.strictEqual(read.steps[2].prompt, "Review the diff.");
      assert.strictEqual(read.finalStep.prompt, "Review the diff.");
      assert.strictEqual(
        read.stepPresets.review.step.prompt,
        "Review the diff."
      );
      // Still linked, so the next preset edit reaches it.
      const disk = await readWorkingFile(parent.runPath);
      assert.strictEqual((disk.steps![2] as Json).preset, "review");
    });
  });

  suite("a resident queue", () => {
    async function draftQueue(definition: Json = linkedDefinition()): Promise<{
      queue: PromptQueue;
      draftPath: string;
    }> {
      const { workingFilePath } = await createDraftParent(
        workspace,
        FOUR_STEPS
      );
      await seedDefinition(workingFilePath, definition);
      const queue = new PromptQueue();
      await queue.restoreFromWorkingFile(workingFilePath);
      return { queue, draftPath: workingFilePath };
    }

    test("a map write re-expands its pending linked steps in memory and on disk", async () => {
      const { queue, draftPath } = await draftQueue();
      const presets = PRESETS();
      presets.changelog.step = { prompt: "NEW wording for {area}." };
      let notified = 0;
      queue.onDidChangeState(() => notified++);

      const written = await queue.updateWorkingFileProperties({
        stepPresets: presets,
      });
      assert.strictEqual(written?.stepsChanged, true);

      const steps = queue.getState().steps as Json[];
      assert.strictEqual(steps[1].prompt, "NEW wording for parser.");
      assert.strictEqual(steps[3].prompt, "Add a CHANGELOG entry for old.");
      assert.strictEqual(steps[1].presetLink.preset, "changelog");
      assert.ok(notified > 0, "viewers are told the steps changed");
      assert.strictEqual(
        ((await readWorkingFile(draftPath)).steps![1] as Json).preset,
        "changelog"
      );
    });

    test("the next attempt sends the edited text, and a started step is frozen", async () => {
      const { queue } = await draftQueue();
      const presets = PRESETS();
      presets.changelog.step = { prompt: "NEW wording for {area}." };
      await queue.updateWorkingFileProperties({ stepPresets: presets });

      const stepId = queue.getState().steps[1]._runtime!.stepId!;
      const claim = await queue.claimStepById(stepId, 5);
      assert.strictEqual(claim.status, STEP_CLAIM_OUTCOMES.CLAIMED);
      // The claimed step is what an attempt sends and records.
      assert.strictEqual(
        (claim.step as Json).prompt,
        "NEW wording for parser."
      );

      // Frozen from here on: a later edit leaves it. (A queue with no run
      // address claims in memory only, so the rewrite is the in-memory one.)
      const previous = structuredClone(presets);
      presets.changelog.step = { prompt: "EVEN NEWER for {area}." };
      queue.updateWorkflowProperty("stepPresets", presets);
      await queue.reexpandLinkedStepsForStepPresets(previous);
      assert.strictEqual(
        (queue.getState().steps[1] as Json).prompt,
        "NEW wording for parser."
      );
    });

    test("a rename retargets pending linked steps and keeps them linked", async () => {
      const { queue, draftPath } = await draftQueue();
      const renamed = PRESETS();
      const stepPresets = {
        log: renamed.changelog,
        review: renamed.review,
      };
      const written = await queue.updateWorkingFileProperties(
        { stepPresets },
        { stepPresetRenames: { changelog: "log" } }
      );
      assert.strictEqual(written?.stepsChanged, true);

      const steps = queue.getState().steps as Json[];
      assert.strictEqual(steps[1].presetLink.preset, "log");
      assert.strictEqual(steps[1].prompt, "Add a CHANGELOG entry for parser.");
      // The step that already ran keeps what it ran.
      assert.strictEqual(steps[3].prompt, "Add a CHANGELOG entry for old.");
      const disk = await readWorkingFile(draftPath);
      assert.strictEqual((disk.steps![1] as Json).preset, "log");
      assert.deepStrictEqual(Object.keys(disk.stepPresets!).sort(), [
        "log",
        "review",
      ]);
    });

    test("a delete writes pending linked steps in full and unlinks them in memory", async () => {
      capture = captureLog();
      const { queue, draftPath } = await draftQueue();
      const { changelog: _gone, ...remaining } = PRESETS();
      void _gone;
      const written = await queue.updateWorkingFileProperties({
        stepPresets: remaining,
      });
      assert.strictEqual(written?.stepsChanged, true);

      const steps = queue.getState().steps as Json[];
      assert.strictEqual(steps[1].presetLink, undefined);
      assert.strictEqual(steps[1].prompt, "Add a CHANGELOG entry for parser.");
      assert.strictEqual(steps[2].presetLink.preset, "review");
      const disk = await readWorkingFile(draftPath);
      assert.strictEqual((disk.steps![1] as Json).preset, undefined);
      assert.strictEqual(
        (disk.steps![1] as Json).prompt,
        "Add a CHANGELOG entry for parser."
      );
      assert.strictEqual((disk.steps![2] as Json).preset, "review");
      assert.strictEqual(
        capture.lines.filter((line) =>
          /was unlinked and kept in full/.test(line.message)
        ).length,
        1
      );
    });

    test("adding a missing preset resolves an unresolved placeholder", async () => {
      const definition = linkedDefinition();
      definition.steps[2] = { preset: "late" };
      const { queue, draftPath } = await draftQueue(definition);
      assert.ok(
        (queue.getState().steps[2] as Json).presetLink.unresolved,
        "a reference to a preset the map lacks loads as a placeholder"
      );

      const written = await queue.updateWorkingFileProperties({
        stepPresets: {
          ...PRESETS(),
          late: { step: { prompt: "Arrived late." } },
        },
      });
      assert.strictEqual(written?.stepsChanged, true);

      const step = queue.getState().steps[2] as Json;
      assert.strictEqual(step.prompt, "Arrived late.");
      assert.strictEqual(step.presetLink.unresolved, undefined);
      assert.strictEqual(
        ((await readWorkingFile(draftPath)).steps![2] as Json).preset,
        "late"
      );
    });

    test("an in-memory queue (an inline projection's) follows the same rule", async () => {
      const definition = linkedDefinition();
      definition.steps.forEach((step: Json, index: number) => {
        step._runtime = { ...(step._runtime ?? {}), stepId: `s${index}` };
      });
      const file = expandStepPresetReferences(definition);
      const queue = new PromptQueue();
      queue.loadPrompts(file as never);
      const previous = file.stepPresets as Record<string, StepPreset>;
      const next = PRESETS();
      next.review.step = { prompt: "Inline review." };
      queue.updateWorkflowProperty("stepPresets", next);

      assert.strictEqual(
        await queue.reexpandLinkedStepsForStepPresets(previous),
        true
      );
      const steps = queue.getState().steps as Json[];
      assert.strictEqual(steps[2].prompt, "Inline review.");
      assert.strictEqual(steps[1].prompt, "Add a CHANGELOG entry for parser.");
      assert.strictEqual(
        (queue.getWorkflowFile().finalStep as Json).prompt,
        "Inline review."
      );
      assert.strictEqual(
        await queue.reexpandLinkedStepsForStepPresets(next),
        false
      );
    });
  });

  suite("an inline projection", () => {
    const bodySteps = (): Json[] => [
      { preset: "review" },
      { prompt: "plain" },
      { preset: "changelog", params: { area: "cli" } },
    ];

    async function openProjection(steps: Json[] = bodySteps()) {
      const wrapper = {
        type: "workflow",
        workflow: { stepPresets: PRESETS(), steps },
      };
      const parent = await createRunParent(
        workspace,
        [{ prompt: "first" }, wrapper] as never[],
        1
      );
      viewClientsAs(orchestrator, [[CLIENT, parent.runAddress]]);
      const address = await orchestrator.openInlineProjection(
        CLIENT,
        parent.runAddress,
        parent.wrapperId
      );
      const queue = (): PromptQueue =>
        (orchestrator as Json).testRegistry
          .getInlineProjectionRegistry()
          .top(CLIENT).session.queue as PromptQueue;
      const edit = async (
        change: Parameters<WorkflowOrchestrator["setWorkflowStepPreset"]>[1]
      ) => {
        const revision =
          (await readWorkingFile(parent.runPath)).definitionRevision ?? 1;
        const changed = await orchestrator.setWorkflowStepPreset(
          inlineMutation(address, revision),
          change,
          CLIENT
        );
        await (orchestrator as Json).whenInlineProjectionsIdle();
        return changed;
      };
      const stored = async (): Promise<Json> =>
        (await readWorkingFile(parent.runPath)).steps![1] as Json;
      return { parent, address, queue, edit, stored };
    }

    test("its own map change reaches its pending linked steps", async () => {
      const { queue, edit, stored } = await openProjection();
      const presets = PRESETS();
      presets.review.step = { prompt: "Inline NEW review." };

      assert.strictEqual(
        await edit({ name: "review", preset: presets.review }),
        true
      );

      // The parent stores the inline definition with its linked steps as
      // references and the new map; the projection shows the new text.
      const wrapper = await stored();
      assert.strictEqual(wrapper.workflow.steps[0].preset, "review");
      assert.strictEqual(
        wrapper.workflow.stepPresets.review.step.prompt,
        "Inline NEW review."
      );
      assert.strictEqual(
        (queue().getState().steps[0] as Json).prompt,
        "Inline NEW review."
      );
    });

    test("a preset edit that changes its steps moves the projection's base revision with the parent's", async () => {
      const { parent, edit } = await openProjection();
      const session = () =>
        (orchestrator as Json).testRegistry
          .getInlineProjectionRegistry()
          .top(CLIENT).session as { baseRevision: number };
      const diskRevision = async (): Promise<number> =>
        (await readWorkingFile(parent.runPath)).definitionRevision ?? 1;
      const before = await diskRevision();
      assert.strictEqual(session().baseRevision, before);

      const presets = PRESETS();
      presets.review.step = { prompt: "Bumped review." };
      await edit({ name: "review", preset: presets.review });
      // The edit re-expanded the pending steps and committed a new parent
      // revision; later commits from this frame must be based on it.
      const after = await diskRevision();
      assert.ok(after > before, "the parent's definition revision moved");
      assert.strictEqual(session().baseRevision, after);

      // An edit that changes nothing leaves both alone.
      assert.strictEqual(
        await edit({ name: "review", preset: presets.review }),
        false
      );
      assert.strictEqual(await diskRevision(), after);
      assert.strictEqual(session().baseRevision, after);
    });

    test("a rename retargets its pending linked steps and keeps them linked", async () => {
      const { queue, edit, stored } = await openProjection();
      await edit({
        name: "log",
        preset: PRESETS().changelog,
        renameFrom: "changelog",
      });
      const steps = queue().getState().steps as Json[];
      assert.strictEqual(steps[2].presetLink.preset, "log");
      assert.strictEqual(steps[2].prompt, "Add a CHANGELOG entry for cli.");
      const wrapper = await stored();
      assert.strictEqual(wrapper.workflow.steps[2].preset, "log");
      assert.deepStrictEqual(Object.keys(wrapper.workflow.stepPresets).sort(), [
        "log",
        "review",
      ]);
    });

    test("a delete writes its pending linked steps in full", async () => {
      const { queue, edit, stored } = await openProjection();
      await edit({ name: "changelog", preset: null });
      const steps = queue().getState().steps as Json[];
      assert.strictEqual(steps[2].presetLink, undefined);
      assert.strictEqual(steps[2].prompt, "Add a CHANGELOG entry for cli.");
      assert.strictEqual(steps[0].presetLink.preset, "review");
      const wrapper = await stored();
      assert.strictEqual(wrapper.workflow.steps[2].preset, undefined);
      assert.strictEqual(
        wrapper.workflow.steps[2].prompt,
        "Add a CHANGELOG entry for cli."
      );
      assert.strictEqual(wrapper.workflow.steps[0].preset, "review");
    });

    test("adding a missing preset resolves an unresolved placeholder", async () => {
      const { queue, edit, stored } = await openProjection([
        { preset: "late" },
        { prompt: "plain" },
      ]);
      assert.ok((queue().getState().steps[0] as Json).presetLink.unresolved);
      await edit({
        name: "late",
        preset: { step: { prompt: "Arrived late." } },
      });
      const step = queue().getState().steps[0] as Json;
      assert.strictEqual(step.prompt, "Arrived late.");
      assert.strictEqual(step.presetLink.unresolved, undefined);
      assert.strictEqual((await stored()).workflow.steps[0].preset, "late");
    });
  });
});

suite("applyStepPresetMapChange", () => {
  const expanded = (): Json => {
    const definition = linkedDefinition();
    definition.steps.forEach((step: Json, index: number) => {
      step._runtime = { ...(step._runtime ?? {}), stepId: `s${index}` };
    });
    return expandStepPresetReferences(definition);
  };

  test("an edit re-expands only pending steps of the changed preset", () => {
    const file = expanded();
    const previous = structuredClone(file.stepPresets);
    file.stepPresets.changelog.step.prompt = "NEW {area}.";
    const result = applyStepPresetMapChange(file, previous);
    assert.strictEqual(result.changed, true);
    const steps = (result.definition as Json).steps;
    assert.strictEqual(steps[1].prompt, "NEW parser.");
    assert.notStrictEqual(
      steps[1].presetLink.fingerprint,
      file.steps[1].presetLink.fingerprint
    );
    assert.strictEqual(
      steps[2].presetLink.fingerprint,
      file.steps[2].presetLink.fingerprint
    );
    assert.strictEqual(steps[3].prompt, "Add a CHANGELOG entry for old.");
    // The input is not touched.
    assert.strictEqual(
      file.steps[1].prompt,
      "Add a CHANGELOG entry for parser."
    );
  });

  test("a step edited outside the preset is left for the write boundary to detach", () => {
    const file = expanded();
    const previous = structuredClone(file.stepPresets);
    file.steps[1].prompt = "Hand edited.";
    file.stepPresets.changelog.step.prompt = "NEW {area}.";
    const result = applyStepPresetMapChange(file, previous);
    assert.strictEqual(
      (result.definition as Json).steps[1].prompt,
      "Hand edited."
    );
  });

  test("an identical map changes nothing and returns the input", () => {
    const file = expanded();
    const result = applyStepPresetMapChange(
      file,
      structuredClone(file.stepPresets)
    );
    assert.strictEqual(result.changed, false);
    assert.strictEqual(result.definition, file);
  });

  test("a definition with no linked step is returned as it is", () => {
    const plain = { steps: [{ prompt: "x" }] };
    const result = applyStepPresetMapChange(plain, {});
    assert.strictEqual(result.definition, plain);
    assert.strictEqual(result.changed, false);
  });
});

suite("Add step menu inserts linked steps", () => {
  const AUDIT: StepPreset = {
    params: { area: { description: "What changed" } },
    step: { name: "Audit {area}", prompt: "Audit the {area} change." },
  };

  /** What the Add step menu sends: the expansion against the target's maps. */
  const menuStep = (target: Json, params: Record<string, string>): Json =>
    expandStepPresetReferences({
      stepPresets: { ...(target.stepPresets ?? {}), audit: AUDIT },
      steps: [{ preset: "audit", params }],
    }).steps[0] as Json;

  let workspace: string;
  let orchestrator: WorkflowOrchestrator;

  beforeEach(async () => {
    workspace = await makeTempDir("ctrlyoke-menu-insert-");
    orchestrator = createInlineTestOrchestrator(workspace, "menu-insert-test");
  });

  afterEach(async () => {
    await removeTempDir(workspace);
  });

  class QuietCoordinator extends WorkflowMutationCoordinator {
    constructor() {
      super(() => undefined);
    }
    override async prepareDefinitionMutation(): Promise<void> {}
    override async publishViewIdentity(): Promise<void> {}
    override async refreshDefinitionMutationView(): Promise<void> {}
  }

  test("an insert with the stepPresets patch writes the reference and the preset together, and one undo removes both", async () => {
    const parent = await createRunParent(workspace, FOUR_STEPS, 1);
    viewClientsAs(orchestrator, [[CLIENT, parent.runAddress]]);
    const before = (await WorkingFileManager.readWorkingFileFromDisk(
      parent.runPath
    )) as Json;
    const snapshotSteps = structuredClone(before.steps);
    const revision = (await readWorkingFile(parent.runPath)).definitionRevision;

    await orchestrator.insertWorkflowStepAfterIndex(
      inlineMutation(parent.runAddress, revision ?? 1),
      1,
      menuStep({}, { area: "parser" }) as never,
      CLIENT,
      undefined,
      { stepPresets: { audit: AUDIT } }
    );

    const disk = await readWorkingFile(parent.runPath);
    assert.deepStrictEqual(disk.stepPresets, { audit: AUDIT });
    const inserted = disk.steps![2] as Json;
    assert.strictEqual(inserted.preset, "audit");
    assert.deepStrictEqual(inserted.params, { area: "parser" });
    assert.strictEqual(inserted.prompt, undefined);
    // The read boundary shows the expansion.
    const read = (await WorkingFileManager.readWorkingFileFromDisk(
      parent.runPath
    )) as Json;
    assert.strictEqual(read.steps[2].prompt, "Audit the parser change.");
    assert.strictEqual(read.steps[2].name, "Audit parser");

    // One undo: the old steps and the old properties in one message.
    const settingsSync = {
      handleUpdateWorkflowProperties: async (
        mutation: Parameters<
          WorkflowOrchestrator["updateWorkingFileProperties"]
        >[0],
        properties: Record<string, unknown>,
        _post: unknown,
        clientId: string
      ) => {
        await orchestrator.updateWorkingFileProperties(
          mutation,
          properties,
          { allowDeletes: true },
          clientId
        );
        return false;
      },
    } as unknown as DashboardSettingsSync;
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      settingsSync,
      new QuietCoordinator()
    );
    const ctx = {
      clientId: CLIENT,
      postMessage: () => undefined,
      emit: () => undefined,
    } as unknown as DashboardClientContext;
    const afterRevision =
      (await readWorkingFile(parent.runPath)).definitionRevision ?? 1;
    await handlers.handleUndoRedoSync(ctx, {
      mutation: inlineMutation(parent.runAddress, afterRevision),
      steps: snapshotSteps,
      finalStep: undefined,
      workflowProperties: { stepPresets: undefined },
      clearedWorkflowProperties: ["stepPresets"],
    });
    const undone = await readWorkingFile(parent.runPath);
    assert.strictEqual(undone.steps!.length, 4);
    assert.strictEqual(undone.stepPresets, undefined);
  });

  test("an insert into an inline frame copies the preset into the frame's own map", async () => {
    const wrapper = {
      type: "workflow",
      workflow: { steps: [{ prompt: "inner" }] },
    };
    const parent = await createRunParent(
      workspace,
      [{ prompt: "first" }, wrapper] as never[],
      1
    );
    viewClientsAs(orchestrator, [[CLIENT, parent.runAddress]]);
    const address = await orchestrator.openInlineProjection(
      CLIENT,
      parent.runAddress,
      parent.wrapperId
    );
    const revision =
      (await readWorkingFile(parent.runPath)).definitionRevision ?? 1;

    await orchestrator.insertWorkflowStepAfterIndex(
      inlineMutation(address, revision),
      0,
      menuStep({}, { area: "cli" }) as never,
      CLIENT,
      undefined,
      { stepPresets: { audit: AUDIT } }
    );
    await (orchestrator as Json).whenInlineProjectionsIdle();

    const stored = await readWorkingFile(parent.runPath);
    const frame = (stored.steps![1] as Json).workflow;
    assert.deepStrictEqual(frame.stepPresets, { audit: AUDIT });
    assert.strictEqual(frame.steps[1].preset, "audit");
    assert.deepStrictEqual(frame.steps[1].params, { area: "cli" });
    assert.strictEqual(
      stored.stepPresets,
      undefined,
      "the parent's own map is untouched"
    );
  });
});

suite("PromptQueue replaceStep with a linked step", () => {
  const changelog: StepPreset = {
    step: { prompt: "Add a CHANGELOG entry." },
  };
  let workspace: string;
  let draftPath: string;
  let queue: PromptQueue;

  const linked = (): Json =>
    expandStepPresetReferences({
      stepPresets: { changelog },
      steps: [{ preset: "changelog" }],
    }).steps[0] as Json;
  const readDraft = async (): Promise<Json> =>
    JSON.parse(await fs.readFile(draftPath, "utf8"));

  beforeEach(async () => {
    workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-replace-linked-")
    );
    queue = new PromptQueue();
    const steps = [{ prompt: "Add a CHANGELOG entry." }, { prompt: "two" }];
    draftPath = await queue.createWorkingFile(
      "replace-linked",
      steps,
      workspace
    );
    queue.loadPrompts({ steps }, draftPath);
  });

  afterEach(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  test("links the step and defines the preset in one write (Save as preset…)", async () => {
    await queue.replaceStep(0, linked() as never, {
      stepPresets: { changelog },
    });
    const written = await readDraft();
    assert.strictEqual(written.steps[0].preset, "changelog");
    assert.strictEqual(written.steps[0].prompt, undefined);
    assert.deepStrictEqual(written.stepPresets, { changelog });
  });

  test("a link to a preset the definition lacks is written in full", async () => {
    await queue.replaceStep(0, linked() as never);
    const written = await readDraft();
    assert.strictEqual(written.steps[0].preset, undefined);
    assert.strictEqual(written.steps[0].prompt, "Add a CHANGELOG entry.");
  });
});
