import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { InlineProjectionCommitError } from "../../core/orchestration/InlineProjectionService";
import { HistoryTrashRepository } from "../../core/orchestration/HistoryTrashRepository";
import type {
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  ACTION_TYPES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_NOTICES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  MESSAGE_TYPES,
  STEP_KEY_FORMAT,
  STEP_STATUS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  createInlineTestOrchestrator,
  createRunParent,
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

async function queueInlinePrompt(
  orchestrator: WorkflowOrchestrator,
  address: InlineAddress,
  revision: number,
  prompt: string
): Promise<void> {
  await orchestrator.executeEphemeralPrompt(
    prompt,
    {},
    ACTION_TYPES.QUEUE,
    undefined,
    CLIENT_A,
    inlineMutation(address, revision)
  );
}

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
    ({ workflowKey, wrapperId, runAddress, runPath } = await createRunParent(
      workspace,
      PARENT_STEPS,
      1
    ));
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

  async function commitAfterReturning(leave: "switch" | "back"): Promise<void> {
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    const instance = (
      orchestrator as any
    ).workflowInstanceRegistry.registerNewInstance(CLIENT_A);
    await instance.loadWorkingFile(runPath);

    const initialRevision = await revision();
    const first = (await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    )) as InlineAddress;
    await queueInlinePrompt(orchestrator, first, initialRevision, "first edit");
    await orchestrator.whenInlineProjectionsIdle();

    if (leave === "switch") {
      orchestrator.leaveInlineProjectionForSwitch(CLIENT_A, (message) =>
        messages.get(CLIENT_A)!.push(message)
      );
    } else {
      await orchestrator.closeInlineProjection(CLIENT_A, 0);
    }
    await orchestrator.loadRunViewForClient(
      runAddress,
      (message) => messages.get(CLIENT_A)!.push(message),
      CLIENT_A
    );

    const currentRevision = await revision();
    const reopened = (await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    )) as InlineAddress;
    await assert.doesNotReject(
      queueInlinePrompt(orchestrator, reopened, currentRevision, "second edit")
    );
    await orchestrator.whenInlineProjectionsIdle();
    assert.strictEqual(await revision(), currentRevision + 1);
    assert.ok(messages.get(CLIENT_A)!.length > 0);
  }

  /** The first commit takes the static run route when no instance owns this run. */
  async function commitAfterReturningFromStaticWrite(): Promise<void> {
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    assert.strictEqual(
      (orchestrator as any).workflowInstanceRegistry.findInstanceForRunAddress(
        runAddress
      ),
      undefined,
      "the initial inline commit must have no resident writer"
    );
    const initialRevision = await revision();
    const first = (await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    )) as InlineAddress;
    await queueInlinePrompt(orchestrator, first, initialRevision, "first edit");
    await orchestrator.whenInlineProjectionsIdle();
    assert.strictEqual(await revision(), initialRevision + 1);
    assert.strictEqual(
      (orchestrator as any).workflowInstanceRegistry.findInstanceForRunAddress(
        runAddress
      ),
      undefined,
      "the static write must leave the run without a resident instance"
    );

    orchestrator.leaveInlineProjectionForSwitch(CLIENT_A, (message) =>
      messages.get(CLIENT_A)!.push(message)
    );
    await (orchestrator as any).runLifecycleService.switchClientToRunAddress(
      runAddress,
      CLIENT_A
    );
    const reloaded = (
      orchestrator as any
    ).workflowInstanceRegistry.findInstanceForLineage(workflowKey);
    assert.ok(
      reloaded,
      "returning to the run should bind/materialize a resident"
    );
    assert.strictEqual(
      reloaded.getQueueState().definitionRevision,
      await revision(),
      "the rebound resident should reflect the disk revision"
    );

    const currentRevision = await revision();
    const reopened = (await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    )) as InlineAddress;
    await assert.doesNotReject(
      queueInlinePrompt(orchestrator, reopened, currentRevision, "second edit")
    );
    await orchestrator.whenInlineProjectionsIdle();
    assert.strictEqual(await revision(), currentRevision + 1);
  }

  /** A different-run resident keeps the lineage addressable while run 1 is written statically. */
  async function commitAfterReturningWithOtherRunResident(): Promise<void> {
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    const otherRun = await readWorkingFile(runPath);
    const repository = new WorkflowLineageRepository();
    const allocation = await repository.allocateRun(workspace, workflowKey);
    otherRun.startedAt = Date.now();
    await writeTrustedRunFile(allocation.stagingRunFilePath, otherRun);
    await new TimelineRecorder().initializeRunAt(
      allocation.stagingRunDir,
      workflowKey,
      allocation.runId,
      otherRun.startedAt,
      "completed",
      otherRun.definitionRevision ?? 1
    );
    await repository.finalizeAllocatedRun(workspace, workflowKey, allocation);
    const otherRunPath = WorkflowPaths.runFilePath(
      workspace,
      workflowKey,
      allocation.runRef
    );
    const resident = (
      orchestrator as any
    ).workflowInstanceRegistry.registerNewInstance(CLIENT_B);
    await resident.loadWorkingFile(otherRunPath);
    assert.notDeepStrictEqual(resident.getRunAddress(), runAddress);
    assert.strictEqual(
      (orchestrator as any).workflowInstanceRegistry.findInstanceForRunAddress(
        runAddress
      ),
      undefined
    );

    const initialRevision = await revision();
    const originalStaticWrite = WorkingFileManager.replaceStepByKeyAtRun;
    let staticWriteCount = 0;
    WorkingFileManager.replaceStepByKeyAtRun = async (...args: any[]) => {
      staticWriteCount++;
      return originalStaticWrite.apply(WorkingFileManager, args as any);
    };
    const first = (await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    )) as InlineAddress;
    try {
      await queueInlinePrompt(
        orchestrator,
        first,
        initialRevision,
        "first edit"
      );
      await orchestrator.whenInlineProjectionsIdle();
    } finally {
      WorkingFileManager.replaceStepByKeyAtRun = originalStaticWrite;
    }
    assert.strictEqual(
      staticWriteCount,
      1,
      "first edit must use the static writer"
    );
    assert.strictEqual(await revision(), initialRevision + 1);

    orchestrator.leaveInlineProjectionForSwitch(CLIENT_A, (message) =>
      messages.get(CLIENT_A)!.push(message)
    );
    await (orchestrator as any).runLifecycleService.switchClientToRunAddress(
      runAddress,
      CLIENT_A
    );
    assert.strictEqual(
      (orchestrator as any).workflowInstanceRegistry.getBoundInstance(CLIENT_A),
      resident,
      "returning should reveal whether lineage binding reuses the other-run resident"
    );
    const currentRevision = await revision();
    const reopened = (await orchestrator.openInlineProjection(
      CLIENT_A,
      runAddress,
      wrapperId
    )) as InlineAddress;
    const session = (orchestrator as any).workflowInstanceRegistry
      .getInlineProjectionRegistry()
      .frames(CLIENT_A)[0].session;
    assert.strictEqual(session.baseRevision, currentRevision);
    assert.strictEqual(
      resident.getQueueState().definitionRevision,
      initialRevision
    );
    assert.strictEqual(currentRevision, initialRevision + 1);
    await queueInlinePrompt(
      orchestrator,
      reopened,
      currentRevision,
      "second edit"
    );
    await orchestrator.whenInlineProjectionsIdle();
    assert.strictEqual(await revision(), currentRevision + 1);
  }

  test.skip("the first inline edit after returning from a switch commits (pending: harness does not recreate the reported resident/disk divergence)", async () => {
    await commitAfterReturning("switch");
  });

  test.skip("the first inline edit after returning through Back commits (pending: harness does not recreate the reported resident/disk divergence)", async () => {
    await commitAfterReturning("back");
  });

  test.skip("a static first inline write stays current after switching back (pending: fixture does not reproduce the reported conflict)", async () => {
    await commitAfterReturningFromStaticWrite();
  });

  test.skip("a static inline write with a real other-run resident commits after returning (pending: the real-run fixture did not reproduce the conflict)", async () => {
    await commitAfterReturningWithOtherRunResident();
  });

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

    // The parent dispatches "Outer" and launches its child, published under
    // the parent run.
    await setWrapperRuntime({ startedAt: 10, childRun: { attempt: 1 } });
    await publishRunWrite();

    const aView = lastView(messages, CLIENT_A);
    assert.strictEqual(
      aView.readOnly?.reason,
      INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
    );
    // Depth 2 freezes with the same reason: the level-1 wrapper decides.
    const bView = lastView(messages, CLIENT_B);
    assert.strictEqual(
      bView.readOnly?.reason,
      INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
    );
    assert.deepStrictEqual(bView.address, b2);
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

      // The launch records the child run on the wrapper; the frame stays
      // read-only for the same reason.
      await instance.promptQueue.persistRuntimeMetadata(1, {
        childRun: { attempt: 1 },
      });
      await publishRunWrite();
      assert.strictEqual(
        lastView(messages, CLIENT_A).readOnly?.reason,
        INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
      );
    } finally {
      await instance.dispose?.();
    }
  });

  test("a wrapper that failed before launching is read-only with the ended-before-launch reason", async () => {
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

  test("a trashed base lineage keeps the inline workflow open, as its parent's view stays under the deleted banner", async () => {
    const messages = viewClientsAs(orchestrator, [
      [CLIENT_A, runAddress],
      [CLIENT_B, runAddress],
    ]);
    const inner = await openTwoLevels(CLIENT_A);
    const viewsBefore = inlineViews(messages, CLIENT_A).length;

    // What REMOVE_WORKFLOW_HISTORY (and every other history delete) does:
    // trash the lineage, then forget its run activity.
    const entry = await new HistoryTrashRepository(workspace).trashLineage(
      workflowKey,
      CLIENT_B
    );
    assert.ok(entry, "the lineage moved to Recently deleted");
    orchestrator.forgetRunActivity(workflowKey);

    // Nothing closes and nothing is sent: the dashboard shows the deleted
    // banner from HISTORY_TRASHED, keyed by the address's workflowKey.
    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), true);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), inner);
    assert.strictEqual(inner.workflowKey, workflowKey);
    assert.strictEqual(inlineViews(messages, CLIENT_A).length, viewsBefore);
    assert.strictEqual(inlineViews(messages, CLIENT_B).length, 0);

    // The delete then clears the bound instance's path, which re-resolves
    // linked viewers: the trashed base cannot be read, and that must not
    // close the stack either (it did, with a notice and a failing reload).
    await publishRunWrite();
    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), true);
    assert.strictEqual(inlineViews(messages, CLIENT_A).length, viewsBefore);
  });

  test("reattaches a resident instance to the restored run file", async () => {
    const instance = (orchestrator as any).buildWorkflowInstance();
    await instance.loadWorkingFile(runPath);
    const entry = await new HistoryTrashRepository(workspace).trashLineage(
      workflowKey,
      CLIENT_A
    );
    assert.ok(entry, "the lineage moved to Recently deleted");
    instance.clearWorkingFilePath();
    const registry = (orchestrator as any).workflowInstanceRegistry;
    registry.getAllRegisteredWorkflows = () => [instance];

    await new HistoryTrashRepository(workspace).restore(entry.id);
    orchestrator.reattachRestoredWorkingFiles([workflowKey]);

    assert.strictEqual(instance.getQueueState().workingFilePath, runPath);
    await instance.dispose?.();
  });

  test("deleting the single run an inline workflow hangs from closes it and returns the client to the run", async () => {
    const messages = viewClientsAs(orchestrator, [[CLIENT_A, runAddress]]);
    await openTwoLevels(CLIENT_A);

    orchestrator.forgetRunActivity(workflowKey, runAddress.runRef);

    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT_A), false);
    assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), runAddress);
    const closed = lastView(messages, CLIENT_A);
    assert.deepStrictEqual(closed.frames, []);
    assert.strictEqual(closed.notice, INLINE_PROJECTION_NOTICES.BASE_REMOVED);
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
