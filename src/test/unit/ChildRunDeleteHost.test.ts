import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs";
import type {
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  MESSAGE_TYPES,
} from "../../types/DashboardConstants";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeReadableChildRunFixture } from "../helpers/childRunTree";
import {
  createInlineTestOrchestrator,
  createRunParent,
  inlineViews,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const SHOWING_ATTEMPT_2 = "browser:attempt-2";
const SHOWING_ROOT = "browser:root";

const STEPS: WorkflowStep[] = [
  {
    type: "workflow",
    name: "Wrapper",
    workflow: { name: "Inline", steps: [{ prompt: "inner" }] },
  } as WorkflowStep,
];

suite("WorkflowOrchestrator.deleteChildRun", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let workflowKey: WorkflowKey;
  let wrapperId: string;
  let runAddress: Extract<WorkflowViewAddress, { kind: "run" }>;
  let runPath: string;
  let runRef: Extract<WorkflowViewAddress, { kind: "run" }>["runRef"];
  let messages: Map<string, any[]>;
  let segment: string;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-child-delete-host-");
    ({ workflowKey, wrapperId, runAddress, runPath, runRef } =
      await createRunParent(workspace, STEPS, 0));
    segment = childSegmentOfInlineSegment(wrapperId);
    orchestrator = createInlineTestOrchestrator(workspace, "delete-host");
    messages = viewClientsAs(orchestrator, [
      [SHOWING_ATTEMPT_2, runAddress],
      [SHOWING_ROOT, runAddress],
    ]);
    // The step records attempt 1; attempt 2 exists as an earlier-chosen one.
    const run = await readWorkingFile(runPath);
    const step = run.steps![0] as any;
    step._runtime = { ...step._runtime, childRun: { attempt: 1 } };
    await writeTrustedRunFile(runPath, run);
    for (const attempt of [1, 2]) {
      await writeReadableChildRunFixture({
        stateRoot: workspace,
        workflowKey,
        runRef,
        child: [{ segment, attempt }],
      });
    }
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  const attempt = (n: number) => ({
    workflowKey,
    runRef,
    child: [{ segment, attempt: n }] as const,
  });

  async function settle(): Promise<void> {
    await (orchestrator as any).inlineProjectionService?.whenIdle?.();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  test("a frame on the deleted attempt falls back to the recorded one with a notice", async () => {
    await orchestrator.openInlineAddress(SHOWING_ATTEMPT_2, {
      child: attempt(2),
    });
    assert.strictEqual(
      orchestrator.getShownChildRunAddress(SHOWING_ATTEMPT_2)?.child[0].attempt,
      2
    );

    assert.strictEqual(await orchestrator.deleteChildRun(attempt(2)), true);
    await settle();

    assert.ok(
      !fs.existsSync(WorkflowPaths.runAddressDir(workspace, attempt(2)))
    );
    assert.ok(
      fs.existsSync(WorkflowPaths.runAddressDir(workspace, attempt(1)))
    );
    const frame = inlineViews(messages, SHOWING_ATTEMPT_2).at(-1)!.frames[0];
    assert.strictEqual(frame.mode, INLINE_FRAME_MODES.RUN);
    assert.deepStrictEqual(frame.attempts, [1]);
    assert.strictEqual(frame.selection?.attempt, 1);
  });

  test("deleting the recorded attempt leaves the step's definition view", async () => {
    await orchestrator.openInlineAddress(SHOWING_ATTEMPT_2, {
      child: attempt(1),
    });
    const before = await readWorkingFile(runPath);

    await orchestrator.deleteChildRun(attempt(1));
    await settle();

    assert.deepStrictEqual(
      await readWorkingFile(runPath),
      before,
      "the runtime record is left alone"
    );
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(SHOWING_ATTEMPT_2),
      INLINE_FRAME_MODES.DEFINITION
    );
  });

  test("clients on the root run get a fresh run view", async () => {
    const before = messages
      .get(SHOWING_ROOT)!
      .filter(
        (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
      ).length;
    await orchestrator.deleteChildRun(attempt(2));
    await settle();
    const after = messages
      .get(SHOWING_ROOT)!
      .filter((message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED);
    assert.ok(after.length > before, "the root view was republished");
    const rows = after.at(-1).childRunRows ?? [];
    assert.deepStrictEqual(
      rows.map((row: { child: { attempt: number } }) => row.child.attempt),
      [1]
    );
  });

  test("is refused while the tree executes, leaving everything in place", async () => {
    (orchestrator as any).isRunInFlight = async () => true;
    await assert.rejects(
      orchestrator.deleteChildRun(attempt(2)),
      /while its workflow is executing/
    );
    assert.ok(
      fs.existsSync(WorkflowPaths.runAddressDir(workspace, attempt(2)))
    );
  });
});
