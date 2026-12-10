import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { formatStepsHint, statusCommand } from "../../cli/CliStatusCommand";
import type { CliWorkspaceBootstrap } from "../../cli/CliWorkspaceBootstrap";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { childRunStateOf } from "../../core/orchestration/ChildRunStateFile";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  RUNNER_IDS,
} from "../../types/DashboardConstants";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { readWorkflowLockInspection } from "../../utils/WorkflowLockInspector";
import {
  childRunFilePath,
  inlineWrapperStep,
  writeJoinedChildRunFixture,
} from "../helpers/childRunTree";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { LIVE_USAGE_SCHEMA_VERSION } from "../../utils/LiveUsageFile";
import chalk from "chalk";

suite("CliStatusCommand", () => {
  let root: string;

  teardown(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  async function createWorkspace(
    withLock: boolean,
    lockOverrides: Record<string, unknown> = {},
    executionState: string = EXECUTION_STATES.RUNNING,
    runtimeOverrides: Record<string, unknown> = {},
    steps: { prompt: string }[] = [{ prompt: "fixture" }]
  ): Promise<CliWorkspaceBootstrap> {
    if (root) await fs.rm(root, { recursive: true, force: true });
    root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-status-"));
    const workflowKey = "status-workflow-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const descriptorPath = WorkflowPaths.descriptorPath(root, workflowKey);
    const runPath = WorkflowPaths.runFilePath(root, workflowKey, runRef);
    await fs.mkdir(path.dirname(runPath), { recursive: true });
    await fs.writeFile(
      descriptorPath,
      JSON.stringify({
        schemaVersion: 1,
        workflowKey,
        workflowName: "Status fixture",
        isFavorite: false,
        createdAt: 1,
        lastModifiedAt: 1,
        latestRunRef: runRef,
        nextRunId: 2,
        revision: 1,
      })
    );
    await fs.writeFile(
      runPath,
      JSON.stringify({
        startedAt: 1_000,
        definitionRevision: 1,
        harness: "codex-cli",
        model: "gpt-6-luna",
        steps,
        _runtime: { currentIndex: 0, executionState, ...runtimeOverrides },
      })
    );
    if (withLock) {
      await fs.writeFile(
        WorkflowPaths.runnerLockPath(root, workflowKey),
        JSON.stringify({
          schemaVersion: 2,
          workflowKey,
          runRef,
          runner: RUNNER_IDS.CLI,
          pid: process.pid,
          hostInstanceId: "test-host",
          executionInstanceId: "test-execution",
          ownerToken: "test-token",
          startedAt: 1_000,
          lastHeartbeat: 9_500,
          ...lockOverrides,
        })
      );
    }
    return {
      workspaceRoot: root,
      createLineageRepository: () => new WorkflowLineageRepository(),
      createOutputHistoryManager: () => {
        throw new Error("not used by status");
      },
    };
  }

  test("emits stable JSON fields and reports a live matching runner", async () => {
    const workspace = await createWorkspace(true);
    const output: string[] = [];
    await statusCommand(
      { json: true },
      { writeOut: (message) => output.push(message) },
      {
        bootstrapCliWorkspace: async () => workspace,
        now: () => 10_000,
      }
    );
    const result = JSON.parse(output[0]);
    const workflowKey = "status-workflow-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    assert.strictEqual(
      output[0],
      JSON.stringify({
        workspaceRoot: root,
        workflowCount: 1,
        workflows: [
          {
            workflowKey,
            runRef,
            workflowName: "Status fixture",
            executionState: EXECUTION_STATES.RUNNING,
            harness: "codex-cli",
            model: "gpt-6-luna",
            currentStep: 1,
            finalStepPass: null,
            totalSteps: 1,
            completedSteps: 0,
            startedAt: 1000,
            lastModifiedAt: 1000,
            workingFile: WorkflowPaths.runFilePath(root, workflowKey, runRef),
            runDirectory: WorkflowPaths.runDir(root, workflowKey, runRef),
            liveness: {
              state: "alive",
              reason: "active",
              heartbeatAgeMs: 500,
              pid: process.pid,
              lastHeartbeat: 9500,
            },
          },
        ],
        truncated: false,
        omittedCount: 0,
      })
    );
    assert.strictEqual(result.workflowCount, 1);
    assert.deepStrictEqual(result.workflows[0].liveness, {
      state: "alive",
      reason: "active",
      heartbeatAgeMs: 500,
      pid: process.pid,
      lastHeartbeat: 9_500,
    });
    assert.strictEqual(result.workflows[0].workflowName, "Status fixture");
    assert.strictEqual(result.workflows[0].currentStep, 1);
  });

  test("reports a child continued directly nested under its idle root", async () => {
    const child = [{ segment: "first", attempt: 1 }];
    const workspace = await createWorkspace(
      true,
      { lastHeartbeat: Date.now(), executingChildren: [child] },
      EXECUTION_STATES.COMPLETED
    );
    const workflowKey = "status-workflow-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const file = childRunFilePath(root, workflowKey, runRef, child);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({
        steps: [{ prompt: "follow-up" }],
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
      })
    );
    const output: string[] = [];
    const deps = { bootstrapCliWorkspace: async () => workspace };
    await statusCommand(
      { json: true },
      { writeOut: (value) => output.push(value) },
      deps
    );
    const result = JSON.parse(output[0]);
    assert.strictEqual(result.workflowCount, 1);
    const [row] = result.workflows;
    assert.strictEqual(row.executionState, EXECUTION_STATES.COMPLETED);
    assert.deepStrictEqual(
      row.children.map((entry: { child: string; executionState: string }) => [
        entry.child,
        entry.executionState,
      ]),
      [["first#1", EXECUTION_STATES.RUNNING]]
    );

    // Once the continue releases the lock, the idle root is not listed.
    await fs.rm(WorkflowPaths.runnerLockPath(root, workflowKey));
    await statusCommand(
      { json: true },
      { writeOut: (value) => output.push(value) },
      deps
    );
    assert.strictEqual(JSON.parse(output[1]).workflowCount, 0);
  });

  test("prints and serializes active child trees", async () => {
    const child = [{ segment: "first", attempt: 1 }];
    const grandchild = [...child, { segment: "p1", attempt: 1 }];
    const workspace = await createWorkspace(true, {
      lastHeartbeat: Date.now(),
      executingChildren: [child, grandchild],
    });

    const workflowKey = "status-workflow-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    for (const [address, state] of [
      [child, EXECUTION_STATES.RUNNING],
      [grandchild, EXECUTION_STATES.RUNNING],
      [[{ segment: "paused", attempt: 1 }], EXECUTION_STATES.PAUSED],
    ] as const) {
      // A child reports its status from its `run.json` (design §8).
      const childAddress = WorkflowPaths.childAddressOf(
        { workflowKey, runRef },
        address
      ) as ChildRunAddress;
      await fs.mkdir(
        path.dirname(WorkflowPaths.childRunStatePath(root, childAddress)),
        { recursive: true }
      );
      await ChildRunStore.writeState(
        root,
        childAddress,
        childRunStateOf({
          startedAt: 1,
          definitionRevision: 1,
          steps: [{ prompt: "work", _runtime: { stepId: "s1" } }],
          _runtime: { currentIndex: 0, executionState: state },
        })
      );
    }
    const output: string[] = [];
    const deps = { bootstrapCliWorkspace: async () => workspace };
    await statusCommand(
      { json: true },
      { writeOut: (value) => output.push(value) },
      deps
    );
    const rows = JSON.parse(output[0]).workflows[0].children;
    assert.strictEqual(
      rows.find((row: { child: string }) => row.child === "first#1").children[0]
        .child,
      "first#1/p1#1"
    );
    assert.strictEqual(
      rows.find((row: { child: string }) => row.child === "paused#1")
        .executionState,
      EXECUTION_STATES.PAUSED
    );
    await statusCommand({}, { writeOut: (value) => output.push(value) }, deps);
    assert.match(output[1], /  first \(first#1\).*running/);
    assert.match(output[1], /    p1 \(first#1\/p1#1\).*running/);
    assert.match(output[1], /paused \(paused#1\).*paused/);
  });

  test("reads each runner lock once for both children and liveness", async () => {
    const workspace = await createWorkspace(true, {
      lastHeartbeat: Date.now(),
    });
    let reads = 0;
    await statusCommand(
      { json: true },
      { writeOut: () => {} },
      {
        bootstrapCliWorkspace: async () => workspace,
        readWorkflowLockInspection: async (...args) => {
          reads++;
          return readWorkflowLockInspection(...args);
        },
      }
    );
    assert.strictEqual(reads, 1);
  });

  test("shows a paused run's reason in JSON and human output", async () => {
    const pauseReason = {
      code: "usage-guard",
      harnessId: "claude-cli",
      windowLabel: "five hours",
      percentUsed: 95,
      threshold: 90,
      message: "Quota is full",
    };
    const workspace = await createWorkspace(
      false,
      {},
      EXECUTION_STATES.PAUSED,
      { pauseReason }
    );
    const output: string[] = [];
    const dependencies = { bootstrapCliWorkspace: async () => workspace };
    await statusCommand(
      { json: true },
      { writeOut: (message) => output.push(message) },
      dependencies
    );
    assert.deepStrictEqual(
      JSON.parse(output.pop()!).workflows[0].pauseReason,
      pauseReason
    );
    await statusCommand(
      {},
      { writeOut: (message) => output.push(message) },
      dependencies
    );
    assert.match(output[0], /Quota is full/);
  });

  test("reports the final-step pass instead of a queue position past the end", async () => {
    const workspace = await createWorkspace(
      true,
      {},
      EXECUTION_STATES.RUNNING,
      {
        currentIndex: 2,
        finalStep: { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 1 },
      },
      [{ prompt: "one" }, { prompt: "two" }]
    );
    const jsonOutput: string[] = [];
    await statusCommand(
      { json: true },
      { writeOut: (message) => jsonOutput.push(message) },
      { bootstrapCliWorkspace: async () => workspace, now: () => 10_000 }
    );
    const row = JSON.parse(jsonOutput[0]).workflows[0];
    assert.strictEqual(row.currentStep, null);
    assert.strictEqual(row.finalStepPass, 2);
    assert.strictEqual(row.totalSteps, 2);

    const tableOutput: string[] = [];
    await statusCommand(
      {},
      { writeOut: (message) => tableOutput.push(message) },
      { bootstrapCliWorkspace: async () => workspace, now: () => 10_000 }
    );
    assert.match(tableOutput[0], /Pass 2/);
    assert.doesNotMatch(tableOutput[0], /3\/2/);
  });

  test("reports the locked older run as alive when a newer run is latest", async () => {
    const workspace = await createWorkspace(true);
    const workflowKey = "status-workflow-2026-01-01T00-00-00" as WorkflowKey;
    const olderRun = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const latestRun = "run-2026-01-02T00-00-00-000Z" as RunRef;
    const descriptorPath = WorkflowPaths.descriptorPath(root, workflowKey);
    const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8"));
    descriptor.latestRunRef = latestRun;
    await fs.writeFile(descriptorPath, JSON.stringify(descriptor));
    const latestRunPath = WorkflowPaths.runFilePath(
      root,
      workflowKey,
      latestRun
    );
    await fs.mkdir(path.dirname(latestRunPath), { recursive: true });
    await fs.writeFile(
      latestRunPath,
      JSON.stringify({
        startedAt: 1_000,
        harness: "codex-cli",
        steps: [{ prompt: "fixture" }],
        _runtime: {
          currentIndex: 0,
          executionState: EXECUTION_STATES.COMPLETED,
        },
      })
    );

    const output: string[] = [];
    await statusCommand(
      { json: true },
      { writeOut: (message) => output.push(message) },
      {
        bootstrapCliWorkspace: async () => workspace,
        now: () => 10_000,
      }
    );
    const result = JSON.parse(output[0]);
    assert.strictEqual(result.workflowCount, 1);
    assert.strictEqual(result.workflows[0].runRef, olderRun);
    assert.strictEqual(result.workflows[0].liveness.state, "alive");
    assert.strictEqual(result.workflows[0].liveness.reason, "active");
  });

  test("reports a running workflow as stale when its runner lock is absent", async () => {
    const workspace = await createWorkspace(false);
    const output: string[] = [];
    await statusCommand(
      {},
      { writeOut: (message) => output.push(message) },
      { bootstrapCliWorkspace: async () => workspace }
    );
    assert.match(
      output[0],
      /WORKFLOW.*RUN.*STATE.*STEP.*PID.*HEARTBEAT.*LIVENESS/
    );
    assert.match(output[0], /stale \(absent\)/);
    assert.match(
      output[0],
      /\nPer-step view: ctrlyoke history steps --workflow status-workflow-2026-01-01T00-00-00 --run run-2026-01-01T00-00-00-000Z$/
    );
  });

  test("steps hint names placeholders when several workflows are listed", () => {
    assert.strictEqual(
      formatStepsHint([
        { workflowKey: "a" as WorkflowKey, runRef: "run-a" as RunRef },
        { workflowKey: "b" as WorkflowKey, runRef: null },
      ]),
      "\nPer-step view: ctrlyoke history steps --workflow <workflow> --run <run>"
    );
    assert.strictEqual(
      formatStepsHint([{ workflowKey: "a" as WorkflowKey, runRef: null }]),
      "\nPer-step view: ctrlyoke history steps --workflow a"
    );
  });

  test("JSON output carries no steps hint", async () => {
    const workspace = await createWorkspace(false);
    const output: string[] = [];
    await statusCommand(
      { json: true },
      { writeOut: (message) => output.push(message) },
      { bootstrapCliWorkspace: async () => workspace }
    );
    assert.doesNotMatch(output[0], /Per-step view/);
    JSON.parse(output[0]);
  });

  test("keeps a dead-PID lock's evidence and names why it is stale", async () => {
    const workspace = await createWorkspace(true, { pid: 424242 });
    const output: string[] = [];
    await statusCommand(
      { json: true },
      { writeOut: (message) => output.push(message) },
      {
        bootstrapCliWorkspace: async () => workspace,
        isProcessAlive: (pid) => pid !== 424242,
        now: () => 10_000,
      }
    );
    assert.deepStrictEqual(JSON.parse(output[0]).workflows[0].liveness, {
      state: "stale",
      reason: "stale-dead-pid",
      heartbeatAgeMs: 500,
      pid: 424242,
      lastHeartbeat: 9_500,
    });

    const text: string[] = [];
    await statusCommand(
      {},
      { writeOut: (message) => text.push(message) },
      {
        bootstrapCliWorkspace: async () => workspace,
        isProcessAlive: (pid) => pid !== 424242,
        now: () => 10_000,
      }
    );
    assert.match(text[0], /424242/);
    assert.match(text[0], /stale \(stale-dead-pid\)/);
    assert.doesNotMatch(text[0], /NaN/);
  });

  test("reports a silent heartbeat separately from a dead process", async () => {
    const workspace = await createWorkspace(true, { lastHeartbeat: 1_000 });
    const output: string[] = [];
    await statusCommand(
      { json: true },
      { writeOut: (message) => output.push(message) },
      {
        bootstrapCliWorkspace: async () => workspace,
        isProcessAlive: () => true,
        now: () => 100_000,
      }
    );
    const liveness = JSON.parse(output[0]).workflows[0].liveness;
    assert.strictEqual(liveness.reason, "stale-heartbeat");
    assert.strictEqual(liveness.heartbeatAgeMs, 99_000);
  });

  test("text mode says when nothing is executing and prints the narrowing note", async () => {
    const workspace = await createWorkspace(
      false,
      {},
      EXECUTION_STATES.COMPLETED
    );
    const output: string[] = [];
    await statusCommand(
      { workflow: "status-workflow-2026-01-01T00-00-00" },
      { writeOut: (message) => output.push(message) },
      { bootstrapCliWorkspace: async () => workspace }
    );
    assert.match(output[0], /^No workflows are executing\./);
    assert.match(output[0], /exists but is not executing \(state: completed\)/);
  });

  test("names CLI flags rather than MCP arguments in selector errors", async () => {
    const workspace = await createWorkspace(false);
    await assert.rejects(
      statusCommand(
        { run: "run-2026-01-01T00-00-00-000Z" },
        { writeOut: () => {} },
        { bootstrapCliWorkspace: async () => workspace }
      ),
      { message: "status: --run requires --workflow" }
    );
  });

  test("shows lane progress and how long each lane has been quiet", async () => {
    const savedLevel = chalk.level;
    chalk.level = 0;
    try {
      const now = 10_000_000;
      const laneA = [{ segment: "lane-a", attempt: 1 }];
      const laneB = [{ segment: "lane-b", attempt: 1 }];
      const workspace = await createWorkspace(true, {
        lastHeartbeat: now,
        executingChildren: [laneA, laneB],
      });
      const workflowKey = "status-workflow-2026-01-01T00-00-00" as WorkflowKey;
      const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
      const wrapperA = inlineWrapperStep(
        "lane-a",
        [{ stepId: "lane-a-body-0", prompt: "a0" }],
        { startedAt: now - 600_000, childRun: { attempt: 1 } }
      );
      const wrapperB = inlineWrapperStep(
        "lane-b",
        [{ stepId: "lane-b-body-0", prompt: "b0" }],
        { startedAt: now - 3_600_000, childRun: { attempt: 1 } }
      );
      const runFile = WorkflowPaths.runFilePath(root, workflowKey, runRef);
      await writeTrustedRunFile(runFile, {
        startedAt: 1_000,
        definitionRevision: 1,
        harness: "codex-cli",
        model: "gpt-6-luna",
        steps: [wrapperA, wrapperB],
        _runtime: {
          currentIndex: 0,
          executionState: EXECUTION_STATES.RUNNING,
        },
      });
      await new TimelineRecorder().initializeRunAt(
        path.dirname(runFile),
        workflowKey,
        1,
        1,
        EXECUTION_STATES.RUNNING
      );
      const lanes = [
        {
          path: laneA,
          wrapper: wrapperA,
          stepId: "lane-a-body-0",
          model: "gpt-6",
          tokens: 150_000,
          quietMs: 5_000,
        },
        {
          path: laneB,
          wrapper: wrapperB,
          stepId: "lane-b-body-0",
          model: "opus-5",
          tokens: undefined,
          quietMs: 1_500_000,
        },
      ];
      for (const lane of lanes) {
        await writeJoinedChildRunFixture({
          stateRoot: root,
          workflowKey,
          runRef,
          child: lane.path,
          wrapper: lane.wrapper,
          state: EXECUTION_STATES.RUNNING,
          currentIndex: 0,
          runtimeById: {
            [lane.stepId]: {
              startedAt: now - 60_000,
              harness: "claude-cli",
              model: lane.model,
            },
          },
        });
        const dir = WorkflowPaths.childRunDir(
          root,
          workflowKey,
          runRef,
          lane.path
        );
        const eventsPath = path.join(dir, "events.jsonl");
        await fs.appendFile(eventsPath, "");
        const at = new Date(now - lane.quietMs);
        await fs.utimes(eventsPath, at, at);
        if (lane.tokens !== undefined) {
          await fs.writeFile(
            path.join(dir, "live-usage.json"),
            JSON.stringify({
              schemaVersion: LIVE_USAGE_SCHEMA_VERSION,
              steps: {
                [lane.stepId]: {
                  target: lane.stepId,
                  attemptIndex: 0,
                  tokens: { prompt: 1, completion: 1, total: lane.tokens },
                  asOf: now - lane.quietMs - 10_000,
                },
              },
            })
          );
        }
      }
      const output: string[] = [];
      const deps = {
        bootstrapCliWorkspace: async () => workspace,
        now: () => now,
      };
      await statusCommand(
        { json: true },
        { writeOut: (value) => output.push(value) },
        deps
      );
      const rows: {
        stepName: string;
        progress: Record<string, unknown>;
      }[] = JSON.parse(output[0]).workflows[0].children;
      assert.deepStrictEqual(
        rows.find((row) => row.stepName === "lane-a")?.progress,
        {
          harness: "claude-cli",
          model: "gpt-6",
          elapsedSeconds: 600,
          attempts: 1,
          tokens: 150_000,
          lastOutputAt: now - 5_000,
          lastOutputAgoSeconds: 5,
        }
      );
      assert.strictEqual(
        rows.find((row) => row.stepName === "lane-b")?.progress
          .lastOutputAgoSeconds,
        1500
      );
      await statusCommand(
        {},
        { writeOut: (value) => output.push(value) },
        deps
      );
      assert.match(
        output[1],
        /lane-a \(lane-a#1\).*claude-cli\/gpt-6  10m  150\.0k tokens  last output 5s ago/
      );
      assert.match(
        output[1],
        /lane-b \(lane-b#1\).*claude-cli\/opus-5  1h  — tokens  last output 25m ago/
      );
    } finally {
      chalk.level = savedLevel;
    }
  });
});
