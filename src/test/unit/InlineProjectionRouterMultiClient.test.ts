import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import { DashboardMessageRouter } from "../../ui/DashboardMessageRouter";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type {
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_NOTICES,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  createInlineTestOrchestrator,
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;
type RunAddress = Extract<WorkflowViewAddress, { kind: "run" }>;

const CLIENT_A = "browser:router-a";
const CLIENT_B = "browser:router-b";
const CLIENT_C = "browser:router-c";

/** A plain step, then "Outer" holding a prompt and a nested wrapper. */
const PARENT_STEPS: WorkflowStep[] = [
  { prompt: "first" } as WorkflowStep,
  {
    type: "workflow",
    name: "Outer",
    workflow: {
      steps: [
        { prompt: "inner one" },
        { type: "workflow", workflow: { steps: [{ prompt: "deep one" }] } },
      ],
    },
  } as WorkflowStep,
];

/**
 * Router-level multi-client scenarios for inline projections: real
 * `DashboardMessageRouter` and `WorkflowOrchestrator` on a temp workspace,
 * with each client's messages captured through its own `postMessage`.
 */
suite("Inline projections through the dashboard router", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let router: DashboardMessageRouter;
  let workflowKey: WorkflowKey;
  let wrapperId: string;
  let runAddress: RunAddress;
  let runPath: string;
  let received: Map<string, any[]>;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-router-");
    orchestrator = createInlineTestOrchestrator(workspace, "inline-router");
    ({ workflowKey, wrapperId, runAddress, runPath } = await createRunParent(
      workspace,
      PARENT_STEPS,
      1
    ));
    received = new Map();
    router = new DashboardMessageRouter(
      () => undefined,
      {
        sendInitialState: async () => undefined,
        sendWorkflowPropertiesToSettings: async () => undefined,
        sendStartupComplete: () => undefined,
      } as any,
      {} as any,
      () => orchestrator,
      {} as any,
      { handleClearWorkflow: async () => undefined } as any
    );
  });

  teardown(async () => {
    await orchestrator.whenInlineProjectionsIdle();
    await removeTempDir(workspace);
  });

  function inbox(clientId: string): any[] {
    let messages = received.get(clientId);
    if (!messages) {
      messages = [];
      received.set(clientId, messages);
    }
    return messages;
  }

  /** Send one client message through the router, as the hosted server does. */
  function send(clientId: string, message: unknown): Promise<void> {
    return router.route(message, {
      clientTag: clientId,
      postMessage: (reply: unknown) => inbox(clientId).push(reply),
    });
  }

  function ready(
    clientId: string,
    preferredViewAddress: WorkflowViewAddress
  ): Promise<void> {
    return send(clientId, {
      type: MESSAGE_TYPES.READY,
      preferredViewAddress,
      pageLoadId: `${clientId}:${Math.random()}`,
    });
  }

  function views(clientId: string): any[] {
    return inbox(clientId).filter(
      (m) => m.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW
    );
  }

  function frames(clientId: string): number {
    return (orchestrator as any).workflowInstanceRegistry
      .getInlineProjectionRegistry()
      .frames(clientId).length;
  }

  async function waitFor(
    condition: () => boolean | Promise<boolean>,
    what: string
  ): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for ${what}`);
  }

  async function definitionRevision(): Promise<number> {
    return (await readWorkingFile(runPath)).definitionRevision ?? 1;
  }

  function inlineAt(...inlinePath: string[]): InlineAddress {
    return {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: runAddress,
      inlinePath,
    };
  }

  /** A router-shaped definition edit of one step of the projection `address`. */
  function updatePrompt(
    address: InlineAddress,
    revision: number,
    text: string,
    index = 0
  ) {
    return {
      type: MESSAGE_TYPES.UPDATE_PROMPT,
      index,
      text,
      mutation: {
        address,
        expectedDefinitionRevision: revision,
        expectedDescriptorRevision: 1,
      },
    };
  }

  suite("READY restore", () => {
    test("reopens a depth-2 committed chain for a client arriving with only its READY", async () => {
      const chain = inlineAt(wrapperId, "p2");

      await ready(CLIENT_A, chain);

      assert.deepStrictEqual(
        views(CLIENT_A).map((view) => view.frames.length),
        [1, 2]
      );
      assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), chain);
      assert.strictEqual(frames(CLIENT_A), 2);
      assert.deepStrictEqual(
        views(CLIENT_A)[1].definition.steps.map((step: any) => step.prompt),
        ["deep one"]
      );
    });

    test("a reload whose old socket is still registered replaces the chain instead of stacking on it", async () => {
      // Stable client ids: the reloaded tab's READY arrives before (or without)
      // the stale socket's disconnect, so the old frames are still registered.
      const chain = inlineAt(wrapperId, "p2");
      await ready(CLIENT_A, chain);
      assert.strictEqual(frames(CLIENT_A), 2);

      await ready(CLIENT_A, chain);

      assert.strictEqual(frames(CLIENT_A), 2);
      assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), chain);
      const last = views(CLIENT_A).pop();
      assert.strictEqual(last.frames.length, 2);
      assert.deepStrictEqual(last.address, chain);
    });

    test("a reload at depth 1 of a chain that was deeper lands on the shallower chain", async () => {
      await ready(CLIENT_A, inlineAt(wrapperId, "p2"));

      await ready(CLIENT_A, inlineAt(wrapperId));

      assert.strictEqual(frames(CLIENT_A), 1);
      assert.deepStrictEqual(
        orchestrator.getViewAddress(CLIENT_A),
        inlineAt(wrapperId)
      );
    });

    test("a stale path leaves the client on the base with no frames and no failure", async () => {
      await ready(CLIENT_A, inlineAt(wrapperId, "p9"));

      assert.strictEqual(frames(CLIENT_A), 0);
      assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), runAddress);
      assert.strictEqual(views(CLIENT_A).length, 0);
      assert.ok(
        !inbox(CLIENT_A).some(
          (m) =>
            m.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED ||
            m.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
        )
      );
    });

    test("a path through a deleted wrapper also lands on the base", async () => {
      await ready(CLIENT_A, inlineAt("no-such-step", "p2"));

      assert.strictEqual(frames(CLIENT_A), 0);
      assert.deepStrictEqual(orchestrator.getViewAddress(CLIENT_A), runAddress);
      assert.strictEqual(views(CLIENT_A).length, 0);
    });
  });

  suite("commit failures", () => {
    test("a refused commit is delivered to the committing client only", async () => {
      await ready(CLIENT_A, inlineAt(wrapperId));
      await ready(CLIENT_B, inlineAt(wrapperId));
      await ready(CLIENT_C, runAddress);
      const revision = await definitionRevision();
      const bBefore = inbox(CLIENT_B).length;
      const cBefore = inbox(CLIENT_C).length;

      // The parent run dispatches the wrapper out of band: neither client has
      // been told yet, so A's edit reaches the write and is refused there.
      const run = await readWorkingFile(runPath);
      (run.steps![1] as any)._runtime = {
        ...(run.steps![1] as any)._runtime,
        startedAt: 10,
      };
      await writeTrustedRunFile(runPath, run);

      await send(CLIENT_A, updatePrompt(inlineAt(wrapperId), revision, "late"));
      await waitFor(
        () =>
          inbox(CLIENT_A).some(
            (m) => m.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
          ),
        "A's commit failure"
      );
      await orchestrator.whenInlineProjectionsIdle();

      const failure = inbox(CLIENT_A).find(
        (m) => m.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
      );
      assert.strictEqual(
        failure.reason,
        INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED
      );
      for (const [clientId, before] of [
        [CLIENT_B, bBefore],
        [CLIENT_C, cBefore],
      ] as const) {
        assert.ok(
          !inbox(clientId)
            .slice(before)
            .some(
              (m) => m.type === MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED
            ),
          `${clientId} was sent A's commit failure`
        );
      }
      // Nothing of A's rejected edit reached the parent.
      const outer = ((await readWorkingFile(runPath)).steps![1] as any)
        .workflow;
      assert.strictEqual(outer.steps[0].prompt, "inner one");
    });
  });

  suite("client disconnect", () => {
    test("dropping one client leaves every other client's frames and view alone", async () => {
      const aChain = inlineAt(wrapperId, "p2");
      await ready(CLIENT_A, aChain);
      await ready(CLIENT_B, inlineAt(wrapperId));
      const bViews = views(CLIENT_B).length;

      orchestrator.unregisterClient(CLIENT_A);

      assert.strictEqual(frames(CLIENT_A), 0);
      assert.strictEqual(frames(CLIENT_B), 1);
      assert.deepStrictEqual(
        orchestrator.getViewAddress(CLIENT_B),
        inlineAt(wrapperId)
      );
      // B's view was neither republished nor reset by A leaving.
      assert.strictEqual(views(CLIENT_B).length, bViews);
      // B can still edit: its session was not touched.
      const revision = await definitionRevision();
      await send(
        CLIENT_B,
        updatePrompt(inlineAt(wrapperId), revision, "still mine")
      );
      await waitFor(async () => {
        const outer = ((await readWorkingFile(runPath)).steps![1] as any)
          .workflow;
        return outer.steps[0].prompt === "still mine";
      }, "B's edit to reach the parent");
    });
  });

  suite("parent-side edits by a client outside the projection", () => {
    test("a top-level delete of the wrapper closes every projection client with a notice", async () => {
      await ready(CLIENT_A, inlineAt(wrapperId, "p2"));
      await ready(CLIENT_B, inlineAt(wrapperId));
      await ready(CLIENT_C, runAddress);
      const revision = await definitionRevision();

      await send(CLIENT_C, {
        type: MESSAGE_TYPES.DELETE_PROMPT,
        indices: [1],
        mutation: {
          address: runAddress,
          expectedDefinitionRevision: revision,
          expectedDescriptorRevision: 1,
        },
      });
      await waitFor(
        () => frames(CLIENT_A) === 0 && frames(CLIENT_B) === 0,
        "the projection clients to be closed"
      );
      await orchestrator.whenInlineProjectionsIdle();

      const steps = (await readWorkingFile(runPath)).steps!;
      assert.strictEqual(steps.length, 1);
      for (const clientId of [CLIENT_A, CLIENT_B]) {
        assert.deepStrictEqual(
          orchestrator.getViewAddress(clientId),
          runAddress,
          `${clientId} is back on the base`
        );
        const last = views(clientId).pop();
        assert.deepStrictEqual(last.frames, []);
        assert.strictEqual(
          last.notice,
          INLINE_PROJECTION_NOTICES.WRAPPER_REMOVED
        );
      }
      // The deleting client is not on a projection and gets no inline view.
      assert.strictEqual(views(CLIENT_C).length, 0);
    });

    test("a top-level reorder that moves the wrapper keeps frames it can still name by step id", async () => {
      await ready(CLIENT_A, inlineAt(wrapperId, "p2"));
      await ready(CLIENT_B, inlineAt(wrapperId));
      await ready(CLIENT_C, runAddress);
      const revision = await definitionRevision();

      // Level-1 segments are carried step ids, so moving the wrapper to the
      // front of the parent does not move what its frames name.
      await send(CLIENT_C, {
        type: MESSAGE_TYPES.REORDER_PROMPTS,
        newPendingOrder: [1, 0],
        pendingGroups: [],
        mutation: {
          address: runAddress,
          expectedDefinitionRevision: revision,
          expectedDescriptorRevision: 1,
        },
      });
      await waitFor(async () => {
        const steps = (await readWorkingFile(runPath)).steps!;
        return (steps[0] as any).type === "workflow";
      }, "the reorder to reach the parent");
      await orchestrator.whenInlineProjectionsIdle();

      assert.strictEqual(frames(CLIENT_A), 2);
      assert.strictEqual(frames(CLIENT_B), 1);
      assert.ok(
        views(CLIENT_A).every((view) => view.notice === undefined),
        "no notice for a move the step id survives"
      );
    });
  });
});
