import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import type {
  WorkflowKey,
  WorkflowStep,
  SubWorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  INLINE_FILE_CHILD_NOT_RUN_MESSAGE,
  INLINE_FRAME_MODES,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { writeChildRunFixture } from "../helpers/childRunTree";
import {
  createInlineTestOrchestrator,
  createRunParent,
  inlineViews,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const CLIENT = "browser:run-mode";

const STEPS: WorkflowStep[] = [
  { prompt: "first" } as WorkflowStep,
  {
    type: "workflow",
    name: "Wrapper",
    workflow: { name: "Inline", steps: [{ prompt: "inner" }] },
  } as WorkflowStep,
  { type: "workflow", workflow: "child.ctrlyoke.yaml" } as WorkflowStep,
];

suite("InlineProjectionService run-mode frames", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let workflowKey: WorkflowKey;
  let wrapperId: string;
  let runAddress: Extract<WorkflowViewAddress, { kind: "run" }>;
  let runPath: string;
  let runRef: Extract<WorkflowViewAddress, { kind: "run" }>["runRef"];
  let messages: Map<string, any[]>;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-run-mode-");
    ({ workflowKey, wrapperId, runAddress, runPath, runRef } =
      await createRunParent(workspace, STEPS, 1));
    orchestrator = createInlineTestOrchestrator(workspace, "run-mode-host");
    messages = viewClientsAs(orchestrator, [[CLIENT, runAddress]]);
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  /** Records `childRun` on the wrapper, as a launch does. */
  async function markLaunched(attempt = 1): Promise<void> {
    const run = await readWorkingFile(runPath);
    const step = run.steps![1] as any;
    step._runtime = { ...step._runtime, childRun: { attempt } };
    await writeTrustedRunFile(runPath, run);
  }

  async function writeChild(attempt = 1): Promise<void> {
    await writeChildRunFixture({
      stateRoot: workspace,
      workflowKey,
      runRef,
      child: [{ segment: childSegmentOfInlineSegment(wrapperId), attempt }],
      commands: ["child-only command"],
    });
  }

  test("a wrapper that never ran opens in definition mode", async () => {
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    const views = inlineViews(messages, CLIENT);
    assert.strictEqual(
      views.at(-1)!.frames[0].mode,
      INLINE_FRAME_MODES.DEFINITION
    );
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.DEFINITION
    );
  });

  test("the view's root crumb names the workflow and its run", async () => {
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    const label = inlineViews(messages, CLIENT).at(-1)!.baseLabel;
    assert.match(label ?? "", / — Run \d+$/);
  });

  test("a started wrapper opens in run mode with its attempts, read-only", async () => {
    await markLaunched();
    await writeChild();
    const address = await orchestrator.openInlineProjection(
      CLIENT,
      runAddress,
      wrapperId
    );
    const frame = inlineViews(messages, CLIENT).at(-1)!.frames[0];
    assert.strictEqual(frame.mode, INLINE_FRAME_MODES.RUN);
    assert.deepStrictEqual(frame.attempts, [1]);
    assert.strictEqual(frame.selection?.attempt, 1);
    assert.strictEqual(address.levels?.[0]?.attempt ?? 1, 1);
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.RUN
    );
    const shown = orchestrator.getShownChildRunAddress(CLIENT);
    assert.strictEqual(shown?.runRef, runRef);
    assert.strictEqual(shown?.child.length, 1);
    // The child's own run view reached the client under the INLINE address.
    const loaded = messages
      .get(CLIENT)!
      .filter((message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED);
    assert.strictEqual(
      loaded.at(-1).address.kind,
      WORKFLOW_VIEW_ADDRESS_KIND.INLINE
    );
    assert.ok(
      JSON.stringify(loaded.at(-1).history).includes("child-only command")
    );
    assert.ok(inlineViews(messages, CLIENT).at(-1)!.readOnly);
    // The banner reads the child's own summary, not the lineage's list entry.
    assert.ok(loaded.at(-1).shownRunSummary);
    assert.strictEqual(loaded.at(-1).shownRunSummary.runRef, runRef);
    assert.ok(loaded.at(-1).shownRunSummary.runDirectory.includes("children"));
  });

  suite("stopping the live child a frame shows", () => {
    class FakeRoot {
      stopped: unknown[] = [];
      stopWholeRun = 0;
      result = true;
      async stopChild(path: unknown): Promise<boolean> {
        this.stopped.push(path);
        return this.result;
      }
      async stop(): Promise<void> {
        this.stopWholeRun++;
      }
    }
    let root: FakeRoot;
    const childInstance = { id: "child-instance" };

    async function openLive(bound: boolean): Promise<WorkflowViewAddress> {
      await markLaunched();
      await writeChild();
      const address = await orchestrator.openInlineProjection(
        CLIENT,
        runAddress,
        wrapperId
      );
      const internal = orchestrator as any;
      internal.workflowInstanceRegistry.findInstanceForRunAddress = (target: {
        child?: unknown;
      }) => (target.child ? childInstance : root);
      internal.getBoundInstance = () =>
        bound ? childInstance : { id: "root-instance" };
      return address;
    }

    setup(() => {
      root = new FakeRoot();
    });

    test("stops that child through the root with the child path, not the parent", async () => {
      const address = await openLive(true);
      await orchestrator.stopShownChildRun(CLIENT, address as any);
      assert.deepStrictEqual(root.stopped, [
        [{ segment: childSegmentOfInlineSegment(wrapperId), attempt: 1 }],
      ]);
      assert.strictEqual(root.stopWholeRun, 0);
    });

    test("is refused unless this client is bound to the live child", async () => {
      const address = await openLive(false);
      await assert.rejects(
        orchestrator.stopShownChildRun(CLIENT, address as any),
        /not running in this window/
      );
      assert.deepStrictEqual(root.stopped, []);
    });

    test("is refused for an address that is not the frame on screen", async () => {
      const address = (await openLive(true)) as any;
      await assert.rejects(
        orchestrator.stopShownChildRun(CLIENT, {
          ...address,
          levels: [{ attempt: 2 }],
        }),
        /no longer on screen/
      );
      // Leaving the frame rebinds the client for real: drop the stubs first.
      delete (orchestrator as any).getBoundInstance;
      delete (orchestrator as any).workflowInstanceRegistry
        .findInstanceForRunAddress;
      await orchestrator.closeInlineProjection(CLIENT, 0);
      await assert.rejects(
        orchestrator.stopShownChildRun(CLIENT, address),
        /no longer on screen/
      );
      assert.deepStrictEqual(root.stopped, []);
    });

    test("reports a child that already settled", async () => {
      const address = await openLive(true);
      root.result = false;
      await assert.rejects(
        orchestrator.stopShownChildRun(CLIENT, address as any),
        /no longer running/
      );
    });
  });

  test("a definition frame becomes a run-mode frame once its wrapper launches", async () => {
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.DEFINITION
    );
    await markLaunched();
    await writeChild();
    (orchestrator as any).refreshInlineProjections({ workflowKey, runRef });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.RUN
    );
  });

  test("an unrun file step without a recorded copy is refused with the not-run message", async () => {
    await assert.rejects(
      orchestrator.openInlineProjection(
        CLIENT,
        runAddress,
        (await readWorkingFile(runPath)).steps![2]._runtime!.stepId!
      ),
      (error: unknown) => {
        assert.ok(
          String((error as Error).message).includes(
            INLINE_FILE_CHILD_NOT_RUN_MESSAGE
          )
        );
        return true;
      }
    );
  });

  test("an unrun file step with a recorded copy opens in definition mode", async () => {
    const run = await readWorkingFile(runPath);
    (run.steps![2] as SubWorkflowStep).resolvedWorkflow = {
      definition: { steps: [{ prompt: "snapshot" }] },
      sourcePath: runPath,
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    };
    await writeTrustedRunFile(runPath, run);
    const address = await orchestrator.openInlineProjection(
      CLIENT,
      runAddress,
      (await readWorkingFile(runPath)).steps![2]._runtime!.stepId!
    );
    assert.strictEqual(address.inlinePath.length, 1);
  });

  for (const recorded of [false, true])
    test(`a file-backed step that has run stays a file child (snapshot=${recorded})`, async () => {
      const run = await readWorkingFile(runPath);
      const fileStep = run.steps![2] as SubWorkflowStep;
      if (recorded)
        fileStep.resolvedWorkflow = {
          definition: { steps: [{ prompt: "snapshot" }] },
          sourcePath: runPath,
          sourceHash: "a".repeat(64),
          loadedAt: 1,
        };
      fileStep._runtime = { ...fileStep._runtime, childRun: { attempt: 1 } };
      await writeTrustedRunFile(runPath, run);
      await writeChildRunFixture({
        stateRoot: workspace,
        workflowKey,
        runRef,
        child: [
          {
            segment: childSegmentOfInlineSegment(fileStep._runtime!.stepId!),
            attempt: 1,
          },
        ],
        commands: ["file child command"],
      });

      await orchestrator.openInlineProjection(
        CLIENT,
        runAddress,
        fileStep._runtime!.stepId!
      );

      (orchestrator as any).refreshInlineProjections({ workflowKey, runRef });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const frame = inlineViews(messages, CLIENT).at(-1)!.frames[0];
      assert.strictEqual(frame.mode, INLINE_FRAME_MODES.RUN);
      assert.strictEqual(frame.fileChild, true);
      assert.strictEqual(
        frame.fileCopy,
        recorded ? true : undefined,
        "only a level with a recorded copy carries fileCopy"
      );
    });

  test("a recorded file frame keeps fileCopy when the source check throws", async () => {
    const run = await readWorkingFile(runPath);
    const fileStep = run.steps![2] as SubWorkflowStep;
    fileStep.resolvedWorkflow = {
      definition: { steps: [{ prompt: "snapshot" }] },
      sourcePath: runPath,
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    };
    await writeTrustedRunFile(runPath, run);
    (orchestrator as any).inlineProjectionService.sourceCheck = {
      check: async () => {
        throw new Error("check unavailable");
      },
    };
    await orchestrator.openInlineProjection(
      CLIENT,
      runAddress,
      fileStep._runtime!.stepId!
    );
    const frame = inlineViews(messages, CLIENT).at(-1)!.frames[0];
    assert.strictEqual(frame.fileCopy, true);
    assert.strictEqual(frame.sourcePath, undefined);
    assert.strictEqual(frame.sourceState, undefined);
  });

  test("an inline wrapper's run-mode frame is not a file child", async () => {
    await markLaunched();
    await writeChild();
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    const frame = inlineViews(messages, CLIENT).at(-1)!.frames[0];
    assert.strictEqual(frame.mode, INLINE_FRAME_MODES.RUN);
    assert.strictEqual(frame.fileChild, undefined);
  });

  test("OPEN_INLINE_ADDRESS with a child run opens the chain in run mode", async () => {
    await markLaunched();
    await writeChild();
    await orchestrator.openInlineAddress(CLIENT, {
      child: {
        workflowKey,
        runRef,
        child: [
          { segment: childSegmentOfInlineSegment(wrapperId), attempt: 1 },
        ],
      },
    });
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.RUN
    );
  });

  test("OPEN_INLINE_ADDRESS needs exactly one of address or child", async () => {
    await assert.rejects(orchestrator.openInlineAddress(CLIENT, {}));
  });

  test("closing a run-mode frame leaves the child run", async () => {
    await markLaunched();
    await writeChild();
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    await orchestrator.closeInlineProjection(CLIENT, 0);
    assert.strictEqual(orchestrator.getShownChildRunAddress(CLIENT), undefined);
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      undefined
    );
  });
  test("disconnect and switching release child run state and watches", async () => {
    await markLaunched();
    await writeChild();
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    const internal = orchestrator as any;
    const publisher = internal.runViewPublisherInstance;
    const coordinator = internal.externalRunWatchCoordinator;
    assert.ok(publisher.shownRuns.has(CLIENT));
    assert.ok(coordinator.shownChildRunWatches.has(CLIENT));
    orchestrator.leaveInlineProjectionForSwitch(CLIENT, () => {});
    assert.ok(!publisher.shownRuns.has(CLIENT));
    assert.ok(!publisher.childViewClients.has(CLIENT));
    assert.ok(!coordinator.shownChildRunWatches.has(CLIENT));
    await orchestrator.loadRunViewForClient(runAddress, () => {}, CLIENT);
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    orchestrator.unregisterClient(CLIENT);
    assert.ok(!publisher.shownRuns.has(CLIENT));
    assert.ok(!publisher.childViewClients.has(CLIENT));
    assert.ok(!coordinator.shownChildRunWatches.has(CLIENT));
  });

  /** Leaves the client in a run-mode frame whose child no live instance serves. */
  async function showPlaceholderChild(): Promise<void> {
    await orchestrator.loadRunViewForClient(runAddress, () => {}, CLIENT);
    await markLaunched();
    await writeChild();
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.RUN
    );
  }

  test("leaving a placeholder-bound child for a run replays the root's terminals", async () => {
    await showPlaceholderChild();
    const replayed: string[] = [];
    const publisher = (orchestrator as any).runViewPublisher;
    publisher.host.replayTerminalSessionsTo = (workflowId: string) =>
      replayed.push(workflowId);
    await orchestrator.loadRunViewForClient(runAddress, () => {}, CLIENT);
    assert.strictEqual(replayed.length, 1);
    assert.ok(!publisher.childViewClients.has(CLIENT));
    assert.ok(!publisher.shownRuns.has(CLIENT));
  });

  test("a refused navigation leaves the child view and its state in place", async () => {
    await showPlaceholderChild();
    const internal = orchestrator as any;
    const publisher = internal.runViewPublisher;
    await assert.rejects(
      orchestrator.loadRunViewForClient(
        {
          ...runAddress,
          runRef: "run-2000-01-01T00-00-00-000Z" as typeof runRef,
        },
        () => {},
        CLIENT
      )
    );
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.RUN
    );
    assert.ok(publisher.shownRuns.has(CLIENT));
    assert.ok(publisher.childViewClients.has(CLIENT));
    assert.ok(
      internal.externalRunWatchCoordinator.shownChildRunWatches.has(CLIENT)
    );
  });

  test("a run-mode load finishing during a run-view navigation is voided", async () => {
    await showPlaceholderChild();
    const publisher = (orchestrator as any).runViewPublisher;
    const shownAddress = (orchestrator as any).getViewAddress(CLIENT);
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const read = publisher.readAddressedRunView.bind(publisher);
    publisher.readAddressedRunView = async (...args: unknown[]) => {
      const view = await read(...args);
      await gate;
      return view;
    };
    const shown = publisher.shownRuns.get(CLIENT).runAddress;
    const inFlight = publisher.loadShownRunViewForClient(
      shownAddress,
      shown,
      () => {},
      CLIENT
    );
    // The navigation's own availability check is the window between the
    // orchestrator's unwatch and the publisher's release.
    const assertAvailable = publisher.assertRunAvailable.bind(publisher);
    let checks = 0;
    publisher.assertRunAvailable = async (...args: unknown[]) => {
      // The first check is the orchestrator's refusal gate; the second is the
      // publisher's own, after the orchestrator voided and unwatched.
      if (++checks === 2) {
        openGate();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return assertAvailable(...args);
    };
    await orchestrator.loadRunViewForClient(runAddress, () => {}, CLIENT);
    assert.strictEqual(await inFlight, false);
    assert.ok(!publisher.shownRuns.has(CLIENT));
  });

  test("switching workflows forgets the child view without rebinding the base", async () => {
    await showPlaceholderChild();
    const publisher = (orchestrator as any).runViewPublisher;
    const touched: string[] = [];
    publisher.leaveShownRunView = async () => touched.push("leaveShownRunView");
    publisher.host.replayTerminalSessionsTo = () => touched.push("replay");
    publisher.host.loadFreshInstanceAndReplay = async () =>
      touched.push("loadFresh");
    orchestrator.leaveInlineProjectionForSwitch(CLIENT, () => {});
    assert.deepStrictEqual(touched, []);
    assert.ok(!publisher.shownRuns.has(CLIENT));
    assert.ok(!publisher.childViewClients.has(CLIENT));
  });

  test("a client that disconnects while its child view loads keeps no state or watch", async () => {
    await markLaunched();
    await writeChild();
    const internal = orchestrator as any;
    const publisher = internal.runViewPublisher;
    const read = publisher.readAddressedRunView.bind(publisher);
    publisher.readAddressedRunView = async (...args: unknown[]) => {
      const view = await read(...args);
      orchestrator.unregisterClient(CLIENT);
      return view;
    };
    await orchestrator
      .openInlineProjection(CLIENT, runAddress, wrapperId)
      .catch(() => undefined);
    assert.ok(!publisher.shownRuns.has(CLIENT));
    assert.ok(!publisher.childViewClients.has(CLIENT));
    assert.ok(
      !internal.externalRunWatchCoordinator.shownChildRunWatches.has(CLIENT)
    );
  });

  test("a watch refresh with a missing sink does not throw", async () => {
    await markLaunched();
    await writeChild();
    await orchestrator.openInlineProjection(CLIENT, runAddress, wrapperId);
    const internal = orchestrator as any;
    const coordinator = internal.externalRunWatchCoordinator;
    let callback: (() => void) | undefined;
    coordinator.unwatchShownChildRun(CLIENT);
    coordinator.watchShownChildRun = (
      _client: string,
      _dir: string,
      onChange: () => void
    ) => {
      callback = onChange;
    };
    internal.watchShownChildRun(
      CLIENT,
      orchestrator.getShownChildRunAddress(CLIENT)
    );
    internal.viewMessageSinks.delete(CLIENT);
    assert.doesNotThrow(() => callback!());
    await new Promise((resolve) => setImmediate(resolve));
  });
});

void EXECUTION_STATES;
