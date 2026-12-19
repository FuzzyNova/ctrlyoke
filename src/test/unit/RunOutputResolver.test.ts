import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { collectLatestAttemptUsage } from "../../core/orchestration/AttemptUsageProjection";
import { buildPriorContextXmlFromItems } from "../../core/HarnessIntegration";
import { PriorContextPreviewBuilder } from "../../utils/PriorContextPreviewBuilder";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { getStepOutputText } from "../../utils/StepOutputText";
import type { CliEvent } from "../../types/CliOutputTypes";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import {
  EXECUTION_STATES,
  EXECUTION_PHASES,
  SCRIPT_OUTPUT_SOURCES,
  FINAL_STEP_PHASES,
  PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS,
  CLI_EVENT_TYPES,
  StepOutputTextMode,
  RUN_OUTPUT_RESOLVER_EVENT_KINDS,
} from "../../types/DashboardConstants";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_ATTEMPT_KINDS,
  TIMELINE_SCHEMA_VERSION,
  TIMELINE_STORAGE_FILES,
  type WorkflowDefinitionSnapshot,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
  type WorkflowTimelineEventDraft,
} from "../../types/WorkflowTimelineTypes";

suite("RunOutputResolver", () => {
  const getPriorText = (item: {
    text?: string;
    transcript?: Array<{ kind: string; text?: string }>;
  }) =>
    item.text ??
    item.transcript
      ?.filter(
        (entry) => entry.kind === PRIOR_CONTEXT_TRANSCRIPT_ENTRY_KINDS.TEXT
      )
      .map((entry) => entry.text ?? "")
      .join("");
  let workspaceRoot: string;
  let runDirectory: string;
  let manifestPath: string;
  let approvedExternalRoot: string;
  let recorder: TimelineRecorder;

  const revisionOne: WorkflowDefinitionSnapshot = {
    workflowName: "resolver parity",
    steps: [
      { prompt: "original queue prompt" },
      { type: "script", script: "npm test" },
    ],
    parallelGroups: [
      {
        id: "original-group",
        startIndex: 0,
        endIndex: 1,
        failFast: false,
      },
    ],
    finalStep: { prompt: "original final step" },
  };
  const revisionTwo: WorkflowDefinitionSnapshot = {
    workflowName: "resolver parity",
    steps: [
      { prompt: "revised queue prompt" },
      { type: "script", script: "npm test -- --runInBand" },
    ],
    parallelGroups: [
      {
        id: "revised-group",
        startIndex: 0,
        endIndex: 1,
        failFast: true,
      },
    ],
    finalStep: { prompt: "revised final step" },
  };

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cy-resolver-"));
    approvedExternalRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-resolver-external-")
    );
    runDirectory = path.join(workspaceRoot, "run-2026-07-20T00-00-00-000Z");
    recorder = new TimelineRecorder();
    manifestPath = await recorder.initializeRunAt(
      runDirectory,
      "resolver-workflow",
      1,
      1,
      EXECUTION_STATES.RUNNING,
      1,
      revisionOne
    );
  });

  teardown(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    await fs.rm(approvedExternalRoot, { recursive: true, force: true });
  });

  test("continues a v1 run with v2 output while resolving both record formats", async () => {
    const fixturePath = path.resolve(
      __dirname,
      "../../../src/test/fixtures/formats/timeline/v1/events.jsonl"
    );
    const legacyLine = (await fs.readFile(fixturePath, "utf8"))
      .trim()
      .split(/\r?\n/)[0]
      .replace('"fixture-workflow"', '"resolver-workflow"');
    await fs.writeFile(
      TimelineRecorder.getEventsPathFromManifestPath(manifestPath),
      `${legacyLine}\n`,
      "utf8"
    );
    const legacyManifest = await recorder.readManifest(manifestPath);
    await fs.writeFile(
      manifestPath,
      JSON.stringify({
        ...legacyManifest,
        schemaVersion: 1,
        eventCount: 1,
        nextSequence: 2,
      }),
      "utf8"
    );

    const resolver = new RunOutputResolver(recorder);
    const legacyAttempt = await resolver.resolveAttempt(
      manifestPath,
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      0,
      0
    );
    assert.strictEqual(
      getStepOutputText(
        { output: legacyAttempt?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "AI legacy text"
    );

    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [
                { type: CLI_EVENT_TYPES.TEXT, data: { text: "v2 text" } },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
    ]);

    const mixedAttempts = await resolver.resolveLatestAttempts(manifestPath, [
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
    ]);
    assert.strictEqual(
      getStepOutputText(
        { output: mixedAttempts.get("queue:0")?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "AI legacy text"
    );
    assert.strictEqual(
      getStepOutputText(
        { output: mixedAttempts.get("queue:1")?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "v2 text"
    );
    assert.strictEqual(
      (await recorder.readManifest(manifestPath)).schemaVersion,
      TIMELINE_SCHEMA_VERSION
    );
    const storedEvents = await recorder.readEvents(manifestPath);
    const appendedOutput = storedEvents[1];
    assert.ok(
      appendedOutput?.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED
    );
    if (
      appendedOutput?.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED
    ) {
      assert.ok(!("response" in appendedOutput.payload.cliOutput));
      assert.ok(!("prompt" in appendedOutput.payload.cliOutput));
    }
  });

  test("resolves output for the selected older run when lineage step IDs are carried", async () => {
    const resolver = new RunOutputResolver(recorder);
    const snapshot: WorkflowDefinitionSnapshot = {
      workflowName: "shared lineage",
      steps: [{ prompt: "same carried step" }],
    };
    const olderManifest = await recorder.initializeRunAt(
      path.join(workspaceRoot, "run-older"),
      "shared-lineage",
      2,
      1,
      EXECUTION_STATES.COMPLETED,
      1,
      snapshot
    );
    const newerManifest = await recorder.initializeRunAt(
      path.join(workspaceRoot, "run-newer"),
      "shared-lineage",
      3,
      2,
      EXECUTION_STATES.COMPLETED,
      1,
      snapshot
    );
    const appendOutput = (
      manifest: string,
      timestampMs: number,
      text: string
    ) =>
      recorder.appendEvents(manifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
    await appendOutput(olderManifest, 10, "run one output");
    await appendOutput(newerManifest, 20, "run two output");

    const older = await resolver.resolveAttempt(
      olderManifest,
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      0,
      0
    );
    assert.strictEqual(
      getStepOutputText(
        { output: older?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "run one output"
    );
    assert.ok(
      !getStepOutputText(
        { output: older?.output },
        StepOutputTextMode.TRANSCRIPT
      ).includes("run two output")
    );
  });

  test("reconstructs runtime response, prior-context, preview, script, retry, resumed, and terminal values", async () => {
    const queueZero = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const queueScript = {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 1,
    } as const;
    const finalLoop = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 3,
    } as const;
    const followUp = "follow-up ".repeat(64 * 1024);
    const finalResponse = `first response${followUp}`;
    const drafts: WorkflowTimelineEventDraft[] = [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 100,
        target: queueZero,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "original queue prompt",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 101,
        target: queueZero,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "original response" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 102,
        target: queueZero,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED,
        timestampMs: 102,
        payload: {
          transition: {
            command: "pause",
            previous: {
              status: EXECUTION_STATES.RUNNING,
              stopped: false,
              totalPausedDuration: 0,
            },
            current: {
              status: EXECUTION_STATES.PAUSED,
              stopped: false,
              totalPausedDuration: 0,
            },
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED,
        timestampMs: 103,
        payload: {
          transition: {
            command: "resume",
            previous: {
              status: EXECUTION_STATES.PAUSED,
              stopped: false,
              totalPausedDuration: 0,
            },
            current: {
              status: EXECUTION_STATES.RUNNING,
              stopped: false,
              totalPausedDuration: 0,
            },
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED,
        timestampMs: 104,
        payload: {
          definitionRevision: 2,
          priorDefinitionRevision: 1,
          definition: revisionTwo,
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 104,
        target: queueScript,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: {
          kind: "script",
          startReason: "initial",
          prompt: "npm test -- --runInBand",
        },
        phase: EXECUTION_PHASES.PROMPT,
      },
      {
        eventType: TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
        timestampMs: 105,
        target: queueScript,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: {
          command: "npm test -- --runInBand",
          stdout: "pass",
          stderr: "",
          exitCode: 0,
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 106,
        target: queueScript,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        responseKind: "script",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "pass" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
            source: "script",
            scriptVerdict: {
              compareSource: "stdout",
              operator: "contains",
              expected: "pass",
              actual: "pass",
              exitCode: 0,
              outcome: "passed",
              action: "continue",
              durationMs: 1,
            },
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 107,
        target: queueScript,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: { terminalState: "failed", reason: "script stopped workflow" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 108,
        target: queueZero,
        runIndex: 1,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "revised queue prompt",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 109,
        target: queueZero,
        runIndex: 1,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: { terminalState: "failed", reason: "first retry failed" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.RETRY_SCHEDULED,
        timestampMs: 110,
        target: queueZero,
        runIndex: 1,
        attemptIndex: 1,
        definitionRevision: 2,
        payload: {
          previousAttemptIndex: 0,
          retryPrompt: "retry with diagnostics",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 111,
        target: queueZero,
        runIndex: 1,
        attemptIndex: 1,
        definitionRevision: 2,
        payload: {
          kind: "ai",
          startReason: "retry",
          prompt: "retry with diagnostics",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 112,
        target: queueZero,
        runIndex: 1,
        attemptIndex: 1,
        definitionRevision: 2,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [
                { type: "text", data: { text: "partial retry response" } },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 113,
        target: queueZero,
        runIndex: 1,
        attemptIndex: 1,
        definitionRevision: 2,
        payload: { terminalState: "stopped" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 114,
        target: finalLoop,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: {
          kind: "ai",
          startReason: "resumed",
          prompt: "revised final step",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 115,
        target: finalLoop,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "first response" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 116,
        target: finalLoop,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: { terminalState: "cancelled", reason: "pause and restart" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED,
        timestampMs: 117,
        target: finalLoop,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: { responseTextLength: followUp.length, eventCount: 1 },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 118,
        target: finalLoop,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: finalResponse } }],
              metadata: {},
            },
            elapsed: 2,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.RUN_TERMINATED,
        timestampMs: 119,
        payload: { executionState: EXECUTION_STATES.STOPPED, stepCount: 2 },
      },
    ];
    await recorder.appendEvents(manifestPath, drafts);

    const resolver = new RunOutputResolver(recorder);
    const streamedKinds: string[] = [];
    for await (const event of resolver.stream(manifestPath)) {
      streamedKinds.push(event.kind);
    }
    assert.deepStrictEqual(streamedKinds, [
      "attemptStarted",
      "output",
      "attemptTerminated",
      "runtimeTransition",
      "runtimeTransition",
      "attemptStarted",
      "scriptExecution",
      "output",
      "attemptTerminated",
      "attemptStarted",
      "attemptTerminated",
      "retryScheduled",
      "attemptStarted",
      "output",
      "attemptTerminated",
      "attemptStarted",
      "output",
      "attemptTerminated",
      "followUpResponseAppended",
      "output",
      "runTerminated",
    ]);

    const original = await resolver.resolveAttempt(
      manifestPath,
      queueZero,
      0,
      0
    );
    assert.strictEqual(
      getStepOutputText(
        { output: original?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "original response"
    );
    assert.strictEqual(original?.definition?.definitionRevision, 1);
    assert.strictEqual(
      (original?.definition?.step as { prompt?: string }).prompt,
      "original queue prompt"
    );
    assert.deepStrictEqual(original?.definition?.definition.parallelGroups, [
      {
        id: "original-group",
        startIndex: 0,
        endIndex: 1,
        failFast: false,
      },
    ]);

    const script = await resolver.resolveAttempt(
      manifestPath,
      queueScript,
      0,
      0
    );
    assert.deepStrictEqual(script?.scriptOutput, {
      command: "npm test -- --runInBand",
      stdout: "pass",
      stderr: "",
      exitCode: 0,
    });
    assert.strictEqual(
      getStepOutputText(
        { output: script?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "pass"
    );
    assert.strictEqual(script?.terminalState, "failed");

    const retry = await resolver.resolveAttempt(manifestPath, queueZero, 1, 1);
    assert.strictEqual(retry?.prompt, "retry with diagnostics");
    assert.strictEqual(retry?.startReason, "retry");
    assert.strictEqual(
      getStepOutputText(
        { output: retry?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "partial retry response"
    );
    assert.strictEqual(retry?.terminalState, "stopped");

    const resumedFinal = await resolver.resolveAttempt(
      manifestPath,
      finalLoop,
      0,
      0
    );
    assert.strictEqual(resumedFinal?.startReason, "resumed");
    assert.strictEqual(
      getStepOutputText(
        { output: resumedFinal?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      finalResponse
    );
    assert.strictEqual(
      getStepOutputText(
        { output: resumedFinal?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      finalResponse
    );
    assert.strictEqual(resumedFinal?.terminalState, "cancelled");
    assert.strictEqual(resumedFinal?.definition?.definitionRevision, 2);
    assert.strictEqual(
      (resumedFinal?.definition?.step as { prompt?: string }).prompt,
      "revised final step"
    );
    assert.deepStrictEqual(
      resumedFinal?.definition?.definition.parallelGroups,
      [
        {
          id: "revised-group",
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        },
      ]
    );

    const latest = await resolver.resolveLatestAttempts(manifestPath, [
      queueZero,
      queueScript,
    ]);
    assert.strictEqual(
      getStepOutputText(
        { output: latest.get("queue:0")?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "partial retry response",
      "read-output and active restore use the latest run/attempt for a target"
    );
    const priorItems = await resolver.resolvePriorContextItems(
      manifestPath,
      ["all", "finalStepAll"],
      revisionTwo.steps,
      2,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      priorItems.map(getPriorText),
      ["partial retry response", "pass\n0", finalResponse],
      "prior context is resolved from timeline attempts, including scripts and final loops"
    );
    assert.strictEqual(
      priorItems[1].scriptVerdict?.outcome,
      "passed",
      "a script step's prior-context item carries its verdict"
    );
    const lastOneItems = await resolver.resolvePriorContextItems(
      manifestPath,
      [{ previous: 1 }],
      revisionTwo.steps,
      2,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      lastOneItems.map(getPriorText),
      ["pass\n0"],
      "{ previous: 1 } selects the same output as the previous keyword"
    );
    const lastNItems = await resolver.resolvePriorContextItems(
      manifestPath,
      ["previous", { previous: 5 }],
      revisionTwo.steps,
      2,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      lastNItems.map(getPriorText),
      ["partial retry response", "pass\n0"],
      "previous selectors merge to the largest N, capped at what exists, oldest first"
    );
    const preview = await PriorContextPreviewBuilder.buildPreview(
      "previous:2",
      2,
      revisionTwo.steps,
      resolver,
      manifestPath,
      { workspaceRoot }
    );
    assert.match(preview, /partial retry response/);
    assert.match(preview, /<stdout>\npass\n<\/stdout>/);
    assert.match(
      preview,
      /<verdict outcome="passed" compareSource="stdout" operator="contains" expected="pass"\/>/
    );
    const groupBoundaryItems = await resolver.resolvePriorContextItems(
      manifestPath,
      ["previous", "all", [2]],
      revisionTwo.steps,
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      groupBoundaryItems.map(getPriorText),
      ["partial retry response"],
      "previous/all stop at the group start and numeric same-group references are excluded"
    );
    const indexZeroItems = await resolver.resolvePriorContextItems(
      manifestPath,
      ["previous", "all", [1]],
      revisionTwo.steps,
      0,
      { workspaceRoot }
    );
    assert.deepStrictEqual(indexZeroItems, []);
  });

  test("projects structured transcripts and earlier-attempt file changes into injection and preview", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const start = (
      attemptIndex: number,
      prompt: string
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
      timestampMs: 10 + attemptIndex,
      target,
      runIndex: 0,
      attemptIndex,
      definitionRevision: 1,
      payload: {
        kind: "ai",
        startReason: attemptIndex ? "retry" : "initial",
        prompt,
      },
    });
    const output = (
      attemptIndex: number,
      events: CliEvent[]
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 20 + attemptIndex,
      target,
      runIndex: 0,
      attemptIndex,
      definitionRevision: 1,
      responseKind: "ai",
      payload: {
        cliOutput: {
          elapsed: 1,
          isStreaming: false,
          structured: { events, metadata: {} },
        },
      },
    });
    await recorder.appendEvents(manifestPath, [
      start(0, "first prompt"),
      output(0, [
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          data: {
            path: "src/old.ts",
            oldContent: "one\n",
            newContent: "two\nthree\n",
          },
        },
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          data: {
            path: "src/old.ts",
            oldContent: "two\nthree\n",
            newContent: "four\n",
          },
        },
        {
          type: CLI_EVENT_TYPES.FILE_WRITE,
          data: { path: "src/new.ts", content: "new\n" },
        },
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          data: {
            path: "src/new.ts",
            oldContent: "new\n",
            newContent: "newer\n",
          },
        },
        {
          type: CLI_EVENT_TYPES.FILE_WRITE,
          data: { path: "src/transient.ts", content: "gone\n" },
        },
        {
          type: CLI_EVENT_TYPES.FILE_DELETE,
          data: { path: "src/transient.ts" },
        },
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          data: {
            path: "src/failed.ts",
            oldContent: "old",
            newContent: "new",
            success: false,
          },
        },
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          data: {
            path: path.join(approvedExternalRoot, "external.ts"),
            oldContent: "old",
            newContent: "new",
          },
        },
      ]),
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 30,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { terminalState: "failed" },
      },
      start(1, "latest prompt"),
      output(1, [
        { type: CLI_EVENT_TYPES.THINKING, data: { text: "reasoning" } },
        { type: CLI_EVENT_TYPES.TEXT, data: { text: "latest answer" } },
      ]),
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 40,
        target,
        runIndex: 0,
        attemptIndex: 1,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
    ]);
    const resolver = new RunOutputResolver(recorder);
    const projectionOptions = {
      workspaceRoot,
      approvedExternalRoots: [approvedExternalRoot],
    };
    const items = await resolver.resolvePriorContextItems(
      manifestPath,
      [[1]],
      revisionOne.steps,
      1,
      projectionOptions
    );
    assert.deepStrictEqual(
      items[0].transcript?.map((entry) => entry.kind),
      ["thinking", "text"]
    );
    assert.strictEqual(
      items[0].text,
      undefined,
      "structured records use transcript entries instead of responseText"
    );
    assert.strictEqual(items[0].earlierAttempts?.latest.number, 2);
    assert.deepStrictEqual(
      items[0].earlierAttempts?.attempts.map(({ number }) => number),
      [1]
    );
    assert.deepStrictEqual(
      {
        count: items[0].earlierAttempts?.count,
        filesChanged: items[0].earlierAttempts?.filesChanged,
      },
      {
        count: 1,
        filesChanged: [
          { path: "src/old.ts", operation: "modified", added: 3, removed: 3 },
          { path: "src/new.ts", operation: "created", added: 2, removed: 1 },
          {
            path: path.join(approvedExternalRoot, "external.ts"),
            operation: "modified",
            added: 1,
            removed: 1,
          },
        ],
      }
    );
    const injected = buildPriorContextXmlFromItems(items);
    assert.match(
      injected,
      /<earlierAttempts count="1">[\s\S]*Edited src\/old\.ts \+3 -3[\s\S]*<\/earlierAttempts>/
    );
    const preview = await PriorContextPreviewBuilder.buildPreview(
      "step:1",
      1,
      revisionOne.steps,
      resolver,
      manifestPath,
      projectionOptions
    );
    assert.strictEqual(preview, injected);
    const summaryItems = await resolver.resolvePriorContextItems(
      manifestPath,
      [{ context: [1], detail: "summary" }],
      revisionOne.steps,
      1,
      projectionOptions
    );
    assert.strictEqual(summaryItems[0].detail, "summary");
    assert.deepStrictEqual(
      summaryItems[0].filesChanged,
      items[0].earlierAttempts.filesChanged
    );
    const summary = buildPriorContextXmlFromItems(summaryItems);
    assert.ok(summary.includes("Added src/new.ts +1\n"), summary);
    assert.ok(summary.includes("Edited src/old.ts +3 -3"), summary);
    assert.ok(
      summary.includes(
        `Edited ${path.join(approvedExternalRoot, "external.ts")} +1 -1`
      ),
      summary
    );
    assert.ok(!summary.includes("transient.ts"), summary);
    assert.ok(!summary.includes("failed.ts"), summary);
    assert.ok(!summary.includes("reasoning"), summary);
    const summaryPreview = await PriorContextPreviewBuilder.buildPreview(
      "step:summary:1",
      1,
      revisionOne.steps,
      resolver,
      manifestPath,
      projectionOptions
    );
    assert.strictEqual(summaryPreview, summary);
  });

  test("uses finalStep definition prompts and renders script passes from script output", async () => {
    const promptTarget = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 0,
    } as const;
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target: promptTarget,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "the authored final prompt",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target: promptTarget,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "final response" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 3,
        target: promptTarget,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
    ]);
    const resolver = new RunOutputResolver(recorder);
    const promptItems = await resolver.resolvePriorContextItems(
      manifestPath,
      ["finalStepPrevious"],
      revisionOne.steps,
      1,
      { workspaceRoot }
    );
    assert.strictEqual(promptItems[0].prompt, "original final step");

    const scriptDefinition: WorkflowDefinitionSnapshot = {
      ...revisionOne,
      finalStep: { type: "script", script: "node verify.js" },
    };
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED,
        timestampMs: 4,
        payload: {
          definitionRevision: 2,
          priorDefinitionRevision: 1,
          definition: scriptDefinition,
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 5,
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: {
          kind: "script",
          startReason: "initial",
          prompt: "node verify.js",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
        timestampMs: 6,
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: {
          command: "node verify.js",
          stdout: "verified",
          stderr: "",
          exitCode: 0,
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 7,
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 2,
        payload: { terminalState: "completed" },
      },
    ]);
    const scriptItems = await resolver.resolvePriorContextItems(
      manifestPath,
      ["finalStepAll"],
      revisionOne.steps,
      1,
      { workspaceRoot }
    );
    assert.strictEqual(scriptItems[1].scriptOutput?.stdout, "verified");
    assert.ok(
      buildPriorContextXmlFromItems(scriptItems).includes(
        "<command>\nnode verify.js\n</command>"
      )
    );
    assert.ok(
      buildPriorContextXmlFromItems(scriptItems).includes(
        '<step index="2" type="finalStep">'
      )
    );

    const mixedItems = await resolver.resolvePriorContextItems(
      manifestPath,
      [
        { context: "finalStepAll", detail: "summary" },
        { context: "finalStepPrevious", detail: "full" },
      ],
      revisionOne.steps,
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      mixedItems.map((item) => [item.index, item.detail]),
      [
        [0, "summary"],
        [1, "full"],
      ],
      "every pass is selected, and only the latest one is upgraded to full"
    );
  });

  test("renders only the steps a full previous selector chose in full", async () => {
    const steps = [
      { prompt: "first" },
      { prompt: "second" },
      { prompt: "third" },
    ];
    const promptRunManifest = await recorder.initializeRunAt(
      path.join(workspaceRoot, "run-2026-07-21T00-00-00-000Z"),
      "resolver-workflow",
      1,
      1,
      EXECUTION_STATES.RUNNING,
      1,
      { workflowName: "three prompts", steps }
    );
    await recorder.appendEvents(
      promptRunManifest,
      steps.flatMap((step, stepIndex) => {
        const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex } as const;
        const common = {
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
        };
        return [
          {
            ...common,
            eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
            timestampMs: stepIndex * 3 + 1,
            payload: {
              kind: "ai" as const,
              startReason: "initial" as const,
              prompt: step.prompt,
            },
          },
          {
            ...common,
            eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
            timestampMs: stepIndex * 3 + 2,
            responseKind: "ai" as const,
            payload: {
              cliOutput: {
                structured: {
                  events: [
                    { type: "text", data: { text: `${step.prompt} output` } },
                  ],
                  metadata: {},
                },
                elapsed: 1,
                isStreaming: false,
              },
            },
          },
          {
            ...common,
            eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
            timestampMs: stepIndex * 3 + 3,
            payload: { terminalState: "completed" as const },
          },
        ];
      })
    );
    const resolver = new RunOutputResolver(recorder);
    const items = await resolver.resolvePriorContextItems(
      promptRunManifest,
      [
        { context: { previous: 3 }, detail: "summary" },
        { context: "previous", detail: "full" },
      ],
      steps,
      3,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      items.map((item) => [item.index, item.detail]),
      [
        [0, "summary"],
        [1, "summary"],
        [2, "full"],
      ]
    );
  });

  suite("read cutoff", () => {
    const stepAttempt = (
      target: OutputExecutionTarget,
      text: string,
      timestampMs: number,
      attemptIndex = 0
    ): WorkflowTimelineEventDraft[] => {
      const common = { target, runIndex: 0, attemptIndex };
      return [
        {
          ...common,
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs,
          definitionRevision: 1,
          payload: {
            kind: "ai" as const,
            startReason: "initial" as const,
            prompt: text,
          },
        },
        {
          ...common,
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs,
          definitionRevision: 1,
          responseKind: "ai" as const,
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
        {
          ...common,
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
          timestampMs,
          definitionRevision: 1,
          payload: { terminalState: "completed" as const },
        },
      ];
    };
    const queue = (stepIndex: number) =>
      ({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex }) as const;
    const finalPass = (loopIndex: number) =>
      ({ kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex }) as const;
    const steps = [{ prompt: "one" }, { prompt: "two" }, { prompt: "three" }];
    let cutManifest: string;
    setup(async () => {
      cutManifest = await recorder.initializeRunAt(
        path.join(workspaceRoot, "run-2026-07-22T00-00-00-000Z"),
        "resolver-workflow",
        1,
        1,
        EXECUTION_STATES.RUNNING,
        1,
        { workflowName: "three prompts", steps }
      );
    });

    test("hides events, passes and revisions recorded after the cutoff", async () => {
      const resolver = new RunOutputResolver(recorder);
      const first = await recorder.appendEvents(cutManifest, [
        ...stepAttempt(queue(0), "step one", 10),
        ...stepAttempt(queue(1), "step two", 20),
        ...stepAttempt(finalPass(0), "pass one", 30),
      ]);
      const cutoffSequence = first[first.length - 1].sequence;
      await recorder.appendEvents(cutManifest, [
        ...stepAttempt(queue(2), "step three", 40),
        ...stepAttempt(finalPass(1), "pass two", 50),
        // A retry of step one finishing after the cutoff.
        ...stepAttempt(queue(0), "step one retried", 60, 1),
      ]);
      const read = (
        contexts: Parameters<RunOutputResolver["resolvePriorContextItems"]>[1],
        boundary: number,
        finalStepPassesVisible?: number
      ) =>
        resolver.resolvePriorContextItems(
          cutManifest,
          contexts,
          steps,
          boundary,
          { workspaceRoot },
          undefined,
          { maxSequence: cutoffSequence, finalStepPassesVisible }
        );

      const all = await read(["all", "finalStepAll"], 3, 1);
      assert.deepStrictEqual(
        all.map((item) => [
          item.type ?? "queue",
          item.index,
          getPriorText(item),
        ]),
        [
          ["queue", 0, "step one"],
          ["queue", 1, "step two"],
          ["finalStep", 0, "pass one"],
        ]
      );
      // Without the cutoff everything, including the retry, is visible.
      const unbounded = await resolver.resolvePriorContextItems(
        cutManifest,
        ["all", "finalStepAll"],
        steps,
        3,
        { workspaceRoot }
      );
      assert.strictEqual(unbounded.length, 5);
      assert.strictEqual(getPriorText(unbounded[0]), "step one retried");

      // The queue boundary bounds `previous` and explicit numbers alike.
      assert.deepStrictEqual(
        (await read([{ previous: 5 }], 1)).map((item) => item.index),
        [0]
      );
      assert.deepStrictEqual(
        (await read(["finalStepPrevious"], 3, 1)).map(getPriorText),
        ["pass one"]
      );
      assert.deepStrictEqual(await read(["finalStepAll"], 3, 0), []);
    });

    test("ignores a definition revision committed after the launch", async () => {
      const resolver = new RunOutputResolver(recorder);
      await recorder.commitDefinitionRevisionIfNewer(
        cutManifest,
        2,
        revisionTwo,
        5
      );
      const written = await recorder.appendEvents(cutManifest, [
        ...stepAttempt(queue(0), "step one", 10),
      ]);
      const read = (cutoff?: {
        maxSequence: number;
        maxDefinitionRevision: number;
      }) =>
        resolver.resolvePriorContextItems(
          cutManifest,
          ["previous"],
          [],
          1,
          { workspaceRoot },
          undefined,
          cutoff
        );
      // Steps are only known through the definition the attempt ran under:
      // the later revision hides revision 1's attempts unless it is cut off.
      assert.deepStrictEqual(await read(), []);
      assert.deepStrictEqual(
        (
          await read({
            maxSequence: written[written.length - 1].sequence,
            maxDefinitionRevision: 1,
          })
        ).map(getPriorText),
        ["step one"]
      );
    });
  });

  test("uses only the addressed run and skips an interrupted-only attempt", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const interruptedTarget = {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 1,
    } as const;
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "appended to old run",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "older run output" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 3,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 4,
        target: interruptedTarget,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { kind: "ai", startReason: "initial", prompt: "interrupted" },
      },
    ]);
    const resolver = new RunOutputResolver(recorder);
    assert.deepStrictEqual(
      await resolver
        .resolvePriorContextItems(
          manifestPath,
          ["previous"],
          revisionOne.steps,
          2,
          { workspaceRoot }
        )
        .then((items) => items.map(getPriorText)),
      ["older run output"]
    );
    assert.deepStrictEqual(
      await resolver.resolvePriorContextItems(
        manifestPath,
        [[2]],
        revisionOne.steps,
        2,
        { workspaceRoot }
      ),
      []
    );
    const otherRunDir = path.join(workspaceRoot, "run-newer");
    const otherManifest = await recorder.initializeRunAt(
      otherRunDir,
      "resolver-workflow",
      2,
      1,
      EXECUTION_STATES.RUNNING,
      1,
      revisionOne
    );
    await recorder.appendEvents(otherManifest, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { kind: "ai", startReason: "initial", prompt: "newer run" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "newer run output" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 3,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
    ]);
    assert.deepStrictEqual(
      await resolver
        .resolvePriorContextItems(
          manifestPath,
          ["previous"],
          revisionOne.steps,
          2,
          { workspaceRoot }
        )
        .then((items) => items.map(getPriorText)),
      ["older run output"]
    );
  });

  test("resolves a workflow step from its timeline and includes child output", async () => {
    const rootKey = "parent-workflow-2026-11-26T22-00-00" as never;
    const rootRun = "run-2026-11-26T22-00-00-000Z" as never;
    const childEntry = { segment: "3f9c2a1b7d4e", attempt: 1 };
    const grandchildEntry = { segment: "p1", attempt: 1 };
    const workflowStep = {
      type: "workflow" as const,
      workflow: "waves/child.yaml",
      name: "child",
    };
    const secondParentStep = { prompt: "next parent step" };
    // The parent is a real run of the tree; its children live under it.
    const parentManifestPath = await recorder.initializeRunAt(
      WorkflowPaths.runDir(workspaceRoot, rootKey, rootRun),
      rootKey,
      1,
      1,
      EXECUTION_STATES.RUNNING,
      1,
      {
        workflowName: "parent",
        steps: [workflowStep, secondParentStep],
      }
    );
    const childDir = WorkflowPaths.childRunDir(
      workspaceRoot,
      rootKey,
      rootRun,
      [childEntry]
    );
    const childManifest = await recorder.initializeRunAt(
      childDir,
      rootKey,
      1,
      10,
      EXECUTION_STATES.COMPLETED,
      1,
      {
        workflowName: "child",
        steps: [{ type: "workflow", workflow: "nested/grandchild.yaml" }],
      }
    );
    const grandchildManifest = await recorder.initializeRunAt(
      WorkflowPaths.childRunDir(workspaceRoot, rootKey, rootRun, [
        childEntry,
        grandchildEntry,
      ]),
      rootKey,
      1,
      11,
      EXECUTION_STATES.COMPLETED,
      1,
      {
        workflowName: "grandchild",
        steps: [
          { prompt: "grandchild prompt" },
          { type: "workflow", workflow: "nested/root.yaml" },
        ],
      }
    );
    await recorder.appendEvents(grandchildManifest, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 12,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "grandchild prompt",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 13,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "grandchild response" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: 14,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          // A child that left no run behind.
          child: { segment: "p2", attempt: 1 },
          outcome: { status: "completed" },
        },
      },
    ]);
    await recorder.appendEvents(childManifest, [
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: 14,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 1,
        definitionRevision: 1,
        payload: {
          child: grandchildEntry,
          outcome: { status: "completed" },
        },
      },
    ]);
    await recorder.appendEvents(parentManifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: 13,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 4,
        definitionRevision: 1,
        payload: {
          resolvedWorkflowPath: "/private/absolute/child.yaml",
          child: childEntry,
          outcome: { status: "completed" },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 15,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "next parent step",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 16,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [
                { type: "text", data: { text: "second parent response" } },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
    ]);
    const items = await new RunOutputResolver(
      recorder
    ).resolvePriorContextItems(
      parentManifestPath,
      ["previous"],
      [workflowStep],
      1,
      {
        workspaceRoot,
      }
    );
    const xml = buildPriorContextXmlFromItems(items);
    assert.match(xml, /workflow="waves\/child\.yaml"/);
    assert.ok(!xml.includes("/private/absolute"), xml);
    assert.ok(xml.includes("grandchild response"), xml);
    assert.ok(xml.includes("<childRunUnavailable/>"), xml);
    assert.strictEqual(xml.split("grandchild response").length - 1, 1, xml);
    const preview = await PriorContextPreviewBuilder.buildPreview(
      "previous",
      1,
      [workflowStep],
      new RunOutputResolver(recorder),
      parentManifestPath,
      { workspaceRoot }
    );
    assert.strictEqual(preview, xml);
    const summaryContext = await new RunOutputResolver(
      recorder
    ).resolvePriorContextItems(
      parentManifestPath,
      [{ context: "previous", detail: "summary" }],
      [workflowStep],
      1,
      { workspaceRoot }
    );
    const summaryXml = buildPriorContextXmlFromItems(summaryContext);
    const summaryPreview = await PriorContextPreviewBuilder.buildPreview(
      "previous:summary",
      1,
      [workflowStep],
      new RunOutputResolver(recorder),
      parentManifestPath,
      { workspaceRoot }
    );
    assert.strictEqual(summaryPreview, summaryXml);
    const previousTwo = await new RunOutputResolver(
      recorder
    ).resolvePriorContextItems(
      parentManifestPath,
      [{ previous: 2 }],
      [workflowStep, secondParentStep],
      2,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      previousTwo.map((item) => item.index),
      [0, 1]
    );

    await fs.rm(childDir, { recursive: true, force: true });
    const missingItems = await new RunOutputResolver(
      recorder
    ).resolvePriorContextItems(
      parentManifestPath,
      ["previous"],
      [workflowStep],
      1,
      {
        workspaceRoot,
      }
    );
    assert.ok(
      buildPriorContextXmlFromItems(missingItems).includes(
        "<childRunUnavailable/>"
      )
    );

    await recorder.appendEvents(parentManifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: 14,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 5,
        definitionRevision: 1,
        payload: {
          child: { segment: "../../invalid", attempt: 1 },
          outcome: { status: "completed" },
        },
      },
    ]);
    const invalidItems = await new RunOutputResolver(
      recorder
    ).resolvePriorContextItems(
      parentManifestPath,
      ["previous"],
      [workflowStep],
      1,
      {
        workspaceRoot,
      }
    );
    // A segment that is not a valid child path reads no run at all.
    assert.strictEqual(invalidItems[0]?.subWorkflow?.children, undefined);
  });

  test("every lane of a parallel group of workflow members resolves its metadata through $step ranges", async () => {
    const lanes = [
      {
        name: "lane a",
        segment: "00000000000a",
        workflow: "waves/lane-a.yaml",
        response: "lane a response",
      },
      {
        name: "lane b",
        segment: "00000000000b",
        workflow: "waves/lane-b.yaml",
        response: "lane b response",
      },
      {
        name: "lane c",
        segment: "00000000000c",
        workflow: "waves/lane-c.yaml",
        response: "lane c response",
      },
    ];
    const members = lanes.map((lane) => ({
      type: "workflow" as const,
      workflow: lane.workflow,
      name: lane.name,
    }));
    const rootKey = "parallel-parent-workflow-2026-11-26T22-00-00" as never;
    const rootRun = "run-2026-11-26T22-00-00-000Z" as never;
    const parentManifestPath = await recorder.initializeRunAt(
      WorkflowPaths.runDir(workspaceRoot, rootKey, rootRun),
      rootKey,
      1,
      1,
      EXECUTION_STATES.RUNNING,
      1,
      {
        workflowName: "parent",
        steps: [...members, { prompt: "after the lanes" }],
        parallelGroups: [
          { id: "lanes", startIndex: 0, endIndex: 2, failFast: false },
        ],
      }
    );
    for (const [index, lane] of lanes.entries()) {
      const childManifestPath = await recorder.initializeRunAt(
        WorkflowPaths.childRunDir(workspaceRoot, rootKey, rootRun, [
          { segment: lane.segment, attempt: 1 },
        ]),
        rootKey,
        1,
        10,
        EXECUTION_STATES.COMPLETED,
        1,
        { workflowName: lane.name, steps: [{ prompt: `${lane.name} prompt` }] }
      );
      await recorder.appendEvents(childManifestPath, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 20 + index,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: `${lane.name} prompt`,
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 21 + index,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text: lane.response } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
      await recorder.appendEvents(parentManifestPath, [
        {
          eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
          timestampMs: 30 + index,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            resolvedWorkflowPath: `/private/absolute/${lane.workflow}`,
            child: { segment: lane.segment, attempt: 1 },
            outcome: { status: "completed" },
          },
        },
      ]);
    }
    const steps = [...members, { prompt: "after the lanes" }];
    const resolver = new RunOutputResolver(recorder);
    const items = await resolver.resolvePriorContextItems(
      parentManifestPath,
      [{ context: [1, 2, 3], detail: "full" }],
      steps,
      3,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      items.map((item) => item.index),
      [0, 1, 2]
    );
    const xml = buildPriorContextXmlFromItems(items);
    for (const lane of lanes) {
      assert.ok(
        xml.includes(`name="${lane.name}" workflow="${lane.workflow}"`),
        xml
      );
      assert.ok(xml.includes(`child="${lane.segment}#1"`), xml);
      assert.ok(xml.includes(lane.response), xml);
    }
    assert.ok(!xml.includes("/private/absolute"), xml);
    const fullPreview = await PriorContextPreviewBuilder.buildPreview(
      "step:1-3",
      3,
      steps,
      resolver,
      parentManifestPath,
      { workspaceRoot }
    );
    assert.strictEqual(fullPreview, xml);

    const summaryItems = await resolver.resolvePriorContextItems(
      parentManifestPath,
      [{ context: [1, 2, 3], detail: "summary" }],
      steps,
      3,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      summaryItems.map((item) => item.index),
      [0, 1, 2]
    );
    const summaryXml = buildPriorContextXmlFromItems(summaryItems);
    for (const lane of lanes) {
      // The summary detail attribute sits between the name and the workflow.
      assert.ok(summaryXml.includes(`name="${lane.name}"`), summaryXml);
      assert.ok(summaryXml.includes(`workflow="${lane.workflow}"`), summaryXml);
      assert.ok(summaryXml.includes(`child="${lane.segment}#1"`), summaryXml);
    }
    const summaryPreview = await PriorContextPreviewBuilder.buildPreview(
      "step:summary:1-3",
      3,
      steps,
      resolver,
      parentManifestPath,
      { workspaceRoot }
    );
    assert.strictEqual(summaryPreview, summaryXml);
  });

  test("a workflow step that failed before a child run existed still has output for later prompts", async () => {
    const workflowStep = {
      type: "workflow" as const,
      workflow: "waves/cycle.yaml",
      name: "cyclic lane",
      onFail: "continue" as const,
    };
    await recorder.updateManifest(manifestPath, (manifest) => ({
      ...manifest,
      initialDefinition: {
        workflowName: "parent",
        steps: [workflowStep, { prompt: "next parent step" }],
      },
    }));
    // The event the executor writes from `settleFailure`: no child identity.
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: 5,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          outcome: {
            status: "failed",
            failedToStart: true,
            failureMessage: "Sub-workflow cycle detected: a.yaml → a.yaml",
          },
        },
      },
    ]);
    const resolver = new RunOutputResolver(recorder);
    for (const detail of ["full", "summary"] as const) {
      const items = await resolver.resolvePriorContextItems(
        manifestPath,
        [{ context: "previous", detail }],
        [workflowStep],
        1,
        { workspaceRoot }
      );
      assert.strictEqual(items.length, 1, `${detail}: the step is not skipped`);
      const xml = buildPriorContextXmlFromItems(items);
      assert.match(xml, /type="workflow" name="cyclic lane"/, xml);
      assert.match(xml, /outcome="failed"/, xml);
      assert.ok(xml.includes("Sub-workflow cycle detected"), xml);
      assert.ok(!xml.includes("workflowKey="), xml);
      assert.ok(!xml.includes("<childRunUnavailable/>"), xml);
      assert.ok(!xml.includes("read_output"), xml);
    }
  });

  test("does not resolve a skipped step's pre-condition output as its response", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        phase: EXECUTION_PHASES.PRE_CONDITION,
        definitionRevision: 1,
        payload: {
          kind: "condition",
          startReason: "initial",
          prompt: "check whether to run",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target,
        runIndex: 0,
        attemptIndex: 0,
        phase: EXECUTION_PHASES.PRE_CONDITION,
        definitionRevision: 1,
        responseKind: "condition",
        payload: {
          cliOutput: {
            structured: {
              events: [
                { type: "text", data: { text: "checking before skip" } },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
    ]);

    const resolver = new RunOutputResolver(recorder);
    const attempts = [];
    for await (const event of resolver.streamAttempts(manifestPath)) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        attempts.push(event.attempt);
      }
    }
    assert.strictEqual(
      getStepOutputText(
        { output: attempts[0]?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "checking before skip"
    );
    assert.strictEqual(attempts[0]?.kind, "condition");
    assert.strictEqual(
      await resolver.resolveAttempt(manifestPath, target, 0, 0),
      undefined,
      "a step-output lookup must not return the condition's attempt"
    );
    assert.strictEqual(
      (await resolver.resolveLatestAttempts(manifestPath, [target])).has(
        "queue:0"
      ),
      false,
      "read_output and prior context must not treat condition output as step output"
    );
    assert.deepStrictEqual(
      await resolver.resolvePriorContextItems(
        manifestPath,
        [[1]],
        [{ prompt: "the step prompt" }],
        1,
        { workspaceRoot }
      ),
      [],
      "a step that never started has no prior-context response"
    );
  });

  test("uses an interrupted step's partial response instead of its pre-condition output", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        phase: EXECUTION_PHASES.PRE_CONDITION,
        definitionRevision: 1,
        payload: {
          kind: "condition",
          startReason: "initial",
          prompt: "check before step",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target,
        runIndex: 0,
        attemptIndex: 0,
        phase: EXECUTION_PHASES.PRE_CONDITION,
        definitionRevision: 1,
        responseKind: "condition",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "condition output" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 3,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "the actual step prompt",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 4,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [
                { type: "text", data: { text: "partial step response" } },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: true,
          },
        },
      },
    ]);

    const resolver = new RunOutputResolver(recorder);
    const latest = await resolver.resolveLatestAttempts(manifestPath, [target]);
    assert.strictEqual(
      getStepOutputText(
        { output: latest.get("queue:0")?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "partial step response"
    );
    assert.strictEqual(latest.get("queue:0")?.prompt, "the actual step prompt");
    assert.strictEqual(
      getStepOutputText(
        {
          output: (await resolver.resolveAttempt(manifestPath, target, 0, 0))
            ?.output,
        },
        StepOutputTextMode.TRANSCRIPT
      ),
      "partial step response"
    );
    const items = await resolver.resolvePriorContextItems(
      manifestPath,
      [[1]],
      [{ prompt: "the actual step prompt" }],
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(items.map(getPriorText), ["partial step response"]);
  });

  test("source restores old setup and condition records so AI output and usage win", async () => {
    const queueTarget = {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    } as const;
    const finalTarget = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 0,
    } as const;
    const attemptEvents = [
      {
        timestampMs: 1,
        target: queueTarget,
        phase: EXECUTION_PHASES.WORKTREE_SETUP,
        kind: TIMELINE_ATTEMPT_KINDS.SETUP,
        source: SCRIPT_OUTPUT_SOURCES.WORKTREE_SETUP,
        scriptText: "npm ci output",
      },
      {
        timestampMs: 3,
        target: finalTarget,
        phase: EXECUTION_PHASES.PRE_CONDITION,
        kind: TIMELINE_ATTEMPT_KINDS.CONDITION,
        source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
        scriptText: "pre-condition output",
      },
    ] as const;
    const events: WorkflowTimelineEventDraft[] = [];
    for (const item of attemptEvents) {
      events.push(
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: item.timestampMs,
          target: item.target,
          runIndex: 0,
          attemptIndex: 0,
          phase: item.phase,
          definitionRevision: 1,
          payload: {
            kind: item.kind,
            startReason: "initial",
            prompt: item.scriptText,
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: item.timestampMs + 1,
          target: item.target,
          runIndex: 0,
          attemptIndex: 0,
          phase: item.phase,
          definitionRevision: 1,
          // Old completed records used `script` even for setup/conditions.
          responseKind: TIMELINE_ATTEMPT_KINDS.SCRIPT,
          payload: {
            cliOutput: {
              elapsed: 1,
              isStreaming: false,
              source: item.source,
              structured: {
                events: [{ type: "text", data: { text: item.scriptText } }],
                metadata: {},
              },
            },
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: item.timestampMs + 2,
          target: item.target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: TIMELINE_ATTEMPT_KINDS.AI,
            startReason: "initial",
            prompt: `AI prompt ${item.scriptText}`,
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: item.timestampMs + 3,
          target: item.target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: TIMELINE_ATTEMPT_KINDS.AI,
          payload: {
            cliOutput: {
              elapsed: 1,
              isStreaming: false,
              tokens: { prompt: 11, completion: 7, total: 18 },
              structured: {
                events: [
                  {
                    type: "text",
                    data: { text: `AI response ${item.scriptText}` },
                  },
                ],
                metadata: {},
              },
            },
          },
        }
      );
    }
    await recorder.appendEvents(manifestPath, events);

    const resolver = new RunOutputResolver(recorder);
    const latest = await resolver.resolveLatestAttempts(manifestPath, [
      queueTarget,
      finalTarget,
    ]);
    for (const [key, expected] of [
      ["queue:0", "AI response npm ci output"],
      ["final:0", "AI response pre-condition output"],
    ] as const) {
      const attempt = latest.get(key);
      assert.strictEqual(attempt?.kind, TIMELINE_ATTEMPT_KINDS.AI);
      assert.strictEqual(
        getStepOutputText(
          { output: attempt?.output },
          StepOutputTextMode.TRANSCRIPT
        ),
        expected
      );
    }

    const usage = await collectLatestAttemptUsage(
      resolver.streamAttempts(manifestPath)
    );
    assert.strictEqual(usage.get("queue:0")?.tokens.total, 18);
    assert.strictEqual(usage.get("final:0")?.tokens.total, 18);

    const priorItems = await resolver.resolvePriorContextItems(
      manifestPath,
      [[1]],
      [{ prompt: "the step prompt" }],
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(priorItems.map(getPriorText), [
      "AI response npm ci output",
    ]);
  });

  test("folds streamed deltas and their later aggregate exactly once", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "fold this",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "" } }],
              metadata: {},
            },
            elapsed: 0,
            isStreaming: true,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
        timestampMs: 3,
        target,
        runIndex: 0,
        attemptIndex: 0,
        payload: { chunk: "the " },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
        timestampMs: 4,
        target,
        runIndex: 0,
        attemptIndex: 0,
        payload: { chunk: "answer" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 5,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "the answer" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 6,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
    ]);

    const settled = [];
    for await (const event of new RunOutputResolver(recorder).streamAttempts(
      manifestPath
    )) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        settled.push(event);
      }
    }

    assert.strictEqual(settled.length, 1);
    assert.strictEqual(
      getStepOutputText(
        { output: settled[0].attempt.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "the answer"
    );
    assert.strictEqual(
      getStepOutputText(
        { output: settled[0].attempt.output },
        StepOutputTextMode.TRANSCRIPT
      ).split("the answer").length,
      2,
      "the aggregate must supersede the earlier deltas rather than append them"
    );
    assert.strictEqual(settled[0].unterminated, false);
  });

  test("yields unterminated attempts at end-of-stream", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "interrupted",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "" } }],
              metadata: {},
            },
            elapsed: 0,
            isStreaming: true,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
        timestampMs: 3,
        target,
        runIndex: 0,
        attemptIndex: 0,
        payload: { chunk: "partial output" },
      },
    ]);

    const settled = [];
    for await (const event of new RunOutputResolver(recorder).streamAttempts(
      manifestPath
    )) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        settled.push(event);
      }
    }

    assert.strictEqual(settled.length, 1);
    assert.strictEqual(settled[0].unterminated, true);
    assert.strictEqual(
      getStepOutputText(settled[0].attempt, StepOutputTextMode.TRANSCRIPT),
      "partial output",
      "interrupted attempts retain their streamed text in the event projection"
    );
    assert.strictEqual(settled[0].attempt.terminalState, undefined);
  });

  test("treats recorded phase script execution as terminal", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const identity = {
      target,
      runIndex: 0,
      definitionRevision: 1,
      phase: "endCondition" as const,
    };
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        ...identity,
        attemptIndex: 0,
        payload: {
          kind: "condition",
          startReason: "initial",
          prompt: "true",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        ...identity,
        attemptIndex: 0,
        responseKind: "condition",
        payload: {
          cliOutput: {
            structured: { events: [], metadata: {} },
            elapsed: 1,
            isStreaming: false,
            source: "endCondition",
            scriptVerdict: {
              compareSource: "stdout",
              operator: "contains",
              expected: "pass",
              actual: "pass",
              outcome: "passed",
              action: "continue",
              durationMs: 1,
            },
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
        timestampMs: 3,
        ...identity,
        attemptIndex: 0,
        payload: { command: "true", stdout: "", stderr: "", exitCode: 0 },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 4,
        ...identity,
        attemptIndex: 1,
        payload: {
          kind: "condition",
          startReason: "initial",
          prompt: "true",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 5,
        ...identity,
        attemptIndex: 1,
        responseKind: "condition",
        payload: {
          cliOutput: {
            structured: { events: [], metadata: {} },
            elapsed: 1,
            isStreaming: false,
            source: "endCondition",
          },
        },
      },
    ]);

    const settled = [];
    for await (const event of new RunOutputResolver(recorder).streamAttempts(
      manifestPath
    )) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        settled.push(event);
      }
    }

    assert.deepStrictEqual(
      settled.map(({ unterminated, attempt }) => [
        unterminated,
        attempt.terminalState,
      ]),
      [
        [false, "completed"],
        [true, undefined],
      ]
    );
  });

  test("preserves recorded response kinds and uses source only for legacy events", async () => {
    const kinds = ["ai", "script", "condition", undefined] as const;
    const targets = kinds.map(
      (_, stepIndex) =>
        ({
          kind: FINAL_STEP_PHASES.QUEUE,
          stepIndex,
        }) as const
    );
    const drafts: WorkflowTimelineEventDraft[] = [];
    for (const [stepIndex, responseKind] of kinds.entries()) {
      const target = targets[stepIndex];
      drafts.push(
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: stepIndex * 3 + 1,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: `step ${stepIndex}`,
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: stepIndex * 3 + 2,
          target,
          runIndex: 0,
          attemptIndex: 0,
          ...(responseKind ? { responseKind } : {}),
          payload: {
            cliOutput: {
              structured: {
                events: [
                  { type: "text", data: { text: `output ${stepIndex}` } },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
              ...(stepIndex === 3 ? { source: "script" } : {}),
            },
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
          timestampMs: stepIndex * 3 + 3,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: { terminalState: "completed" },
        }
      );
    }
    await recorder.appendEvents(manifestPath, drafts);

    const settled = [];
    for await (const event of new RunOutputResolver(recorder).streamAttempts(
      manifestPath
    )) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        settled.push(event.attempt);
      }
    }

    assert.deepStrictEqual(
      settled.map((attempt) => attempt.kind),
      ["ai", "script", "condition", "script"]
    );
  });

  test("folds a follow-up recorded after run termination into the settled attempt", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const identity = { target, runIndex: 0, attemptIndex: 0 } as const;
    const output = (response: string): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 2,
      ...identity,
      definitionRevision: 1,
      responseKind: "ai",
      payload: {
        cliOutput: {
          structured: {
            events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: response } }],
            metadata: {},
          },
          elapsed: 1,
          isStreaming: false,
        },
      },
    });
    // Shape of a real run: the turn ends with a short acknowledgement, the run
    // completes, then a post-completion follow-up in the same session does the
    // actual work and re-records the cumulative aggregate.
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        ...identity,
        definitionRevision: 1,
        payload: { kind: "ai", startReason: "initial", prompt: "run it" },
      },
      output("Waiting for the tests."),
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 3,
        ...identity,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.RUN_TERMINATED,
        timestampMs: 4,
        payload: { executionState: EXECUTION_STATES.COMPLETED, stepCount: 1 },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED,
        timestampMs: 5,
        ...identity,
        definitionRevision: 1,
        payload: { responseTextLength: 0, eventCount: 0 },
      },
      output("Waiting for the tests. All passed; committed."),
    ]);

    const resolver = new RunOutputResolver(recorder);
    const settled = [];
    for await (const event of resolver.streamAttempts(manifestPath)) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        settled.push(event);
      }
    }
    assert.deepStrictEqual(
      settled.map((event) => [event.continuation, event.unterminated]),
      [
        [false, false],
        [true, false],
      ]
    );

    const expected = "Waiting for the tests. All passed; committed.";
    const latest = (
      await resolver.resolveLatestAttempts(manifestPath, [target])
    ).get("queue:0");
    assert.strictEqual(
      getStepOutputText(
        { output: latest?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      expected
    );
    assert.strictEqual(latest?.prompt, "run it");
    assert.strictEqual(latest?.terminalState, "completed");

    const single = await resolver.resolveAttempt(manifestPath, target, 0, 0);
    assert.strictEqual(
      getStepOutputText(
        { output: single?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      expected
    );
    assert.strictEqual(single?.prompt, "run it");

    const priorItems = await resolver.resolvePriorContextItems(
      manifestPath,
      [[1]],
      [{ prompt: "run it" }],
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(priorItems.map(getPriorText), [expected]);
  });

  test("keeps a settled step's prior context when a later follow-up records no output", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const identity = { target, runIndex: 0, attemptIndex: 0 } as const;
    // Shape of a real interactive run: the step completes, then follow-up
    // turns in the same session (e.g. a harness slash command) append
    // follow-up records without re-recording the aggregate output.
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        ...identity,
        definitionRevision: 1,
        payload: { kind: "ai", startReason: "initial", prompt: "review it" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        ...identity,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [
                { type: CLI_EVENT_TYPES.TEXT, data: { text: "Review done." } },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 3,
        ...identity,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.RUN_TERMINATED,
        timestampMs: 4,
        payload: { executionState: EXECUTION_STATES.COMPLETED, stepCount: 1 },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED,
        timestampMs: 5,
        ...identity,
        definitionRevision: 1,
        payload: { responseTextLength: 0, eventCount: 1 },
      },
    ]);

    const resolver = new RunOutputResolver(recorder);
    const steps = [{ prompt: "review it" }, { prompt: "next" }];
    const priorItems = await resolver.resolvePriorContextItems(
      manifestPath,
      ["previous"],
      steps,
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(priorItems.map(getPriorText), ["Review done."]);

    const preview = await PriorContextPreviewBuilder.buildPreview(
      "step:1",
      1,
      steps,
      resolver,
      manifestPath,
      { workspaceRoot }
    );
    assert.match(preview, /Review done\./);
  });

  test("appends a follow-up recorded only as streamed events to the settled attempt", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const identity = { target, runIndex: 0, attemptIndex: 0 } as const;
    // Shape `recordFollowUpResponse` writes: a content-free marker plus the
    // burst as a streamed batch, with no re-recorded aggregate.
    const followUp = (
      timestampMs: number,
      events: CliEvent[]
    ): WorkflowTimelineEventDraft[] => [
      {
        eventType: TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED,
        timestampMs,
        ...identity,
        definitionRevision: 1,
        payload: { responseTextLength: 0, eventCount: events.length },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
        timestampMs,
        ...identity,
        payload: { events },
      },
    ];
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        ...identity,
        definitionRevision: 1,
        payload: { kind: "ai", startReason: "initial", prompt: "plan it" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        ...identity,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [
                {
                  type: CLI_EVENT_TYPES.FILE_EDIT,
                  data: {
                    path: "src/plan.md",
                    oldContent: "one\n",
                    newContent: "two\n",
                  },
                },
                { type: CLI_EVENT_TYPES.TEXT, data: { text: "Plan updated." } },
              ],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 3,
        ...identity,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.RUN_TERMINATED,
        timestampMs: 4,
        payload: { executionState: EXECUTION_STATES.COMPLETED, stepCount: 1 },
      },
      ...followUp(5, [
        { type: CLI_EVENT_TYPES.FOLLOW_UP_RESUMED, data: { resumedAt: 5 } },
        { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "commit it" } },
        { type: CLI_EVENT_TYPES.TEXT, data: { text: " Creating the repo." } },
      ]),
      ...followUp(6, [
        {
          type: CLI_EVENT_TYPES.FILE_EDIT,
          data: {
            path: "src/plan.md",
            oldContent: "two\n",
            newContent: "three\n",
          },
        },
        { type: CLI_EVENT_TYPES.TEXT, data: { text: " Committed." } },
      ]),
    ]);

    const resolver = new RunOutputResolver(recorder);
    const expected = "Plan updated. Creating the repo. Committed.";
    const inOrder =
      /Plan updated\.[\s\S]*Creating the repo\.[\s\S]*Committed\./;
    const single = await resolver.resolveAttempt(manifestPath, target, 0, 0);
    assert.match(
      getStepOutputText(
        { output: single?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      inOrder
    );
    assert.strictEqual(single?.prompt, "plan it");
    const latest = (
      await resolver.resolveLatestAttempts(manifestPath, [target])
    ).get("queue:0");
    assert.match(
      getStepOutputText(
        { output: latest?.output },
        StepOutputTextMode.TRANSCRIPT
      ),
      inOrder
    );

    const steps = [{ prompt: "plan it" }, { prompt: "next" }];
    const summaryItems = await resolver.resolvePriorContextItems(
      manifestPath,
      [{ context: [1], detail: "summary" }],
      steps,
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(summaryItems.map(getPriorText), [expected]);
    assert.deepStrictEqual(summaryItems[0].filesChanged, [
      { path: "src/plan.md", operation: "modified", added: 2, removed: 2 },
    ]);
    const summary = buildPriorContextXmlFromItems(summaryItems);
    assert.match(summary, /Plan updated\.\n Creating the repo\.\n Committed\./);
    assert.ok(summary.includes("Edited src/plan.md +2 -2"), summary);

    const fullItems = await resolver.resolvePriorContextItems(
      manifestPath,
      [[1]],
      steps,
      1,
      { workspaceRoot }
    );
    assert.deepStrictEqual(
      fullItems[0].transcript?.map((entry) => entry.kind),
      ["edit", "text", "userSteer", "text", "edit", "text"]
    );
  });

  suite("follow-up context window", () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const identity = { target, runIndex: 0, attemptIndex: 0 } as const;
    const contextWindow = { used: 26527, size: 1000000 };
    const started: WorkflowTimelineEventDraft = {
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
      timestampMs: 1,
      ...identity,
      definitionRevision: 1,
      payload: { kind: "ai", startReason: "initial", prompt: "just say hi" },
    };
    const followUp = (
      timestampMs: number,
      reported?: { used: number; size: number }
    ): WorkflowTimelineEventDraft[] => [
      {
        eventType: TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED,
        timestampMs,
        ...identity,
        definitionRevision: 1,
        payload: {
          responseTextLength: 6,
          eventCount: 2,
          ...(reported ? { contextWindow: reported } : {}),
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
        timestampMs,
        ...identity,
        payload: {
          events: [
            { type: CLI_EVENT_TYPES.FOLLOW_UP_RESUMED, data: { resumedAt: 5 } },
            { type: CLI_EVENT_TYPES.TEXT, data: { text: "Hi!" } },
          ],
        },
      },
    ];
    const aggregate = (
      timestampMs: number,
      tokens?: Record<string, number>
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs,
      ...identity,
      definitionRevision: 1,
      responseKind: "ai",
      payload: {
        cliOutput: {
          structured: { events: [], metadata: {} },
          elapsed: 14.4,
          isStreaming: false,
          ...(tokens
            ? { tokens: { prompt: 1, completion: 1, ...tokens } }
            : {}),
        },
      },
    });
    const terminated: WorkflowTimelineEventDraft = {
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
      timestampMs: 9,
      ...identity,
      definitionRevision: 1,
      payload: { terminalState: "completed" },
    };

    const resolveOutput = async () => {
      const resolver = new RunOutputResolver(recorder);
      const single = await resolver.resolveAttempt(manifestPath, target, 0, 0);
      const latest = (
        await resolver.resolveLatestAttempts(manifestPath, [target])
      ).get("queue:0");
      return { single: single?.output, latest: latest?.output };
    };

    test("applies a follow-up recorded before the step's usage-less aggregate", async () => {
      // The real ordering: Stop fired before the harness flushed its turn, so
      // the turn was persisted as a follow-up ahead of the step's aggregate.
      await recorder.appendEvents(manifestPath, [
        started,
        ...followUp(4, contextWindow),
        aggregate(1),
        terminated,
      ]);

      const { single, latest } = await resolveOutput();
      assert.deepStrictEqual(single?.contextWindow, contextWindow);
      assert.deepStrictEqual(latest?.contextWindow, contextWindow);
      // No usage was recorded, so none is invented.
      assert.strictEqual(single?.tokens, undefined);
    });

    test("applies a follow-up recorded after run termination", async () => {
      await recorder.appendEvents(manifestPath, [
        started,
        aggregate(2, { contextWindowUsed: 1000, contextWindowSize: 1000000 }),
        terminated,
        {
          eventType: TIMELINE_EVENT_TYPES.RUN_TERMINATED,
          timestampMs: 10,
          payload: {
            executionState: EXECUTION_STATES.COMPLETED,
            stepCount: 1,
          },
        },
        ...followUp(11, contextWindow),
      ]);

      const { single, latest } = await resolveOutput();
      assert.deepStrictEqual(single?.contextWindow, contextWindow);
      assert.deepStrictEqual(latest?.contextWindow, contextWindow);
      assert.strictEqual(single?.tokens?.contextWindowUsed, 1000);
    });

    test("lets an aggregate's own context window supersede an earlier follow-up", async () => {
      await recorder.appendEvents(manifestPath, [
        started,
        ...followUp(4, contextWindow),
        aggregate(5, { contextWindowUsed: 30000, contextWindowSize: 1000000 }),
        terminated,
      ]);

      const { single } = await resolveOutput();
      assert.strictEqual(single?.contextWindow, undefined);
      assert.strictEqual(single?.tokens?.contextWindowUsed, 30000);
    });
  });

  test("yields interleaved parallel attempts once in settle order", async () => {
    const firstTarget = {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    } as const;
    const secondTarget = {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 1,
    } as const;
    const start = (
      target: typeof firstTarget | typeof secondTarget,
      prompt: string
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
      timestampMs: 1,
      target,
      runIndex: 0,
      attemptIndex: 0,
      definitionRevision: 1,
      payload: { kind: "ai", startReason: "initial", prompt },
    });
    const output = (
      target: typeof firstTarget | typeof secondTarget
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 2,
      target,
      runIndex: 0,
      attemptIndex: 0,
      definitionRevision: 1,
      responseKind: "ai",
      payload: {
        cliOutput: {
          elapsed: 0,
          isStreaming: true,
        },
      },
    });
    const chunk = (
      target: typeof firstTarget | typeof secondTarget,
      value: string
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
      timestampMs: 3,
      target,
      runIndex: 0,
      attemptIndex: 0,
      payload: { chunk: value },
    });
    const terminate = (
      target: typeof firstTarget | typeof secondTarget,
      timestampMs: number
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
      timestampMs,
      target,
      runIndex: 0,
      attemptIndex: 0,
      definitionRevision: 1,
      payload: { terminalState: "completed" },
    });

    await recorder.appendEvents(manifestPath, [
      start(firstTarget, "first"),
      start(secondTarget, "second"),
      output(firstTarget),
      chunk(firstTarget, "first output"),
      output(secondTarget),
      chunk(secondTarget, "second output"),
      terminate(secondTarget, 4),
      chunk(firstTarget, " plus more"),
      terminate(firstTarget, 5),
    ]);

    const settled = [];
    for await (const event of new RunOutputResolver(recorder).streamAttempts(
      manifestPath
    )) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED) {
        settled.push(event);
      }
    }

    assert.deepStrictEqual(
      settled.map((event) => event.attempt.target),
      [secondTarget, firstTarget]
    );
    assert.deepStrictEqual(
      settled.map((event) =>
        getStepOutputText(
          { output: event.attempt.output },
          StepOutputTextMode.TRANSCRIPT
        )
      ),
      ["second output", "first output plus more"]
    );
    assert.strictEqual(
      new Set(settled.map((event) => event.attempt.runIndex)).size,
      1
    );
  });

  test("streams very large logs without readEvents or response truncation", async () => {
    const eventCount = 65_536;
    const response = "x".repeat(1024 * 1024);
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const eventsPath = path.join(runDirectory, TIMELINE_STORAGE_FILES.EVENTS);
    const lines: string[] = [];
    for (let index = 0; index < eventCount; index++) {
      lines.push(
        JSON.stringify({
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
          timestampMs: eventCount - index,
          workflowId: "resolver-workflow",
          runId: 1,
          sequence: index + 1,
          target,
          runIndex: 0,
          attemptIndex: 0,
          payload: { chunk: "a" },
        })
      );
    }
    lines.push(
      JSON.stringify({
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 0,
        workflowId: "resolver-workflow",
        runId: 1,
        sequence: eventCount + 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            prompt: "large",
            response,
            elapsed: 1,
            isStreaming: false,
          },
        },
      })
    );
    await fs.writeFile(eventsPath, `${lines.join("\n")}\n`, "utf8");

    class StreamingOnlyRecorder extends TimelineRecorder {
      override async readEvents(): Promise<never> {
        throw new Error("RunOutputResolver must stream events instead");
      }
    }
    const resolver = new RunOutputResolver(new StreamingOnlyRecorder());
    let chunks = 0;
    let lastSequenceKind = "";
    for await (const event of resolver.stream(manifestPath)) {
      chunks += event.kind === "streamingChunk" ? 1 : 0;
      lastSequenceKind = event.kind;
    }
    assert.strictEqual(chunks, eventCount);
    assert.strictEqual(
      lastSequenceKind,
      "output",
      "append order must win over timestamps"
    );

    const resolved = await resolver.resolveAttempt(manifestPath, target, 0, 0);
    const resolvedResponse = getStepOutputText(
      { output: resolved?.output },
      StepOutputTextMode.TRANSCRIPT
    );
    assert.strictEqual(resolvedResponse?.length, response.length);
    assert.strictEqual(resolvedResponse, response);
  });

  test("reconstructs exactly after restart at every response persistence boundary", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const boundaries: Array<{
      draft: WorkflowTimelineEventDraft;
      response: string | undefined;
      terminal?: string;
    }> = [
      {
        draft: {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 1,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: { kind: "ai", startReason: "initial", prompt: "recover" },
        },
        response: undefined,
      },
      {
        draft: {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 2,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text: "initial" } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
        response: "initial",
      },
      {
        draft: {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
          timestampMs: 3,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: { terminalState: "cancelled", reason: "restart" },
        },
        response: "initial",
        terminal: "cancelled",
      },
      {
        draft: {
          eventType: TIMELINE_EVENT_TYPES.FOLLOW_UP_RESPONSE_APPENDED,
          timestampMs: 4,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: { responseTextLength: 8, eventCount: 1 },
        },
        response: "initial",
        terminal: "cancelled",
      },
      {
        draft: {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 5,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text: "initial follow-up" } }],
                metadata: {},
              },
              elapsed: 2,
              isStreaming: false,
            },
          },
        },
        response: "initial follow-up",
        terminal: "cancelled",
      },
    ];

    for (const boundary of boundaries) {
      await recorder.appendEvents(manifestPath, [boundary.draft]);
      // A new resolver represents a process restart; it has no cache from the
      // preceding iteration and can only use the committed timeline prefix.
      const restored = await new RunOutputResolver(recorder).resolveAttempt(
        manifestPath,
        target,
        0,
        0
      );
      assert.strictEqual(
        getStepOutputText(
          { output: restored?.output },
          StepOutputTextMode.TRANSCRIPT
        ),
        boundary.response ?? ""
      );
      assert.strictEqual(restored?.terminalState, boundary.terminal);
    }
  });

  test("projects retries, scoped file events, and final loops in one pass", async () => {
    const queueTarget = {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    } as const;
    const finalLoopZero = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 0,
    } as const;
    const finalLoopOne = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 1,
    } as const;
    const workspaceFile = path.join(workspaceRoot, "src", "index.ts");
    const externalFile = path.join(approvedExternalRoot, "shared.txt");
    const fileEvents = [
      {
        type: "fileWrite" as const,
        data: {
          path: workspaceFile,
          content: "created",
          status: "completed" as const,
          success: true,
        },
      },
      {
        type: "fileEdit" as const,
        data: { path: "src/index.ts", success: true },
      },
      {
        type: "fileDelete" as const,
        data: { path: externalFile, success: true },
      },
      {
        type: "fileWrite" as const,
        data: {
          path: path.join(workspaceRoot, "failed.ts"),
          content: "",
          success: false,
        },
      },
    ];
    const output = (events: typeof fileEvents) => ({
      prompt: "prompt",
      response: "response",
      elapsed: 1,
      isStreaming: false,
      structured: { events, metadata: {} },
    });
    const start = (
      target: typeof queueTarget | typeof finalLoopZero | typeof finalLoopOne,
      runIndex: number,
      attemptIndex: number,
      startReason: "initial" | "retry" | "resumed",
      prompt = "prompt",
      kind: "ai" | "script" = "ai"
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
      timestampMs: runIndex * 100 + attemptIndex,
      target,
      runIndex,
      attemptIndex,
      definitionRevision: 1,
      payload: { kind, startReason, prompt },
    });
    const terminate = (
      target: typeof queueTarget | typeof finalLoopZero | typeof finalLoopOne,
      runIndex: number,
      attemptIndex: number,
      reason?: string
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
      timestampMs: runIndex * 100 + attemptIndex + 50,
      target,
      runIndex,
      attemptIndex,
      definitionRevision: 1,
      payload: { terminalState: "completed", ...(reason ? { reason } : {}) },
    });
    const drafts: WorkflowTimelineEventDraft[] = [
      start(queueTarget, 0, 0, "initial"),
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
        timestampMs: 2,
        target: queueTarget,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { events: fileEvents },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 3,
        target: queueTarget,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: { cliOutput: output(fileEvents) },
      },
      terminate(queueTarget, 0, 0, "initial complete"),
      start(queueTarget, 0, 1, "retry", "retry prompt"),
      terminate(queueTarget, 0, 1, "retry complete"),
      start(queueTarget, 1, 0, "resumed", "resumed prompt"),
      terminate(queueTarget, 1, 0, "latest terminal reason"),
      start(finalLoopZero, 0, 0, "initial"),
      terminate(finalLoopZero, 0, 0),
      start(finalLoopOne, 0, 0, "initial", "node check.js", "script"),
      {
        eventType: TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
        timestampMs: 12,
        target: finalLoopOne,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: {
          command: "node check.js",
          stdout: "ok",
          stderr: "",
          exitCode: 0,
        },
      },
      terminate(finalLoopOne, 0, 0),
    ];
    await recorder.appendEvents(manifestPath, drafts);

    class CountingRecorder extends TimelineRecorder {
      manifestReads = 0;
      streamReads = 0;

      override async readManifest(
        sourceManifestPath: string
      ): Promise<WorkflowRunManifest> {
        this.manifestReads++;
        return super.readManifest(sourceManifestPath);
      }

      override async *streamEvents(
        sourceManifestPath: string
      ): AsyncGenerator<WorkflowTimelineEvent, void, undefined> {
        this.streamReads++;
        yield* super.streamEvents(sourceManifestPath);
      }
    }

    const countingRecorder = new CountingRecorder();
    const projection = await new RunOutputResolver(
      countingRecorder
    ).resolveAttemptProjection(
      manifestPath,
      [queueTarget],
      [finalLoopZero, finalLoopOne],
      {
        workspaceRoot,
        approvedExternalRoots: [approvedExternalRoot],
      }
    );
    const queueProjection = projection.targets.get("queue:0");
    assert.strictEqual(countingRecorder.manifestReads, 1);
    assert.strictEqual(countingRecorder.streamReads, 1);
    assert.strictEqual(queueProjection?.attempts, 3);
    assert.deepStrictEqual(queueProjection?.latestAttempt, {
      number: 3,
      startReason: "resumed",
      terminalState: "completed",
      terminalReason: "latest terminal reason",
    });
    assert.deepStrictEqual(queueProjection?.filesChanged, [
      {
        path: "src/index.ts",
        scope: "workspace",
        operations: ["created", "modified"],
      },
      {
        path: externalFile,
        scope: "external",
        operations: ["deleted"],
      },
    ]);
    assert.strictEqual(projection.finalStep?.passCount, 2);
    assert.strictEqual(projection.finalStep?.attempts, 2);
    assert.strictEqual(
      projection.finalStep?.latestPass?.target.kind,
      "finalStep"
    );
    assert.strictEqual(
      projection.finalStep?.latestPass?.target.kind === "finalStep"
        ? projection.finalStep.latestPass.target.loopIndex
        : undefined,
      1
    );
    assert.deepStrictEqual(projection.finalStep?.latestPass?.scriptOutput, {
      command: "node check.js",
      stdout: "ok",
      stderr: "",
      exitCode: 0,
    });
  });

  test("returns empty projections when the manifest or history cannot be read", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const projection = await new RunOutputResolver().resolveAttemptProjection(
      path.join(runDirectory, "missing-manifest.json"),
      [target],
      [],
      { workspaceRoot }
    );
    assert.strictEqual(projection.targets.get("queue:0")?.attempts, 0);
    assert.deepStrictEqual(projection.targets.get("queue:0")?.filesChanged, []);
  });

  test("does not count worktree setup attempts as queue step attempts", async () => {
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    await recorder.appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { kind: "setup", startReason: "initial", prompt: "npm ci" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 2,
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 3,
        target,
        runIndex: 0,
        attemptIndex: 1,
        definitionRevision: 1,
        payload: { kind: "ai", startReason: "initial", prompt: "step" },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
        timestampMs: 4,
        target,
        runIndex: 0,
        attemptIndex: 1,
        definitionRevision: 1,
        payload: { terminalState: "completed" },
      },
    ]);
    const projection = await new RunOutputResolver(
      recorder
    ).resolveAttemptProjection(manifestPath, [target], [], { workspaceRoot });
    assert.strictEqual(projection.targets.get("queue:0")?.attempts, 1);
    assert.strictEqual(
      projection.targets.get("queue:0")?.latestAttempt?.number,
      1
    );
  });
  test("projects each settlement with the stepId its event recorded", async () => {
    const settle = (
      stepIndex: number,
      segment: string,
      stepId?: string
    ): WorkflowTimelineEventDraft => ({
      eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
      timestampMs: 1,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
      runIndex: 0,
      attemptIndex: 0,
      definitionRevision: 1,
      ...(stepId !== undefined ? { stepId } : {}),
      payload: {
        child: { segment, attempt: 1 },
        outcome: { status: "completed" },
      },
    });
    await recorder.appendEvents(manifestPath, [
      settle(0, "seg-recorded", "step-a"),
      // Written before the field existed.
      settle(1, "seg-legacy"),
    ]);

    const projection = await new RunOutputResolver(
      recorder
    ).resolveAttemptProjection(
      manifestPath,
      [
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
      ],
      [],
      { workspaceRoot }
    );

    assert.deepStrictEqual(
      projection.subWorkflowRuns?.map((run) => [
        run.output.child?.segment,
        run.stepId,
      ]),
      [
        ["seg-recorded", "step-a"],
        ["seg-legacy", undefined],
      ]
    );
  });
});
