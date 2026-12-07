import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { InlineProjectionCommitError } from "../../core/orchestration/InlineProjectionService";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import { authoredWorkingRoot } from "../../core/InlineInheritedLayer";
import { configService } from "../../config/CtrlYokeConfigService";
import { DashboardSettingsSync } from "../../ui/DashboardSettingsSync";
import {
  PromptFileParser,
  inlineWorkflowErrors,
} from "../../core/PromptFileParser";
import type {
  InlinePendingWrapper,
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_TEST_RUN_REFUSAL_REASONS,
  INLINE_TEST_RUN_RESULT_STATUSES,
  INSERT_STEP_SOURCES,
  MESSAGE_TYPES,
  RUN_DEFINITION_INTEGRITY,
  STEP_KEY_FORMAT,
  WORKFLOW_VALIDATION_WARNING_CODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  readInlineIdentities,
  stripInlineIdentities,
} from "../../core/InlineIdentity";
import { verifyRunDefinitionFile } from "../../utils/RunDefinitionAnchor";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  bindDraftInstance,
  createDraftParent,
  createRunParent,
  createInlineTestOrchestrator,
  inlineMutation,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const CLIENT_A = "browser:lazy-a";
const WRAPPER_FIELDS = { name: "Review", color: "#3366aa" } as const;

const PARENT_STEPS: WorkflowStep[] = [
  { prompt: "first" } as WorkflowStep,
  {
    type: "workflow",
    name: "Existing",
    workflow: { name: "Existing definition", steps: [{ prompt: "inner one" }] },
  } as WorkflowStep,
];

/** A wrapper's body without the stable ids a run-storage write adds to it. */
function authoredBody(wrapper: SubWorkflowStep): unknown {
  return stripInlineIdentities(wrapper.workflow);
}

function pendingAt(afterIndex: number): InlinePendingWrapper {
  return { wrapperFields: { ...WRAPPER_FIELDS }, placement: { afterIndex } };
}

const createOrchestrator = (workspace: string): WorkflowOrchestrator =>
  createInlineTestOrchestrator(workspace, "inline-lazy-test");
const readJson = readWorkingFile;
const viewAs = viewClientsAs;
const mutationFor = inlineMutation;

async function createParentDraft(
  workspace: string,
  options: { finalStep?: boolean } = {}
): Promise<{ workflowKey: WorkflowKey; wrapperId: string }> {
  const { workflowKey, workingFilePath } = await createDraftParent(
    workspace,
    PARENT_STEPS
  );
  if (options.finalStep) {
    const draft = await readJson(workingFilePath);
    draft.finalStep = { prompt: "wrap up" } as WorkflowStep;
    await writeTrustedRunFile(workingFilePath, draft);
  }
  const draft = await readJson(workingFilePath);
  return { workflowKey, wrapperId: draft.steps![1]._runtime!.stepId! };
}

function committedFrames(messages: any[]): any {
  return messages.find(
    (message) =>
      message.type === MESSAGE_TYPES.INLINE_PROJECTION_FRAMES_COMMITTED
  );
}

async function listRunsRoot(workspace: string): Promise<string[]> {
  try {
    return await fs.readdir(WorkflowPaths.runsRoot(workspace));
  } catch {
    return [];
  }
}

suite("Inline projection lazy creation", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-lazy-");
    orchestrator = createOrchestrator(workspace);
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  suite("under a new, unaddressed workflow", () => {
    const PANEL = "panel:lazy";

    test("an untouched chain of any depth writes nothing", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);

      const first = await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      const second = await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      assert.strictEqual(
        first,
        null,
        "the address stays null under a new workflow"
      );
      assert.strictEqual(second, null);
      assert.strictEqual(orchestrator.getViewAddress(PANEL), null);
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), true);

      await orchestrator.closeInlineProjection(PANEL, 1);
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), true);
      await orchestrator.closeInlineProjection(PANEL, 0);
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), false);

      assert.strictEqual(instance.getQueueState().workingFilePath, undefined);
      assert.deepStrictEqual(await listRunsRoot(workspace), []);
    });

    test("switching workflows discards an untouched chain and leaves no working file or lineage", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      let loaded: unknown;
      (orchestrator as any).runViewPublisher.loadRunViewForClient = async (
        address: unknown
      ) => {
        loaded = address;
      };
      const target: WorkflowViewAddress = {
        workflowKey: "other-workflow" as WorkflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };

      await orchestrator.loadRunViewForClient(target, () => undefined, PANEL);

      assert.deepStrictEqual(loaded, target);
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), false);
      assert.strictEqual(instance.getQueueState().workingFilePath, undefined);
      assert.deepStrictEqual(await listRunsRoot(workspace), []);
    });

    test("disconnecting discards an untouched chain and leaves no working file or lineage", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );

      orchestrator.unregisterClient(PANEL);

      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), false);
      assert.strictEqual(instance.getQueueState().workingFilePath, undefined);
      assert.deepStrictEqual(await listRunsRoot(workspace), []);
    });

    test("backing out of an untouched level 3 and editing level 2 creates the draft and one wrapper, never a level-3 wrapper", async () => {
      const messages = viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(PANEL, null, {
        wrapperFields: { name: "Level two" },
        placement: { afterIndex: -1 },
      });
      await orchestrator.openPendingInlineProjection(PANEL, null, {
        wrapperFields: { name: "Level three" },
        placement: { afterIndex: -1 },
      });
      await orchestrator.closeInlineProjection(PANEL, 1);
      assert.strictEqual(instance.getQueueState().workingFilePath, undefined);

      await orchestrator.updateWorkflowName(
        undefined,
        "Named level two",
        PANEL
      );

      const draft = await readJson(instance.getQueueState().workingFilePath!);
      assert.strictEqual(draft.steps!.length, 1, "only the level-2 wrapper");
      const wrapper = draft.steps![0] as SubWorkflowStep;
      assert.strictEqual(wrapper.name, "Level two");
      assert.deepStrictEqual(wrapper.workflow, {
        name: "Named level two",
        steps: [],
      });
      assert.ok(
        !JSON.stringify(draft).includes("Level three"),
        "the discarded level-3 wrapper was not written"
      );
      assert.deepStrictEqual(
        committedFrames(messages.get(PANEL)!).frames.map(
          (frame: any) => frame.depth
        ),
        [1]
      );
    });

    test("a Dry Run of an untouched chain previews the editor's step with a null address and writes nothing", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );

      const result = await orchestrator.buildExecutionPreviewForClient(
        PANEL,
        { kind: "workflow" },
        {
          step: { prompt: "typed but not saved" } as WorkflowStep,
          stepIndex: 0,
        }
      );

      assert.strictEqual(result.address, null);
      assert.strictEqual(result.preview.steps.length, 1);
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), true);
      assert.strictEqual(instance.getQueueState().workingFilePath, undefined);
      assert.deepStrictEqual(await listRunsRoot(workspace), []);
    });

    test("an unaddressed Dry Run resolves defaults exactly like an inline frame opened on a loaded draft", async () => {
      configService.setCliOverlay({
        defaults: {
          toolPermissions: {
            mode: "dangerouslyAllowAll",
            allowedTools: [],
            deniedTools: [],
          },
        } as never,
      });
      try {
        viewAs(orchestrator, [[PANEL, null]]);
        const instance = (orchestrator as any).getInstanceForClient(PANEL);
        await orchestrator.openPendingInlineProjection(
          PANEL,
          null,
          pendingAt(-1)
        );
        const step = { prompt: "typed but not saved" } as WorkflowStep;
        const unaddressed = await orchestrator.buildExecutionPreviewForClient(
          PANEL,
          { kind: "workflow" },
          { step, stepIndex: 0 }
        );

        // The addressed equivalent: an inline frame opened on a saved wrapper
        // of a loaded draft, whose root holds the settings defaults a new
        // workflow's working file is seeded with (and records as backfilled).
        const { workflowKey, workingFilePath } = await createDraftParent(
          workspace,
          [
            {
              type: "workflow",
              name: "Review",
              workflow: { steps: [{ prompt: "x" }] },
            } as WorkflowStep,
          ]
        );
        const seeded = await readJson(workingFilePath);
        const defaults = PromptFileLoader.populateSettingsDefaults({});
        await writeTrustedRunFile(workingFilePath, {
          ...seeded,
          ...defaults,
          _runtime: {
            ...(seeded as any)._runtime,
            settingsDefaultedKeys: Object.keys(defaults).sort(),
          },
        } as any);
        const loaded = await readJson(workingFilePath);
        const base: WorkflowViewAddress = {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        };
        await bindDraftInstance(orchestrator, workingFilePath);
        viewAs(orchestrator, [[CLIENT_A, base]]);
        await orchestrator.openInlineProjection(
          CLIENT_A,
          base,
          loaded.steps![0]._runtime!.stepId!
        );
        const addressed = await orchestrator.buildExecutionPreviewForClient(
          CLIENT_A,
          { kind: "workflow" },
          { step, stepIndex: 0 }
        );

        const [unaddressedStep, addressedStep] = [
          unaddressed.preview.steps[0],
          addressed.preview.steps[0],
        ] as any[];
        // The loaded draft's own root holds the seeded mode. An inline child
        // does not inherit settings-backfilled root keys
        // (`authoredWorkingRoot`), but a launched child seeds its own root
        // from the same settings, so both inline previews, addressed or not,
        // agree and show the settings mode, never an understated one.
        assert.strictEqual(
          (loaded as any).toolPermissions?.mode,
          "dangerouslyAllowAll",
          "the fixture must seed the default into the draft root"
        );
        assert.strictEqual(
          unaddressedStep.permissionApplication.effectiveMode,
          addressedStep.permissionApplication.effectiveMode
        );
        assert.strictEqual(
          unaddressedStep.permissionApplication.effectiveMode,
          "dangerouslyAllowAll",
          "the inline preview shows the mode the launched child seeds"
        );
        assert.deepStrictEqual(unaddressedStep.sandbox, addressedStep.sandbox);
        for (const key of [
          "harnessId",
          "model",
          "executionMode",
          "permissions",
        ]) {
          assert.deepStrictEqual(
            unaddressedStep.resolvedProperties[key],
            addressedStep.resolvedProperties[key],
            key
          );
        }
        assert.deepStrictEqual(
          unaddressedStep.resolvedProperties.propertySources,
          addressedStep.resolvedProperties.propertySources
        );
        assert.strictEqual(unaddressed.address, null);
        assert.strictEqual(instance.getQueueState().workingFilePath, undefined);
      } finally {
        configService.setCliOverlay({});
      }
    });

    test("a launched inline child and every inline preview resolve the settings permission mode alike", async () => {
      configService.setCliOverlay({
        defaults: {
          toolPermissions: {
            mode: "dangerouslyAllowAll",
            allowedTools: [],
            deniedTools: [],
          },
        } as never,
      });
      try {
        // A parent root that authors no toolPermissions; its settings-seeded
        // root is named in `settingsDefaultedKeys`, so the child never
        // inherits it from the parent.
        const { workflowKey, workingFilePath } = await createDraftParent(
          workspace,
          [
            {
              type: "workflow",
              name: "Review",
              workflow: { steps: [{ prompt: "inner" }] },
            } as WorkflowStep,
          ]
        );
        const seeded = await readJson(workingFilePath);
        const defaults = PromptFileLoader.populateSettingsDefaults({});
        await writeTrustedRunFile(workingFilePath, {
          ...seeded,
          ...defaults,
          _runtime: {
            ...(seeded as any)._runtime,
            settingsDefaultedKeys: Object.keys(defaults).sort(),
          },
        } as any);
        const loaded = await readJson(workingFilePath);
        const base: WorkflowViewAddress = {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        };
        await bindDraftInstance(orchestrator, workingFilePath);
        viewAs(orchestrator, [[CLIENT_A, base]]);

        // Launch side: the child's own root is seeded from settings.
        const child = authoredWorkingRoot(loaded as any);
        assert.strictEqual(
          (child as any).toolPermissions,
          undefined,
          "the child inherits nothing settings-seeded from the parent"
        );
        const launched = PromptFileLoader.populateSettingsDefaults(
          child as Record<string, unknown>
        );
        assert.strictEqual(
          (launched.toolPermissions as any).mode,
          "dangerouslyAllowAll"
        );

        // Preview of the parent's workflow step: the nested child steps.
        const parent = await orchestrator.buildExecutionPreviewForClient(
          CLIENT_A,
          { kind: "workflow" }
        );
        const wrapperEntry = parent.preview.steps[0] as any;
        const nestedStep = wrapperEntry.subWorkflow.nested.steps[0];
        assert.strictEqual(
          nestedStep.permissionApplication.effectiveMode,
          "dangerouslyAllowAll",
          "the nested preview shows the launched child's mode"
        );

        // Dry Run Step inside the open inline frame.
        await orchestrator.openInlineProjection(
          CLIENT_A,
          base,
          loaded.steps![0]._runtime!.stepId!
        );
        const framed = await orchestrator.buildExecutionPreviewForClient(
          CLIENT_A,
          { kind: "workflow" }
        );
        assert.strictEqual(
          (framed.preview.steps[0] as any).permissionApplication.effectiveMode,
          "dangerouslyAllowAll"
        );
        assert.deepStrictEqual(
          (framed.preview.steps[0] as any).resolvedProperties.permissions,
          nestedStep.resolvedProperties.permissions
        );
      } finally {
        configService.setCliOverlay({});
      }
    });

    test("a Dry Run with no projection and no workflow is still refused", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      await assert.rejects(
        orchestrator.buildExecutionPreviewForClient(PANEL, {
          kind: "workflow",
        }),
        /No workflow is loaded/
      );
    });

    test("a stale Test run request cannot launch an untouched unaddressed chain or write files", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      const address: InlineAddress = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        workflowKey: "old" as WorkflowKey,
        base: {
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          workflowKey: "old" as WorkflowKey,
        },
        inlinePath: ["old-step"],
      };
      const result = await orchestrator.runInlineTest(PANEL, {
        type: MESSAGE_TYPES.RUN_INLINE_TEST,
        address,
        expectedDefinitionRevision: 0,
      });

      assert.strictEqual(
        result.status,
        INLINE_TEST_RUN_RESULT_STATUSES.REFUSED
      );
      if (result.status !== INLINE_TEST_RUN_RESULT_STATUSES.REFUSED) return;
      assert.strictEqual(result.reason, INLINE_TEST_RUN_REFUSAL_REASONS.FAILED);
      assert.match(result.error, /no longer the one open/);
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), true);
      assert.strictEqual(instance.getQueueState().workingFilePath, undefined);
      assert.deepStrictEqual(await listRunsRoot(workspace), []);
    });

    test("an edit in a one-wrapper chain creates the draft and exactly one wrapper holding the edit", async () => {
      const messages = viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );

      await orchestrator.insertWorkflowStepAfterIndex(
        undefined,
        -1,
        { prompt: "hello" } as WorkflowStep,
        PANEL
      );

      const { workflowKey, workingFilePath } = instance.getQueueState();
      assert.ok(workflowKey && workingFilePath, "the top-level draft exists");
      const draft = await readJson(workingFilePath!);
      assert.strictEqual(draft.steps!.length, 1);
      const wrapper = draft.steps![0] as SubWorkflowStep;
      assert.strictEqual(wrapper.type, "workflow");
      assert.strictEqual(wrapper.name, "Review");
      assert.strictEqual(wrapper.color, "#3366aa");
      assert.deepStrictEqual(authoredBody(wrapper), {
        steps: [{ prompt: "hello" }],
      });
      // A run-storage write gives the body its stable ids and nothing else.
      assert.deepStrictEqual(
        [...readInlineIdentities(wrapper.workflow).stepIds],
        ["p1"]
      );
      assert.ok(
        !JSON.stringify(authoredBody(wrapper)).includes("_runtime"),
        "no runtime metadata inside the inline definition but its ids"
      );

      const frames = committedFrames(messages.get(PANEL)!);
      assert.ok(frames, "the client learns the committed frame");
      assert.strictEqual(frames.frames.length, 1);
      assert.strictEqual(frames.frames[0].depth, 1);
      assert.deepStrictEqual(frames.frames[0].address.inlinePath, [
        draft.steps![0]._runtime!.stepId,
      ]);
      assert.strictEqual(frames.definitionRevision, draft.definitionRevision);
      assert.deepStrictEqual(
        orchestrator.getViewAddress(PANEL),
        frames.frames[0].address
      );
      assert.strictEqual(
        (orchestrator.getViewAddress(PANEL) as InlineAddress).base.workflowKey,
        workflowKey
      );
    });

    test("an empty step from the Add step menu is written into a lazily created inline wrapper", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );

      await orchestrator.insertWorkflowStepAfterIndex(
        undefined,
        -1,
        { type: "script", script: "" } as WorkflowStep,
        PANEL,
        INSERT_STEP_SOURCES.NEW_STEP
      );

      const draft = await readJson(instance.getQueueState().workingFilePath!);
      assert.deepStrictEqual(authoredBody(draft.steps![0] as SubWorkflowStep), {
        steps: [{ type: "script", script: "" }],
      });
    });

    test("an edit at the third level creates both nested wrappers in one write", async () => {
      const messages = viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(PANEL, null, {
        wrapperFields: { name: "Outer" },
        placement: { afterIndex: -1 },
      });
      await orchestrator.openPendingInlineProjection(PANEL, null, {
        wrapperFields: { name: "Inner" },
        placement: { afterIndex: -1 },
      });

      await orchestrator.insertWorkflowStepAfterIndex(
        undefined,
        -1,
        { prompt: "deepest" } as WorkflowStep,
        PANEL
      );

      const draft = await readJson(instance.getQueueState().workingFilePath!);
      assert.strictEqual(draft.steps!.length, 1, "one top-level wrapper");
      const outer = draft.steps![0] as SubWorkflowStep;
      assert.strictEqual(outer.name, "Outer");
      assert.deepStrictEqual(authoredBody(outer), {
        steps: [
          {
            type: "workflow",
            name: "Inner",
            workflow: { steps: [{ prompt: "deepest" }] },
          },
        ],
      });

      const frames = committedFrames(messages.get(PANEL)!);
      assert.deepStrictEqual(
        frames.frames.map((frame: any) => frame.depth),
        [1, 2]
      );
      const stepId = draft.steps![0]._runtime!.stepId;
      assert.deepStrictEqual(frames.frames[0].address.inlinePath, [stepId]);
      assert.deepStrictEqual(frames.frames[1].address.inlinePath, [
        stepId,
        "p1",
      ]);

      // The client now edits the innermost level through its real address and
      // that commits normally, as one more revision bump.
      const inner = frames.frames[1].address as InlineAddress;
      const revision = draft.definitionRevision ?? 1;
      await orchestrator.updatePromptInQueue(
        mutationFor(inner, revision),
        0,
        "deepest, edited",
        {},
        undefined,
        undefined,
        PANEL
      );
      const edited = await readJson(instance.getQueueState().workingFilePath!);
      assert.strictEqual(edited.definitionRevision, revision + 1);
      assert.strictEqual(
        ((edited.steps![0] as any).workflow.steps[0].workflow.steps[0] as any)
          .prompt,
        "deepest, edited"
      );
    });

    test("a property first edit belongs to the pending workflow, not its new parent", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );
      const sync = new DashboardSettingsSync(
        () => {},
        () => orchestrator
      );
      await sync.handleUpdateWorkflowProperties(
        undefined,
        { model: "inline-model" },
        () => {},
        PANEL
      );
      const draft = await readJson(instance.getQueueState().workingFilePath!);
      assert.notStrictEqual(draft.model, "inline-model");
      assert.strictEqual(
        (draft.steps![0] as SubWorkflowStep).workflow &&
          ((draft.steps![0] as SubWorkflowStep).workflow as any).model,
        "inline-model"
      );
    });

    test("a name-only first edit stores steps: [], reloads as a draft with a diagnostic, and still fails launch validation", async () => {
      viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(
        PANEL,
        null,
        pendingAt(-1)
      );

      await orchestrator.updateWorkflowName(undefined, "Just a name", PANEL);

      const filePath = instance.getQueueState().workingFilePath!;
      const draft = await readJson(filePath);
      const wrapper = draft.steps![0] as SubWorkflowStep;
      assert.deepStrictEqual(wrapper.workflow, {
        name: "Just a name",
        steps: [],
      });

      // Working-file loads accept it, with a diagnostic.
      const parser = new PromptFileParser();
      const parsed = await parser.parsePromptFile(filePath);
      assert.ok(parsed, "the working file loads");
      assert.ok(
        parsed!.warnings?.some(
          (warning) =>
            warning.code ===
            WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW
        ),
        "the empty inline workflow is reported as a warning"
      );
      const tolerant = parser.validateWorkflowSteps(draft.steps!, {
        workingFile: true,
      });
      assert.strictEqual(tolerant.valid, true, tolerant.errors.join("\n"));
      assert.ok(
        tolerant.warnings.some(
          (warning) =>
            warning.code ===
            WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW
        )
      );

      // Authored loads, validation and launch keep refusing it.
      const strict = parser.validateWorkflowSteps(draft.steps!);
      assert.strictEqual(strict.valid, false);
      assert.ok(
        strict.errors.some((message) => message.includes("No steps found")),
        strict.errors.join("\n")
      );
      assert.ok(
        inlineWorkflowErrors(wrapper, "Step 1").some((message) =>
          message.includes("No steps found")
        )
      );
    });

    test("a rejected first write leaves the frames uncommitted and tells the client", async () => {
      const messages = viewAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(PANEL, null, pendingAt(5));

      await assert.rejects(
        orchestrator.insertWorkflowStepAfterIndex(
          undefined,
          -1,
          { prompt: "hello" } as WorkflowStep,
          PANEL
        )
      );

      assert.ok(
        messages
          .get(PANEL)!
          .some(
            (message) =>
              message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
          )
      );
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(PANEL), true);
      const draftPath = instance.getQueueState().workingFilePath;
      if (draftPath) {
        assert.deepStrictEqual((await readJson(draftPath)).steps ?? [], []);
      }
    });
  });

  suite("under a draft base", () => {
    let workflowKey: WorkflowKey;
    let wrapperId: string;
    let draftPath: string;
    let draftAddress: WorkflowViewAddress;

    setup(async () => {
      ({ workflowKey, wrapperId } = await createParentDraft(workspace));
      draftPath = WorkflowPaths.draftFilePath(workspace, workflowKey);
      draftAddress = { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
      await bindDraftInstance(orchestrator, draftPath);
    });

    for (const depth of [1, 2]) {
      test(`replaces a saved step at depth ${depth} on first edit`, async () => {
        viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
        const before = await readJson(draftPath);
        const parent =
          depth === 1
            ? draftAddress
            : (await orchestrator.openInlineProjection(
                CLIENT_A,
                draftAddress,
                wrapperId
              ))!;
        const segment = depth === 1 ? before.steps![0]._runtime!.stepId! : "p1";
        const address = (await orchestrator.openPendingInlineProjection(
          CLIENT_A,
          parent,
          {
            wrapperFields: WRAPPER_FIELDS,
            placement: { replaceSegment: segment },
          }
        )) as InlineAddress;
        assert.deepStrictEqual(await readJson(draftPath), before);
        await orchestrator.insertWorkflowStepAfterIndex(
          mutationFor(address, before.definitionRevision ?? 1),
          -1,
          { prompt: "new" } as WorkflowStep,
          CLIENT_A
        );
        const after = await readJson(draftPath);
        const step =
          depth === 1
            ? after.steps![0]
            : ((after.steps![1] as SubWorkflowStep).workflow as any).steps[0];
        assert.deepStrictEqual(authoredBody(step as SubWorkflowStep), {
          steps: [{ prompt: "new" }],
        });
        assert.strictEqual(
          after.definitionRevision,
          (before.definitionRevision ?? 1) + 1
        );
      });
    }

    test("opening and closing untouched pending frames writes nothing", async () => {
      viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const before = await fs.readFile(draftPath, "utf8");

      const first = (await orchestrator.openPendingInlineProjection(
        CLIENT_A,
        draftAddress,
        pendingAt(1)
      )) as InlineAddress;
      assert.strictEqual(first.kind, WORKFLOW_VIEW_ADDRESS_KIND.INLINE);
      assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), first);
      const second = (await orchestrator.openPendingInlineProjection(
        CLIENT_A,
        first,
        pendingAt(-1)
      )) as InlineAddress;
      assert.strictEqual(second.inlinePath.length, 2);
      assert.notStrictEqual(second.inlinePath[0], second.inlinePath[1]);

      const back = await orchestrator.closeInlineProjection(CLIENT_A, 0);
      assert.deepStrictEqual(back, draftAddress);
      assert.deepStrictEqual(
        orchestrator.getViewAddress(CLIENT_A),
        draftAddress
      );
      assert.strictEqual(await fs.readFile(draftPath, "utf8"), before);
    });

    test("the first edit inserts the wrapper at the placement as one revision bump", async () => {
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const before = await readJson(draftPath);
      const address = (await orchestrator.openPendingInlineProjection(
        CLIENT_A,
        draftAddress,
        pendingAt(0)
      )) as InlineAddress;

      await orchestrator.insertWorkflowStepAfterIndex(
        mutationFor(address, before.definitionRevision ?? 1),
        -1,
        { prompt: "fresh" } as WorkflowStep,
        CLIENT_A
      );

      const after = await readJson(draftPath);
      assert.strictEqual(
        after.definitionRevision,
        (before.definitionRevision ?? 1) + 1
      );
      assert.strictEqual(after.steps!.length, 3);
      const added = after.steps![1] as SubWorkflowStep;
      assert.strictEqual(added.name, "Review");
      assert.deepStrictEqual(authoredBody(added), {
        steps: [{ prompt: "fresh" }],
      });
      assert.deepStrictEqual(after.steps![0], before.steps![0]);
      assert.deepStrictEqual(after.steps![2], before.steps![1]);
      const frames = committedFrames(messages.get(CLIENT_A)!);
      assert.deepStrictEqual(frames.frames[0].address.inlinePath, [
        added._runtime!.stepId,
      ]);
      assert.strictEqual(frames.definitionRevision, after.definitionRevision);
    });

    test("a pending final-step wrapper is written as the final step", async () => {
      await removeFinalStepFixture();
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const before = await readJson(draftPath);
      const address = (await orchestrator.openPendingInlineProjection(
        CLIENT_A,
        draftAddress,
        { wrapperFields: { name: "Closer" }, placement: { finalStep: true } }
      )) as InlineAddress;

      await orchestrator.updateWorkflowName(
        mutationFor(address, before.definitionRevision ?? 1),
        "Closing inline",
        CLIENT_A
      );

      const after = await readJson(draftPath);
      assert.strictEqual(after.steps!.length, 2, "queue untouched");
      const finalStep = after.finalStep as SubWorkflowStep;
      assert.strictEqual(finalStep.name, "Closer");
      assert.deepStrictEqual(finalStep.workflow, {
        name: "Closing inline",
        steps: [],
      });
      assert.deepStrictEqual(
        committedFrames(messages.get(CLIENT_A)!).frames[0].address.inlinePath,
        [STEP_KEY_FORMAT.FINAL_STEP]
      );
    });

    async function removeFinalStepFixture(): Promise<void> {
      const draft = await readJson(draftPath);
      delete draft.finalStep;
      await writeTrustedRunFile(draftPath, draft);
      await bindDraftInstance(orchestrator, draftPath);
    }

    test("a pending frame inside an existing wrapper is written into that wrapper's definition", async () => {
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const before = await readJson(draftPath);
      const level1 = (await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      )) as InlineAddress;
      const pending = (await orchestrator.openPendingInlineProjection(
        CLIENT_A,
        level1,
        pendingAt(0)
      )) as InlineAddress;
      assert.deepStrictEqual(pending.inlinePath.slice(0, 1), [wrapperId]);

      await orchestrator.insertWorkflowStepAfterIndex(
        mutationFor(pending, before.definitionRevision ?? 1),
        -1,
        { prompt: "nested fresh" } as WorkflowStep,
        CLIENT_A
      );

      const after = await readJson(draftPath);
      assert.strictEqual(
        after.definitionRevision,
        (before.definitionRevision ?? 1) + 1
      );
      const definition = stripInlineIdentities(
        (after.steps![1] as SubWorkflowStep).workflow
      ) as any;
      assert.strictEqual(definition.name, "Existing definition");
      assert.deepStrictEqual(definition.steps[0], { prompt: "inner one" });
      assert.strictEqual(definition.steps[1].name, "Review");
      assert.deepStrictEqual(definition.steps[1].workflow, {
        steps: [{ prompt: "nested fresh" }],
      });
      const frames = committedFrames(messages.get(CLIENT_A)!);
      assert.deepStrictEqual(frames.frames[0].address.inlinePath, [
        wrapperId,
        "p2",
      ]);
      assert.strictEqual(frames.frames[0].depth, 2);
    });

    test("an edit on a stale pending address is refused", async () => {
      viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const before = await fs.readFile(draftPath, "utf8");
      const address = (await orchestrator.openPendingInlineProjection(
        CLIENT_A,
        draftAddress,
        pendingAt(0)
      )) as InlineAddress;
      await orchestrator.closeInlineProjection(CLIENT_A, 0);

      await assert.rejects(
        orchestrator.insertWorkflowStepAfterIndex(
          mutationFor(address, 1),
          -1,
          { prompt: "late" } as WorkflowStep,
          CLIENT_A
        ),
        /no longer targets this client's open inline workflow/
      );
      assert.strictEqual(await fs.readFile(draftPath, "utf8"), before);
    });
  });

  suite("under a run base", () => {
    for (const scenario of [
      "pending",
      "started",
      "revision conflict",
    ] as const) {
      test(`replacement of a ${scenario} run step`, async () => {
        const { workflowKey, wrapperId, runAddress, runPath } =
          await createRunParent(workspace, PARENT_STEPS, 0);
        const internal = orchestrator as any;
        internal.instances = new Map();
        internal.retiredInstances = new Map();
        let before = await readJson(runPath);
        if (scenario === "started") {
          before.steps![0]._runtime!.startedAt = 1;
          await writeTrustedRunFile(runPath, before);
        }
        viewAs(orchestrator, [[CLIENT_A, runAddress]]);
        const revision = before.definitionRevision ?? 1;
        const address = (await orchestrator.openPendingInlineProjection(
          CLIENT_A,
          runAddress,
          {
            wrapperFields: WRAPPER_FIELDS,
            placement: { replaceSegment: wrapperId },
          }
        )) as InlineAddress;
        if (scenario === "revision conflict") {
          await WorkingFileManager.updateStepAtRun(
            workspace,
            workflowKey,
            runAddress.runRef,
            1,
            { updates: { name: "changed elsewhere" } as WorkflowStep },
            revision,
            new WorkflowLineageRepository()
          );
          before = await readJson(runPath);
        }
        const edit = () =>
          orchestrator.insertWorkflowStepAfterIndex(
            mutationFor(address, revision),
            -1,
            { prompt: "new" } as WorkflowStep,
            CLIENT_A
          );
        if (scenario === "pending") {
          await edit();
          const after = await readJson(runPath);
          assert.strictEqual(after.steps![0]._runtime!.stepId, wrapperId);
          assert.deepStrictEqual(
            authoredBody(after.steps![0] as SubWorkflowStep),
            {
              steps: [{ prompt: "new" }],
            }
          );
        } else {
          await assert.rejects(edit(), (error: unknown) => {
            assert.ok(error instanceof InlineProjectionCommitError);
            assert.strictEqual(
              error.reason,
              scenario === "started"
                ? INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED
                : INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
            );
            return true;
          });
          assert.deepStrictEqual(await readJson(runPath), before);
        }
      });
    }
    test("the first edit commits through the run route and keeps the run trusted", async () => {
      const { workflowKey } = await createParentDraft(workspace);
      const draftPath = WorkflowPaths.draftFilePath(workspace, workflowKey);
      const draft = await readJson(draftPath);
      const manager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => draft.steps ?? [],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => draft.definitionRevision ?? 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Parent",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const promoted = await manager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const internal = orchestrator as any;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      const runAddress: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: promoted.runRef as RunRef,
      };
      const messages = viewAs(orchestrator, [[CLIENT_A, runAddress]]);
      const before = await readJson(promoted.workingFilePath);
      const revision = before.definitionRevision ?? 1;

      const address = (await orchestrator.openPendingInlineProjection(
        CLIENT_A,
        runAddress,
        pendingAt(0)
      )) as InlineAddress;
      assert.deepStrictEqual(
        await readJson(promoted.workingFilePath),
        before,
        "opening writes nothing"
      );
      await orchestrator.insertWorkflowStepAfterIndex(
        mutationFor(address, revision),
        -1,
        { prompt: "run fresh" } as WorkflowStep,
        CLIENT_A
      );

      const after = await readJson(promoted.workingFilePath);
      assert.strictEqual(after.definitionRevision, revision + 1);
      assert.strictEqual(after.steps!.length, 3);
      const added = after.steps![1] as SubWorkflowStep;
      assert.strictEqual(added.name, "Review");
      assert.deepStrictEqual(authoredBody(added), {
        steps: [{ prompt: "run fresh" }],
      });
      assert.strictEqual(
        (await verifyRunDefinitionFile(promoted.workingFilePath))?.verdict
          .status,
        RUN_DEFINITION_INTEGRITY.TRUSTED
      );
      const frames = committedFrames(messages.get(CLIENT_A)!);
      assert.deepStrictEqual(frames.frames[0].address.inlinePath, [
        added._runtime!.stepId,
      ]);
      assert.strictEqual(
        (frames.frames[0].address as InlineAddress).base.kind,
        WORKFLOW_VIEW_ADDRESS_KIND.RUN
      );
    });
  });
});
