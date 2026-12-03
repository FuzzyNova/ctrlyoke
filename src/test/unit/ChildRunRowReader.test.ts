import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { ChildRunRowReader } from "../../core/orchestration/ChildRunRowReader";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import type { WorkingFile, WorkflowStep } from "../../types/CtrlYokeTypes";
import { TIMELINE_STORAGE_FILES } from "../../types/WorkflowTimelineTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { writeChildRunFixture } from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

suite("ChildRunRowReader", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("child-rows-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  test("returns no rows when the run has no children directory", async () => {
    const parent = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const working = (await readWorkingFile(parent.runPath)) as WorkingFile;
    await fs.rm(parent.runPath);
    await fs.rm(
      path.join(path.dirname(parent.runPath), TIMELINE_STORAGE_FILES.EVENTS),
      { force: true }
    );
    assert.deepStrictEqual(
      await new ChildRunRowReader().read(root, parent.runAddress, working),
      []
    );
  });

  test("projects attempts, descendants, final passes and reuses unchanged rows", async () => {
    const parent = await createRunParent(
      root,
      [
        {
          type: "workflow",
          name: "Wrapper",
          workflow: { steps: [] },
        } as WorkflowStep,
      ],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const fixture = {
      stateRoot: root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const first = await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 1 }],
      state: EXECUTION_STATES.RUNNING,
    });
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment, attempt: 2 }],
      state: EXECUTION_STATES.ERROR,
    });
    const nested = await writeChildRunFixture({
      ...fixture,
      child: [
        { segment, attempt: 1 },
        { segment: "nested", attempt: 1 },
      ],
    });
    await writeChildRunFixture({
      ...fixture,
      child: [{ segment: "final-2", attempt: 1 }],
    });
    const running = JSON.parse(await fs.readFile(first.runFilePath, "utf8"));
    running._runtime.currentIndex = 0;
    await fs.writeFile(first.runFilePath, JSON.stringify(running));
    for (const [file, total] of [
      [first.manifestPath!, 10],
      [nested.manifestPath!, 20],
    ] as const) {
      const manifest = JSON.parse(await fs.readFile(file, "utf8"));
      manifest.tokenTotals = {
        total,
        coverage: "complete",
        reportedAttemptCount: 1,
        attemptCount: 1,
        isFinal: true,
        costUsd: total / 100,
        byHarness: {},
        byLocalDay: {},
      };
      await fs.writeFile(file, JSON.stringify(manifest));
    }
    await fs.appendFile(
      path.join(path.dirname(parent.runPath), TIMELINE_STORAGE_FILES.EVENTS),
      `${JSON.stringify({ eventType: "subWorkflowSettled", payload: { outcome: { status: "failed", failureMessage: "failed before launch" } } })}\n`
    );
    await fs.appendFile(
      path.join(path.dirname(parent.runPath), TIMELINE_STORAGE_FILES.EVENTS),
      `${JSON.stringify({ eventType: "subWorkflowSettled", payload: { child: { segment, attempt: 2 }, summaryLine: "failure details", outcome: { status: "failed", failureMessage: "failure details" } } })}\n`
    );
    const working = (await readWorkingFile(parent.runPath)) as WorkingFile;
    const reader = new ChildRunRowReader();
    const rows = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(rows.length, 3);
    assert.deepStrictEqual(
      rows.map((row) => [row.child.segment, row.child.attempt]),
      [
        [segment, 1],
        [segment, 2],
        ["final-2", 1],
      ]
    );
    assert.strictEqual(rows[0].attemptsTruncated, false);
    assert.strictEqual(
      rows.find((row) => row.child.attempt === 2)?.summaryLine,
      "failure details"
    );
    const firstRow = rows.find(
      (row) => row.child.segment === segment && row.child.attempt === 1
    );
    assert.strictEqual(firstRow?.stepsRun, 1);
    assert.strictEqual(firstRow?.currentStep?.status, "running");
    assert.strictEqual(firstRow?.tokenTotals?.total, 30);
    assert.ok(Math.abs((firstRow?.tokenTotals?.costUsd ?? 0) - 0.3) < 0.00001);
    assert.strictEqual(
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.descendantCount,
      1
    );
    assert.strictEqual(
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 2
      )?.executionState,
      EXECUTION_STATES.ERROR
    );
    assert.strictEqual(
      rows.find((row) => row.child.segment === "final-2")?.pass,
      2
    );
    const again = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      again.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      ),
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )
    );
    const childEvents = path.join(first.dir, TIMELINE_STORAGE_FILES.EVENTS);
    const snapshot = (filePath: string) =>
      JSON.stringify({
        eventType: "workspaceSnapshotCaptured",
        payload: { workspaceSnapshot: { changedFiles: [{ path: filePath }] } },
      }) + "\n";
    await fs.appendFile(childEvents, snapshot("one.ts"));
    const one = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      one.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.changeCount?.total,
      1
    );
    await fs.appendFile(childEvents, snapshot("two.ts"));
    const two = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      two.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.changeCount?.total,
      2
    );
    await fs.writeFile(childEvents, snapshot("reset.ts"));
    const reset = await reader.read(root, parent.runAddress, working);
    assert.strictEqual(
      reset.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.changeCount?.total,
      1
    );
    const manifest = path.join(first.dir, TIMELINE_STORAGE_FILES.MANIFEST);
    const updatedManifest = JSON.parse(await fs.readFile(manifest, "utf8"));
    updatedManifest.stepCount = 2;
    updatedManifest.executionState = EXECUTION_STATES.PAUSED;
    await fs.writeFile(manifest, JSON.stringify(updatedManifest));
    const paused = await reader.read(root, parent.runAddress, working);
    assert.ok(
      paused.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )?.currentStep
    );
    assert.notStrictEqual(
      paused.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      ),
      rows.find(
        (row) => row.child.segment === segment && row.child.attempt === 1
      )
    );
  });
});
