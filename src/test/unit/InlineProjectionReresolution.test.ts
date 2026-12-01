import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { InlineProjectionCommitError } from "../../core/orchestration/InlineProjectionService";
import { HistoryTrashRepository } from "../../core/orchestration/HistoryTrashRepository";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_NOTICES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  MESSAGE_TYPES,
  STEP_KEY_FORMAT,
  STEP_STATUS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  createInlineTestOrchestrator,
  inlineMutation,
  inlineViews,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;
type RunAddress = Extract<WorkflowViewAddress, { kind: "run" }>;

const CLIENT_A = "browser:reresolve-a";
const CLIENT_B = "browser:reresolve-b";
const CLIENT_C = "browser:reresolve-c";
const CLIENT_D = "browser:reresolve-d";

const CHILD_KEY = "outer-child-2026-11-30T10-00-00-000" as WorkflowKey;
const CHILD_RUN = "run-2026-11-30T10-00-00-000Z" as RunRef;
const GRANDCHILD_KEY = "deep-child-2026-11-30T10-00-01-000" as WorkflowKey;
const GRANDCHILD_RUN = "run-2026-11-30T10-00-01-000Z" as RunRef;

/** A plain step, then "Outer" holding a prompt and a nested wrapper, plus a final-step wrapper. */
const PARENT_STEPS: WorkflowStep[] = [
  { prompt: "first" } as WorkflowStep,
  {
    type: "workflow",
    name: "Outer",
    workflow: {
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

suite("Inline projection re-resolution", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let workflowKey: WorkflowKey;
  let wrapperId: string;
  let runAddress: RunAddress;
  let runPath: string;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-reresolve-");
    orchestrator = createInlineTestOrchestrator(workspace, "inline-reresolve");
    const manager = (steps: () => WorkflowStep[], revision = 1) =>
      new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: steps,
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => revision,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Parent",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
    const created = await manager(() => PARENT_STEPS).createWorkingFile(
      "parent",
      structuredClone(PARENT_STEPS),
      workspace,
      "Parent"
    );
    workflowKey = created.workflowKey;
    const draft = await readWorkingFile(created.workingFilePath);
    wrapperId = draft.steps![1]._runtime!.stepId!;
    const promoted = await manager(
      () => draft.steps ?? [],
      draft.definitionRevision ?? 1
    ).promoteToNewRun(workspace, workflowKey, Date.now());
    runAddress = {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: promoted.runRef,
    };
    runPath = promoted.workingFilePath;
  });

  teardown(async () => {
    await orchestrator.whenInlineProjectionsIdle();
    await removeTempDir(workspace);
  });

  async function revision(): Promise<number> {
    return (await readWorkingFile(runPath)).definitionRevision ?? 1;
  }

  function lastView(messages: Map<string, unknown[]>, clientId: string) {
    const views = inlineViews(messages, clientId);
    assert.ok(views.length > 0, `${clientId} received no inline view`);
    return views[views.length - 1];
  }

  function frameCount(clientId: string): number {
    return (orchestrator as any).workflowInstanceRegistry
      .getInlineProjectionRegistry()
      .frames(clientId).length;
  }

  /** Rewrite the parent run's runtime for its wrapper step, as the executor does. */
  async function setWrapperRuntime(
    runtime: Record<string, unknown>
  ): Promise<void> {
    const run = await readWorkingFile(runPath);
    (run.steps![1] as any)._runtime = {
      ...(run.steps![1] as any)._runtime,
      ...runtime,
    };
    await writeTrustedRunFile(runPath, run);
  }

  /** A child run's working file: the outer definition as launched, positional IDs and all. */
  async function writeChildRun(
    nestedRuntime: Record<string, unknown>
  ): Promise<void> {
    const filePath = WorkflowPaths.runFilePath(workspace, CHILD_KEY, CHILD_RUN);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const child = {
      steps: [
        {
          prompt: "inner one",
          _runtime: { stepId: "p1", startedAt: 1, completedAt: 2 },
        },
        {
          type: "workflow",
          workflow: { steps: [{ prompt: "deep one" }] },
          _runtime: { stepId: "p2", ...nestedRuntime },
        },
      ],
      definitionRevision: 1,
    } as unknown as WorkingFile;
    await writeTrustedRunFile(filePath, child);
  }

  /** The executor's revision push after it writes the run (the run-view trigger). */
  async function publishRunWrite(): Promise<void> {
    await (orchestrator as any).publishRunRevisionsToViewers(
      workflowKey,
      runAddress.runRef
    );
    await orchestrator.whenInlineProjectionsIdle();
  }

  async function openTwoLevels(clientId: string): Promise<InlineAddress> {
    const level1 = await orchestrator.openInlineProjection(
      clientId,
      runAddress,
      wrapperId
    );
    return orchestrator.openInlineProjection(clientId, level1, "p2");
  }

  test("the parent dispatching the wrapper turns every frame read-only with the exact child run at depth 1 and 2", async () => {
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const a1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );
    const b2 = await openTwoLevels(CLIENT_B);
    assert.strictEqual(lastView(messages, CLIENT_A).readOnly, undefined);
    const before = await revision();

    // The parent dispatches "Outer" and launches its child; the nested
    // wrapper has not launched a grandchild yet.
    await writeChildRun({});
    await setWrapperRuntime({
      startedAt: 10,
      childWorkflowKey: CHILD_KEY,
      childRunRef: CHILD_RUN,
    });
    await publishRunWrite();

    const aView = lastView(messages, CLIENT_A);
    assert.strictEqual(
      aView.readOnly?.reason,
      INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
    );
    assert.deepStrictEqual(aView.readOnly?.childRun, {
      workflowKey: CHILD_KEY,
      runRef: CHILD_RUN,
    });
    // Depth 2 stops at the first level with no launched run: the child run.
    assert.deepStrictEqual(lastView(messages, CLIENT_B).readOnly?.childRun, {
      workflowKey: CHILD_KEY,
      runRef: CHILD_RUN,
    });

    // The nested wrapper launches its own run: depth 2 now links to it.
    await writeChildRun({
      startedAt: 20,
      childWorkflowKey: GRANDCHILD_KEY,
      childRunRef: GRANDCHILD_RUN,
    });
    await publishRunWrite();
    const bView = lastView(messages, CLIENT_B);
    assert.deepStrictEqual(bView.address, b2);
    assert.deepStrictEqual(bView.readOnly?.childRun, {
      workflowKey: GRANDCHILD_KEY,
      runRef: GRANDCHILD_RUN,
    });
    assert.deepStrictEqual(
      bView.frames.map((frame) => frame.label),
      ["Outer", "Inline workflow: 1 step"]
    );

    // The inline dispatch arm refuses edits, and nothing is written.
    const failuresBefore = (messages.get(CLIENT_A) ?? []).length;
    await assert.rejects(
      orchestrator.updatePromptInQueue(
        inlineMutation(a1, before),
        0,
        "too late",
        {},
        undefined,
        undefined,
        CLIENT_A
      ),
      (error: unknown) =>
        error instanceof InlineProjectionCommitError &&
        error.reason ===
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED
    );
    assert.ok(
      (messages.get(CLIENT_A) ?? [])
        .slice(failuresBefore)
        .some(
          (message: any) =>
            message.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED &&
            message.reason ===
              INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED
        )
    );
    assert.strictEqual(await revision(), before);
    const outer = ((await readWorkingFile(runPath)).steps![1] as any).workflow;
    assert.strictEqual(outer.steps[0].prompt, "inner one");
  });

  test("a resident parent instance's own queue write re-resolves open projections", async () => {
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    await orchestrator.openInlineProjection(CLIENT_A, runAddress, wrapperId);
    // A real instance built by the orchestrator's registry, holding the run.
    const instance = (orchestrator as any).buildWorkflowInstance();
    try {
      await instance.loadWorkingFile(runPath);
      // The executor's dispatch claim: written under the run lock, then the
      // queue's state event, which is what reaches the projection.
      const claim = await instance.promptQueue.claimStepById(
        wrapperId,
        Date.now(),
        workspace
      );
      assert.ok(claim, "the wrapper step was claimed");
      await orchestrator.whenInlineProjectionsIdle();
      const started = lastView(messages, CLIENT_A);
      assert.strictEqual(
        started.readOnly?.reason,
        INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
      );
      // The child is still launching: no run to link yet.
      assert.strictEqual(started.readOnly?.childRun, undefined);

      // The launch records the child run on the wrapper; the next push links it.
      await writeChildRun({});
      await instance.promptQueue.persistRuntimeMetadata(1, {
        childWorkflowKey: CHILD_KEY,
        childRunRef: CHILD_RUN,
      });
      await publishRunWrite();
      assert.deepStrictEqual(lastView(messages, CLIENT_A).readOnly?.childRun, {
        workflowKey: CHILD_KEY,
        runRef: CHILD_RUN,
      });
    } finally {
      await instance.dispose?.();
    }
  });

  test("a wrapper that failed before launching is read-only with no run link", async () => {
    await setWrapperRuntime({
      startedAt: 10,
      completedAt: 11,
      terminalStatus: STEP_STATUS.FAILED,
    });
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    const a1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    );

    const view = lastView(messages, CLIENT_A);
    assert.deepStrictEqual(view.address, a1);
    assert.strictEqual(
      view.readOnly?.reason,
      INLINE_PROJECTION_READ_ONLY_REASONS.ENDED_BEFORE_CHILD_RUN
    );
    assert.strictEqual(view.readOnly?.childRun, undefined);
    // A deeper frame inherits it, and nothing new can be started under it.
    await orchestrator.openInlineProjection(CLIENT_A, a1, "p2");
    assert.strictEqual(
      lastView(messages, CLIENT_A).readOnly?.reason,
      INLINE_PROJECTION_READ_ONLY_REASONS.ENDED_BEFORE_CHILD_RUN
    );
    await orchestrator.closeInlineProjection(CLIENT_A, 1);
    await assert.rejects(
      orchestrator.openPendingInlineProjection(CLIENT_A, a1, {
        wrapperFields: { name: "New" },
        placement: { afterIndex: 0 },
      }),
      (error: unknown) =>
        error instanceof InlineProjectionCommitError &&
        error.reason ===
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED
    );
  });

  test("a trashed base lineage empties the stack and returns the client to the base", async () => {
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    await openTwoLevels(CLIENT_A);

    // What REMOVE_WORKFLOW_HISTORY (and every other history delete) does:
    // trash the lineage, then forget its run activity.
    const entry = await new HistoryTrashRepository(workspace).trashLineage(
      workflowKey,
      CLIENT_B
    );
    assert.ok(entry, "the lineage moved to Recently deleted");
    orchestrator.forgetRunActivity(workflowKey);

    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);
    // Back on the base address, so the existing deleted-workflow handling
    // (keyed by the lineage) applies.
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), runAddress);
    const closed = lastView(messages, CLIENT_A);
    assert.deepStrictEqual(closed.frames, []);
    assert.deepStrictEqual(closed.address, runAddress);
    assert.strictEqual(closed.notice, INLINE_PROJECTION_NOTICES.BASE_REMOVED);
    assert.strictEqual(inlineViews(messages, CLIENT_B).length, 0);
  });

  test("a base run deleted out of process is noticed by the next re-resolution", async () => {
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    await openTwoLevels(CLIENT_A);
    await fs.rm(path.dirname(runPath), { recursive: true, force: true });

    await publishRunWrite();

    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), runAddress);
    assert.strictEqual(
      lastView(messages, CLIENT_A).notice,
      INLINE_PROJECTION_NOTICES.BASE_REMOVED
    );
  });

  test("another client deleting the nested wrapper closes the deeper frame with a notice", async () => {
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const a2 = await openTwoLevels(CLIENT_A);
    const b1 = await orchestrator.openInlineProjection(
      CLIENT_B,
      runAddress,
      wrapperId
    );

    await orchestrator.deletePromptFromQueue(
      inlineMutation(b1, await revision()),
      [1],
      CLIENT_B
    );
    await orchestrator.whenInlineProjectionsIdle();

    assert.strictEqual(frameCount(CLIENT_A), 1);
    const view = lastView(messages, CLIENT_A);
    assert.strictEqual(view.notice, INLINE_PROJECTION_NOTICES.WRAPPER_REMOVED);
    assert.strictEqual(view.frames.length, 1);
    assert.deepStrictEqual(view.address, {
      ...a2,
      inlinePath: [wrapperId],
    });
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), view.address);
    // The surviving frame shows the parent as it is now.
    assert.deepStrictEqual(
      view.definition?.steps?.map((step: any) => step.prompt),
      ["inner one"]
    );
  });

  test("another client reordering ahead of a positional segment closes the deeper frame instead of following it", async () => {
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
      [CLIENT_C, runAddress],
    ]);
    await openTwoLevels(CLIENT_A);
    const b1 = await orchestrator.openInlineProjection(
      CLIENT_B,
      runAddress,
      wrapperId
    );
    // C sits on the level-1 frame only: a reorder inside it is an ordinary edit.
    await orchestrator.openInlineProjection(CLIENT_C, runAddress, wrapperId);

    // B moves the nested wrapper ahead of the prompt: "p2" now names the prompt.
    await orchestrator.reorderPendingPrompts(
      inlineMutation(b1, await revision()),
      [1, 0],
      CLIENT_B
    );
    await orchestrator.whenInlineProjectionsIdle();
    const outer = ((await readWorkingFile(runPath)).steps![1] as any).workflow;
    assert.strictEqual(outer.steps[0].type, "workflow");

    assert.strictEqual(frameCount(CLIENT_A), 1);
    assert.strictEqual(
      lastView(messages, CLIENT_A).notice,
      INLINE_PROJECTION_NOTICES.WRAPPER_MOVED
    );
    assert.strictEqual(frameCount(CLIENT_C), 1);
    const cView = lastView(messages, CLIENT_C);
    assert.strictEqual(cView.notice, undefined);
    assert.strictEqual(
      cView.definition?.steps?.map((step: any) => step.prompt)[1],
      "inner one"
    );
  });

  test("an insert after the open segment does not move it", async () => {
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const a2 = await openTwoLevels(CLIENT_A);
    const b1 = await orchestrator.openInlineProjection(
      CLIENT_B,
      runAddress,
      wrapperId
    );
    await orchestrator.insertWorkflowStepAfterIndex(
      inlineMutation(b1, await revision()),
      1,
      { prompt: "appended" } as WorkflowStep,
      CLIENT_B
    );
    await orchestrator.whenInlineProjectionsIdle();

    assert.strictEqual(frameCount(CLIENT_A), 2);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), a2);
    assert.ok(
      inlineViews(messages, CLIENT_A).every((view) => view.notice === undefined)
    );
  });

  test("publishes reach only clients whose address is the stack's innermost frame", async () => {
    const draftKey = "unrelated-2026-11-30T10-00-02-000" as WorkflowKey;
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
      [CLIENT_C, runAddress],
      [CLIENT_D, { workflowKey: draftKey, kind: "draft" }],
    ]);
    const replies: unknown[] = [];
    const a1 = await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId,
      (message) => replies.push(message)
    );
    // The opening reply goes through the request's own channel, not the sink.
    assert.strictEqual(inlineViews(messages, CLIENT_A).length, 0);
    assert.deepStrictEqual((replies[0] as any).address, a1);
    // C views the same base, at another depth of the same wrapper.
    await openTwoLevels(CLIENT_C);
    const cViewsBefore = inlineViews(messages, CLIENT_C).length;

    await orchestrator.updatePromptInQueue(
      inlineMutation(a1, await revision()),
      0,
      "edited by A",
      {},
      undefined,
      undefined,
      CLIENT_A
    );
    await orchestrator.whenInlineProjectionsIdle();

    // A, the committer, is sent its new snapshot.
    assert.strictEqual(
      lastView(messages, CLIENT_A).definition?.steps?.map(
        (step: any) => step.prompt
      )[0],
      "edited by A"
    );
    // B views the base run itself and D another workflow: no inline views.
    assert.strictEqual(inlineViews(messages, CLIENT_B).length, 0);
    assert.strictEqual(inlineViews(messages, CLIENT_D).length, 0);
    // C's nested definition did not change; it is sent only the base's new
    // revision, under its own address.
    const cViews = inlineViews(messages, CLIENT_C);
    assert.strictEqual(cViews.length, cViewsBefore + 1);
    const cView = cViews[cViews.length - 1];
    assert.deepStrictEqual(
      cView.address?.kind,
      WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    );
    assert.strictEqual(cView.definitionRevision, await revision());
    assert.strictEqual(
      cView.definition?.steps?.map((step: any) => step.prompt)[0],
      "deep one"
    );
    const cViewCount = cViews.length;

    // A client that moved off its stack is never published to again.
    (orchestrator as any).workflowInstanceRegistry.setViewAddress(
      CLIENT_C,
      runAddress
    );
    await orchestrator.updatePromptInQueue(
      inlineMutation(a1, await revision()),
      0,
      "edited again",
      {},
      undefined,
      undefined,
      CLIENT_A
    );
    await orchestrator.whenInlineProjectionsIdle();
    assert.strictEqual(inlineViews(messages, CLIENT_C).length, cViewCount);
  });

  test("clients sharing a wrapper refresh independently and survive another client leaving", async () => {
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
      [CLIENT_C, runAddress],
      [CLIENT_D, runAddress],
    ]);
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
    const c2 = await openTwoLevels(CLIENT_C);
    const bBefore = inlineViews(messages, CLIENT_B).length;
    const dBefore = inlineViews(messages, CLIENT_D).length;

    await orchestrator.updatePromptInQueue(
      inlineMutation(a1, await revision()),
      0,
      "shared edit",
      {},
      undefined,
      undefined,
      CLIENT_A
    );
    await orchestrator.whenInlineProjectionsIdle();
    assert.strictEqual(inlineViews(messages, CLIENT_B).length, bBefore + 1);
    assert.deepStrictEqual(lastView(messages, CLIENT_B).address, b1);
    assert.strictEqual(
      (lastView(messages, CLIENT_B).definition?.steps?.[0] as any).prompt,
      "shared edit"
    );
    assert.deepStrictEqual(lastView(messages, CLIENT_C).address, c2);
    assert.strictEqual(inlineViews(messages, CLIENT_D).length, dBefore);

    await orchestrator.closeInlineProjection(CLIENT_C, 1);
    assert.strictEqual(frameCount(CLIENT_C), 1);
    assert.strictEqual(frameCount(CLIENT_A), 1);
    assert.strictEqual(frameCount(CLIENT_B), 1);
    orchestrator.unregisterClient(CLIENT_A);
    assert.strictEqual(frameCount(CLIENT_A), 0);
    assert.strictEqual(frameCount(CLIENT_B), 1);
    assert.strictEqual(frameCount(CLIENT_C), 1);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_B), b1);
  });

  test("closing republishes the surviving frame, and closing the last returns the client to the base", async () => {
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    const a2 = await openTwoLevels(CLIENT_A);
    assert.deepStrictEqual(lastView(messages, CLIENT_A).address, a2);
    assert.deepStrictEqual(
      lastView(messages, CLIENT_A).frames.map((frame) => frame.summary),
      ["Inline workflow: 2 steps", "Inline workflow: 1 step"]
    );

    await orchestrator.closeInlineProjection(CLIENT_A, 1);
    const back = lastView(messages, CLIENT_A);
    assert.strictEqual(back.frames.length, 1);
    assert.strictEqual(back.definitionRevision, await revision());

    await orchestrator.closeInlineProjection(CLIENT_A, 0);
    const left = lastView(messages, CLIENT_A);
    assert.deepStrictEqual(left.frames, []);
    assert.deepStrictEqual(left.address, runAddress);
  });

  test("a lineage view refresh leaves projection viewers to re-resolve instead of reloading them as run views", async () => {
    viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const a2 = await openTwoLevels(CLIENT_A);
    const loaded: Array<[string, WorkflowViewAddress]> = [];
    (orchestrator as any).runViewPublisher.loadRunViewForClient = async (
      address: WorkflowViewAddress,
      _send: unknown,
      clientId: string
    ) => {
      loaded.push([clientId, address]);
    };
    (
      orchestrator as any
    ).runViewPublisher.pushRunSummariesRefreshIfNotAlreadyViewing = async () =>
      undefined;

    await orchestrator.refreshRunViewsForLineages(
      [workflowKey],
      () => undefined,
      CLIENT_B
    );

    assert.deepStrictEqual(loaded, [[CLIENT_B, runAddress]]);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), a2);
    assert.strictEqual(frameCount(CLIENT_A), 2);
  });

  test("a final-step wrapper is labelled as the step list shows it", async () => {
    const run = await readWorkingFile(runPath);
    run.finalStep = {
      type: "workflow",
      workflow: { prompt: "wrap up" },
    } as WorkflowStep;
    await writeTrustedRunFile(runPath, run);
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      STEP_KEY_FORMAT.FINAL_STEP
    );
    assert.deepStrictEqual(
      lastView(messages, CLIENT_A).frames.map((frame) => frame.label),
      ["wrap up"]
    );
  });
});
