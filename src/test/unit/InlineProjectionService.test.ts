import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import {
  withInlineIdentities,
  stripInlineIdentities,
} from "../../core/InlineIdentity";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { PromptQueue } from "../../core/PromptQueue";
import { assertStepMutable } from "../../core/StepIdentity";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import {
  InlineProjectionCommitError,
  classifyCommitFailure,
} from "../../core/orchestration/InlineProjectionService";
import {
  DefinitionRevisionConflictError,
  DescriptorRevisionConflictError,
  assertDefinitionRevision,
  assertDescriptorRevision,
} from "../../core/orchestration/RevisionPrecondition";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  SubWorkflowStep,
  AuthoredInlineWorkflowDefinition,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  ACTION_TYPES,
  EXECUTION_STATES,
  INLINE_FILE_CHILD_NOT_RUN_MESSAGE,
  INLINE_FILE_TRUSTED_ROOTS_READ_ONLY_MESSAGE,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  MESSAGE_TYPES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  LIVE_SETTINGS_SOURCE,
  captureRunSettingsSnapshot,
} from "../../core/orchestration/SettingsDefaultsSources";
import { verifyRunDefinitionFile } from "../../utils/RunDefinitionAnchor";
import { worktreePresetsPatchBetween } from "../../utils/PresetsPatch";
import {
  INSERT_STEP_SOURCES,
  RUN_DEFINITION_INTEGRITY,
} from "../../types/DashboardConstants";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  createInlineTestOrchestrator,
  inlineMutation,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const CLIENT_A = "browser:inline-a";
const CLIENT_B = "browser:inline-b";

/** The parent definition: a plain step, a wrapper holding a nested wrapper, and a final-step wrapper. */
const PARENT_STEPS: WorkflowStep[] = [
  { prompt: "first" } as WorkflowStep,
  {
    type: "workflow",
    name: "Outer",
    workflow: {
      name: "Outer definition",
      steps: [
        { prompt: "inner one" },
        {
          type: "workflow",
          workflow: { steps: [{ prompt: "deep one" }] },
        },
      ],
    },
  } as WorkflowStep,
];
const FINAL_STEP_WRAPPER = {
  type: "workflow",
  workflow: { prompt: "final inline" },
} as WorkflowStep;

const createOrchestrator = (workspace: string): WorkflowOrchestrator =>
  createInlineTestOrchestrator(workspace, "inline-projection-test");
const readJson = readWorkingFile;
const viewAs = viewClientsAs;
const mutationFor = inlineMutation;

async function createParentDraft(
  workspace: string
): Promise<{ workflowKey: WorkflowKey; wrapperId: string }> {
  const manager = new WorkingFileManager({
    getWorkingFilePath: () => undefined,
    getSteps: () => PARENT_STEPS,
    getCurrentIndex: () => 0,
    getStatus: () => EXECUTION_STATES.IDLE,
    getDefinitionRevision: () => 1,
    setDefinitionRevision: () => undefined,
    getWorkflowName: () => "Parent",
    mergeDiskSteps: () => [],
    emitStateChange: () => undefined,
    getFinalStepRuntime: () => undefined,
    updateWorkflowProperty: () => undefined,
  });
  const { workflowKey, workingFilePath } = await manager.createWorkingFile(
    "parent",
    structuredClone(PARENT_STEPS),
    workspace,
    "Parent"
  );
  const draft = await readJson(workingFilePath);
  draft.finalStep = structuredClone(FINAL_STEP_WRAPPER);
  await writeTrustedRunFile(workingFilePath, draft);
  return { workflowKey, wrapperId: draft.steps![1]._runtime!.stepId! };
}

/**
 * The client's bound parent instance: a real `PromptQueue` restored from the
 * draft, driven through the production `WorkflowInstance.replaceStepByKey`.
 */
async function bindDraftInstance(
  orchestrator: WorkflowOrchestrator,
  draftPath: string
): Promise<PromptQueue> {
  const queue = new PromptQueue();
  await queue.restoreFromWorkingFile(draftPath);
  const instance = {
    promptQueue: queue,
    currentPromptFile: undefined,
    dashboardSink: undefined,
    getQueueState: () => queue.getState(),
    expectDefinitionRevision: (revision: number | undefined) =>
      queue.expectDefinitionRevision(revision),
    replaceStepByKey: (
      key: string,
      build: (existing: WorkflowStep | undefined) => WorkflowStep,
      presetsPatch?: Parameters<WorkflowInstance["replaceStepByKey"]>[2]
    ) =>
      WorkflowInstance.prototype.replaceStepByKey.call(
        instance,
        key,
        build,
        presetsPatch
      ),
  };
  (orchestrator as any).getInstanceForClient = () => instance;
  return queue;
}

/**
 * The definition a run-storage write stored, as authored: it holds the stable
 * ids (`stepId`/`groupId`) and no other `_runtime`.
 */
function authoredOf<T>(definition: T): T {
  const authored = stripInlineIdentities(definition);
  assert.ok(
    !JSON.stringify(authored).includes("_runtime"),
    `inline definition carries _runtime beyond its ids: ${JSON.stringify(definition)}`
  );
  return authored;
}

async function editPrompt(
  orchestrator: WorkflowOrchestrator,
  clientId: string,
  address: WorkflowViewAddress,
  revision: number,
  index: number,
  text: string
): Promise<void> {
  const mutation = mutationFor(address, revision);
  await orchestrator.prepareDefinitionMutation(mutation, clientId);
  await orchestrator.updatePromptInQueue(
    mutation,
    index,
    text,
    {},
    undefined,
    undefined,
    clientId
  );
}

suite("InlineProjectionService", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let workflowKey: WorkflowKey;
  let wrapperId: string;
  let draftPath: string;
  let draftAddress: WorkflowViewAddress;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-projection-");
    ({ workflowKey, wrapperId } = await createParentDraft(workspace));
    draftPath = WorkflowPaths.draftFilePath(workspace, workflowKey);
    draftAddress = { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
    orchestrator = createOrchestrator(workspace);
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  async function promoteToRun(): Promise<{
    runAddress: WorkflowViewAddress & { runRef: RunRef };
    runPath: string;
  }> {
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
    return {
      runAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: promoted.runRef,
      },
      runPath: promoted.workingFilePath,
    };
  }

  /**
   * A run whose second step is a file wrapper (`child.ctrlyoke.yaml`), unstarted,
   * holding a recorded copy when `recorded` is given; resolves the address
   * of the run, its path and the descriptor.
   */
  async function runWithFileStep(
    recorded?: Partial<NonNullable<SubWorkflowStep["resolvedWorkflow"]>>
  ) {
    const host = createInlineTestOrchestrator(workspace, "file-level");
    const { runAddress, runPath } = await promoteToRun();
    if (runAddress.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN)
      throw new Error("Expected run");
    const run = await readJson(runPath);
    run.steps![1] = {
      type: "workflow",
      workflow: "child.ctrlyoke.yaml",
      _runtime: run.steps![1]._runtime,
      ...(recorded
        ? {
            resolvedWorkflow: {
              definition: { steps: [{ prompt: "recorded" }] },
              sourcePath: path.join(workspace, "child.ctrlyoke.yaml"),
              sourceHash: "a".repeat(64),
              loadedAt: 1,
              ...recorded,
            },
          }
        : {}),
    } as SubWorkflowStep;
    await writeTrustedRunFile(runPath, run);
    viewAs(host, [[CLIENT_A, runAddress]]);
    const descriptor = await new WorkflowLineageRepository().readDescriptor(
      workspace,
      workflowKey
    );
    assert.ok(descriptor);
    const commit = async (authored: AuthoredInlineWorkflowDefinition) =>
      host.commitDefinition({
        clientId: CLIENT_A,
        base: runAddress,
        inlinePath: [wrapperId],
        authored,
        expectedDefinitionRevision: (await readJson(runPath))
          .definitionRevision!,
        expectedDescriptorRevision: descriptor.revision,
      });
    return { host, runAddress, runPath, commit };
  }

  test("a file wrapper without a recorded copy still refuses to open", async () => {
    const bare = await runWithFileStep();
    await assert.rejects(
      bare.host.openInlineProjection(CLIENT_A, bare.runAddress, wrapperId),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(INLINE_FILE_CHILD_NOT_RUN_MESSAGE)
    );
  });

  test("a file frame maps both reference and trust after its worktree is removed", async () => {
    const execution = path.join(workspace, "removed-worktree");
    const source = path.join(workspace, "child.ctrlyoke.yaml");
    await fs.writeFile(source, "steps: []\n");
    const { host, runPath, runAddress } = await runWithFileStep({
      sourcePath: path.join(execution, "child.ctrlyoke.yaml"),
    });
    const run = await readJson(runPath);
    assert.ok(run._runtime);
    run._runtime.worktree = {
      schemaVersion: 1,
      mode: "managed",
      origin: "created",
      branchName: "gone",
      worktreePath: execution,
      executionRoot: execution,
      executionCheckoutRoot: execution,
      sourceCheckoutRoot: workspace,
      namedWorkspaceRoots: [],
      baseCommit: "a".repeat(40),
      lifecycleOwner: "ctrlyoke",
      lifecycleState: "settled",
      directoryState: "removed",
      branchState: "deleted",
      updatedAt: 1,
    };
    await writeTrustedRunFile(runPath, run);
    await host.openInlineProjection(CLIENT_A, runAddress, wrapperId);
    const view = await host.getViewDefinition(CLIENT_A);
    assert.strictEqual(view?.sourceDefinitionPath, source);
    assert.strictEqual(view?.trustIdentityPath, source);
  });

  test("a file wrapper with a recorded copy opens in definition mode", async () => {
    const recorded = await runWithFileStep({});
    const address = await recorded.host.openInlineProjection(
      CLIENT_A,
      recorded.runAddress,
      wrapperId
    );
    assert.deepStrictEqual(address.inlinePath, [wrapperId]);
  });

  test("a definition-mode edit of a file level rewrites its recorded copy and nothing else", async () => {
    const { host, runPath, commit } = await runWithFileStep({
      definition: {
        steps: [{ prompt: "recorded" }],
        trustedExternalRoots: ["../shared"],
      },
    });
    const before = await readJson(runPath);
    await commit({
      steps: [{ prompt: "edited" }, { prompt: "added" }],
      trustedExternalRoots: ["../shared"],
    } as AuthoredInlineWorkflowDefinition);
    const after = await readJson(runPath);
    const wrapper = after.steps![1] as SubWorkflowStep;
    const was = before.steps![1] as SubWorkflowStep;
    assert.strictEqual(wrapper.workflow, "child.ctrlyoke.yaml");
    assert.strictEqual(
      wrapper.resolvedWorkflow?.sourceHash,
      was.resolvedWorkflow?.sourceHash
    );
    assert.strictEqual(
      wrapper.resolvedWorkflow?.sourcePath,
      was.resolvedWorkflow?.sourcePath
    );
    assert.deepStrictEqual(
      wrapper.resolvedWorkflow?.definition.steps?.map(
        (step) => (step as { prompt?: string }).prompt
      ),
      ["edited", "added"],
      "the edit is not overwritten by the recorded copy"
    );
    assert.deepStrictEqual(
      wrapper.resolvedWorkflow?.definition.trustedExternalRoots,
      ["../shared"]
    );
    assert.strictEqual(
      after.definitionRevision,
      before.definitionRevision! + 1
    );
    assert.deepStrictEqual(after.steps![0], before.steps![0]);
    void host;
  });

  for (const middleKinds of [[], [false], [true]]) {
    test(`definition-mode descendant edit survives file boundaries (${JSON.stringify(middleKinds)})`, async () => {
      const untouched: SubWorkflowStep = {
        type: "workflow",
        workflow: "untouched.ctrlyoke.yaml",
        resolvedWorkflow: {
          definition: {
            steps: [{ prompt: "untouched", _runtime: { stepId: "p1" } }],
          },
          sourcePath: path.join(workspace, "untouched.ctrlyoke.yaml"),
          sourceHash: "b".repeat(64),
          loadedAt: 1,
        },
      };
      let body: AuthoredInlineWorkflowDefinition = {
        steps: [{ prompt: "old" }, untouched],
      };
      // The target is inline; optional intermediate levels cover inline and file bodies.
      const wrap = (
        file: boolean,
        child: AuthoredInlineWorkflowDefinition
      ): SubWorkflowStep =>
        file
          ? {
              type: "workflow",
              workflow: "middle.ctrlyoke.yaml",
              resolvedWorkflow: {
                definition: { steps: [], ...child },
                sourcePath: path.join(workspace, "middle.ctrlyoke.yaml"),
                sourceHash: "c".repeat(64),
                loadedAt: 1,
              },
            }
          : { type: "workflow", workflow: child };
      body = { steps: [wrap(false, body), untouched] };
      for (const file of middleKinds)
        body = { steps: [wrap(file, body), untouched] };
      const { host, runAddress, runPath } = await runWithFileStep({
        definition: body,
      });
      const original = withInlineIdentities(await readJson(runPath));
      await writeTrustedRunFile(runPath, original);
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        workflowKey
      );
      const inlinePath = [
        wrapperId,
        ...Array(middleKinds.length + 1).fill("p1"),
      ];
      await host.commitDefinition({
        clientId: CLIENT_A,
        base: runAddress,
        inlinePath,
        authored: {
          steps: [
            { prompt: "edited" },
            { type: "workflow", workflow: untouched.workflow },
          ],
        },
        expectedDefinitionRevision: original.definitionRevision!,
        expectedDescriptorRevision: descriptor.revision,
      });
      let current = (await readJson(runPath)).steps![1];
      for (let depth = 0; depth < inlinePath.length; depth++) {
        assert.ok(current.type === STEP_TYPES.WORKFLOW);
        const content =
          typeof current.workflow === "string"
            ? current.resolvedWorkflow!.definition
            : current.workflow;
        assert.ok("steps" in content);
        const sibling = content.steps![1];
        assert.ok("type" in sibling && sibling.type === STEP_TYPES.WORKFLOW);
        assert.deepStrictEqual(
          sibling.resolvedWorkflow,
          untouched.resolvedWorkflow,
          `snapshot at depth ${depth}`
        );
        current = content.steps![0] as WorkflowStep;
      }
      assert.ok("prompt" in current);
      assert.strictEqual(current.prompt, "edited");
    });
  }

  test("a commit that changes a file level's trustedExternalRoots is refused and writes nothing", async () => {
    const { runPath, commit } = await runWithFileStep({
      definition: {
        steps: [{ prompt: "recorded" }],
        trustedExternalRoots: ["../shared"],
      },
    });
    const before = await fs.readFile(runPath, "utf8");
    for (const roots of [["../other"], [], null, undefined]) {
      await assert.rejects(
        commit({
          steps: [{ prompt: "edited" }],
          trustedExternalRoots: roots,
        } as AuthoredInlineWorkflowDefinition),
        (error: unknown) =>
          error instanceof InlineProjectionCommitError &&
          error.message.includes(INLINE_FILE_TRUSTED_ROOTS_READ_ONLY_MESSAGE),
        `roots ${JSON.stringify(roots)}`
      );
      assert.strictEqual(await fs.readFile(runPath, "utf8"), before);
    }
  });

  /**
   * A file level whose recorded body holds an unrelated prompt and two wrappers
   * of the same file, each with follow-ups of its own, opened in a real session.
   */
  async function openDuplicateFileLevel(options: { nested?: boolean } = {}) {
    const wrapperOf = (id: string, hash: string): SubWorkflowStep => ({
      type: "workflow",
      workflow: "same.ctrlyoke.yaml",
      _runtime: { stepId: id },
      resolvedWorkflow: {
        definition: {
          steps: [{ prompt: `follow-up ${hash}`, _runtime: { stepId: "p1" } }],
        },
        sourcePath: path.join(workspace, "same.ctrlyoke.yaml"),
        sourceHash: hash.repeat(64),
        loadedAt: 1,
      },
    });
    // `nested` hides the duplicates inside an inline sibling wrapper (p2), so
    // an edit of p1 reaches them only as a clone of a body nobody edited.
    const { host, runAddress, runPath } = await runWithFileStep({
      definition: {
        steps: options.nested
          ? [
              { prompt: "unrelated", _runtime: { stepId: "p1" } },
              {
                type: "workflow",
                workflow: {
                  steps: [wrapperOf("p1", "a"), wrapperOf("p2", "b")],
                },
                _runtime: { stepId: "p2" },
              } as SubWorkflowStep,
            ]
          : [
              { prompt: "unrelated", _runtime: { stepId: "p1" } },
              wrapperOf("p2", "a"),
              wrapperOf("p3", "b"),
            ],
      },
    });
    viewAs(host, [[CLIENT_A, runAddress]]);
    const address = await host.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const hashes = async () => {
      const wrapper = (await readJson(runPath)).steps![1] as SubWorkflowStep;
      let body = wrapper.resolvedWorkflow!.definition.steps!;
      if (options.nested) {
        const inner = body[1] as SubWorkflowStep;
        assert.ok(typeof inner.workflow !== "string");
        body = (inner.workflow as { steps: WorkflowStep[] }).steps;
      }
      return body.map((step) =>
        "resolvedWorkflow" in step
          ? step.resolvedWorkflow?.sourceHash?.[0]
          : "prompt:" + (step as { prompt?: string }).prompt
      );
    };
    return { host, address, runPath, hashes };
  }

  for (const second of ["rename", "reorder"] as const)
    test(`same session preserves duplicate copies after reorder then ${second}`, async () => {
      const { host, address, runPath, hashes } = await openDuplicateFileLevel();
      // Keep the originating session: a later host refresh must not repair a bad adoption.
      host.suppressInlineRefresh = true;
      const registry = host.testRegistry.getInlineProjectionRegistry();
      const session = registry.top(CLIENT_A)!.session;
      await host.reorderPendingPrompts(
        mutationFor(address, (await readJson(runPath)).definitionRevision!),
        [0, 2, 1],
        CLIENT_A
      );
      await host.whenInlineProjectionsIdle();
      assert.deepStrictEqual(await hashes(), ["prompt:unrelated", "b", "a"]);
      assert.strictEqual(
        registry.top(CLIENT_A)!.session,
        session,
        "the frame session must stay open"
      );
      assert.deepStrictEqual(
        session.queue.getState().steps.map((step) => step._runtime?.stepId),
        ["p1", "p3", "p2"],
        "adopt the committed identities"
      );
      if (second === "rename")
        await editPrompt(
          host,
          CLIENT_A,
          address,
          (await readJson(runPath)).definitionRevision!,
          0,
          "renamed"
        );
      else {
        await host.reorderPendingPrompts(
          mutationFor(address, (await readJson(runPath)).definitionRevision!),
          [0, 2, 1],
          CLIENT_A
        );
        await host.whenInlineProjectionsIdle();
      }
      assert.deepStrictEqual(
        await hashes(),
        second === "rename"
          ? ["prompt:renamed", "b", "a"]
          : ["prompt:unrelated", "a", "b"]
      );
    });

  test("renaming a step keeps same-file copies inside an unedited inline sibling", async () => {
    const { host, address, runPath, hashes } = await openDuplicateFileLevel({
      nested: true,
    });
    await editPrompt(
      host,
      CLIENT_A,
      address,
      (await readJson(runPath)).definitionRevision!,
      0,
      "renamed"
    );
    assert.deepStrictEqual(await hashes(), ["a", "b"]);
    const wrapper = (await readJson(runPath)).steps![1] as SubWorkflowStep;
    assert.strictEqual(
      (wrapper.resolvedWorkflow!.definition.steps![0] as { prompt?: string })
        .prompt,
      "renamed"
    );
  });

  test("renaming an unrelated step keeps both same-file wrappers' snapshots", async () => {
    const { host, address, runPath, hashes } = await openDuplicateFileLevel();
    await editPrompt(
      host,
      CLIENT_A,
      address,
      (await readJson(runPath)).definitionRevision!,
      0,
      "renamed"
    );
    assert.deepStrictEqual(await hashes(), ["prompt:renamed", "a", "b"]);
  });

  test("reordering same-file wrappers keeps each one's own snapshot", async () => {
    const { host, address, runPath, hashes } = await openDuplicateFileLevel();
    await host.reorderPendingPrompts(
      mutationFor(address, (await readJson(runPath)).definitionRevision!),
      [0, 2, 1],
      CLIENT_A
    );
    await host.whenInlineProjectionsIdle();
    assert.deepStrictEqual(await hashes(), ["prompt:unrelated", "b", "a"]);
  });

  for (const duplicate of [false, true])
    test(`a definition-mode reorder keeps snapshots or drops ambiguous duplicate refs (duplicate=${duplicate})`, async () => {
      const host = createInlineTestOrchestrator(workspace, "snapshot-reorder");
      const { runAddress, runPath } = await promoteToRun();
      assert.ok(runAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN);
      const source = await readJson(runPath);
      const files: SubWorkflowStep[] = ["a", "b"].map((name) => ({
        type: "workflow",
        workflow: `${duplicate ? "same" : name}.ctrlyoke.yaml`,
        resolvedWorkflow: {
          definition: {
            steps: [{ prompt: `recorded ${name}`, _runtime: { stepId: "p1" } }],
          },
          sourcePath: runPath,
          sourceHash: name.repeat(64),
          loadedAt: 1,
        },
      }));
      source.steps![1] = {
        ...source.steps![1],
        type: "workflow",
        workflow: { steps: files },
      };
      await writeTrustedRunFile(runPath, withInlineIdentities(source));
      viewAs(host, [[CLIENT_A, runAddress]]);
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        workflowKey
      );
      await host.commitDefinition({
        clientId: CLIENT_A,
        base: runAddress,
        inlinePath: [wrapperId],
        authored: {
          steps: [...files]
            .reverse()
            .map((file) => ({ type: "workflow", workflow: file.workflow })),
        },
        expectedDefinitionRevision: (await readJson(runPath))
          .definitionRevision!,
        expectedDescriptorRevision: descriptor.revision,
      });
      const wrapper = (await readJson(runPath)).steps![1];
      assert.ok(
        wrapper.type === "workflow" &&
          typeof wrapper.workflow !== "string" &&
          "steps" in wrapper.workflow
      );
      const reordered = wrapper.workflow.steps!;
      assert.deepStrictEqual(
        reordered.map((step) => {
          assert.ok("type" in step && step.type === "workflow");
          return [step.workflow, step.resolvedWorkflow];
        }),
        [...files]
          .reverse()
          .map((file) => [
            file.workflow,
            duplicate ? undefined : file.resolvedWorkflow,
          ])
      );
    });

  test("definition commits carry own-level and nested file snapshots and refuse supplied snapshots", async () => {
    const host = createInlineTestOrchestrator(workspace, "snapshot-commit");
    const { runAddress, runPath } = await promoteToRun();
    const file: SubWorkflowStep = {
      type: "workflow",
      workflow: "child.ctrlyoke.yaml",
      resolvedWorkflow: {
        definition: {
          steps: [{ prompt: "recorded", _runtime: { stepId: "p1" } }],
        },
        sourcePath: runPath,
        sourceHash: "a".repeat(64),
        loadedAt: 1,
      },
    };
    assert.strictEqual(runAddress.kind, WORKFLOW_VIEW_ADDRESS_KIND.RUN);
    if (runAddress.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN)
      throw new Error("Expected run");
    const source = await readJson(runPath);
    source.steps![1] = {
      ...source.steps![1],
      type: "workflow",
      workflow: {
        steps: [file, { type: "workflow", workflow: { steps: [file] } }],
      },
    } as SubWorkflowStep;
    await writeTrustedRunFile(runPath, withInlineIdentities(source));
    viewAs(host, [[CLIENT_A, runAddress]]);
    const descriptor = await new WorkflowLineageRepository().readDescriptor(
      workspace,
      workflowKey
    );
    assert.ok(descriptor);
    const commit = async (
      authored: AuthoredInlineWorkflowDefinition,
      inlinePath = [wrapperId]
    ) =>
      host.commitDefinition({
        clientId: CLIENT_A,
        base: runAddress,
        inlinePath,
        authored,
        expectedDefinitionRevision: (await readJson(runPath))
          .definitionRevision!,
        expectedDescriptorRevision: descriptor.revision,
      });
    const body = (workflow: string): AuthoredInlineWorkflowDefinition => ({
      steps: [
        { type: "workflow", workflow },
        {
          type: "workflow",
          workflow: { steps: [{ type: "workflow", workflow }] },
        },
      ],
    });
    await commit(body("child.ctrlyoke.yaml"));
    const wrappers = async () => {
      const outer = (await readJson(runPath)).steps![1] as SubWorkflowStep;
      assert.ok(
        typeof outer.workflow !== "string" && "steps" in outer.workflow
      );
      const direct = outer.workflow.steps![0] as SubWorkflowStep;
      const nested = outer.workflow.steps![1] as SubWorkflowStep;
      assert.ok(
        typeof nested.workflow !== "string" && "steps" in nested.workflow
      );
      return [direct, nested.workflow.steps![0] as SubWorkflowStep];
    };
    for (const wrapper of await wrappers())
      assert.deepStrictEqual(wrapper.resolvedWorkflow, file.resolvedWorkflow);
    await commit(
      { steps: [{ type: "workflow", workflow: "child.ctrlyoke.yaml" }] },
      [wrapperId, "p2"]
    );
    for (const wrapper of await wrappers())
      assert.deepStrictEqual(wrapper.resolvedWorkflow, file.resolvedWorkflow);
    const before = await fs.readFile(runPath, "utf8");
    await assert.rejects(
      commit({ steps: [file] }),
      /resolvedWorkflow is written by ctrlyoke/
    );
    assert.strictEqual(await fs.readFile(runPath, "utf8"), before);
    await assert.rejects(
      commit({ steps: [{ type: "workflow", workflow: { steps: [file] } }] }),
      /resolvedWorkflow is written by ctrlyoke/
    );
    assert.strictEqual(await fs.readFile(runPath, "utf8"), before);
    await commit(body("other.ctrlyoke.yaml"));
    for (const wrapper of await wrappers())
      assert.strictEqual(wrapper.resolvedWorkflow, undefined);
  });

  test("an edit at depth 1 on a draft commits one wrapper replacement in authored form", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const before = await readJson(draftPath);

    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), address);
    assert.deepStrictEqual(address.inlinePath, [wrapperId]);
    // Opening writes nothing.
    assert.deepStrictEqual(await readJson(draftPath), before);

    await editPrompt(
      orchestrator,
      CLIENT_A,
      address,
      before.definitionRevision ?? 1,
      0,
      "inner edited"
    );

    const after = await readJson(draftPath);
    assert.strictEqual(
      after.definitionRevision,
      (before.definitionRevision ?? 1) + 1
    );
    const wrapper = after.steps![1] as any;
    assert.strictEqual(wrapper._runtime.stepId, wrapperId);
    assert.strictEqual(wrapper.name, "Outer");
    assert.deepStrictEqual(authoredOf(wrapper.workflow), {
      name: "Outer definition",
      steps: [
        { prompt: "inner edited" },
        { type: "workflow", workflow: { steps: [{ prompt: "deep one" }] } },
      ],
    });
    assert.deepStrictEqual(after.steps![0], before.steps![0]);
    assert.deepStrictEqual(after.finalStep, before.finalStep);
  });

  test("an edit at depth 2 on a draft rewrites only the nested definition", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const before = await readJson(draftPath);
    const level1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    const level2 = await orchestrator.openInlineProjection(
      CLIENT_A,
      level1,
      "p2"
    );
    assert.deepStrictEqual(level2.inlinePath, [wrapperId, "p2"]);

    await editPrompt(
      orchestrator,
      CLIENT_A,
      level2,
      before.definitionRevision ?? 1,
      0,
      "deep edited"
    );

    const after = await readJson(draftPath);
    assert.strictEqual(
      after.definitionRevision,
      (before.definitionRevision ?? 1) + 1
    );
    const outer = authoredOf((after.steps![1] as any).workflow);
    assert.deepStrictEqual(outer.steps[0], { prompt: "inner one" });
    assert.deepStrictEqual(outer.steps[1], {
      type: "workflow",
      workflow: { steps: [{ prompt: "deep edited" }] },
    });
  });

  test("an undo at depth 2 is one revision-bumped write that restores the nested definition in the parent", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const before = await readJson(draftPath);
    const revision = before.definitionRevision ?? 1;
    const level1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    const level2 = await orchestrator.openInlineProjection(
      CLIENT_A,
      level1,
      "p2"
    );
    await editPrompt(
      orchestrator,
      CLIENT_A,
      level2,
      revision,
      0,
      "deep edited"
    );
    assert.strictEqual(
      (((await readJson(draftPath)).steps![1] as any).workflow.steps[1] as any)
        .workflow.steps[0].prompt,
      "deep edited"
    );

    // The dashboard's undo sends the level's restored steps to the same address.
    await orchestrator.syncStepsForUndoRedo(
      mutationFor(level2, revision + 1),
      [{ prompt: "deep one" } as WorkflowStep],
      null,
      CLIENT_A
    );

    const after = await readJson(draftPath);
    assert.strictEqual(after.definitionRevision, revision + 2);
    const outer = authoredOf((after.steps![1] as any).workflow);
    assert.deepStrictEqual(outer.steps[0], { prompt: "inner one" });
    assert.deepStrictEqual(outer.steps[1].workflow, {
      steps: [{ prompt: "deep one" }],
    });
    assert.deepStrictEqual(after.steps![0], before.steps![0]);
  });

  test("the view that follows a commit carries every ancestor level, and no other view does", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const before = await readJson(draftPath);
    const level1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    const level2 = await orchestrator.openInlineProjection(
      CLIENT_A,
      level1,
      "p2"
    );
    const opened = messages
      .get(CLIENT_A)!
      .filter((m: any) => m.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW);
    assert.ok(opened.every((view: any) => view.ancestors === undefined));

    await editPrompt(
      orchestrator,
      CLIENT_A,
      level2,
      before.definitionRevision ?? 1,
      0,
      "deep edited"
    );

    const committed = lastView(messages, CLIENT_A);
    assert.strictEqual(committed.frames.length, 2);
    assert.deepStrictEqual(
      committed.ancestors.map((ancestor: any) => ancestor.level),
      [0, 1]
    );
    // Level 0 is the base's flat steps; level 1 is the outer wrapper's, with
    // the nested wrapper now holding the edit.
    assert.strictEqual(committed.ancestors[0].steps.length, 2);
    assert.deepStrictEqual(committed.ancestors[1].steps[0], {
      prompt: "inner one",
      _runtime: { stepId: "p1" },
    });
    // The nested body is the stored one, so it carries its stable ids.
    assert.deepStrictEqual(
      authoredOf(committed.ancestors[1].steps[1].workflow),
      { steps: [{ prompt: "deep edited" }] }
    );
  });

  suite("READY restore", () => {
    const inlineAt = (...inlinePath: string[]): InlineAddress => ({
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: draftAddress as InlineAddress["base"],
      inlinePath,
    });

    async function readyWith(preferred: WorkflowViewAddress): Promise<any[]> {
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const internal = orchestrator as any;
      // The base's own reload is exercised elsewhere; here the client simply lands on it.
      internal.loadRunViewForClient = async () => undefined;
      internal.getWorkflowSummaries = () => [];
      const sent: any[] = [];
      await orchestrator.handleClientReady(
        CLIENT_A,
        (message) => sent.push(message),
        { preferredViewAddress: preferred }
      );
      void messages;
      return sent;
    }

    test("reopens the committed chain from its base, one frame at a time", async () => {
      await bindDraftInstance(orchestrator, draftPath);
      const chain = inlineAt(wrapperId, "p2");
      const before = await readJson(draftPath);

      const sent = await readyWith(chain);

      const views = sent.filter(
        (m) => m.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW
      );
      assert.deepStrictEqual(
        views.map((view) => view.frames.length),
        [1, 2]
      );
      assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), chain);
      assert.deepStrictEqual(views[1].address, chain);
      assert.strictEqual(views[1].frames[1].committed, true);
      // Restoring writes nothing.
      assert.deepStrictEqual(await readJson(draftPath), before);
    });

    test("falls back to the base when the path no longer resolves", async () => {
      await bindDraftInstance(orchestrator, draftPath);

      const sent = await readyWith(inlineAt(wrapperId, "p9"));

      assert.strictEqual(
        sent.filter((m) => m.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW)
          .length,
        0
      );
      assert.deepStrictEqual(
        orchestrator.getViewAddress(CLIENT_A),
        draftAddress
      );
      assert.strictEqual(
        orchestrator.hasInlineProjectionFrames(CLIENT_A),
        false
      );
    });

    test("falls back to the base for a step that is not an inline workflow", async () => {
      await bindDraftInstance(orchestrator, draftPath);
      const firstId = (await readJson(draftPath)).steps![0]._runtime!.stepId!;

      await readyWith(inlineAt(firstId));

      assert.deepStrictEqual(
        orchestrator.getViewAddress(CLIENT_A),
        draftAddress
      );
    });
  });

  test("a final-step wrapper keeps its shorthand form", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const before = await readJson(draftPath);
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      STEP_KEY_FORMAT.FINAL_STEP
    );

    await editPrompt(
      orchestrator,
      CLIENT_A,
      address,
      before.definitionRevision ?? 1,
      0,
      "final edited"
    );

    const after = await readJson(draftPath);
    assert.deepStrictEqual(after.finalStep, {
      type: "workflow",
      workflow: { prompt: "final edited" },
    });
    assert.strictEqual(
      after.definitionRevision,
      (before.definitionRevision ?? 1) + 1
    );
  });

  test("edits at depth 1 and 2 on a run go through the run route and keep the run trusted", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const before = await readJson(runPath);
    const revision = before.definitionRevision ?? 1;

    const level1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    await editPrompt(orchestrator, CLIENT_A, level1, revision, 0, "run inner");
    const afterFirst = await readJson(runPath);
    assert.strictEqual(afterFirst.definitionRevision, revision + 1);
    assert.strictEqual(
      (afterFirst.steps![1] as any).workflow.steps[0].prompt,
      "run inner"
    );
    assert.strictEqual(
      (await verifyRunDefinitionFile(runPath))?.verdict.status,
      RUN_DEFINITION_INTEGRITY.TRUSTED
    );

    const level2 = await orchestrator.openInlineProjection(
      CLIENT_A,
      level1,
      "p2"
    );
    await editPrompt(
      orchestrator,
      CLIENT_A,
      level2,
      revision + 1,
      0,
      "run deep"
    );
    const afterSecond = await readJson(runPath);
    assert.strictEqual(afterSecond.definitionRevision, revision + 2);
    const outer = authoredOf((afterSecond.steps![1] as any).workflow);
    assert.deepStrictEqual(outer.steps[0], { prompt: "run inner" });
    assert.deepStrictEqual(outer.steps[1].workflow, {
      steps: [{ prompt: "run deep" }],
    });
    assert.strictEqual(
      (afterSecond.steps![1] as any)._runtime.stepId,
      wrapperId
    );
    assert.strictEqual(
      (await verifyRunDefinitionFile(runPath))?.verdict.status,
      RUN_DEFINITION_INTEGRITY.TRUSTED
    );
  });

  suite("setWorkflowStepPreset", () => {
    const preset = { description: "Fix tests", step: { prompt: "Fix" } };
    const other = { step: { prompt: "Other" } };

    test("a run file saves, replaces and deletes one entry in one revision each", async () => {
      const { runAddress, runPath } = await promoteToRun();
      viewAs(orchestrator, [[CLIENT_A, runAddress]]);
      const revision = (await readJson(runPath)).definitionRevision ?? 1;

      assert.strictEqual(
        await orchestrator.setWorkflowStepPreset(
          mutationFor(runAddress, revision),
          { name: "fix", preset: preset as any, expectExisting: false },
          CLIENT_A
        ),
        true
      );
      let after = await readJson(runPath);
      assert.deepStrictEqual((after as any).stepPresets, { fix: preset });
      assert.strictEqual(after.definitionRevision, revision + 1);

      await orchestrator.setWorkflowStepPreset(
        mutationFor(runAddress, revision + 1),
        { name: "other", preset: other as any },
        CLIENT_A
      );
      // A built-in name is allowed in the workflow map: it shadows the built-in.
      await orchestrator.setWorkflowStepPreset(
        mutationFor(runAddress, revision + 2),
        { name: "fix-tests", preset: other as any },
        CLIENT_A
      );
      after = await readJson(runPath);
      assert.deepStrictEqual(Object.keys((after as any).stepPresets), [
        "fix",
        "other",
        "fix-tests",
      ]);

      // Identical content writes nothing.
      assert.strictEqual(
        await orchestrator.setWorkflowStepPreset(
          mutationFor(runAddress, revision + 3),
          { name: "fix", preset: structuredClone(preset) as any },
          CLIENT_A
        ),
        false
      );
      assert.strictEqual(
        (await readJson(runPath)).definitionRevision,
        revision + 3
      );

      for (const name of ["fix", "other", "fix-tests"]) {
        const current = (await readJson(runPath)).definitionRevision ?? 1;
        await orchestrator.setWorkflowStepPreset(
          mutationFor(runAddress, current),
          { name, preset: null, expectExisting: true },
          CLIENT_A
        );
      }
      assert.strictEqual(
        ((await readJson(runPath)) as any).stepPresets,
        undefined
      );
    });

    test("a run file refuses a bad name, a bad preset and a stale expectation, writing nothing", async () => {
      const { runAddress, runPath } = await promoteToRun();
      viewAs(orchestrator, [[CLIENT_A, runAddress]]);
      const revision = (await readJson(runPath)).definitionRevision ?? 1;
      await orchestrator.setWorkflowStepPreset(
        mutationFor(runAddress, revision),
        { name: "fix", preset: preset as any },
        CLIENT_A
      );
      const before = await fs.readFile(runPath, "utf8");
      const attempt = (change: any) =>
        orchestrator.setWorkflowStepPreset(
          mutationFor(runAddress, revision + 1),
          change,
          CLIENT_A
        );

      await assert.rejects(
        () => attempt({ name: "1bad", preset }),
        /Invalid step preset name/
      );
      await assert.rejects(
        () => attempt({ name: "ok", preset: { step: { prompt: 5 } } }),
        /not a valid step preset/
      );
      await assert.rejects(
        () => attempt({ name: "ok", preset: { description: "no step" } }),
        /not a valid step preset/
      );
      await assert.rejects(
        () => attempt({ name: "fix", preset, expectExisting: false }),
        /already exists/
      );
      await assert.rejects(
        () => attempt({ name: "gone", preset: null, expectExisting: true }),
        /no longer exists/
      );
      await assert.rejects(
        () =>
          orchestrator.setWorkflowStepPreset(
            mutationFor(runAddress, revision),
            { name: "late", preset: preset as any },
            CLIENT_A
          ),
        /revision/i
      );
      assert.strictEqual(await fs.readFile(runPath, "utf8"), before);
    });

    test("an inline projection writes its own definition's map", async () => {
      const { runAddress, runPath } = await promoteToRun();
      viewAs(orchestrator, [[CLIENT_A, runAddress]]);
      const revision = (await readJson(runPath)).definitionRevision ?? 1;
      const address = await orchestrator.openInlineProjection(
        CLIENT_A,
        runAddress,
        wrapperId
      );

      await orchestrator.setWorkflowStepPreset(
        mutationFor(address, revision),
        { name: "fix", preset: preset as any },
        CLIENT_A
      );
      let after = await readJson(runPath);
      let definition = authoredOf((after.steps![1] as any).workflow);
      assert.deepStrictEqual((definition as any).stepPresets, { fix: preset });
      assert.strictEqual((after as any).stepPresets, undefined);
      assert.strictEqual(after.definitionRevision, revision + 1);

      await orchestrator.setWorkflowStepPreset(
        mutationFor(address, revision + 1),
        { name: "fix", preset: null },
        CLIENT_A
      );
      after = await readJson(runPath);
      definition = authoredOf((after.steps![1] as any).workflow);
      assert.strictEqual((definition as any).stepPresets, undefined);
    });

    test("one whole-map replacement is one revision on a run file and an inline projection", async () => {
      const { runAddress, runPath } = await promoteToRun();
      viewAs(orchestrator, [[CLIENT_A, runAddress]]);
      const revision = (await readJson(runPath)).definitionRevision ?? 1;
      await orchestrator.setWorkflowStepPreset(
        mutationFor(runAddress, revision),
        { name: "fix", preset: preset as any },
        CLIENT_A
      );
      assert.strictEqual(
        await orchestrator.setWorkflowStepPreset(
          mutationFor(runAddress, revision + 1),
          { presets: { other: other as any, fix: preset as any } },
          CLIENT_A
        ),
        true
      );
      let after = await readJson(runPath);
      assert.deepStrictEqual(Object.keys((after as any).stepPresets), [
        "other",
        "fix",
      ]);
      assert.strictEqual(after.definitionRevision, revision + 2);

      // Identical map: nothing written, no revision bump.
      assert.strictEqual(
        await orchestrator.setWorkflowStepPreset(
          mutationFor(runAddress, revision + 2),
          { presets: { other: other as any, fix: preset as any } },
          CLIENT_A
        ),
        false
      );

      const address = await orchestrator.openInlineProjection(
        CLIENT_A,
        runAddress,
        wrapperId
      );
      await orchestrator.setWorkflowStepPreset(
        mutationFor(address, revision + 2),
        { presets: { fix: preset as any } },
        CLIENT_A
      );
      after = await readJson(runPath);
      const definition = authoredOf((after.steps![1] as any).workflow);
      assert.deepStrictEqual((definition as any).stepPresets, { fix: preset });
      assert.deepStrictEqual(Object.keys((after as any).stepPresets), [
        "other",
        "fix",
      ]);

      // An empty map removes the key.
      await orchestrator.setWorkflowStepPreset(
        mutationFor(address, revision + 3),
        { presets: {} },
        CLIENT_A
      );
      after = await readJson(runPath);
      assert.strictEqual(
        (authoredOf((after.steps![1] as any).workflow) as any).stepPresets,
        undefined
      );
    });

    test("a draft writes through its bound instance and keeps the queue in step with disk", async () => {
      const queue = await bindDraftInstance(orchestrator, draftPath);
      const instance = (orchestrator as any).getInstanceForClient();
      instance.updateWorkingFileProperties = (
        properties: Record<string, unknown>,
        options: Record<string, unknown>
      ) => queue.updateWorkingFileProperties(properties, options);
      viewAs(orchestrator, [[CLIENT_A, draftAddress]]);

      await orchestrator.setWorkflowStepPreset(
        undefined,
        { name: "fix", preset: preset as any },
        CLIENT_A
      );
      assert.deepStrictEqual(((await readJson(draftPath)) as any).stepPresets, {
        fix: preset,
      });
      assert.deepStrictEqual((queue.getWorkflowFile() as any).stepPresets, {
        fix: preset,
      });

      await orchestrator.setWorkflowStepPreset(
        undefined,
        { name: "fix", preset: null },
        CLIENT_A
      );
      assert.strictEqual(
        ((await readJson(draftPath)) as any).stepPresets,
        undefined
      );
      assert.strictEqual(
        (queue.getWorkflowFile() as any).stepPresets,
        undefined
      );
    });
  });

  test("an insert's conditions patch commits with the step, or not at all", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const gate = { usedAs: "any", script: "npm test" };

    await orchestrator.insertWorkflowStepAfterIndex(
      mutationFor(address, revision),
      0,
      { prompt: "with gate" } as WorkflowStep,
      CLIENT_A,
      INSERT_STEP_SOURCES.PRESET,
      { conditions: { tests: gate } } as any
    );
    let after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 1);
    let definition = authoredOf((after.steps![1] as any).workflow);
    assert.deepStrictEqual((definition as any).conditions, { tests: gate });
    assert.strictEqual((after as any).conditions, undefined);

    // Identical content is skipped, the step still lands.
    await orchestrator.insertWorkflowStepAfterIndex(
      mutationFor(address, revision + 1),
      0,
      { prompt: "again" } as WorkflowStep,
      CLIENT_A,
      INSERT_STEP_SOURCES.PRESET,
      { conditions: { tests: { script: "npm test", usedAs: "any" } } } as any
    );
    after = await readJson(runPath);
    definition = authoredOf((after.steps![1] as any).workflow);
    assert.deepStrictEqual((definition as any).conditions, { tests: gate });
    const stepCount = definition.steps.length;

    // A different preset under the same name refuses the whole insert.
    await assert.rejects(
      () =>
        orchestrator.insertWorkflowStepAfterIndex(
          mutationFor(address, revision + 2),
          0,
          { prompt: "conflict" } as WorkflowStep,
          CLIENT_A,
          INSERT_STEP_SOURCES.PRESET,
          { conditions: { tests: { usedAs: "any", script: "other" } } } as any
        ),
      /different condition preset named 'tests'/
    );
    const final = await readJson(runPath);
    assert.strictEqual(final.definitionRevision, revision + 2);
    definition = authoredOf((final.steps![1] as any).workflow);
    assert.strictEqual(definition.steps.length, stepCount);
    assert.deepStrictEqual((definition as any).conditions, { tests: gate });
  });

  test("an update, final-step save and queued step commit their presets patch into the inline definition's own maps, with the step", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const gate = { usedAs: "any", script: "npm test" } as any;
    const isolated = { mode: "isolated" } as any;
    const inlineOf = async () =>
      authoredOf(((await readJson(runPath)).steps![1] as any).workflow) as any;

    await orchestrator.updatePromptInQueue(
      mutationFor(address, revision),
      0,
      "edited",
      {},
      undefined,
      undefined,
      CLIENT_A,
      { conditions: { tests: gate }, worktreePresets: { isolated } }
    );
    let after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 1);
    let definition = await inlineOf();
    assert.strictEqual(definition.steps[0].prompt, "edited");
    assert.deepStrictEqual(definition.conditions, { tests: gate });
    // The copy goes into the definition the step is written in, never the
    // run's own maps: an inline child's root worktree reference resolves
    // against its containing definition.
    assert.deepStrictEqual(definition.worktreePresets, { isolated });
    assert.strictEqual((after as any).conditions, undefined);
    assert.strictEqual((after as any).worktreePresets, undefined);

    await orchestrator.updateFinalStepInQueue(
      mutationFor(address, revision + 1),
      { prompt: "wrap up" } as WorkflowStep,
      undefined,
      CLIENT_A,
      { conditions: { lint: { usedAs: "any", script: "npm run lint" } as any } }
    );
    after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 2);
    definition = await inlineOf();
    assert.strictEqual(definition.finalStep.prompt, "wrap up");
    assert.deepStrictEqual(Object.keys(definition.conditions), [
      "tests",
      "lint",
    ]);

    const stepCount = definition.steps.length;
    await orchestrator.executeEphemeralPrompt(
      "queued",
      {},
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT_A,
      mutationFor(address, revision + 2),
      { stepPresets: { fix: { step: { prompt: "fix" } } as any } }
    );
    after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 3);
    definition = await inlineOf();
    assert.strictEqual(definition.steps.length, stepCount + 1);
    assert.deepStrictEqual(Object.keys(definition.stepPresets), ["fix"]);
  });

  test("a conflicting presets patch refuses an inline update, final-step save and queued step and writes nothing", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    await orchestrator.updatePromptInQueue(
      mutationFor(address, revision),
      0,
      "seed",
      {},
      undefined,
      undefined,
      CLIENT_A,
      { worktreePresets: { isolated: { mode: "isolated" } as any } }
    );
    const before = await fs.readFile(runPath, "utf8");
    const conflict = {
      worktreePresets: { isolated: { mode: "merge-back" } as any },
    };
    const mutation = mutationFor(address, revision + 1);

    await assert.rejects(
      () =>
        orchestrator.updatePromptInQueue(
          mutation,
          0,
          "nope",
          {},
          undefined,
          undefined,
          CLIENT_A,
          conflict
        ),
      /different worktree preset named 'isolated'/
    );
    await assert.rejects(
      () =>
        orchestrator.updateFinalStepInQueue(
          mutation,
          { prompt: "nope" } as WorkflowStep,
          undefined,
          CLIENT_A,
          conflict
        ),
      /different worktree preset named 'isolated'/
    );
    await assert.rejects(
      () =>
        orchestrator.executeEphemeralPrompt(
          "nope",
          {},
          ACTION_TYPES.QUEUE,
          undefined,
          CLIENT_A,
          mutation,
          conflict
        ),
      /different worktree preset named 'isolated'/
    );
    assert.strictEqual(await fs.readFile(runPath, "utf8"), before);
  });

  test("a multi-select update commits its presets patch into the inline definition's own maps, and a conflict writes nothing", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const gate = { usedAs: "any", script: "npm test" } as any;
    const inlineOf = async () =>
      authoredOf(((await readJson(runPath)).steps![1] as any).workflow) as any;

    await orchestrator.updateStepsInQueue(
      mutationFor(address, revision),
      [0],
      { endCondition: { use: "tests" } },
      undefined,
      CLIENT_A,
      { conditions: { tests: gate } }
    );
    const after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 1);
    const definition = await inlineOf();
    assert.deepStrictEqual(definition.steps[0].endCondition, { use: "tests" });
    assert.deepStrictEqual(definition.conditions, { tests: gate });
    assert.strictEqual((after as any).conditions, undefined);

    const before = await fs.readFile(runPath, "utf8");
    await assert.rejects(
      () =>
        orchestrator.updateStepsInQueue(
          mutationFor(address, revision + 1),
          [0],
          { preCondition: { use: "tests" } },
          undefined,
          CLIENT_A,
          { conditions: { tests: { usedAs: "any", script: "other" } as any } }
        ),
      /Cannot update the steps: .*different condition preset named 'tests'/
    );
    assert.strictEqual(await fs.readFile(runPath, "utf8"), before);
  });

  test("an insert, a property and a rename each commit once", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );

    await orchestrator.insertWorkflowStepAfterIndex(
      mutationFor(address, revision),
      0,
      { prompt: "inserted" } as WorkflowStep,
      CLIENT_A
    );
    await orchestrator.updateWorkingFileProperties(
      mutationFor(address, revision + 1),
      {
        model: "inline-model",
        worktreePresets: { inner: { mode: "managed" } },
      },
      {},
      CLIENT_A
    );
    await orchestrator.updateWorkflowName(
      mutationFor(address, revision + 2),
      "Renamed inline",
      CLIENT_A
    );

    const after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 3);
    const definition = authoredOf((after.steps![1] as any).workflow);
    assert.strictEqual(definition.name, "Renamed inline");
    assert.strictEqual(definition.model, "inline-model");
    assert.deepStrictEqual(definition.worktreePresets, {
      inner: { mode: "managed" },
    });
    assert.strictEqual(after.worktreePresets, undefined);
    assert.deepStrictEqual(
      definition.steps.map((step: any) => step.prompt ?? step.type),
      ["inner one", "inserted", "workflow"]
    );
    // The parent's own root is untouched by the inline property.
    assert.strictEqual(after.model, undefined);
  });

  test("a revision conflict is refused, reported, and the projection reloaded from the parent", async () => {
    const { runAddress, runPath } = await promoteToRun();
    const messages = viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    // Another writer moves the parent after the projection was opened.
    const moved = await WorkingFileManager.updateStepAtRun(
      workspace,
      workflowKey,
      runAddress.runRef,
      0,
      { updates: { prompt: "first, edited elsewhere" } as WorkflowStep },
      revision,
      new WorkflowLineageRepository()
    );

    await assert.rejects(
      orchestrator.updatePromptInQueue(
        mutationFor(address, revision),
        0,
        "lost edit",
        {},
        undefined,
        undefined,
        CLIENT_A
      ),
      (error: unknown) => {
        assert.ok(error instanceof InlineProjectionCommitError);
        assert.strictEqual(
          error.reason,
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
        );
        return true;
      }
    );

    const after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, moved.definitionRevision);
    assert.strictEqual(
      (after.steps![1] as any).workflow.steps[0].prompt,
      "inner one"
    );
    const failure = messages
      .get(CLIENT_A)!
      .find(
        (message: any) =>
          message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
      ) as any;
    assert.ok(failure, "the client is told the edit was not saved");
    assert.strictEqual(
      failure.reason,
      INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
    );
    assert.deepStrictEqual(failure.address, address);

    // The reloaded projection holds the parent's content, not the rejected
    // edit, and a retry at the current revision succeeds.
    await editPrompt(
      orchestrator,
      CLIENT_A,
      address,
      moved.definitionRevision,
      0,
      "retried"
    );
    const retried = await readJson(runPath);
    assert.strictEqual(
      retried.definitionRevision,
      moved.definitionRevision + 1
    );
    assert.deepStrictEqual(
      (retried.steps![1] as any).workflow.steps.map((s: any) => s.prompt),
      ["retried", undefined]
    );
  });

  test("a started wrapper refuses the edit", async () => {
    const { runAddress, runPath } = await promoteToRun();
    const run = await readJson(runPath);
    (run.steps![1] as any)._runtime = {
      ...(run.steps![1] as any)._runtime,
      startedAt: 1,
      completedAt: 2,
    };
    (run.steps![0] as any)._runtime = {
      ...(run.steps![0] as any)._runtime,
      startedAt: 1,
      completedAt: 2,
    };
    await writeTrustedRunFile(runPath, run);
    viewAs(orchestrator, [[CLIENT_A, runAddress]]);
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );

    await assert.rejects(
      orchestrator.updatePromptInQueue(
        mutationFor(address, run.definitionRevision ?? 1),
        0,
        "too late",
        {},
        undefined,
        undefined,
        CLIENT_A
      ),
      (error: unknown) => {
        assert.ok(error instanceof InlineProjectionCommitError);
        assert.strictEqual(
          error.reason,
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED
        );
        return true;
      }
    );
    assert.deepStrictEqual(await readJson(runPath), run);
  });

  test("an INLINE mutation sent after Close is refused as stale", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const before = await readJson(draftPath);
    const address = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );

    const back = await orchestrator.closeInlineProjection(CLIENT_A, 0);
    assert.deepStrictEqual(back, draftAddress);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), draftAddress);
    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);

    const stale = mutationFor(address, before.definitionRevision ?? 1);
    await assert.rejects(
      orchestrator.prepareDefinitionMutation(stale, CLIENT_A),
      /no longer targets this client's open inline workflow/
    );
    await assert.rejects(
      orchestrator.updatePromptInQueue(
        stale,
        0,
        "stale",
        {},
        undefined,
        undefined,
        CLIENT_A
      ),
      /no longer targets this client's open inline workflow/
    );
    assert.deepStrictEqual(await readJson(draftPath), before);
  });

  test("opening refuses a stale origin and a step that is not an inline workflow", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const first = (await readJson(draftPath)).steps![0]._runtime!.stepId!;

    await assert.rejects(
      orchestrator.openInlineProjection(CLIENT_A, draftAddress, first),
      /is not an inline workflow step/
    );
    const level1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    // `from` must be the client's current address, which is now the projection.
    await assert.rejects(
      orchestrator.openInlineProjection(CLIENT_A, draftAddress, wrapperId),
      /Cannot open an inline workflow/
    );
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), level1);
  });

  function sessionPrompts(clientId: string): Array<string | undefined> {
    const registry = (
      orchestrator as any
    ).workflowInstanceRegistry.getInlineProjectionRegistry();
    return registry
      .top(clientId)
      .session.queue.getState()
      .steps.map((step: any) => step.prompt);
  }

  /** The last INLINE_PROJECTION_VIEW a client received. */
  function lastView(messages: Map<string, unknown[]>, clientId: string): any {
    const views = messages
      .get(clientId)!
      .filter(
        (message: any) => message.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW
      );
    assert.ok(views.length > 0, `${clientId} received no inline view`);
    return views[views.length - 1];
  }

  /**
   * Another process (the CLI, a second window) rewrites the outer wrapper's
   * first prompt: a write this host never hears about, so nothing
   * re-resolves the open sessions.
   */
  async function rewriteOuterFirstPromptOutOfProcess(
    runRef: RunRef,
    revision: number
  ): Promise<void> {
    await WorkingFileManager.replaceStepByKeyAtRun(
      workspace,
      workflowKey,
      runRef,
      wrapperId,
      (existing: any) => ({
        ...existing,
        workflow: {
          ...existing.workflow,
          // A content edit keeps the step it edits, as every real writer does.
          steps: [
            { ...existing.workflow.steps[0], prompt: "from A" },
            existing.workflow.steps[1],
          ],
        },
      }),
      revision,
      new WorkflowLineageRepository()
    );
  }

  async function assertConflictRefused(
    attempt: Promise<unknown>
  ): Promise<void> {
    await assert.rejects(attempt, (error: unknown) => {
      assert.ok(error instanceof InlineProjectionCommitError);
      assert.strictEqual(
        error.reason,
        INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
      );
      return true;
    });
  }

  test("two sessions on one wrapper keep separate stacks and see each other's commits", async () => {
    const { runAddress, runPath } = await promoteToRun();
    const messages = viewAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const a1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const b1 = await orchestrator.openInlineProjection(
      CLIENT_B,
      runAddress,
      wrapperId
    );

    await editPrompt(orchestrator, CLIENT_A, a1, revision, 0, "from A");
    await orchestrator.whenInlineProjectionsIdle();
    // B's session was re-projected from the parent and B was sent the change.
    assert.deepStrictEqual(sessionPrompts(CLIENT_B), ["from A", undefined]);
    const bView = lastView(messages, CLIENT_B);
    assert.deepStrictEqual(bView.address, b1);
    assert.strictEqual(bView.definition.steps[0].prompt, "from A");
    assert.strictEqual(bView.definitionRevision, revision + 1);

    // B's own edit commits on top of A's, and A sees it the same way.
    await orchestrator.insertWorkflowStepAfterIndex(
      mutationFor(b1, revision + 1),
      1,
      { prompt: "from B" } as WorkflowStep,
      CLIENT_B
    );
    await orchestrator.whenInlineProjectionsIdle();
    const after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 2);
    assert.deepStrictEqual(
      (after.steps![1] as any).workflow.steps.map((s: any) => s.prompt),
      ["from A", undefined, "from B"]
    );
    assert.deepStrictEqual(sessionPrompts(CLIENT_A), [
      "from A",
      undefined,
      "from B",
    ]);
    assert.deepStrictEqual(
      lastView(messages, CLIENT_A).definition.steps.map((s: any) => s.prompt),
      ["from A", undefined, "from B"]
    );
    assert.ok(
      !messages
        .get(CLIENT_B)!
        .some(
          (message: any) =>
            message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
        ),
      "neither commit was refused"
    );

    // Each client's stack is its own: B's Back never touches A's view.
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), a1);
    await orchestrator.closeInlineProjection(CLIENT_B, 0);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_B), runAddress);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), a1);
  });

  test("a depth-2 session whose ancestor was rewritten out of process is refused instead of overwriting it", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const a1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const b1 = await orchestrator.openInlineProjection(
      CLIENT_B,
      runAddress,
      wrapperId
    );
    const b2 = await orchestrator.openInlineProjection(CLIENT_B, b1, "p2");
    void a1;

    await rewriteOuterFirstPromptOutOfProcess(runAddress.runRef, revision);
    const staleEdit = mutationFor(b2, revision + 1);
    await orchestrator.prepareDefinitionMutation(staleEdit, CLIENT_B);
    await assertConflictRefused(
      orchestrator.updatePromptInQueue(
        staleEdit,
        0,
        "from B",
        {},
        undefined,
        undefined,
        CLIENT_B
      )
    );
    const refused = await readJson(runPath);
    assert.strictEqual(refused.definitionRevision, revision + 1);
    const refusedOuter = (refused.steps![1] as any).workflow;
    assert.strictEqual(refusedOuter.steps[0].prompt, "from A");
    assert.strictEqual(
      refusedOuter.steps[1].workflow.steps[0].prompt,
      "deep one"
    );

    // The re-projected level-2 session retries on top of A's edit.
    await orchestrator.updatePromptInQueue(
      mutationFor(b2, revision + 1),
      0,
      "from B",
      {},
      undefined,
      undefined,
      CLIENT_B
    );
    const after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 2);
    const outer = (after.steps![1] as any).workflow;
    assert.strictEqual(outer.steps[0].prompt, "from A");
    assert.strictEqual(outer.steps[1].workflow.steps[0].prompt, "from B");
  });

  test("a stale ancestor session refuses the first edit of a new inline workflow under it, and every committed frame is re-projected", async () => {
    const { runAddress, runPath } = await promoteToRun();
    viewAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const revision = (await readJson(runPath)).definitionRevision ?? 1;
    const a1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const b1 = await orchestrator.openInlineProjection(
      CLIENT_B,
      runAddress,
      wrapperId
    );
    const pending = (await orchestrator.openPendingInlineProjection(
      CLIENT_B,
      b1,
      { wrapperFields: { name: "New" }, placement: { afterIndex: 0 } }
    )) as InlineAddress;
    void a1;
    await rewriteOuterFirstPromptOutOfProcess(runAddress.runRef, revision);

    const staleInsert = mutationFor(pending, revision + 1);
    await assertConflictRefused(
      orchestrator.insertWorkflowStepAfterIndex(
        staleInsert,
        -1,
        { prompt: "fresh" } as WorkflowStep,
        CLIENT_B
      )
    );
    const after = await readJson(runPath);
    assert.strictEqual(after.definitionRevision, revision + 1);
    assert.strictEqual(
      (after.steps![1] as any).workflow.steps[0].prompt,
      "from A"
    );
    assert.strictEqual((after.steps![1] as any).workflow.steps.length, 2);
    const registry = (
      orchestrator as any
    ).workflowInstanceRegistry.getInlineProjectionRegistry();
    assert.strictEqual(
      registry.frames(CLIENT_B)[0].session.baseRevision,
      revision + 1
    );
  });

  test("unregistering a client drops its frames", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    await orchestrator.openInlineProjection(CLIENT_A, draftAddress, wrapperId);
    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), true);

    orchestrator.unregisterClient(CLIENT_A);

    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);
    const registry = (orchestrator as any).workflowInstanceRegistry;
    assert.deepStrictEqual(
      registry.getInlineProjectionRegistry().frames(CLIENT_A),
      []
    );
  });

  test("loading a draft or run view (switching workflows) clears the client's frames", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    await orchestrator.openInlineProjection(CLIENT_A, draftAddress, wrapperId);
    const internal = orchestrator as any;
    let loaded: unknown;
    internal.runViewPublisher.loadRunViewForClient = async (
      address: unknown
    ) => {
      loaded = address;
    };

    await orchestrator.loadRunViewForClient(
      draftAddress,
      () => undefined,
      CLIENT_A
    );

    assert.deepStrictEqual(loaded, draftAddress);
    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);
  });

  test("New leaves the projection at the switch, telling the client not to return to the parent", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    await orchestrator.openInlineProjection(CLIENT_A, draftAddress, wrapperId);
    const sent: any[] = [];

    await orchestrator.createWorkflowForClient(
      (message) => sent.push(message),
      CLIENT_A
    );

    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);
    // The leave comes first on the client's channel, then the new workflow.
    assert.deepStrictEqual(sent[0], {
      type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW,
      frames: [],
      base: draftAddress,
      address: null,
      leftForSwitch: true,
    });
    assert.ok(sent.length > 1, "the new workflow's state follows");
    assert.ok(
      !sent
        .slice(1)
        .some(
          (message) => message.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW
        ),
      "the parent is never re-published in between"
    );
  });

  test("a switch from a client with no projection sends no leave", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const sent: any[] = [];
    orchestrator.leaveInlineProjectionForSwitch(CLIENT_A, (message) =>
      sent.push(message)
    );
    assert.deepStrictEqual(sent, []);
  });

  test("a client whose view moves elsewhere loses its frames", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const address: InlineAddress = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    (orchestrator as any).workflowInstanceRegistry.setViewAddress(CLIENT_A, {
      workflowKey: "other" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);
    await assert.rejects(
      orchestrator.updatePromptInQueue(
        mutationFor(address, 1),
        0,
        "x",
        {},
        undefined,
        undefined,
        CLIENT_A
      ),
      /no longer targets this client's open inline workflow/
    );
  });

  test("commit failures are classified by error type, never by message text", () => {
    const conflict = new DefinitionRevisionConflictError(2, 3);
    assert.strictEqual(
      conflict.message,
      "Definition revision conflict: expected 2, found 3"
    );
    assert.throws(() => assertDefinitionRevision(2, 3), conflict.constructor);
    assert.throws(
      () => assertDescriptorRevision(1, 2),
      (error: unknown) =>
        error instanceof DescriptorRevisionConflictError &&
        error.message === "Descriptor revision conflict: expected 1, found 2"
    );
    for (const typed of [conflict, new DescriptorRevisionConflictError(1, 2)]) {
      assert.strictEqual(
        classifyCommitFailure(typed).reason,
        INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
      );
    }
    // The same words from an unrelated failure are not a revision conflict.
    assert.strictEqual(
      classifyCommitFailure(
        new Error("Definition revision conflict: expected 1, found 2")
      ).reason,
      INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED
    );
    const lost = new InlineProjectionCommitError(
      INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED,
      "revision conflict"
    );
    assert.strictEqual(classifyCommitFailure(lost), lost);
  });

  test("a finalStep wrapper that starts while the write waits for the queue lock is refused and not overwritten", async () => {
    const queue = await bindDraftInstance(orchestrator, draftPath);
    const instance = (orchestrator as any).getInstanceForClient(CLIENT_A);
    const before = await readJson(draftPath);

    // Hold the queue's operation lock, schedule the replacement behind it, and
    // start the final step on disk before the lock is released.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const holding = (queue as any).workingFileManager.runInQueue(() => held);
    let built = 0;
    const replacing = instance.replaceStepByKey(
      STEP_KEY_FORMAT.FINAL_STEP,
      (existing: WorkflowStep | undefined) => {
        built++;
        assertStepMutable(existing, "edit");
        return {
          ...existing,
          workflow: { prompt: "overwritten" },
        } as WorkflowStep;
      }
    );
    const started = structuredClone(before);
    started.finalStep = {
      ...started.finalStep,
      _runtime: { ...(started.finalStep as any)._runtime, startedAt: 1 },
    } as WorkflowStep;
    await writeTrustedRunFile(draftPath, started);
    release();
    await holding;

    await assert.rejects(replacing, /started|completed/i);
    assert.strictEqual(built, 1);
    assert.deepStrictEqual(await readJson(draftPath), started);
  });

  /** Gives the lineage a source definition so a projection's paths are checkable. */
  function stubOriginalFile(originalFile: string): void {
    const repo = (orchestrator as any).lineageRepository;
    const readDescriptor = repo.readDescriptor.bind(repo);
    repo.readDescriptor = async (...args: unknown[]) => ({
      ...(await readDescriptor(...args)),
      originalFile,
    });
  }

  function promptsOf(definition: { steps?: WorkflowStep[] }): string[] {
    return (definition.steps ?? []).map((step) => (step as any).prompt);
  }

  for (const baseKind of ["draft", "run"] as const) {
    test(`getViewDefinition serves the projection at depth 1 and 2 on a ${baseKind} base, never the parent's`, async () => {
      let base: WorkflowViewAddress = draftAddress;
      let basePath = draftPath;
      if (baseKind === "run") {
        const promoted = await promoteToRun();
        base = promoted.runAddress;
        basePath = promoted.runPath;
      } else {
        await bindDraftInstance(orchestrator, draftPath);
      }
      stubOriginalFile("/parent/source.ctrlyoke.json");
      viewAs(orchestrator, [[CLIENT_A, base]]);
      const parent = await readJson(basePath);

      // Not projecting yet: the base is read from its file as before.
      const baseView = await orchestrator.getViewDefinition(CLIENT_A);
      assert.deepStrictEqual(promptsOf(baseView!.definition), [
        "first",
        undefined,
      ]);
      assert.deepStrictEqual(baseView!.address, base);

      const level1 = await orchestrator.openInlineProjection(
        CLIENT_A,
        base,
        wrapperId
      );
      const view1 = (await orchestrator.getViewDefinition(CLIENT_A))!;
      assert.deepStrictEqual(view1.address, level1);
      assert.deepStrictEqual(promptsOf(view1.definition), [
        "inner one",
        undefined,
      ]);
      assert.strictEqual(view1.definition.name, "Outer definition");
      assert.strictEqual(
        view1.definitionRevision,
        parent.definitionRevision ?? 1
      );
      assert.strictEqual(
        view1.sourceDefinitionPath,
        "/parent/source.ctrlyoke.json"
      );
      // Never settings-backfilled: only what the author wrote.
      assert.ok(!("harness" in view1.definition));
      assert.ok(!("maxSteps" in view1.definition));
      assert.strictEqual(orchestrator.viewsInlineProjection(CLIENT_A), true);
      assert.strictEqual(orchestrator.getViewFilePath(CLIENT_A), null);

      const level2 = await orchestrator.openInlineProjection(
        CLIENT_A,
        level1,
        "p2"
      );
      const view2 = (await orchestrator.getViewDefinition(CLIENT_A))!;
      assert.deepStrictEqual(view2.address, level2);
      assert.deepStrictEqual(promptsOf(view2.definition), ["deep one"]);
      assert.strictEqual(
        view2.sourceDefinitionPath,
        "/parent/source.ctrlyoke.json"
      );

      // The revision follows the base after an edit commits, and the view
      // shows the edit.
      await editPrompt(
        orchestrator,
        CLIENT_A,
        level2,
        parent.definitionRevision ?? 1,
        0,
        "deep edited"
      );
      const edited = (await orchestrator.getViewDefinition(CLIENT_A))!;
      assert.deepStrictEqual(promptsOf(edited.definition), ["deep edited"]);
      assert.strictEqual(
        edited.definitionRevision,
        (parent.definitionRevision ?? 1) + 1
      );
    });
  }

  test("frames under an unaddressed new workflow are served from the session, not the parent's queue", async () => {
    // The client's bound instance holds the full parent draft.
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, []);
    await orchestrator.openPendingInlineProjection(CLIENT_A, null, {
      wrapperFields: { name: "New inline" },
      placement: { afterIndex: 0 },
    } as any);

    assert.strictEqual(orchestrator.getViewAddress(CLIENT_A), null);
    assert.strictEqual(orchestrator.viewsInlineProjection(CLIENT_A), true);
    const view = (await orchestrator.getViewDefinition(CLIENT_A))!;
    assert.deepStrictEqual(view.definition.steps, []);
    assert.strictEqual(view.address, null);
    assert.strictEqual(orchestrator.getViewFilePath(CLIENT_A), null);

    // Closing returns to the plain (empty) new-workflow view.
    await orchestrator.closeInlineProjection(CLIENT_A, 0);
    assert.strictEqual(orchestrator.viewsInlineProjection(CLIENT_A), false);
  });

  test("Dry Run previews the projected definition at two depths", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const outer = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    const first = await orchestrator.buildExecutionPreviewForClient(CLIENT_A, {
      kind: "workflow",
    });
    assert.strictEqual(first.preview.steps.length, 2);
    const nested = first.preview.steps[1].subWorkflow;
    assert.ok(nested && nested.source === "inline");
    assert.strictEqual(nested.nested?.segment, "p2");
    await orchestrator.openInlineProjection(CLIENT_A, outer, "p2");
    const second = await orchestrator.buildExecutionPreviewForClient(CLIENT_A, {
      kind: "workflow",
    });
    assert.strictEqual(second.preview.steps.length, 1);
  });

  test("Dry Run inherits root settings at both projection depths without creating a checkout", async () => {
    const draft = await readJson(draftPath);
    draft.harness = "claude-cli";
    draft.model = "parent-model";
    draft.vars = { target: "inherited-value" };
    const outerDefinition = (draft.steps![1] as any).workflow;
    outerDefinition.steps[0].prompt = "outer {{target}}";
    outerDefinition.steps[1].workflow.steps[0].prompt = "inner {{target}}";
    await writeTrustedRunFile(draftPath, draft);
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const before = await fs.readdir(workspace);
    const outer = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    for (const depth of [1, 2]) {
      if (depth === 2)
        await orchestrator.openInlineProjection(CLIENT_A, outer, "p2");
      const { preview } = await orchestrator.buildExecutionPreviewForClient(
        CLIENT_A,
        { kind: "workflow" }
      );
      const step = preview.steps[0];
      assert.strictEqual(step.resolvedProperties.harnessId, "claude-cli");
      assert.strictEqual(step.resolvedProperties.model, "parent-model");
      assert.ok(
        step.variables.some(
          (item) => item.name === "target" && item.value === "inherited-value"
        )
      );
      assert.strictEqual(preview.worktree, undefined);
    }
    assert.deepStrictEqual(await fs.readdir(workspace), before);
  });

  test("an INLINE address whose frames are gone has no definition and no parent fallback", async () => {
    await bindDraftInstance(orchestrator, draftPath);
    viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
    const stale = await orchestrator.openInlineProjection(
      CLIENT_A,
      draftAddress,
      wrapperId
    );
    (orchestrator as any).inlineProjectionService.clear(CLIENT_A);
    // Simulate a malformed external address update after cleanup.
    (orchestrator as any).viewAddressRegistry.set(CLIENT_A, stale);

    assert.strictEqual(orchestrator.viewsInlineProjection(CLIENT_A), true);
    assert.strictEqual(await orchestrator.getViewDefinition(CLIENT_A), null);
    await assert.rejects(
      orchestrator.updateWorkflowTrustedExternalRootsForClient(CLIENT_A, [
        "/x",
      ]),
      /inline/i
    );
  });
  suite("inherited layer", () => {
    /**
     * The parent root: the author wrote harness, vars, trustedExternalRoots
     * and a step-scoped priorContext; model was only backfilled from settings.
     * The outer inline definition adds its own agent and a variable.
     */
    async function seedInheritableRoots(): Promise<void> {
      const draft = await readJson(draftPath);
      Object.assign(draft, {
        harness: "claude-cli",
        model: "settings-model",
        vars: { region: "eu" },
        trustedExternalRoots: ["/shared"],
        priorContext: "previous",
      });
      draft._runtime = {
        ...draft._runtime!,
        settingsDefaultedKeys: ["model"],
      };
      const outer = draft.steps![1] as any;
      outer.workflow = {
        ...outer.workflow,
        agent: "outer-agent",
        vars: { tier: "gold" },
        trustedExternalRoots: ["/ignored"],
      };
      await writeTrustedRunFile(draftPath, draft);
    }

    test("depth 1 inherits the parent's authored root, not its settings backfill", async () => {
      await seedInheritableRoots();
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);

      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      const expected = {
        harness: { value: "claude-cli", fromDepth: 0 },
        vars: { value: { region: "eu" }, fromDepth: 0 },
        trustedExternalRoots: { value: ["/shared"], fromDepth: 0 },
      };
      // `model` comes from settings and `priorContext: previous` addresses
      // the parent run, so neither is inherited; the level's own agent is
      // its own value, not an inherited one.
      assert.deepStrictEqual(
        lastView(messages, CLIENT_A).inheritedLayer,
        expected
      );
      assert.deepStrictEqual(
        (await orchestrator.getViewDefinition(CLIENT_A))?.inheritedLayer,
        expected
      );
    });

    test("the previewed child resolves its defaults from the run's snapshot, host vars and a resolved worktree, as execution does", async () => {
      await seedInheritableRoots();
      const draft = await readJson(draftPath);
      draft._runtime = {
        ...draft._runtime!,
        cliVarNames: ["region"],
        settingsSnapshot: {
          ...captureRunSettingsSnapshot(LIVE_SETTINGS_SOURCE),
          modelByHarness: {
            ...captureRunSettingsSnapshot(LIVE_SETTINGS_SOURCE).modelByHarness,
            "claude-cli": "snapshot-model",
          },
        },
      };
      const outer = draft.steps![1] as any;
      outer.workflow = {
        ...outer.workflow,
        vars: { region: "inline" },
      };
      await writeTrustedRunFile(draftPath, draft);
      await bindDraftInstance(orchestrator, draftPath);
      viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      const preview = await (
        orchestrator as any
      ).inlineProjectionService.materializedPreviewDefinition(CLIENT_A);

      assert.strictEqual(preview?.model, "snapshot-model");
      assert.strictEqual(preview?.vars?.region, "eu");
      assert.ok(preview?._runtime?.settingsDefaultedKeys?.includes("model"));
    });

    test("a started tree's frame carries the snapshot's defaults, not the live settings", async () => {
      await seedInheritableRoots();
      const draft = await readJson(draftPath);
      const live = captureRunSettingsSnapshot(LIVE_SETTINGS_SOURCE);
      draft._runtime = {
        ...draft._runtime!,
        settingsSnapshot: {
          ...live,
          defaultAgent: "snapshot-agent",
          modelByHarness: {
            ...live.modelByHarness,
            "claude-cli": "snapshot-model",
          },
        },
      };
      await writeTrustedRunFile(draftPath, draft);
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      const defaults = lastView(messages, CLIENT_A).settingsDefaults;

      // `harness` is inherited and `agent` is the level's own (neither is a
      // default); `model` is a default from the snapshot, whatever the live
      // settings now say.
      assert.strictEqual(defaults?.values.model, "snapshot-model");
      assert.ok(!("harness" in (defaults?.values ?? {})));
      assert.ok(!("agent" in (defaults?.values ?? {})));
      assert.strictEqual(
        defaults?.harnessDefaultModels["claude-cli"],
        "snapshot-model"
      );
      assert.deepStrictEqual(
        (await orchestrator.getViewDefinition(CLIENT_A))?.settingsDefaults,
        defaults
      );
    });

    test("a tree without a snapshot sends no defaults", async () => {
      await seedInheritableRoots();
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      assert.strictEqual(
        lastView(messages, CLIENT_A).settingsDefaults,
        undefined
      );
    });

    test("depth 2 layers through the enclosing inline definition", async () => {
      await seedInheritableRoots();
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const level1 = await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      await orchestrator.openInlineProjection(CLIENT_A, level1, "p2");

      assert.deepStrictEqual(lastView(messages, CLIENT_A).inheritedLayer, {
        harness: { value: "claude-cli", fromDepth: 0 },
        agent: { value: "outer-agent", fromDepth: 1 },
        vars: { value: { region: "eu", tier: "gold" }, fromDepth: 1 },
        // Always the top-level workflow's own set (I2).
        trustedExternalRoots: { value: ["/shared"], fromDepth: 0 },
      });
    });
  });

  suite("containing worktree presets", () => {
    const parentPresets = { parent: { mode: "managed" } } as const;
    const middlePresets = {
      middle: { mode: "named", branch: "agent/middle" },
    } as const;

    async function seedCatalogs(): Promise<void> {
      const draft = await readJson(draftPath);
      draft.worktreePresets = structuredClone(parentPresets);
      const outer = draft.steps![1] as any;
      outer.workflow = {
        ...outer.workflow,
        worktreePresets: structuredClone(middlePresets),
      };
      await writeTrustedRunFile(draftPath, draft);
    }

    test("depth 1 resolves against the top-level workflow's catalog", async () => {
      await seedCatalogs();
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);

      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      assert.deepStrictEqual(
        lastView(messages, CLIENT_A).containingWorktreePresets,
        parentPresets
      );
      assert.deepStrictEqual(
        (await orchestrator.getViewDefinition(CLIENT_A))
          ?.containingWorktreePresets,
        parentPresets
      );
    });

    test("depth 1 includes a catalog settings seeded into the top-level root", async () => {
      const draft = await readJson(draftPath);
      draft.worktreePresets = structuredClone(parentPresets);
      draft._runtime = {
        ...draft._runtime!,
        settingsDefaultedKeys: ["worktreePresets"],
      };
      await writeTrustedRunFile(draftPath, draft);
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);

      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      assert.deepStrictEqual(
        lastView(messages, CLIENT_A).containingWorktreePresets,
        parentPresets
      );
    });

    test("a nested frame resolves against the middle definition's catalog", async () => {
      await seedCatalogs();
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const level1 = await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      await orchestrator.openInlineProjection(CLIENT_A, level1, "p2");

      assert.deepStrictEqual(
        lastView(messages, CLIENT_A).containingWorktreePresets,
        middlePresets
      );
    });

    test("marks a single-step inline frame, which can't declare a catalog, and not a queue", async () => {
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );
      assert.strictEqual(
        lastView(messages, CLIENT_A).frames[0].singleStep,
        undefined
      );
      await orchestrator.closeInlineProjection(CLIENT_A, 0);

      const draft = await readJson(draftPath);
      (draft.steps![1] as any).workflow = { prompt: "solo" };
      await writeTrustedRunFile(draftPath, draft);
      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      assert.strictEqual(
        lastView(messages, CLIENT_A).frames[0].singleStep,
        true
      );
    });

    test("is absent when the containing workflow declares no catalog", async () => {
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);

      await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      assert.strictEqual(
        lastView(messages, CLIENT_A).containingWorktreePresets,
        undefined
      );
    });

    test("a file-child frame resolves against its own catalog, not the parent's", async () => {
      const filePresets = { file: { mode: "managed", merge: true } } as const;
      const source = path.join(workspace, "child.ctrlyoke.yaml");
      await fs.writeFile(source, "steps: []\n");
      const { host, runPath, runAddress } = await runWithFileStep({
        definition: {
          steps: [{ prompt: "recorded" }],
          worktreePresets: structuredClone(filePresets),
        },
      });
      const run = await readJson(runPath);
      run.worktreePresets = structuredClone(parentPresets);
      await writeTrustedRunFile(runPath, run);

      await host.openInlineProjection(CLIENT_A, runAddress, wrapperId);

      assert.deepStrictEqual(
        (await host.getViewDefinition(CLIENT_A))?.containingWorktreePresets,
        filePresets
      );
    });

    test("picking a library worktree preset for a single-step projection root copies into the containing workflow in one write and skips identical entries", async () => {
      const draft = await readJson(draftPath);
      (draft.steps![1] as any).workflow = { prompt: "solo" };
      await writeTrustedRunFile(draftPath, draft);
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const revision = (await readJson(draftPath)).definitionRevision ?? 1;
      const address = await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );
      const quietLane = { mode: "managed", merge: true, mcp: false } as const;

      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, revision),
        { worktree: { use: "quietLane" } },
        {
          presetsPatch: {
            worktreePresets: { quietLane: structuredClone(quietLane) },
          },
        },
        CLIENT_A
      );
      const after = await readJson(draftPath);
      assert.strictEqual(after.definitionRevision, revision + 1);
      assert.deepStrictEqual(after.worktreePresets, { quietLane });
      assert.deepStrictEqual((after.steps![1] as any).workflow, {
        prompt: "solo",
        worktree: { use: "quietLane" },
      });
      assert.deepStrictEqual(
        lastView(messages, CLIENT_A).containingWorktreePresets,
        { quietLane }
      );

      // Identical existing entry is not duplicated or rejected.
      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, revision + 1),
        { worktree: { use: "quietLane" } },
        {
          presetsPatch: {
            worktreePresets: {
              quietLane: { mcp: false, merge: true, mode: "managed" },
            },
          },
        },
        CLIENT_A
      );
      const afterSame = await readJson(draftPath);
      assert.deepStrictEqual(afterSame.worktreePresets, { quietLane });
      assert.deepStrictEqual(Object.keys(afterSame.worktreePresets ?? {}), [
        "quietLane",
      ]);

      // A conflicting entry under the same name refuses the whole write.
      await assert.rejects(
        () =>
          orchestrator.updateWorkingFileProperties(
            mutationFor(address, afterSame.definitionRevision ?? revision + 1),
            { worktree: { use: "quietLane" } },
            {
              presetsPatch: {
                worktreePresets: {
                  quietLane: { mode: "managed", merge: false },
                },
              },
            },
            CLIENT_A
          ),
        /different worktree preset named 'quietLane'/
      );
      const afterConflict = await readJson(draftPath);
      assert.deepStrictEqual(afterConflict.worktreePresets, { quietLane });
    });

    test("picking a library worktree preset for a projection root on a run copies into the run's containing map", async () => {
      const { runAddress, runPath } = await promoteToRun();
      viewAs(orchestrator, [[CLIENT_A, runAddress]]);
      const revision = (await readJson(runPath)).definitionRevision ?? 1;
      const address = await orchestrator.openInlineProjection(
        CLIENT_A,
        runAddress,
        wrapperId
      );
      const runLane = { mode: "managed", merge: true } as const;

      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, revision),
        { worktree: { use: "runLane" } },
        { presetsPatch: { worktreePresets: { runLane } } },
        CLIENT_A
      );
      const after = await readJson(runPath);
      assert.strictEqual(after.definitionRevision, revision + 1);
      assert.deepStrictEqual(after.worktreePresets, { runLane });
      const inline = authoredOf((after.steps![1] as any).workflow) as any;
      assert.deepStrictEqual(inline.worktree, { use: "runLane" });
      assert.strictEqual(inline.worktreePresets, undefined);
    });

    test("a nested inline projection root worktree patch lands in its immediate containing definition", async () => {
      await bindDraftInstance(orchestrator, draftPath);
      const messages = viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const revision = (await readJson(draftPath)).definitionRevision ?? 1;
      const level1 = await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );
      const level2 = await orchestrator.openInlineProjection(
        CLIENT_A,
        level1,
        "p2"
      );
      const lane = { mode: "managed", merge: false } as const;

      await orchestrator.updateWorkingFileProperties(
        mutationFor(level2, revision),
        { worktree: { use: "nestedLane" } },
        { presetsPatch: { worktreePresets: { nestedLane: lane } } },
        CLIENT_A
      );
      const after = await readJson(draftPath);
      assert.strictEqual(after.definitionRevision, revision + 1);
      assert.strictEqual(after.worktreePresets, undefined);
      const outer = authoredOf((after.steps![1] as any).workflow) as any;
      assert.deepStrictEqual(outer.worktreePresets, { nestedLane: lane });
      assert.deepStrictEqual(outer.steps[1].workflow.worktree, {
        use: "nestedLane",
      });
      assert.deepStrictEqual(
        lastView(messages, CLIENT_A).containingWorktreePresets,
        { nestedLane: lane }
      );
    });

    test("undoing a library worktree pick takes the copy out of the containing workflow, keeps one that was already there, and redo puts it back", async () => {
      const draft = await readJson(draftPath);
      (draft.steps![1] as any).workflow = { prompt: "solo" };
      await writeTrustedRunFile(draftPath, draft);
      await bindDraftInstance(orchestrator, draftPath);
      viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const revision = (await readJson(draftPath)).definitionRevision ?? 1;
      const address = await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );
      const lane = { mode: "managed", merge: true } as const;
      const before: Record<string, never> = {};
      const after = { lane };

      // Pick: root worktree plus the copy, one write.
      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, revision),
        { worktree: { use: "lane" } },
        { presetsPatch: { worktreePresets: { lane } } },
        CLIENT_A
      );
      let disk = await readJson(draftPath);
      assert.deepStrictEqual(disk.worktreePresets, after);

      // Undo: what the client sends, the diff between the two catalogs.
      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, disk.definitionRevision ?? revision + 1),
        { worktree: undefined },
        {
          allowDeletes: true,
          presetsPatch: worktreePresetsPatchBetween(after, before),
        },
        CLIENT_A
      );
      disk = await readJson(draftPath);
      assert.deepStrictEqual(disk.worktreePresets ?? {}, {});
      assert.strictEqual(
        (authoredOf((disk.steps![1] as any).workflow) as any).worktree,
        undefined
      );

      // Redo reapplies both.
      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, disk.definitionRevision ?? revision + 2),
        { worktree: { use: "lane" } },
        { presetsPatch: worktreePresetsPatchBetween(before, after) },
        CLIENT_A
      );
      disk = await readJson(draftPath);
      assert.deepStrictEqual(disk.worktreePresets, after);
      assert.deepStrictEqual(
        (authoredOf((disk.steps![1] as any).workflow) as any).worktree,
        { use: "lane" }
      );
    });

    test("undoing a pick of a preset the containing workflow already held leaves that preset in place", async () => {
      const lane = { mode: "managed", merge: true } as const;
      const draft = await readJson(draftPath);
      (draft.steps![1] as any).workflow = { prompt: "solo" };
      draft.worktreePresets = { lane };
      await writeTrustedRunFile(draftPath, draft);
      await bindDraftInstance(orchestrator, draftPath);
      viewAs(orchestrator, [[CLIENT_A, draftAddress]]);
      const revision = (await readJson(draftPath)).definitionRevision ?? 1;
      const address = await orchestrator.openInlineProjection(
        CLIENT_A,
        draftAddress,
        wrapperId
      );

      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, revision),
        { worktree: { use: "lane" } },
        { presetsPatch: { worktreePresets: { lane } } },
        CLIENT_A
      );
      // The catalog is the same before and after the pick: nothing to revert.
      const patch = worktreePresetsPatchBetween({ lane }, { lane });
      assert.strictEqual(patch, undefined);
      await orchestrator.updateWorkingFileProperties(
        mutationFor(address, revision + 1),
        { worktree: undefined },
        { allowDeletes: true, presetsPatch: patch },
        CLIENT_A
      );
      const disk = await readJson(draftPath);
      assert.deepStrictEqual(disk.worktreePresets, { lane });
      assert.strictEqual(
        (authoredOf((disk.steps![1] as any).workflow) as any).worktree,
        undefined
      );
    });
  });
});
