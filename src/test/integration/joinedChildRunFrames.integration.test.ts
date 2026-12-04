import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { ownExecutionOf } from "../../core/orchestration/ChildRunDirectAction";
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
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE,
  EXECUTION_MODES,
  MESSAGE_TYPES,
  STEP_TYPES,
} from "../../types/DashboardConstants";
import type {
  SubWorkflowRuntimeMetadata,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import { childRunAddressOf } from "../../utils/ChildRunIdentity";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  createInlineTestOrchestrator,
  inlineMutation,
  inlineViews,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";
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
    hostId: string
  ): Promise<{
    orchestrator: WorkflowOrchestrator;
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
      fs.readFile(
        WorkflowPaths.runAddressFilePath(workspace, rootOf(address)),
        "utf8"
      ),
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

  test("an edit that would change what ran, or the run's name or properties, is refused and writes nothing", async () => {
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
        { model: "another-model" },
        {},
        CLIENT
      ),
      (error: Error) =>
        error.message === INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE
    );
    await assert.rejects(
      orchestrator.updateWorkflowName(mutation, "Renamed", CLIENT),
      (error: Error) =>
        error.message === INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE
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
      ownExecutionOf(child),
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
      ownExecutionOf(child),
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

  test("a file child's run-mode frame stays read-only", async () => {
    const { workspace, createInstance } = setUpWorkspace(
      "ctrlyoke-joined-frame-file-"
    );
    await fs.writeFile(
      path.join(workspace, "child.ctrlyoke.json"),
      JSON.stringify({ steps: [script(touchScript("file-child.txt"))] })
    );
    const { parent, execution } = await startParent(workspace, createInstance, {
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });
    await execution;
    const child = childOf(parent, 0);
    const { orchestrator, frame, messages } = await openChildFrame(
      workspace,
      child,
      "joined-frame-file"
    );
    const view = inlineViews(messages, CLIENT).at(-1)!;
    assert.strictEqual(view.frames[0].mode, INLINE_FRAME_MODES.RUN);
    assert.strictEqual(
      view.readOnly?.reason,
      INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
    );
    assert.strictEqual(orchestrator.showsJoinedChildRun(CLIENT), false);
    await assert.rejects(
      orchestrator.executeEphemeralPrompt(
        "true",
        { type: STEP_TYPES.SCRIPT },
        ACTION_TYPES.QUEUE,
        undefined,
        CLIENT,
        inlineMutation(frame, 1)
      )
    );
    await assert.rejects(
      orchestrator.continueShownChildRun(CLIENT, frame, 1),
      /no longer on screen/
    );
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
