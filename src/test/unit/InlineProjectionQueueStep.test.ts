import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import { stripInlineIdentities } from "../../core/InlineIdentity";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type {
  SubWorkflowStep,
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  ACTION_TYPES,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type ActionType,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  bindDraftInstance,
  createDraftParent,
  createInlineTestOrchestrator,
  inlineMutation,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const CLIENT = "browser:queue-step";
const PANEL = "panel:queue-step";

/** A wrapper whose definition itself holds a wrapper, so depth 2 exists. */
const PARENT_STEPS: WorkflowStep[] = [
  { prompt: "first" } as WorkflowStep,
  {
    type: "workflow",
    name: "Outer",
    workflow: {
      steps: [
        {
          type: "workflow",
          name: "Inner",
          workflow: { steps: [{ prompt: "deep" }] },
        },
        { prompt: "outer tail" },
      ],
    },
  } as WorkflowStep,
];

/** What the editor submits for a queued prompt step. */
async function queuePrompt(
  orchestrator: WorkflowOrchestrator,
  mutation: ReturnType<typeof inlineMutation> | undefined,
  text: string,
  action: ActionType = ACTION_TYPES.QUEUE,
  clientId = CLIENT
): Promise<void> {
  await orchestrator.executeEphemeralPrompt(
    text,
    {},
    action,
    undefined,
    clientId,
    mutation
  );
}

suite("Inline projection: queueing a step from the editor", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-queue-");
    orchestrator = createInlineTestOrchestrator(workspace, "inline-queue-test");
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  suite("under a draft base", () => {
    let workflowKey: WorkflowKey;
    let draftPath: string;
    let draftAddress: WorkflowViewAddress;
    let outerId: string;

    setup(async () => {
      ({ workflowKey } = await createDraftParent(workspace, PARENT_STEPS));
      draftPath = WorkflowPaths.draftFilePath(workspace, workflowKey);
      draftAddress = { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
      outerId = (await readWorkingFile(draftPath)).steps![1]._runtime!.stepId!;
      await bindDraftInstance(orchestrator, draftPath);
    });

    test("a committed depth-1 frame appends the step to the wrapper's own definition", async () => {
      viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
      const before = await readWorkingFile(draftPath);
      const level1 = (await orchestrator.openInlineProjection(
        CLIENT,
        draftAddress,
        outerId
      )) as InlineAddress;

      await queuePrompt(
        orchestrator,
        inlineMutation(level1, before.definitionRevision ?? 1),
        "queued at depth one"
      );

      const after = await readWorkingFile(draftPath);
      assert.strictEqual(
        after.definitionRevision,
        (before.definitionRevision ?? 1) + 1
      );
      assert.strictEqual(after.steps!.length, 2, "the parent queue is intact");
      assert.deepStrictEqual(after.steps![0], before.steps![0]);
      const steps = (
        stripInlineIdentities(
          (after.steps![1] as SubWorkflowStep).workflow
        ) as any
      ).steps;
      assert.strictEqual(steps.length, 3);
      assert.strictEqual(steps[2].prompt, "queued at depth one");
      assert.deepStrictEqual(steps[1], { prompt: "outer tail" });
      assert.ok(
        !JSON.stringify(steps[2]).includes("_runtime"),
        "no runtime metadata inside an inline definition but its ids"
      );
    });

    test("a committed depth-2 frame appends the step inside the nested wrapper", async () => {
      viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
      const before = await readWorkingFile(draftPath);
      const level1 = (await orchestrator.openInlineProjection(
        CLIENT,
        draftAddress,
        outerId
      )) as InlineAddress;
      const level2 = (await orchestrator.openInlineProjection(
        CLIENT,
        level1,
        "p1"
      )) as InlineAddress;
      assert.strictEqual(level2.inlinePath.length, 2);

      await queuePrompt(
        orchestrator,
        inlineMutation(level2, before.definitionRevision ?? 1),
        "queued at depth two"
      );

      const after = await readWorkingFile(draftPath);
      const outer = stripInlineIdentities(
        (after.steps![1] as SubWorkflowStep).workflow
      ) as any;
      assert.strictEqual(outer.steps.length, 2, "the outer level is untouched");
      assert.deepStrictEqual(
        outer.steps[1],
        { prompt: "outer tail" },
        "a sibling of the nested wrapper stays put"
      );
      assert.deepStrictEqual(
        outer.steps[0].workflow.steps.map((step: any) => step.prompt),
        ["deep", "queued at depth two"]
      );
    });

    test("queue-next lands where the draft path would put it", async () => {
      viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
      const before = await readWorkingFile(draftPath);
      const level1 = (await orchestrator.openInlineProjection(
        CLIENT,
        draftAddress,
        outerId
      )) as InlineAddress;

      await queuePrompt(
        orchestrator,
        inlineMutation(level1, before.definitionRevision ?? 1),
        "queued next",
        ACTION_TYPES.QUEUE_NEXT
      );

      const steps = (
        ((await readWorkingFile(draftPath)).steps![1] as SubWorkflowStep)
          .workflow as any
      ).steps;
      assert.strictEqual(steps.length, 3);
      assert.ok(
        steps.some((step: any) => step.prompt === "queued next"),
        "the step was added"
      );
    });

    test("a pending depth-1 frame writes the wrapper and the queued step on the first queue", async () => {
      const messages = viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
      const before = await readWorkingFile(draftPath);
      const pending = (await orchestrator.openPendingInlineProjection(
        CLIENT,
        draftAddress,
        {
          wrapperFields: { name: "Fresh" },
          placement: { afterIndex: 0 },
        }
      )) as InlineAddress;
      assert.deepStrictEqual(
        await readWorkingFile(draftPath),
        before,
        "opening writes nothing"
      );

      await queuePrompt(
        orchestrator,
        inlineMutation(pending, before.definitionRevision ?? 1),
        "first step of a new workflow"
      );

      const after = await readWorkingFile(draftPath);
      assert.strictEqual(
        after.definitionRevision,
        (before.definitionRevision ?? 1) + 1
      );
      assert.strictEqual(after.steps!.length, 3);
      const added = after.steps![1] as SubWorkflowStep;
      assert.strictEqual(added.name, "Fresh");
      assert.deepStrictEqual(
        (stripInlineIdentities(added.workflow) as any).steps,
        [{ prompt: "first step of a new workflow" }]
      );
      const committed = messages
        .get(CLIENT)!
        .find(
          (message) =>
            message.type === MESSAGE_TYPES.INLINE_PROJECTION_FRAMES_COMMITTED
        );
      assert.deepStrictEqual(committed.frames[0].address.inlinePath, [
        added._runtime!.stepId,
      ]);
    });

    test("a pending depth-2 frame under a pending depth-1 frame writes both wrappers in one write", async () => {
      viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
      const before = await readWorkingFile(draftPath);
      const first = (await orchestrator.openPendingInlineProjection(
        CLIENT,
        draftAddress,
        { wrapperFields: { name: "Outer new" }, placement: { afterIndex: 1 } }
      )) as InlineAddress;
      const second = (await orchestrator.openPendingInlineProjection(
        CLIENT,
        first,
        { wrapperFields: { name: "Inner new" }, placement: { afterIndex: -1 } }
      )) as InlineAddress;

      await queuePrompt(
        orchestrator,
        inlineMutation(second, before.definitionRevision ?? 1),
        "deepest queued"
      );

      const after = await readWorkingFile(draftPath);
      assert.strictEqual(
        after.definitionRevision,
        (before.definitionRevision ?? 1) + 1,
        "one revision bump for the whole chain"
      );
      assert.strictEqual(after.steps!.length, 3);
      const outer = after.steps![2] as SubWorkflowStep;
      assert.strictEqual(outer.name, "Outer new");
      assert.deepStrictEqual(stripInlineIdentities(outer.workflow), {
        steps: [
          {
            type: "workflow",
            name: "Inner new",
            workflow: { steps: [{ prompt: "deepest queued" }] },
          },
        ],
      });
    });

    test("every run action is refused and writes nothing", async () => {
      viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
      const level1 = (await orchestrator.openInlineProjection(
        CLIENT,
        draftAddress,
        outerId
      )) as InlineAddress;
      const before = await fs.readFile(draftPath, "utf8");

      for (const action of [
        ACTION_TYPES.RUN,
        ACTION_TYPES.RUN_NEXT,
        ACTION_TYPES.RUN_BEFORE_CURRENT,
        ACTION_TYPES.RUN_PARALLEL,
      ]) {
        await assert.rejects(
          queuePrompt(
            orchestrator,
            inlineMutation(level1, 1),
            "must not run",
            action
          ),
          /inline/i,
          action
        );
      }
      assert.strictEqual(await fs.readFile(draftPath, "utf8"), before);
    });

    test("a run action from a pending frame is refused without creating the wrapper", async () => {
      viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
      const pending = (await orchestrator.openPendingInlineProjection(
        CLIENT,
        draftAddress,
        { wrapperFields: { name: "Fresh" }, placement: { afterIndex: 0 } }
      )) as InlineAddress;
      const before = await fs.readFile(draftPath, "utf8");

      await assert.rejects(
        queuePrompt(
          orchestrator,
          inlineMutation(pending, 1),
          "must not run",
          ACTION_TYPES.RUN
        ),
        /inline/i
      );
      assert.strictEqual(await fs.readFile(draftPath, "utf8"), before);
      assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT), true);
    });
  });

  suite("under a new, unaddressed workflow", () => {
    test("the first queue in a pending frame creates the draft and the wrapper holding the step", async () => {
      viewClientsAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(PANEL, null, {
        wrapperFields: { name: "Review" },
        placement: { afterIndex: -1 },
      });

      await queuePrompt(
        orchestrator,
        undefined,
        "queued into a new workflow",
        ACTION_TYPES.QUEUE,
        PANEL
      );

      const { workingFilePath } = instance.getQueueState();
      assert.ok(workingFilePath, "the top-level draft exists");
      const draft = await readWorkingFile(workingFilePath);
      assert.strictEqual(draft.steps!.length, 1);
      const wrapper = draft.steps![0] as SubWorkflowStep;
      assert.strictEqual(wrapper.name, "Review");
      assert.deepStrictEqual(stripInlineIdentities(wrapper.workflow), {
        steps: [{ prompt: "queued into a new workflow" }],
      });
    });

    test("a run action is refused before the draft is created", async () => {
      viewClientsAs(orchestrator, [[PANEL, null]]);
      const instance = (orchestrator as any).getInstanceForClient(PANEL);
      await orchestrator.openPendingInlineProjection(PANEL, null, {
        wrapperFields: { name: "Review" },
        placement: { afterIndex: -1 },
      });

      await assert.rejects(
        queuePrompt(
          orchestrator,
          undefined,
          "must not run",
          ACTION_TYPES.RUN,
          PANEL
        ),
        /inline/i
      );
      assert.strictEqual(instance.getQueueState().workingFilePath, undefined);
    });
  });
});

suite("Inline projection: queueing is bounded by maxSteps", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let draftPath: string;
  let draftAddress: WorkflowViewAddress;
  let wrapperId: string;

  const wrapper = (workflow: Record<string, unknown>): WorkflowStep[] => [
    { prompt: "first" } as WorkflowStep,
    { type: "workflow", name: "Child", workflow } as WorkflowStep,
  ];

  async function openDraft(
    steps: WorkflowStep[],
    rootMaxSteps?: number
  ): Promise<void> {
    const { workflowKey } = await createDraftParent(workspace, steps);
    draftPath = WorkflowPaths.draftFilePath(workspace, workflowKey);
    draftAddress = { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
    if (rootMaxSteps !== undefined) {
      const file = await readWorkingFile(draftPath);
      await fs.writeFile(
        draftPath,
        JSON.stringify({ ...file, maxSteps: rootMaxSteps })
      );
    }
    wrapperId = (await readWorkingFile(draftPath)).steps![1]._runtime!.stepId!;
    await bindDraftInstance(orchestrator, draftPath);
    viewClientsAs(orchestrator, [[CLIENT, draftAddress]]);
  }

  async function queueInto(text: string): Promise<void> {
    const before = await readWorkingFile(draftPath);
    const level1 = (await orchestrator.openInlineProjection(
      CLIENT,
      draftAddress,
      wrapperId
    )) as InlineAddress;
    await queuePrompt(
      orchestrator,
      inlineMutation(level1, before.definitionRevision ?? 1),
      text
    );
  }

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-maxsteps-");
    orchestrator = createInlineTestOrchestrator(workspace, "inline-maxsteps");
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  test("refuses a step past the inline workflow's own maxSteps and writes nothing", async () => {
    await openDraft(
      wrapper({ maxSteps: 2, steps: [{ prompt: "a" }, { prompt: "b" }] })
    );
    const before = await readWorkingFile(draftPath);
    await assert.rejects(() => queueInto("one too many"), /2/);
    assert.deepStrictEqual(await readWorkingFile(draftPath), before);
  });

  test("allows a step up to the limit, then refuses the next", async () => {
    await openDraft(wrapper({ maxSteps: 3, steps: [{ prompt: "a" }] }));
    const before = await readWorkingFile(draftPath);
    const level1 = (await orchestrator.openInlineProjection(
      CLIENT,
      draftAddress,
      wrapperId
    )) as InlineAddress;
    const revision = before.definitionRevision ?? 1;
    await queuePrompt(orchestrator, inlineMutation(level1, revision), "second");
    await queuePrompt(
      orchestrator,
      inlineMutation(level1, revision + 1),
      "third"
    );
    await assert.rejects(
      () =>
        queuePrompt(
          orchestrator,
          inlineMutation(level1, revision + 2),
          "fourth"
        ),
      /3/
    );
    const written = (
      (await readWorkingFile(draftPath)).steps![1] as SubWorkflowStep
    ).workflow as any;
    assert.strictEqual(written.steps.length, 3);
  });

  test("inherits the parent's maxSteps when the inline workflow sets none", async () => {
    await openDraft(wrapper({ steps: [{ prompt: "a" }, { prompt: "b" }] }), 2);
    await assert.rejects(() => queueInto("over the parent's limit"), /2/);
    assert.strictEqual(
      (
        ((await readWorkingFile(draftPath)).steps![1] as SubWorkflowStep)
          .workflow as any
      ).steps.length,
      2
    );
  });
});
