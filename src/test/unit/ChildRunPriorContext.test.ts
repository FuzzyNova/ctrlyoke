import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { OutputHistoryTimelineAdapter } from "../../core/orchestration/OutputHistoryTimelineAdapter";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  buildPriorContextXmlFromItems,
  type PriorContextItem,
} from "../../core/HarnessIntegration";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  PRIOR_CONTEXT_DETAILS,
  STEP_TYPES,
} from "../../types/DashboardConstants";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import type {
  RunRef,
  SubWorkflowOutput,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunPath,
  ChildRunPathEntry,
} from "../../types/SubWorkflowTypes";

const ROOT_KEY = "relocated-parent-2026-01-01T00-00-00" as WorkflowKey;
const ROOT_RUN = "run-2026-01-01T00-00-00-000Z" as RunRef;
/** A level-1 segment as `childRunSegmentOfStep` spells a UUID step id. */
const QUEUE_SEGMENT = "3f9c2a1b7d4e";
const FINAL_SEGMENT = "final-2";
const GRANDCHILD_SEGMENT = "p1";

const WORKFLOW_STEP: SubWorkflowStep = {
  type: STEP_TYPES.WORKFLOW,
  workflow: "child.yaml",
  name: "child",
};

function entry(segment: string, attempt: number): ChildRunPathEntry {
  return { segment, attempt };
}

function aiOutput(stepIndex: number, text: string, timestampMs: number) {
  return {
    eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
    timestampMs,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
    runIndex: 0,
    attemptIndex: 0,
    definitionRevision: 1,
    responseKind: "ai" as const,
    payload: {
      cliOutput: {
        structured: {
          events: [{ type: "text" as const, data: { text } }],
          metadata: {},
        },
        elapsed: 1,
        isStreaming: false,
      },
    },
  };
}

suite("Child run prior context and history on a relocated tree", () => {
  let workspaceRoot: string;
  let recorder: TimelineRecorder;
  let parentManifest: string;

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cy-child-ctx-"));
    recorder = new TimelineRecorder();
  });

  teardown(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  /** One run of the tree: its run file and a manifest holding the given steps. */
  async function writeRun(
    childPath: ChildRunPath,
    steps: WorkflowStep[]
  ): Promise<string> {
    const dir = childPath.length
      ? WorkflowPaths.childRunDir(workspaceRoot, ROOT_KEY, ROOT_RUN, childPath)
      : WorkflowPaths.runDir(workspaceRoot, ROOT_KEY, ROOT_RUN);
    await writeTrustedRunFile(path.join(dir, "workflow.ctrlyoke.json"), {
      startedAt: 1,
      definitionRevision: 1,
      steps,
      _runtime: {
        currentIndex: steps.length,
        executionState: EXECUTION_STATES.COMPLETED,
      },
    });
    return recorder.initializeRunAt(
      dir,
      ROOT_KEY,
      1,
      1,
      EXECUTION_STATES.COMPLETED,
      1,
      { workflowName: "tree", steps }
    );
  }

  function settlement(
    child: ChildRunPathEntry,
    timestampMs: number,
    target: unknown = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 }
  ) {
    return {
      eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
      timestampMs,
      target,
      runIndex: 0,
      attemptIndex: 0,
      definitionRevision: 1,
      payload: {
        child,
        outcome: { status: "completed" },
      } as SubWorkflowOutput,
    } as never;
  }

  /**
   * Parent whose workflow step 0 launched `<QUEUE_SEGMENT>#1`, which ran one
   * prompt and a workflow step that launched `p1#1` under it; the parent's
   * finalStep pass 2 launched `final-2#1`.
   */
  async function createTree(): Promise<void> {
    const parentStep = {
      ...WORKFLOW_STEP,
      _runtime: {
        stepId: "3f9c2a1b-7d4e-4000-8000-000000000001",
        childRun: { attempt: 1 },
      },
    } as WorkflowStep;
    parentManifest = await writeRun([], [parentStep]);
    await recorder.appendEvents(parentManifest, [
      settlement(entry(QUEUE_SEGMENT, 1), 10),
      settlement(entry(FINAL_SEGMENT, 1), 11, {
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: 1,
      }),
    ]);
    const childPath = [entry(QUEUE_SEGMENT, 1)];
    const childManifest = await writeRun(childPath, [
      { prompt: "child prompt" },
      WORKFLOW_STEP,
    ]);
    await recorder.appendEvents(childManifest, [
      aiOutput(0, "child response", 2),
      settlement(entry(GRANDCHILD_SEGMENT, 1), 12, {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 1,
      }),
    ]);
    const grandchildManifest = await writeRun(
      [...childPath, entry(GRANDCHILD_SEGMENT, 1)],
      [{ prompt: "grandchild prompt" }]
    );
    await recorder.appendEvents(grandchildManifest, [
      aiOutput(0, "grandchild response", 3),
    ]);
    const finalManifest = await writeRun(
      [entry(FINAL_SEGMENT, 1)],
      [{ prompt: "pass two prompt" }]
    );
    await recorder.appendEvents(finalManifest, [
      aiOutput(0, "pass two response", 4),
    ]);
  }

  function resolver(): RunOutputResolver {
    return new RunOutputResolver(recorder);
  }

  function find(
    items: PriorContextItem[],
    predicate: (i: PriorContextItem) => boolean
  ) {
    const found = items.find(predicate);
    assert.ok(found, "expected item");
    return found;
  }

  test("resolves a relocated queue child, and its grandchild, through the root run's tree", async () => {
    await createTree();
    const output = (await recorder.readEvents(parentManifest)).find(
      (event) => event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
    )!.payload as SubWorkflowOutput;

    const item = await resolver().resolveWorkflowPriorContextItem(
      parentManifest,
      0,
      WORKFLOW_STEP,
      output,
      { workspaceRoot },
      PRIOR_CONTEXT_DETAILS.FULL
    );

    assert.deepStrictEqual(item.subWorkflow?.childRun, {
      workflowKey: ROOT_KEY,
      runRef: ROOT_RUN,
      child: [entry(QUEUE_SEGMENT, 1)],
    });
    const children = item.subWorkflow?.children ?? [];
    const prompt = find(
      children,
      (child) => child.stepKind === STEP_TYPES.PROMPT
    );
    assert.deepStrictEqual(prompt.containingRun, {
      workflowKey: ROOT_KEY,
      runRef: ROOT_RUN,
      child: [entry(QUEUE_SEGMENT, 1)],
    });
    const nested = find(
      children,
      (child) => child.stepKind === STEP_TYPES.WORKFLOW
    );
    assert.deepStrictEqual(nested.subWorkflow?.childRun?.child, [
      entry(QUEUE_SEGMENT, 1),
      entry(GRANDCHILD_SEGMENT, 1),
    ]);
    const xml = buildPriorContextXmlFromItems([item]);
    assert.ok(xml.includes("child response"), xml);
    assert.ok(xml.includes("grandchild response"), xml);
  });

  test("resolves a relocated finalStep pass child by its final-<pass> segment", async () => {
    await createTree();
    const events = await recorder.readEvents(parentManifest);
    const finalOutput = events.filter(
      (event) => event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
    )[1].payload as SubWorkflowOutput;

    const item = await resolver().resolveWorkflowPriorContextItem(
      parentManifest,
      0,
      WORKFLOW_STEP,
      finalOutput,
      { workspaceRoot }
    );

    assert.deepStrictEqual(item.subWorkflow?.childRun?.child, [
      entry(FINAL_SEGMENT, 1),
    ]);
    assert.ok(
      buildPriorContextXmlFromItems([item]).includes("pass two response")
    );
  });

  test("the $step metadata block names the root run and the child selector; hints carry child", async () => {
    await createTree();
    const output = (await recorder.readEvents(parentManifest)).find(
      (event) => event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
    )!.payload as SubWorkflowOutput;
    const item = await resolver().resolveWorkflowPriorContextItem(
      parentManifest,
      0,
      WORKFLOW_STEP,
      output,
      { workspaceRoot }
    );

    const xml = buildPriorContextXmlFromItems([item]);

    assert.ok(xml.includes(`workflowKey="${ROOT_KEY}"`), xml);
    assert.ok(xml.includes(`runRef="${ROOT_RUN}"`), xml);
    assert.ok(xml.includes(`child="${QUEUE_SEGMENT}#1"`), xml);
    // The nested workflow step names the grandchild by its full selector.
    assert.ok(
      xml.includes(`child="${QUEUE_SEGMENT}#1/${GRANDCHILD_SEGMENT}#1"`),
      xml
    );
    const summary = buildPriorContextXmlFromItems([
      { ...item, detail: PRIOR_CONTEXT_DETAILS.SUMMARY },
    ]);
    assert.ok(summary.includes(`child="${QUEUE_SEGMENT}#1"`), summary);
  });

  test("a read_output hint inside a relocated child carries its child selector", () => {
    const child: PriorContextItem = {
      index: 3,
      stepKind: STEP_TYPES.PROMPT,
      detail: PRIOR_CONTEXT_DETAILS.SUMMARY,
      prompt: "p".repeat(50_000),
      text: "z".repeat(50_000),
      containingRun: {
        workflowKey: ROOT_KEY,
        runRef: ROOT_RUN,
        child: [entry(QUEUE_SEGMENT, 1), entry(GRANDCHILD_SEGMENT, 2)],
      },
    };
    const wrapper: PriorContextItem = {
      index: 0,
      stepKind: STEP_TYPES.WORKFLOW,
      detail: PRIOR_CONTEXT_DETAILS.SUMMARY,
      subWorkflow: {
        output: {
          child: entry(QUEUE_SEGMENT, 1),
          outcome: { status: "completed" },
        },
        children: [child],
      },
    };

    const xml = buildPriorContextXmlFromItems([wrapper]);

    assert.ok(xml.includes("readOutput="), xml.slice(0, 600));
    assert.ok(
      xml.includes(`child: ${QUEUE_SEGMENT}#1/${GRANDCHILD_SEGMENT}#2 }`),
      xml.slice(0, 1200)
    );
  });

  test("a legacy child lineage prints exactly the key and run it printed before", async () => {
    const output: SubWorkflowOutput = {
      childWorkflowKey: "legacy-child" as WorkflowKey,
      childRunRef: "run-2026-02-02T00-00-00-000Z" as RunRef,
      outcome: { status: "completed" },
    };
    const item: PriorContextItem = {
      index: 0,
      stepKind: STEP_TYPES.WORKFLOW,
      detail: PRIOR_CONTEXT_DETAILS.FULL,
      subWorkflow: { output },
    };
    const xml = buildPriorContextXmlFromItems([item]);
    assert.ok(xml.includes('workflowKey="legacy-child"'), xml);
    assert.ok(xml.includes('runRef="run-2026-02-02T00-00-00-000Z"'), xml);
    assert.ok(!xml.includes("child="), xml);
  });

  test("a legacy settlement resolves to its top-level lineage address", async () => {
    parentManifest = await writeRun([], [WORKFLOW_STEP]);
    const legacyRun = "run-2026-03-03T00-00-00-000Z" as RunRef;
    const legacyKey = "legacy-lineage-2026-03-03T00-00-00" as WorkflowKey;
    const legacyManifest = await recorder.initializeRunAt(
      WorkflowPaths.runDir(workspaceRoot, legacyKey, legacyRun),
      legacyKey,
      1,
      1,
      EXECUTION_STATES.COMPLETED,
      1,
      { workflowName: "legacy", steps: [{ prompt: "legacy prompt" }] }
    );
    await recorder.appendEvents(legacyManifest, [
      aiOutput(0, "legacy response", 2),
    ]);

    const item = await resolver().resolveWorkflowPriorContextItem(
      parentManifest,
      0,
      WORKFLOW_STEP,
      {
        childWorkflowKey: legacyKey,
        childRunRef: legacyRun,
        outcome: { status: "completed" },
      },
      { workspaceRoot }
    );

    assert.deepStrictEqual(item.subWorkflow?.childRun, {
      workflowKey: legacyKey,
      runRef: legacyRun,
    });
    assert.ok(
      buildPriorContextXmlFromItems([item]).includes("legacy response")
    );
  });

  test("a settlement carrying child never reads another run when its child is missing", async () => {
    parentManifest = await writeRun([], [WORKFLOW_STEP]);
    const item = await resolver().resolveWorkflowPriorContextItem(
      parentManifest,
      0,
      WORKFLOW_STEP,
      { child: entry(QUEUE_SEGMENT, 7), outcome: { status: "completed" } },
      { workspaceRoot }
    );
    assert.strictEqual(item.subWorkflow?.children, undefined);
    assert.ok(
      buildPriorContextXmlFromItems([item]).includes("<childRunUnavailable/>")
    );
  });

  test("a history entry for a settlement with child carries the child address", async () => {
    await createTree();
    const history = await new OutputHistoryTimelineAdapter(
      recorder
    ).loadHistory(parentManifest);
    const entries = history.orderedEntries.filter(
      (candidate) => candidate.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW
    );
    assert.deepStrictEqual(
      entries.map((candidate) =>
        candidate.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW
          ? candidate.childRun?.child
          : undefined
      ),
      [[entry(QUEUE_SEGMENT, 1)], [entry(FINAL_SEGMENT, 1)]]
    );

    // A nested run's settlement is rooted at the nested run's own address.
    const childManifest = WorkflowPaths.childManifestPath(
      workspaceRoot,
      ROOT_KEY,
      ROOT_RUN,
      [entry(QUEUE_SEGMENT, 1)]
    );
    const childHistory = await new OutputHistoryTimelineAdapter(
      recorder
    ).loadHistory(childManifest);
    const nested = childHistory.orderedEntries.find(
      (candidate) => candidate.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW
    );
    assert.ok(nested && nested.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW);
    assert.deepStrictEqual(nested.childRun?.child, [
      entry(QUEUE_SEGMENT, 1),
      entry(GRANDCHILD_SEGMENT, 1),
    ]);
  });
});
