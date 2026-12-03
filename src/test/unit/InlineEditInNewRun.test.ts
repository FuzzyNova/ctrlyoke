import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  createInlineTestOrchestrator,
  createRunParent,
  inlineViews,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const CLIENT = "browser:edit-in-new-run";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const STEPS: WorkflowStep[] = [
  { prompt: "first" } as WorkflowStep,
  {
    type: "workflow",
    name: "Wrapper",
    workflow: { name: "Inline", steps: [{ prompt: "inner" }] },
  } as WorkflowStep,
  { type: "workflow", workflow: "child.ctrlyoke.yaml" } as WorkflowStep,
];

suite("Edit in a new run (design §2.6)", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let workflowKey: WorkflowKey;
  let wrapperId: string;
  let runAddress: Extract<WorkflowViewAddress, { kind: "run" }>;
  let runPath: string;
  let runRef: RunRef;
  let messages: Map<string, any[]>;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-edit-new-run-");
    ({ workflowKey, wrapperId, runAddress, runPath, runRef } =
      await createRunParent(workspace, STEPS, 1));
    orchestrator = createInlineTestOrchestrator(workspace, "edit-new-run-host");
    messages = viewClientsAs(orchestrator, [[CLIENT, runAddress]]);
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  /** Marks the viewed run started at `index`, so it is no longer reusable as-is. */
  async function startStep(index: number): Promise<void> {
    const run = await readWorkingFile(runPath);
    run.steps![index]._runtime = {
      ...run.steps![index]._runtime,
      startedAt: Date.now(),
    };
    await writeTrustedRunFile(runPath, run);
  }

  const inlineAddress = (inlinePath: string[]): InlineAddress => ({
    workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base: runAddress,
    inlinePath,
  });

  async function runRefs(): Promise<string[]> {
    const summaries = await new OutputHistoryManager(workspace).getRunSummaries(
      workflowKey
    );
    return summaries.map((run) => run.runRef).sort();
  }

  /** An unstarted run seeded from the viewed one, as "New Run (Don't Start)" makes. */
  async function seedUnstarted(
    edit?: (run: Awaited<ReturnType<typeof readWorkingFile>>) => void
  ): Promise<RunRef> {
    const seeded = await WorkingFileManager.seedNewRun(
      workspace,
      workflowKey,
      runRef
    );
    if (edit) {
      const run = await readWorkingFile(seeded.workingFilePath);
      edit(run);
      await writeTrustedRunFile(seeded.workingFilePath, run);
    }
    return seeded.runRef;
  }

  function shownBase(): { runRef: RunRef; readOnly: unknown; mode: unknown } {
    const view = inlineViews(messages, CLIENT).at(-1)!;
    const address = view.address as InlineAddress;
    assert.strictEqual(address.base.kind, WORKFLOW_VIEW_ADDRESS_KIND.RUN);
    return {
      runRef: (address.base as { runRef: RunRef }).runRef,
      readOnly: view.readOnly,
      mode: view.frames.at(-1)!.mode,
    };
  }

  test("seeds a new run from the viewed one and reopens the path editable in it", async () => {
    await startStep(1);
    const before = await runRefs();

    await orchestrator.editInlineInNewRun(CLIENT, inlineAddress([wrapperId]));

    const after = await runRefs();
    assert.strictEqual(after.length, before.length + 1);
    const shown = shownBase();
    assert.notStrictEqual(shown.runRef, runRef);
    assert.ok(after.includes(shown.runRef));
    assert.strictEqual(shown.mode, INLINE_FRAME_MODES.DEFINITION);
    assert.strictEqual(shown.readOnly, undefined, "editable");
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CLIENT),
      INLINE_FRAME_MODES.DEFINITION
    );
    // The viewed run is left as it was.
    assert.ok((await readWorkingFile(runPath)).steps![1]._runtime?.startedAt);
  });

  test("reuses the newest unstarted run when its wrapper holds the same definition", async () => {
    await startStep(1);
    const unstarted = await seedUnstarted();
    const before = await runRefs();

    await orchestrator.editInlineInNewRun(CLIENT, inlineAddress([wrapperId]));

    assert.deepStrictEqual(await runRefs(), before, "no run was created");
    const shown = shownBase();
    assert.strictEqual(shown.runRef, unstarted);
    assert.strictEqual(shown.readOnly, undefined);
  });

  test("seeds a new run when the unstarted run's wrapper differs from the one on screen", async () => {
    await startStep(1);
    const unstarted = await seedUnstarted((run) => {
      (run.steps![1] as any).workflow.steps[0].prompt = "edited inner";
    });
    const before = await runRefs();

    await orchestrator.editInlineInNewRun(CLIENT, inlineAddress([wrapperId]));

    const after = await runRefs();
    assert.strictEqual(after.length, before.length + 1);
    const shown = shownBase();
    assert.notStrictEqual(shown.runRef, unstarted);
    assert.notStrictEqual(shown.runRef, runRef);
    // The differing run keeps its own edit; the new one holds what was on screen.
    const created = await readWorkingFile(
      WorkflowPaths.runFilePath(workspace, workflowKey, shown.runRef)
    );
    assert.strictEqual(
      (created.steps![1] as any).workflow.steps[0].prompt,
      "inner"
    );
  });

  test("is refused while the lineage executes, and creates nothing", async () => {
    await startStep(1);
    (orchestrator as any).isLineageExecuting = () => true;
    const before = await runRefs();

    await assert.rejects(
      orchestrator.editInlineInNewRun(CLIENT, inlineAddress([wrapperId])),
      /Cannot prepare a new run while this workflow is executing/
    );

    assert.deepStrictEqual(await runRefs(), before);
  });

  test("refuses a draft base: it is already editable", async () => {
    await assert.rejects(
      orchestrator.editInlineInNewRun(CLIENT, {
        ...inlineAddress([wrapperId]),
        base: { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      }),
      /opened on a run/
    );
  });

  test("refuses a path its run no longer holds", async () => {
    await startStep(1);
    await assert.rejects(
      orchestrator.editInlineInNewRun(CLIENT, inlineAddress(["gone-step"])),
      /no longer exists/
    );
  });

  test("a file child opens the new run's own view with that step selected", async () => {
    const fileStepId = (await readWorkingFile(runPath)).steps![2]._runtime!
      .stepId!;
    await startStep(2);

    await orchestrator.editInlineInNewRun(CLIENT, inlineAddress([fileStepId]));

    assert.strictEqual(orchestrator.hasInlineProjectionFrames(CLIENT), false);
    const view = (orchestrator as any).getViewAddress(CLIENT);
    assert.strictEqual(view.kind, WORKFLOW_VIEW_ADDRESS_KIND.RUN);
    assert.notStrictEqual(view.runRef, runRef);
    const selected = messages
      .get(CLIENT)!
      .filter(
        (message) => message.type === MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT
      );
    assert.deepStrictEqual(
      selected.map((message) => message.index),
      [2]
    );
    // The select names the view it belongs to, so a client that never loaded
    // that view can drop it.
    assert.deepStrictEqual(selected[0].viewAddress, {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: view.runRef,
    });
    await fs.access(
      WorkflowPaths.runFilePath(workspace, workflowKey, view.runRef)
    );
  });
});
