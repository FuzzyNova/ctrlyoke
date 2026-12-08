import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  STEP_CLAIM_OUTCOMES,
} from "../../types/DashboardConstants";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

type Json = Record<string, any>;

const KEY = "linked-joined-child" as WorkflowKey;
const RUN = "run-2026-12-07T12-00-00-000Z" as RunRef;
const LEVEL1: ChildRunPath = [
  { segment: childSegmentOfInlineSegment("p1"), attempt: 1 },
];
const ROOT = { workflowKey: KEY, runRef: RUN };

/** A multi-step inline definition with its own map and a linked body step. */
function wrapper(): Json {
  return {
    type: "workflow",
    workflow: {
      stepPresets: {
        changelog: {
          params: { area: { description: "What changed" } },
          step: { prompt: "Add a CHANGELOG entry for {area}." },
        },
      },
      steps: [
        { prompt: "child one", _runtime: { stepId: "c1" } },
        {
          preset: "changelog",
          params: { area: "parser" },
          _runtime: { stepId: "c2" },
        },
      ],
    },
    _runtime: { stepId: "p1", startedAt: 1, childRun: { attempt: 1 } },
  };
}

/**
 * References stage 1 item 6 and decision 8 for a joined child: a linked step
 * inside a child frame (edited through the parent's joined view) freezes at
 * its first attempt like a top-level one.
 */
suite("step preset links in a joined child", () => {
  let root: string;
  const originalHome = process.env.CTRLYOKE_HOME;
  const address = () =>
    WorkflowPaths.childAddressOf(ROOT, LEVEL1) as ChildRunAddress;
  const rootFilePath = () => WorkflowPaths.runFilePath(root, KEY, RUN);

  setup(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "child-links-"));
    process.env.CTRLYOKE_HOME = path.join(root, "state-home");
    await writeRootRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      steps: [wrapper() as never],
      state: EXECUTION_STATES.STOPPED,
    });
    await writeJoinedChildRunFixture({
      stateRoot: root,
      workflowKey: KEY,
      runRef: RUN,
      child: LEVEL1,
      wrapper: wrapper() as never,
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 1,
      runtimeById: { c1: { startedAt: 3, completedAt: 4 } },
    });
  });
  teardown(async () => {
    if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
    else process.env.CTRLYOKE_HOME = originalHome;
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  async function editRootPreset(prompt: string): Promise<void> {
    const rootFile = JSON.parse(await fs.readFile(rootFilePath(), "utf8"));
    rootFile.steps[0].workflow.stepPresets.changelog.step.prompt = prompt;
    await writeTrustedRunFile(rootFilePath(), rootFile);
  }

  const bodyPrompt = async (): Promise<unknown> => {
    const joined = await ChildRunStore.readJoined(root, address());
    return (joined.workingFile.steps![1] as Json).prompt;
  };

  test("a pending linked child step follows its preset", async () => {
    assert.strictEqual(await bodyPrompt(), "Add a CHANGELOG entry for parser.");
    await editRootPreset("NEW wording for {area}.");
    assert.strictEqual(await bodyPrompt(), "NEW wording for parser.");
  });

  test("a claimed linked child step keeps the text it started with", async () => {
    const claim = await RunContinuationService.claimStepAtRun(
      root,
      address(),
      "c2",
      500
    );
    assert.strictEqual(claim.status, STEP_CLAIM_OUTCOMES.CLAIMED);
    assert.strictEqual(
      (claim.step as Json).prompt,
      "Add a CHANGELOG entry for parser."
    );
    const state = await ChildRunStore.readState(root, address());
    assert.strictEqual(state.stepRuntime.c2.startedAt, 500);
    assert.strictEqual(
      (state.stepRuntime.c2 as Json).presetLink?.preset,
      "changelog"
    );

    await editRootPreset("NEW wording for {area}.");
    assert.strictEqual(
      await bodyPrompt(),
      "Add a CHANGELOG entry for parser.",
      "the started step is frozen; a later preset edit must not rewrite it"
    );
  });
});
