import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { DashboardMessageRouter } from "../../ui/DashboardMessageRouter";
import { DashboardSettingsSync } from "../../ui/DashboardSettingsSync";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { PARENT_RUN_RUNNING_MESSAGE } from "../../core/orchestration/ChildRunDirectAction";
import { inlineAddressOf } from "../../core/orchestration/InlineChildRunResolver";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import { RunTreeLockHosts } from "../../core/orchestration/RunTreeLockHost";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import {
  ACTION_TYPES,
  EXECUTION_STATES,
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE,
  INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE,
  EXECUTION_MODES,
  MESSAGE_TYPES,
  PROMPT_TERMINAL_STATUS,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  SubWorkflowStep,
  SubWorkflowRuntimeMetadata,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import { childAddressOf } from "../../utils/WorkflowPaths";
import { childRunAddressOf } from "../../utils/ChildRunIdentity";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  createInlineTestOrchestrator,
  type InlineTestOrchestrator,
  createRunParent,
  inlineMutation,
  inlineViews,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
  runAddressFilePath,
} from "../helpers/childRunTree";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  MockHarnessIntegration,
  MockIntegrationFactory,
  MockPlatform,
} from "../helpers/mockHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const CLIENT = "browser:joined-child";

/**
 * A script step that writes `<name>-started`, waits for `<name>-go`, exits
 * with the code written there and, on success, writes `<name>-done`.
 */
function heldScript(name: string): string {
  return `node -e "const fs=require('fs');fs.writeFileSync('${name}-started','x');const t=setInterval(()=>{if(fs.existsSync('${name}-go')){clearInterval(t);const code=Number(fs.readFileSync('${name}-go','utf8'));if(!code)fs.writeFileSync('${name}-done','x');process.exit(code)}},50)"`;
}

function touchScript(file: string): string {
  return `node -e "require('fs').writeFileSync('${file}','x')"`;
}

function script(source: string): WorkflowStep {
  return { type: STEP_TYPES.SCRIPT, script: source } as WorkflowStep;
}

async function waitFor(
  description: string,
  predicate: () => Promise<boolean>,
  timeoutMs = 15000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`Timed out waiting for ${description}`);
}

const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false
  );

/**
 * The dashboard host for a joined child (design §8.3, 18a): a run-mode frame
 * on a joined child edits it through its definition transaction, and its
 * Continue, Run and Stop act on the child directly (§7.2).
 */
suite("Joined child run-mode frames (dashboard host)", () => {
  const workspaces: string[] = [];
  const disposables: Array<() => Promise<void> | void> = [];

  teardown(async () => {
    for (const dispose of disposables.splice(0).reverse()) {
      try {
        await dispose();
      } catch {
        // Best-effort: a failed dispose must not mask the test's own result.
      }
    }
    for (const dir of workspaces.splice(0)) removeTempDir(dir);
  });

  /** A temp workspace with an instance factory whose children launch through a real launcher. */
  function setUpWorkspace(prefix: string) {
    const workspace = makeTempDir(prefix);
    workspaces.push(workspace);
    const platform = new MockPlatform(workspace);
    const integrationFactory = new MockIntegrationFactory(platform);
    const detector = new MockHarnessIntegration(undefined, false);
    const runTreeLockHosts = new RunTreeLockHosts();
    const instances: WorkflowInstance[] = [];
    let launcher: SubWorkflowLauncher | undefined;
    const createInstance = (ancestorPaths?: readonly string[]) => {
      const instance = new WorkflowInstance(
        platform,
        undefined,
        integrationFactory,
        () => detector,
        () => {},
        () => {},
        workspace,
        false,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        undefined,
        {
          subWorkflowHost: launcher,
          runTreeLockHosts,
          ...(ancestorPaths ? { ancestorPaths } : {}),
        }
      );
      instances.push(instance);
      return instance;
    };
    launcher = new SubWorkflowLauncher(({ ancestorPaths }) =>
      createInstance(ancestorPaths)
    );
    disposables.push(async () => {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      await runTreeLockHosts.dispose();
    });
    return { workspace, createInstance };
  }

  /** Load `definition` as the parent and start it; resolves to the parent and its run. */
  async function startParent(
    workspace: string,
    createInstance: () => WorkflowInstance,
    definition: Record<string, unknown>
  ): Promise<{ parent: WorkflowInstance; execution: Promise<void> }> {
    const parentPath = path.join(workspace, "parent.ctrlyoke.json");
    // Headless: this host has no PTY for an interactive script, and a child
    // (a direct continue included) inherits the parent's mode.
    await fs.writeFile(
      parentPath,
      JSON.stringify({ executionMode: EXECUTION_MODES.HEADLESS, ...definition })
    );
    const parent = createInstance();
    assert.strictEqual(await parent.loadPromptFile(parentPath), true);
    return { parent, execution: parent.executeLoadedPromptFile() };
  }

  /** The child run the parent's step `index` recorded. */
  function childOf(parent: WorkflowInstance, index: number): ChildRunAddress {
    const step = parent.promptQueue.getState().steps[index];
    const parentAddress = parent.getRunAddress();
    assert.ok(parentAddress, "the parent has a run");
    const address = childRunAddressOf(
      step?._runtime as SubWorkflowRuntimeMetadata | undefined,
      parentAddress
    );
    assert.ok(address?.child, `step ${index} recorded its child run`);
    return address as ChildRunAddress;
  }

  /** Run a parent whose step 0 is an inline child holding `childSteps`, to completion. */
  async function runInlineChild(
    workspace: string,
    createInstance: () => WorkflowInstance,
    childSteps: readonly unknown[]
  ): Promise<ChildRunAddress> {
    const { parent, execution } = await startParent(workspace, createInstance, {
      steps: [{ type: "workflow", workflow: { steps: childSteps } }],
    });
    await execution;
    assert.strictEqual(
      parent.promptQueue.getState().status,
      EXECUTION_STATES.COMPLETED,
      JSON.stringify(parent.promptQueue.getState().results)
    );
    return childOf(parent, 0);
  }

  /**
   * A dashboard client opened down `child`'s INLINE path, its innermost frame
   * the child's run-mode frame. Instances the orchestrator creates run with
   * mock harnesses.
   */
  async function openChildFrame(
    workspace: string,
    child: ChildRunAddress,
    hostId: string,
    /** Open the attempt or pass `child` names, not the one the parent recorded. */
    selectAttempt = false
  ): Promise<{
    orchestrator: InlineTestOrchestrator;
    frame: InlineAddress;
    messages: Map<string, any[]>;
  }> {
    const orchestrator = createInlineTestOrchestrator(workspace, hostId);
    const platform = new MockPlatform(workspace);
    orchestrator.setExecutionOverride({
      integrationFactory: new MockIntegrationFactory(platform),
      resolveDetectorIntegration: () =>
        new MockHarnessIntegration(undefined, false),
    });
    disposables.push(async () => {
      await orchestrator.whenInlineProjectionsIdle();
      await orchestrator.disposeAsync();
    });
    const inline = await inlineAddressOf(workspace, child);
    assert.ok(inline, "the child has an INLINE address");
    const messages = viewClientsAs(orchestrator, [[CLIENT, inline.base]]);
    if (selectAttempt) {
      await orchestrator.openInlineAddress(CLIENT, { address: inline });
      return { orchestrator, frame: inline, messages };
    }
    let from: WorkflowViewAddress = inline.base;
    for (const segment of inline.inlinePath) {
      from = await orchestrator.openInlineProjection(CLIENT, from, segment);
    }
    return { orchestrator, frame: from as InlineAddress, messages };
  }

  const rootOf = (address: ChildRunAddress): RunAddress => ({
    workflowKey: address.workflowKey,
    runRef: address.runRef,
  });

  async function readRoot(
    workspace: string,
    address: ChildRunAddress
  ): Promise<WorkingFile> {
    return ChildRunStore.readRunFile(workspace, rootOf(address));
  }

  async function rootRevision(
    workspace: string,
    address: ChildRunAddress
  ): Promise<number> {
    return (await readRoot(workspace, address)).definitionRevision ?? 1;
  }

  /** The flat items of the root's level-1 wrapper body. */
  async function wrapperItems(
    workspace: string,
    address: ChildRunAddress
  ): Promise<Array<Record<string, any>>> {
    const wrapper = (await readRoot(workspace, address)).steps![0] as {
      workflow: { steps: Array<Record<string, any>> };
    };
    return wrapper.workflow.steps;
  }

  async function joinedOf(
    workspace: string,
    address: ChildRunAddress
  ): Promise<WorkingFile> {
    return (await ChildRunStore.readJoined(workspace, address)).workingFile;
  }

  /** The child's root run file and `run.json`, byte for byte. */
  async function childFiles(
    workspace: string,
    address: ChildRunAddress
  ): Promise<string[]> {
    return Promise.all([
      fs.readFile(runAddressFilePath(workspace, rootOf(address)), "utf8"),
      fs.readFile(WorkflowPaths.childRunStatePath(workspace, address), "utf8"),
    ]);
  }

  async function childState(
    workspace: string,
    address: ChildRunAddress
  ): Promise<string | undefined> {
    return (await joinedOf(workspace, address))._runtime?.executionState;
  }

  test("a joined child's frame is editable: its session is the join, and Queue commits into the root wrapper", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-queue-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame, messages } = await openChildFrame(
      workspace,
      child,
      "joined-frame-queue"
    );
    const opened = inlineViews(messages, CLIENT).at(-1)!;
    assert.strictEqual(opened.frames[0].mode, INLINE_FRAME_MODES.RUN);
    assert.strictEqual(opened.readOnly, undefined, "the frame is editable");
    assert.strictEqual(
      opened.frames[0].parentContinued,
      true,
      "the parent settled this attempt, so the dashboard shows its note"
    );
    assert.strictEqual(orchestrator.showsJoinedChildRun(CLIENT), true);
    assert.ok(
      opened.definition?.steps?.[0]._runtime?.completedAt,
      "the session holds the child's runtime"
    );

    const before = await rootRevision(workspace, child);
    const sentBefore = messages.get(CLIENT)!.length;
    await orchestrator.executeEphemeralPrompt(
      touchScript("follow-up.txt"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(frame, before)
    );

    assert.strictEqual(await rootRevision(workspace, child), before + 1);
    assert.deepStrictEqual(
      (await wrapperItems(workspace, child)).map((item) => item.script),
      [touchScript("first.txt"), touchScript("follow-up.txt")]
    );
    const joined = await joinedOf(workspace, child);
    assert.deepStrictEqual(
      joined.steps?.map((step) => step._runtime?.stepId),
      ["p1", "p2"],
      "the follow-up takes the next id in the body's scheme"
    );
    assert.ok(
      joined.steps![0]._runtime?.completedAt,
      "what ran keeps its runtime"
    );
    // Identity before snapshot: the frame's view with the new revision
    // reaches the client before the child's run view.
    const sent = messages.get(CLIENT)!.slice(sentBefore);
    const viewAt = sent.findIndex(
      (message) =>
        message.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW &&
        message.definitionRevision === before + 1
    );
    const snapshotAt = sent.findIndex(
      (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
    );
    assert.ok(viewAt >= 0, "the frame's view carries the new revision");
    assert.ok(snapshotAt > viewAt, "the run view follows it");
  });

  test("the dashboard writes and undoes authored child settings without changing the parent", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-child-settings-"
    );
    const { parent, execution } = await startParent(workspace, createInstance, {
      model: "parent-model",
      steps: [
        {
          type: "workflow",
          workflow: { steps: [script(touchScript("first.txt"))] },
        },
      ],
    });
    await execution;
    const child = childOf(parent, 0);
    const { orchestrator, frame, messages } = await openChildFrame(
      workspace,
      child,
      "child-settings"
    );
    const replies = messages.get(CLIENT)!;
    const postMessage = (message: unknown) => {
      replies.push(message);
    };
    const router = new DashboardMessageRouter(
      postMessage,
      new DashboardSettingsSync(postMessage, () => orchestrator),
      {} as never,
      () => orchestrator,
      {} as never,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
    const route = (message: Record<string, unknown>, revision: number) =>
      router.route(
        { ...message, mutation: inlineMutation(frame, revision) },
        { clientTag: CLIENT, postMessage }
      );
    const authoredModel = async () => {
      const root = await readRoot(workspace, child);
      assert.strictEqual(root.model, "parent-model");
      const wrapper = root.steps![0] as SubWorkflowStep;
      return typeof wrapper.workflow === "object" && "model" in wrapper.workflow
        ? wrapper.workflow.model
        : undefined;
    };

    const revision = await rootRevision(workspace, child);
    await route(
      {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: "model",
        value: "child-model",
      },
      revision
    );
    assert.strictEqual(await authoredModel(), "child-model");
    const acknowledgement = replies
      .filter(
        (message) => message.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      )
      .at(-1);
    assert.strictEqual(
      acknowledgement?.workflowProperties?.model,
      "child-model"
    );
    assert.ok(acknowledgement?.previousWorkflowProperties);
    assert.strictEqual(
      acknowledgement.previousWorkflowProperties.model,
      undefined
    );

    const afterWrite = await rootRevision(workspace, child);
    await route(
      {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES,
        properties: { worktree: { mode: "managed" } },
      },
      afterWrite
    );
    assert.match(
      replies
        .filter(
          (message) =>
            message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
        )
        .at(-1)?.error ?? "",
      /worktree/
    );

    // A different writer changes the root revision before the dashboard sync.
    await RunContinuationService.appendStepsToRun(
      workspace,
      child,
      [script("exit 0")],
      afterWrite,
      100
    );
    await route(
      {
        type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
        property: "model",
        value: "stale-model",
      },
      afterWrite
    );
    assert.strictEqual(
      replies
        .filter(
          (message) =>
            message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
        )
        .at(-1)?.reason,
      INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
    );
    assert.strictEqual(await authoredModel(), "child-model");

    const joined = await joinedOf(workspace, child);
    const undoSync = {
      type: MESSAGE_TYPES.UNDO_REDO_SYNC,
      steps: joined.steps,
      finalStep: null,
    };
    await route(
      {
        ...undoSync,
        workflowProperties: {},
        clearedWorkflowProperties: ["model"],
      },
      await rootRevision(workspace, child)
    );
    assert.strictEqual(await authoredModel(), undefined);
    assert.strictEqual(
      (await joinedOf(workspace, child)).model,
      "parent-model"
    );

    await route(
      { ...undoSync, workflowProperties: { model: "child-model" } },
      await rootRevision(workspace, child)
    );
    assert.strictEqual(await authoredModel(), "child-model");
  });

  test("a stale-revision child settings write is refused, the client is resynced to the current revision, and a retry lands", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-child-settings-stale-"
    );
    const { parent, execution } = await startParent(workspace, createInstance, {
      steps: [
        {
          type: "workflow",
          workflow: { steps: [script(touchScript("first.txt"))] },
        },
      ],
    });
    await execution;
    const child = childOf(parent, 0);
    const { orchestrator, frame, messages } = await openChildFrame(
      workspace,
      child,
      "child-settings-stale"
    );
    const replies = messages.get(CLIENT)!;
    const postMessage = (message: unknown) => {
      replies.push(message);
    };
    const router = new DashboardMessageRouter(
      postMessage,
      new DashboardSettingsSync(postMessage, () => orchestrator),
      {} as never,
      () => orchestrator,
      {} as never,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
    const writeModel = (model: string, revision: number) =>
      router.route(
        {
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
          property: "model",
          value: model,
          mutation: inlineMutation(frame, revision),
        },
        { clientTag: CLIENT, postMessage }
      );
    const authoredModel = async () => {
      const wrapper = (await readRoot(workspace, child))
        .steps![0] as SubWorkflowStep;
      return typeof wrapper.workflow === "object" && "model" in wrapper.workflow
        ? wrapper.workflow.model
        : undefined;
    };

    const stale = await rootRevision(workspace, child);
    // Another writer moves the revision first.
    await RunContinuationService.appendStepsToRun(
      workspace,
      child,
      [script("exit 0")],
      stale,
      100
    );
    const current = await rootRevision(workspace, child);
    assert.ok(current > stale);
    const sentBefore = replies.length;

    await writeModel("stale-model", stale);

    const sent = replies.slice(sentBefore);
    const failedAt = sent.findIndex(
      (message) =>
        message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED &&
        message.reason ===
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
    );
    assert.ok(failedAt >= 0, "the conflict is reported");
    assert.strictEqual(await authoredModel(), undefined, "nothing was written");
    assert.strictEqual(await rootRevision(workspace, child), current);
    const resync = sent
      .slice(failedAt)
      .find(
        (message) =>
          message.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW &&
          message.definitionRevision === current
      );
    assert.ok(
      resync,
      "the client is resynced to the current revision: " +
        JSON.stringify(sent.map((message) => message.type))
    );

    await writeModel("retried-model", current);
    assert.strictEqual(await authoredModel(), "retried-model");
  });

  test("an edit that would change what ran, or the run's name or worktree, is refused and writes nothing", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-refuse-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-frame-refuse"
    );
    const revision = await rootRevision(workspace, child);
    const mutation = inlineMutation(frame, revision);
    const before = await childFiles(workspace, child);

    await assert.rejects(
      orchestrator.deletePromptFromQueue(mutation, [0], CLIENT),
      "removing a step that ran"
    );
    await assert.rejects(
      orchestrator.insertWorkflowStepAfterIndex(
        mutation,
        -1,
        script("true"),
        CLIENT
      ),
      "inserting before a step that ran"
    );
    await assert.rejects(
      orchestrator.updateWorkingFileProperties(
        mutation,
        { worktree: { mode: "managed" } },
        {},
        CLIENT
      ),
      /locked workflow properties.*worktree/
    );
    await assert.rejects(
      orchestrator.updateWorkflowName(mutation, "Renamed", CLIENT),
      (error: Error) =>
        error.message === INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE
    );
    // Presets for the workflow containing the root have nowhere to land in a
    // run-mode frame: refused explicitly, never silently dropped.
    await assert.rejects(
      orchestrator.updateWorkingFileProperties(
        mutation,
        { worktree: { use: "lane" } },
        {
          presetsPatch: {
            worktreePresets: { lane: { mode: "managed", merge: true } },
          },
        },
        CLIENT
      ),
      (error: Error) =>
        error.message === INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE
    );
    assert.deepStrictEqual(await childFiles(workspace, child), before);

    // The refusals left the session as it was: a valid edit still lands.
    await orchestrator.insertWorkflowStepAfterIndex(
      mutation,
      0,
      script("true"),
      CLIENT
    );
    assert.strictEqual((await wrapperItems(workspace, child)).length, 2);
  });

  test("a presets patch on a joined child's save adds to the child's own catalogs and refuses a changed entry", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-presets-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-frame-presets"
    );
    const gate = { usedAs: "any", script: "npm test" } as const;
    const revision = await rootRevision(workspace, child);

    await orchestrator.executeEphemeralPrompt(
      touchScript("follow-up.txt"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(frame, revision),
      {
        conditions: { tests: gate },
        worktreePresets: { isolated: { mode: "managed" } },
      }
    );

    assert.strictEqual(await rootRevision(workspace, child), revision + 1);
    const joined = await joinedOf(workspace, child);
    assert.deepStrictEqual(joined.conditions, { tests: gate });
    assert.deepStrictEqual(joined.worktreePresets, {
      isolated: { mode: "managed" },
    });
    assert.strictEqual((await wrapperItems(workspace, child)).length, 2);

    // A step save can add presets, and the settings editor can change them.
    const before = await childFiles(workspace, child);
    await assert.rejects(
      orchestrator.executeEphemeralPrompt(
        touchScript("third.txt"),
        { type: STEP_TYPES.SCRIPT },
        ACTION_TYPES.QUEUE,
        undefined,
        CLIENT,
        inlineMutation(frame, revision + 1),
        { conditions: { tests: { usedAs: "any", script: "other" } } }
      ),
      /different condition preset named 'tests'/
    );
    assert.deepStrictEqual(await childFiles(workspace, child), before);
    const result = await orchestrator.updateWorkingFileProperties(
      inlineMutation(frame, revision + 1),
      { conditions: { tests: { usedAs: "any", script: "other" } } },
      {},
      CLIENT
    );
    assert.deepStrictEqual(result?.previousProperties, {
      conditions: { tests: gate },
    });
    assert.deepStrictEqual((await joinedOf(workspace, child)).conditions, {
      tests: { usedAs: "any", script: "other" },
    });
  });

  test("a running parallel group's members cannot be removed or edited, while a pending step stays editable", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-group-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      {
        parallel: [script(touchScript("a.txt")), script(touchScript("b.txt"))],
      },
      script(touchScript("c.txt")),
    ]);
    // The child as its executor leaves it mid-group: running, both members
    // started, the step after the group not yet reached.
    const statePath = WorkflowPaths.childRunStatePath(workspace, child);
    const state = JSON.parse(await fs.readFile(statePath, "utf8"));
    const joined = await joinedOf(workspace, child);
    const [first, second, third] = joined.steps!.map(
      (step) => step._runtime!.stepId!
    );
    for (const id of [first, second]) {
      const { completedAt, terminalStatus, ...running } = state.stepRuntime[id];
      void completedAt;
      void terminalStatus;
      state.stepRuntime[id] = running;
    }
    delete state.stepRuntime[third];
    state.runtime.executionState = EXECUTION_STATES.RUNNING;
    state.runtime.currentIndex = 0;
    await fs.writeFile(statePath, JSON.stringify(state));

    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-frame-group"
    );
    const mutation = inlineMutation(
      frame,
      await rootRevision(workspace, child)
    );
    const before = await childFiles(workspace, child);
    await assert.rejects(
      orchestrator.deletePromptFromQueue(mutation, [1], CLIENT),
      "removing a running member"
    );
    await assert.rejects(
      orchestrator.updatePromptInQueue(
        mutation,
        1,
        touchScript("other.txt"),
        { type: STEP_TYPES.SCRIPT },
        undefined,
        undefined,
        CLIENT
      ),
      "editing a running member"
    );
    assert.deepStrictEqual(await childFiles(workspace, child), before);

    await orchestrator.deletePromptFromQueue(mutation, [2], CLIENT);
    assert.deepStrictEqual(
      (await joinedOf(workspace, child)).steps?.map(
        (step) => step._runtime?.stepId
      ),
      [first, second]
    );
  });

  test("a root that moved under the frame refuses the edit, re-resolves it, and the retry lands", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-conflict-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame, messages } = await openChildFrame(
      workspace,
      child,
      "joined-frame-conflict"
    );
    const shown = await rootRevision(workspace, child);
    // Another writer (the child's own agent) commits first.
    await RunContinuationService.appendStepsToRun(
      workspace,
      child,
      [script(touchScript("agent.txt"))],
      shown,
      100
    );
    const afterAgent = await childFiles(workspace, child);

    await assert.rejects(
      orchestrator.executeEphemeralPrompt(
        touchScript("mine.txt"),
        { type: STEP_TYPES.SCRIPT },
        ACTION_TYPES.QUEUE,
        undefined,
        CLIENT,
        inlineMutation(frame, shown)
      ),
      /revision/i
    );
    assert.deepStrictEqual(await childFiles(workspace, child), afterAgent);
    const failed = messages
      .get(CLIENT)!
      .filter(
        (message) =>
          message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
      );
    assert.strictEqual(
      failed.at(-1)?.reason,
      INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
    );

    // The refusal re-resolved the frame onto the agent's commit.
    await orchestrator.executeEphemeralPrompt(
      touchScript("mine.txt"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(frame, shown + 1)
    );
    assert.deepStrictEqual(
      (await wrapperItems(workspace, child)).map((item) => item.script),
      [
        touchScript("first.txt"),
        touchScript("agent.txt"),
        touchScript("mine.txt"),
      ]
    );
  });

  for (const file of [false, true])
    for (const target of ["wrapper", "child"] as const)
      test(`running joined child commits pending ${file ? "file" : "inline"} wrapper body and keeps duplicate copies (${target} frame)`, async () => {
        const { workspace } = setUpWorkspace("ctrlyoke-joined-pending-copy-");
        const copy = (id: string, hash: string): SubWorkflowStep => ({
          type: STEP_TYPES.WORKFLOW,
          workflow: "same.ctrlyoke.yaml",
          _runtime: { stepId: id },
          resolvedWorkflow: {
            definition: {
              steps: [
                { prompt: `follow-up ${hash}`, _runtime: { stepId: "p1" } },
              ],
            },
            sourcePath: path.join(workspace, "same.ctrlyoke.yaml"),
            sourceHash: hash.repeat(64),
            loadedAt: 1,
          },
        });
        const body = {
          steps: [
            { prompt: "unrelated", _runtime: { stepId: "p1" } },
            copy("p2", "a"),
            copy("p3", "b"),
          ],
        };
        // An inline sibling of the edited step holding same-file duplicates of
        // its own: the child definition is rebuilt from disk, so it must come
        // back unchanged whichever level the edit was made at.
        const inner: SubWorkflowStep = {
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps: [copy("p1", "c"), copy("p2", "d")] },
          _runtime: { stepId: "p3" },
        };
        const pending: SubWorkflowStep = {
          type: STEP_TYPES.WORKFLOW,
          _runtime: { stepId: "p2" },
          ...(file
            ? {
                workflow: "pending.ctrlyoke.yaml",
                resolvedWorkflow: {
                  definition: body,
                  sourcePath: path.join(workspace, "pending.ctrlyoke.yaml"),
                  sourceHash: "f".repeat(64),
                  loadedAt: 1,
                },
              }
            : { workflow: body }),
        };
        const wrapper = inlineWrapperStep(
          "wrapper",
          [
            { stepId: "p1", prompt: "running" },
            pending,
            inner,
            { stepId: "p4", prompt: "pending prompt" },
          ],
          { startedAt: 100, childRun: { attempt: 1 } }
        );
        const parent = await createRunParent(workspace, [wrapper], 0);
        const root = await readWorkingFile(parent.runPath);
        const recorded = root.steps![0] as SubWorkflowStep;
        const childPath = [
          {
            segment: childSegmentOfInlineSegment(recorded._runtime!.stepId!),
            attempt: 1,
          },
        ];
        await writeJoinedChildRunFixture({
          stateRoot: workspace,
          workflowKey: parent.workflowKey,
          runRef: parent.runRef,
          child: childPath,
          wrapper: recorded,
          state: EXECUTION_STATES.RUNNING,
          currentIndex: 0,
          runtimeById: { p1: { startedAt: 110 } },
        });
        const child = childAddressOf(
          { workflowKey: parent.workflowKey, runRef: parent.runRef },
          childPath
        ) as ChildRunAddress;
        const { orchestrator, frame } = await openChildFrame(
          workspace,
          child,
          "pending-copy"
        );
        const nested =
          target === "wrapper"
            ? await orchestrator.openInlineProjection(CLIENT, frame, "p2")
            : frame;
        const mutation = inlineMutation(
          nested,
          await rootRevision(workspace, child)
        );
        await orchestrator.prepareDefinitionMutation(mutation, CLIENT);
        await orchestrator.updatePromptInQueue(
          mutation,
          target === "wrapper" ? 0 : 3,
          "renamed",
          {},
          undefined,
          undefined,
          CLIENT
        );
        await orchestrator.whenInlineProjectionsIdle();
        const items = await wrapperItems(workspace, child);
        assert.deepStrictEqual(
          (
            (items[2] as SubWorkflowStep).workflow as {
              steps: SubWorkflowStep[];
            }
          ).steps.map((step) => step.resolvedWorkflow?.sourceHash?.[0]),
          ["c", "d"],
          "an unedited inline sibling keeps its recorded copies"
        );
        if (target === "child")
          assert.strictEqual(
            (items[3] as { prompt?: string }).prompt,
            "renamed"
          );
        const written = items[1] as SubWorkflowStep;
        const writtenBody = file
          ? written.resolvedWorkflow!.definition
          : written.workflow;
        assert.ok(typeof writtenBody !== "string" && "steps" in writtenBody);
        assert.strictEqual(
          (writtenBody.steps![0] as { prompt?: string }).prompt,
          target === "wrapper" ? "renamed" : "unrelated",
          "disk must hold the displayed edit"
        );
        assert.deepStrictEqual(
          (writtenBody.steps!.slice(1) as SubWorkflowStep[]).map(
            (step) => step.resolvedWorkflow?.sourceHash?.[0]
          ),
          ["a", "b"]
        );
      });

  test("a definition frame below a joined child edits its pending wrapper step through the child", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-nested-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    // A pending inline step queued into the finished child.
    await RunContinuationService.appendStepsToRun(
      workspace,
      child,
      [
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps: [script(touchScript("nested.txt"))] },
        } as WorkflowStep,
      ],
      await rootRevision(workspace, child),
      100
    );
    const { orchestrator, frame, messages } = await openChildFrame(
      workspace,
      child,
      "joined-frame-nested"
    );
    const pendingId = (await joinedOf(workspace, child)).steps![1]._runtime!
      .stepId!;
    const nested = await orchestrator.openInlineProjection(
      CLIENT,
      frame,
      pendingId
    );
    const view = inlineViews(messages, CLIENT).at(-1)!;
    assert.strictEqual(view.frames[1].mode, INLINE_FRAME_MODES.DEFINITION);
    assert.strictEqual(
      view.readOnly,
      undefined,
      "the pending body is editable"
    );

    await orchestrator.executeEphemeralPrompt(
      touchScript("nested-follow-up.txt"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(nested, await rootRevision(workspace, child))
    );
    const pending = (await wrapperItems(workspace, child))[1] as {
      workflow: { steps: Array<{ script?: string }> };
    };
    assert.deepStrictEqual(
      pending.workflow.steps.map((step) => step.script),
      [touchScript("nested.txt"), touchScript("nested-follow-up.txt")]
    );
    assert.ok(
      (await joinedOf(workspace, child)).steps![0]._runtime?.completedAt,
      "the step that ran is untouched"
    );
  });

  /** A parent whose only step is a file wrapper over `child.ctrlyoke.json`, run to completion. */
  async function runFileChild(prefix: string) {
    const { workspace, createInstance } = setUpWorkspace(prefix);
    await fs.writeFile(
      path.join(workspace, "child.ctrlyoke.json"),
      // A file child owns its execution keys: it does not inherit the parent's.
      JSON.stringify({
        executionMode: EXECUTION_MODES.HEADLESS,
        steps: [script(touchScript("file-child.txt"))],
      })
    );
    const { parent, execution } = await startParent(workspace, createInstance, {
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });
    await execution;
    return { workspace, child: childOf(parent, 0) };
  }

  /** The recorded copy's items in the root's file wrapper. */
  async function fileSnapshotItems(
    workspace: string,
    address: ChildRunAddress
  ): Promise<Array<Record<string, any>>> {
    const wrapper = (await readRoot(workspace, address)).steps![0] as {
      resolvedWorkflow: { definition: { steps: Array<Record<string, any>> } };
    };
    return wrapper.resolvedWorkflow.definition.steps;
  }

  test("a file child's run-mode frame is editable: Queue commits into the recorded copy, never the file", async () => {
    const { workspace, child } = await runFileChild(
      "ctrlyoke-joined-frame-file-"
    );
    const { orchestrator, frame, messages } = await openChildFrame(
      workspace,
      child,
      "joined-frame-file"
    );
    const view = inlineViews(messages, CLIENT).at(-1)!;
    assert.strictEqual(view.frames[0].mode, INLINE_FRAME_MODES.RUN);
    assert.strictEqual(view.readOnly, undefined, "the frame is editable");
    assert.strictEqual(view.frames[0].fileChild, true);
    assert.strictEqual(
      typeof view.frames[0].loadedAt,
      "number",
      "a file frame carries when its copy was read"
    );
    assert.strictEqual(orchestrator.showsJoinedChildRun(CLIENT), true);

    const fileBefore = await fs.readFile(
      path.join(workspace, "child.ctrlyoke.json"),
      "utf8"
    );
    const revision = await rootRevision(workspace, child);
    await orchestrator.executeEphemeralPrompt(
      touchScript("follow-up.txt"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(frame, revision)
    );
    assert.strictEqual(await rootRevision(workspace, child), revision + 1);
    assert.deepStrictEqual(
      (await fileSnapshotItems(workspace, child)).map((item) => item.script),
      [touchScript("file-child.txt"), touchScript("follow-up.txt")]
    );
    assert.strictEqual(
      await fs.readFile(path.join(workspace, "child.ctrlyoke.json"), "utf8"),
      fileBefore,
      "the file on disk is never written"
    );
    const root = (await readRoot(workspace, child)).steps![0] as {
      workflow: string;
    };
    assert.strictEqual(root.workflow, "child.ctrlyoke.json");
    assert.ok(
      (await joinedOf(workspace, child)).steps![0]._runtime?.completedAt
    );

    await orchestrator.updateWorkingFileProperties(
      inlineMutation(frame, revision + 1),
      { model: "file-child-model" },
      {},
      CLIENT
    );
    const editedWrapper = (await readRoot(workspace, child))
      .steps![0] as SubWorkflowStep;
    assert.strictEqual(
      editedWrapper.resolvedWorkflow?.definition?.model,
      "file-child-model"
    );
    await assert.rejects(
      orchestrator.updateWorkingFileProperties(
        inlineMutation(frame, revision + 2),
        { trustedExternalRoots: ["external"] },
        {},
        CLIENT
      ),
      /locked workflow properties.*trustedExternalRoots/
    );

    // Undo, then redo: the recorded copy follows, the file does not.
    const withAppend = await joinedOf(workspace, child);
    const queued = await rootRevision(workspace, child);
    await orchestrator.syncStepsForUndoRedo(
      inlineMutation(frame, queued),
      withAppend.steps!.slice(0, 1),
      null,
      CLIENT
    );
    assert.deepStrictEqual(
      (await fileSnapshotItems(workspace, child)).map((item) => item.script),
      [touchScript("file-child.txt")]
    );
    assert.strictEqual(await rootRevision(workspace, child), queued + 1);
    await orchestrator.syncStepsForUndoRedo(
      inlineMutation(frame, queued + 1),
      withAppend.steps!,
      null,
      CLIENT
    );
    assert.strictEqual(
      (await fileSnapshotItems(workspace, child)).length,
      2,
      "redo restores the follow-up"
    );
    assert.strictEqual(
      await fs.readFile(path.join(workspace, "child.ctrlyoke.json"), "utf8"),
      fileBefore
    );
  });

  test("a file child's frame Runs a follow-up, Stop stops it and Continue finishes it", async () => {
    const { workspace, child } = await runFileChild(
      "ctrlyoke-joined-frame-file-run-"
    );
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-frame-file-run"
    );
    await orchestrator.executeEphemeralPrompt(
      heldScript("held"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.RUN,
      undefined,
      CLIENT,
      inlineMutation(frame, await rootRevision(workspace, child))
    );
    await waitFor("the follow-up to start", () =>
      exists(path.join(workspace, "held-started"))
    );
    assert.strictEqual((await fileSnapshotItems(workspace, child)).length, 2);
    assert.strictEqual(orchestrator.isBoundToLiveChildRun(CLIENT), true);

    const settingsWrite = await orchestrator.updateWorkingFileProperties(
      inlineMutation(frame, await rootRevision(workspace, child)),
      { model: "live-file-child-model" },
      {},
      CLIENT
    );
    assert.deepStrictEqual(settingsWrite?.previousProperties, {
      model: undefined,
    });
    assert.strictEqual(
      (await joinedOf(workspace, child)).model,
      "live-file-child-model"
    );

    await orchestrator.stopShownChildRun(CLIENT, frame);
    await waitFor(
      "the child to stop",
      async () =>
        (await childState(workspace, child)) === EXECUTION_STATES.STOPPED
    );
    await fs.writeFile(path.join(workspace, "held-go"), "0");
    await orchestrator.continueShownChildRun(
      CLIENT,
      frame,
      await rootRevision(workspace, child)
    );
    await waitFor(
      "the continued child to complete",
      async () =>
        (await childState(workspace, child)) === EXECUTION_STATES.COMPLETED
    );
    assert.ok(await exists(path.join(workspace, "held-done")));
  });

  /**
   * A run whose wrapper (a queue step, or its `finalStep`) holds `runtime` and
   * has one joined child per entry of `children`; resolves to whether the
   * frame opened on `shown` tells the dashboard the parent has continued.
   */
  async function parentContinuedOf(
    inFinalStep: boolean,
    runtime: Record<string, unknown>,
    children: ReadonlyArray<{ segment?: string; attempt: number }>,
    shown: { segment?: string; attempt: number },
    hostId: string
  ): Promise<boolean | undefined> {
    const { workspace } = setUpWorkspace(
      `ctrlyoke-parent-continued-${hostId}-`
    );
    const wrapper = inlineWrapperStep("wrapper", [
      { stepId: "p1", prompt: "p1" },
    ]);
    const parent = await createRunParent(
      workspace,
      inFinalStep ? [{ prompt: "head" } satisfies WorkflowStep] : [wrapper],
      0
    );
    const working = await readWorkingFile(parent.runPath);
    const slot = inFinalStep ? wrapper : working.steps![0];
    const withRuntime = {
      ...slot,
      _runtime: { ...slot._runtime, ...runtime },
    } as WorkflowStep;
    await writeTrustedRunFile(parent.runPath, {
      ...working,
      ...(inFinalStep ? { finalStep: withRuntime } : { steps: [withRuntime] }),
    } as WorkingFile);
    const queueSegment = childSegmentOfInlineSegment(parent.wrapperId);
    const addressOf = (entry: { segment?: string; attempt: number }) => ({
      segment: entry.segment ?? queueSegment,
      attempt: entry.attempt,
    });
    for (const entry of children) {
      await writeJoinedChildRunFixture({
        stateRoot: workspace,
        workflowKey: parent.workflowKey,
        runRef: parent.runRef,
        child: [addressOf(entry)],
        wrapper: slot as SubWorkflowStep,
      });
    }
    const { messages } = await openChildFrame(
      workspace,
      childAddressOf(
        { workflowKey: parent.workflowKey, runRef: parent.runRef },
        [addressOf(shown)]
      ) as ChildRunAddress,
      hostId,
      true
    );
    return inlineViews(messages, CLIENT).at(-1)!.frames[0].parentContinued;
  }

  test("the parent has continued only when the step completed, or records a later attempt or pass", async () => {
    const ended = { startedAt: 110, completedAt: 120 };
    const completed = {
      ...ended,
      terminalStatus: PROMPT_TERMINAL_STATUS.COMPLETED,
      childRun: { attempt: 1 },
    };
    assert.strictEqual(
      await parentContinuedOf(
        false,
        {
          ...ended,
          terminalStatus: PROMPT_TERMINAL_STATUS.SKIPPED,
          childRun: { attempt: 1 },
        },
        [{ attempt: 1 }],
        { attempt: 1 },
        "pc-skipped"
      ),
      true
    );
    const failed = {
      ...ended,
      terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
      childRun: { attempt: 1 },
    };
    assert.strictEqual(
      await parentContinuedOf(
        false,
        completed,
        [{ attempt: 1 }],
        { attempt: 1 },
        "pc-done"
      ),
      true
    );
    assert.strictEqual(
      await parentContinuedOf(
        false,
        failed,
        [{ attempt: 1 }],
        { attempt: 1 },
        "pc-failed"
      ),
      undefined,
      "the child failed and the parent stopped on that step"
    );
    assert.strictEqual(
      await parentContinuedOf(
        false,
        { ...failed, childRun: { attempt: 2 } },
        [{ attempt: 1 }, { attempt: 2 }],
        { attempt: 1 },
        "pc-later-attempt"
      ),
      true,
      "the parent records a later attempt than the one shown"
    );
    const passes = {
      ...failed,
      childRun: undefined,
      childRunsByPass: { "1": { attempt: 1 }, "2": { attempt: 1 } },
    };
    const finalChildren = [
      { segment: "final-1", attempt: 1 },
      { segment: "final-2", attempt: 1 },
    ];
    assert.strictEqual(
      await parentContinuedOf(
        true,
        passes,
        finalChildren,
        finalChildren[0],
        "pc-earlier-pass"
      ),
      true,
      "the parent records a later pass than the one shown"
    );
    assert.strictEqual(
      await parentContinuedOf(
        true,
        passes,
        finalChildren,
        finalChildren[1],
        "pc-latest-pass"
      ),
      undefined,
      "the latest pass failed and the parent stopped on it"
    );
  });

  test("a mutation that does not name the joined frame is refused instead of acting on the bound parent", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-address-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-frame-address"
    );
    const revision = await rootRevision(workspace, child);
    const before = await childFiles(workspace, child);
    const runAddress: WorkflowViewAddress = {
      workflowKey: child.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: child.runRef,
    };
    for (const mutation of [inlineMutation(runAddress, revision), undefined]) {
      await assert.rejects(
        orchestrator.executeEphemeralPrompt(
          touchScript("parent-run.txt"),
          { type: STEP_TYPES.SCRIPT },
          ACTION_TYPES.RUN,
          undefined,
          CLIENT,
          mutation
        ),
        /no longer on screen/
      );
      await assert.rejects(
        orchestrator.deletePromptFromQueue(mutation, [0], CLIENT),
        /no longer on screen/
      );
    }
    const rootPath = WorkflowPaths.runFilePath(
      workspace,
      child.workflowKey,
      child.runRef
    );
    const rootBefore = await fs.readFile(rootPath, "utf8");
    await assert.rejects(
      orchestrator.updateCompletedPromptInQueue(
        inlineMutation(runAddress, revision),
        1,
        "stale",
        {},
        undefined,
        undefined,
        CLIENT
      ),
      /no longer on screen/
    );
    assert.strictEqual(await fs.readFile(rootPath, "utf8"), rootBefore);
    assert.deepStrictEqual(await childFiles(workspace, child), before);
    assert.strictEqual(
      await exists(path.join(workspace, "parent-run.txt")),
      false,
      "nothing ran"
    );
    // The frame's own address still works.
    await orchestrator.executeEphemeralPrompt(
      touchScript("queued.txt"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(frame, revision)
    );
    assert.strictEqual((await wrapperItems(workspace, child)).length, 2);
  });

  test("Run appends and continues the child directly, Stop stops it, and Continue runs the stopped child", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-continue-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-frame-continue"
    );
    await orchestrator.executeEphemeralPrompt(
      heldScript("held"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.RUN,
      undefined,
      CLIENT,
      inlineMutation(frame, await rootRevision(workspace, child))
    );
    await waitFor("the follow-up to start", () =>
      exists(path.join(workspace, "held-started"))
    );
    assert.strictEqual(
      (await wrapperItems(workspace, child)).length,
      2,
      "the follow-up is in the root wrapper"
    );
    assert.strictEqual(
      orchestrator.isBoundToLiveChildRun(CLIENT),
      true,
      "the frame re-binds to the live child, so its Stop reaches it"
    );

    await orchestrator.stopShownChildRun(CLIENT, frame);
    await waitFor(
      "the child to stop",
      async () =>
        (await childState(workspace, child)) === EXECUTION_STATES.STOPPED
    );
    // Continue right away: the host waits for the stopped run to leave its
    // tree lease instead of reading its own lock as an untracked owner.

    await fs.writeFile(path.join(workspace, "held-go"), "0");
    await orchestrator.continueShownChildRun(
      CLIENT,
      frame,
      await rootRevision(workspace, child)
    );
    await waitFor(
      "the continued child to complete",
      async () =>
        (await childState(workspace, child)) === EXECUTION_STATES.COMPLETED
    );
    assert.ok(await exists(path.join(workspace, "held-done")));
  });

  test("a completed child with only a disabled follow-up cannot continue", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-disabled-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-disabled"
    );
    await orchestrator.executeEphemeralPrompt(
      touchScript("disabled.txt"),
      { type: STEP_TYPES.SCRIPT, enabled: false },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(frame, await rootRevision(workspace, child))
    );
    await assert.rejects(
      orchestrator.continueShownChildRun(
        CLIENT,
        frame,
        await rootRevision(workspace, child)
      ),
      /no pending work/
    );
  });

  test("Continue runs the queued follow-up of a completed child, and is refused when none is pending", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-continue-completed-"
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      "joined-frame-continue-completed"
    );
    await assert.rejects(
      orchestrator.continueShownChildRun(
        CLIENT,
        frame,
        await rootRevision(workspace, child)
      ),
      /no pending work/,
      "a completed child with nothing queued has nothing to continue"
    );

    await orchestrator.executeEphemeralPrompt(
      touchScript("queued.txt"),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      inlineMutation(frame, await rootRevision(workspace, child))
    );
    assert.strictEqual(
      await childState(workspace, child),
      EXECUTION_STATES.COMPLETED
    );
    assert.strictEqual(await exists(path.join(workspace, "queued.txt")), false);

    await orchestrator.continueShownChildRun(
      CLIENT,
      frame,
      await rootRevision(workspace, child)
    );
    await waitFor("the queued follow-up to run", () =>
      exists(path.join(workspace, "queued.txt"))
    );
    await waitFor(
      "the continued child to complete again",
      async () =>
        (await childState(workspace, child)) === EXECUTION_STATES.COMPLETED &&
        (await joinedOf(workspace, child)).steps!.every(
          (step) => step._runtime?.completedAt !== undefined
        )
    );
  });

  /** A joined child stopped in the middle of a held follow-up step, its frame open. */
  async function stoppedHeldChild(name: string) {
    const { workspace, createInstance } = setUpWorkspace(
      `ctrlyoke-joined-frame-${name}-`
    );
    const child = await runInlineChild(workspace, createInstance, [
      script(touchScript("first.txt")),
    ]);
    const { orchestrator, frame } = await openChildFrame(
      workspace,
      child,
      `joined-frame-${name}`
    );
    await orchestrator.executeEphemeralPrompt(
      heldScript(name),
      { type: STEP_TYPES.SCRIPT },
      ACTION_TYPES.RUN,
      undefined,
      CLIENT,
      inlineMutation(frame, await rootRevision(workspace, child))
    );
    await waitFor("the follow-up to start", () =>
      exists(path.join(workspace, `${name}-started`))
    );
    await orchestrator.stopShownChildRun(CLIENT, frame);
    await waitFor(
      "the child to stop",
      async () =>
        (await childState(workspace, child)) === EXECUTION_STATES.STOPPED
    );
    await fs.rm(path.join(workspace, `${name}-started`));
    await waitFor(
      "the stopped run to leave its tree lease",
      async () => orchestrator.directContinueCount === 0
    );
    return { workspace, child, orchestrator, frame };
  }

  test("a second Continue refused by the tree lock leaves the first run's settle entry in place", async () => {
    const { workspace, child, orchestrator, frame } =
      await stoppedHeldChild("race");
    const revision = await rootRevision(workspace, child);
    const outcomes = await Promise.allSettled([
      orchestrator.continueShownChildRun(CLIENT, frame, revision),
      orchestrator.continueShownChildRun(CLIENT, frame, revision),
    ]);
    assert.deepStrictEqual(
      outcomes.map((outcome) => outcome.status).sort(),
      ["fulfilled", "rejected"],
      "exactly one Continue runs"
    );
    await waitFor("the continued step to start", () =>
      exists(path.join(workspace, "race-started"))
    );
    assert.strictEqual(
      orchestrator.directContinueCount,
      1,
      "the running continue is still tracked"
    );
    await fs.writeFile(path.join(workspace, "race-go"), "0");
    await waitFor(
      "the run to settle and release its entry",
      async () => orchestrator.directContinueCount === 0
    );
    assert.strictEqual(
      await childState(workspace, child),
      EXECUTION_STATES.COMPLETED
    );
  });

  test("a Stop sent while a direct continue prepares is latched and ends the child before any step runs", async () => {
    const { workspace, child, orchestrator, frame } =
      await stoppedHeldChild("prep");
    let enteredPreparation!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredPreparation = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    orchestrator.beforeDirectContinue = async () => {
      enteredPreparation();
      await held;
    };
    try {
      const revision = await rootRevision(workspace, child);
      const continued = orchestrator.continueShownChildRun(
        CLIENT,
        frame,
        revision
      );
      await entered;
      assert.strictEqual(
        orchestrator.isDirectContinuePreparing(CLIENT),
        true,
        "the router admits the child's Stop while it prepares"
      );
      await orchestrator.stopShownChildRun(CLIENT, frame);
      release();
      await continued;
      await waitFor(
        "the stopped continue to settle",
        async () => orchestrator.directContinueCount === 0
      );
      assert.strictEqual(orchestrator.isDirectContinuePreparing(CLIENT), false);
      assert.strictEqual(
        await exists(path.join(workspace, "prep-started")),
        false,
        "no step ran"
      );
      assert.strictEqual(
        await childState(workspace, child),
        EXECUTION_STATES.STOPPED
      );
    } finally {
      release();
      orchestrator.beforeDirectContinue = undefined;
    }
  });

  test("Stop during the continued child's view refresh is latched", async () => {
    const { workspace, child, orchestrator, frame } =
      await stoppedHeldChild("refresh");
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    orchestrator.republishHook = async () => {
      enter();
      await held;
    };
    try {
      await orchestrator.continueShownChildRun(
        CLIENT,
        frame,
        await rootRevision(workspace, child)
      );
      await entered;
      assert.strictEqual(orchestrator.isDirectContinuePreparing(CLIENT), true);
      await orchestrator.stopShownChildRun(CLIENT, frame);
      release();
      await waitFor(
        "the child to stop after refresh",
        async () => orchestrator.directContinueCount === 0
      );
      assert.strictEqual(
        await childState(workspace, child),
        EXECUTION_STATES.STOPPED
      );
    } finally {
      release();
      orchestrator.republishHook = undefined;
    }
  });

  test("Stop after preparation ends the child before its first step", async () => {
    const { workspace, child, orchestrator, frame } =
      await stoppedHeldChild("after-prepared");
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    orchestrator.afterDirectPrepared = async () => {
      enter();
      await held;
    };
    try {
      await orchestrator.continueShownChildRun(
        CLIENT,
        frame,
        await rootRevision(workspace, child)
      );
      await entered;
      assert.strictEqual(orchestrator.isDirectContinuePreparing(CLIENT), false);
      await orchestrator.stopShownChildRun(CLIENT, frame);
      release();
      await waitFor(
        "the stopped child to settle",
        async () => orchestrator.directContinueCount === 0
      );
      assert.strictEqual(
        await exists(path.join(workspace, "after-prepared-started")),
        false
      );
      assert.strictEqual(
        await childState(workspace, child),
        EXECUTION_STATES.STOPPED
      );
    } finally {
      release();
      orchestrator.afterDirectPrepared = undefined;
    }
  });

  test("while the root executes, Run and Continue are refused before anything is written, and Queue lands", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-root-running-"
    );
    const { parent, execution } = await startParent(workspace, createInstance, {
      steps: [
        {
          type: "workflow",
          workflow: { steps: [script(touchScript("first.txt"))] },
        },
        script(heldScript("root")),
      ],
    });
    try {
      await waitFor("the root's held step", () =>
        exists(path.join(workspace, "root-started"))
      );
      const child = childOf(parent, 0);
      const { orchestrator, frame } = await openChildFrame(
        workspace,
        child,
        "joined-frame-root-running"
      );
      const before = await childFiles(workspace, child);
      await assert.rejects(
        orchestrator.executeEphemeralPrompt(
          "true",
          { type: STEP_TYPES.SCRIPT },
          ACTION_TYPES.RUN,
          undefined,
          CLIENT,
          inlineMutation(frame, await rootRevision(workspace, child))
        ),
        (error: Error) => error.message === PARENT_RUN_RUNNING_MESSAGE
      );
      await assert.rejects(
        orchestrator.continueShownChildRun(
          CLIENT,
          frame,
          await rootRevision(workspace, child)
        ),
        (error: Error) => error.message === PARENT_RUN_RUNNING_MESSAGE
      );
      assert.deepStrictEqual(await childFiles(workspace, child), before);

      await orchestrator.executeEphemeralPrompt(
        touchScript("queued.txt"),
        { type: STEP_TYPES.SCRIPT },
        ACTION_TYPES.QUEUE,
        undefined,
        CLIENT,
        inlineMutation(frame, await rootRevision(workspace, child))
      );
      assert.strictEqual((await wrapperItems(workspace, child)).length, 2);
    } finally {
      await fs.writeFile(path.join(workspace, "root-go"), "0");
      await execution;
    }
    // The running root adopted the queued step rather than writing over it.
    const child = childOf(parent, 0);
    assert.strictEqual((await wrapperItems(workspace, child)).length, 2);
  });
});
