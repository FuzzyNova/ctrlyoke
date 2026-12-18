import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import {
  createInlineTestOrchestrator,
  type InlineTestOrchestrator,
} from "../helpers/inlineProjectionHarness";

const ROOT: RunAddress = {
  workflowKey: "wf-root" as WorkflowKey,
  runRef: "run-1" as RunRef,
};
const CHILD: RunAddress = {
  ...ROOT,
  child: [{ segment: "build", attempt: 1 }],
};

suite("WorkflowOrchestrator adopted root properties", () => {
  let workspace: string;
  let orchestrator: InlineTestOrchestrator;
  let invalidated: Array<{ workflowKey: WorkflowKey; runRef: RunRef }>;

  setup(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-adopted-"));
    orchestrator = createInlineTestOrchestrator(workspace, "host-adopted");
    orchestrator.suppressInlineRefresh = true;
    invalidated = [];
    (orchestrator as any).runViewPublisherInstance = {
      invalidateRunViewProperties: async (
        workflowKey: WorkflowKey,
        runRef: RunRef
      ) => {
        invalidated.push({ workflowKey, runRef });
      },
    };
  });

  teardown(async () => {
    await fs.rm(workspace, { recursive: true, force: true });
  });

  test("a top-level run's adopted settings push to its viewers and re-resolve the inline frames", () => {
    orchestrator.adoptRootProperties(ROOT);

    assert.deepStrictEqual(invalidated, [
      { workflowKey: ROOT.workflowKey, runRef: ROOT.runRef },
    ]);
    assert.deepStrictEqual(orchestrator.refreshedMatches, [
      { workflowKey: ROOT.workflowKey, runRef: ROOT.runRef },
    ]);
  });

  test("a child's adopted settings re-resolve the tree without a top-level properties push", () => {
    orchestrator.adoptRootProperties(CHILD);

    assert.deepStrictEqual(invalidated, []);
    assert.deepStrictEqual(orchestrator.refreshedMatches, [
      { workflowKey: CHILD.workflowKey, runRef: CHILD.runRef },
    ]);
  });
});
