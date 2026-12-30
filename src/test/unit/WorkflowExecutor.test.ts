import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { selectQueueRunEndFailure } from "../../utils/RunEndReasonDerivation";
import * as assert from "assert";
import { executionRuntime } from "../helpers/stepAssertions";
import { execFileSync } from "child_process";
import * as fs from "fs/promises";
import { writeFileSync } from "fs";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import {
  WorkflowExecutor,
  WorkflowExecutionContext,
} from "../../core/WorkflowExecutor";
import { PromptQueue } from "../../core/PromptQueue";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import { RecordedTargetFailureError } from "../../core/RecordedTargetFailureError";
import {
  MissingSecretError,
  UnapprovedSecretGrantsError,
} from "../../utils/SecretResolver";
import {
  EndConditionEvaluator,
  type EvaluationResult,
} from "../../core/EndConditionEvaluator";
import { EndConditionHandler } from "../../core/EndConditionHandler";
import { StatusMessageReporter } from "../../core/orchestration/StatusMessageReporter";
import type { UserFeedbackSink } from "../../core/UserFeedbackSink";
import {
  PromptFile,
  type ConditionPreset,
  type ChildRunRecord,
  type SubWorkflowOutput,
  PromptStep,
  type ScriptProperties,
  type RunRef,
  type SubWorkflowRuntimeMetadata,
  type WorkflowKey,
  type WorkflowStep,
  type WorkflowAttemptTarget,
  type SubWorkflowStep,
  isSubWorkflowStep,
  getExecutionRuntime,
} from "../../types/CtrlYokeTypes";
import {
  CLI_EVENT_TYPES,
  EXECUTION_MODES,
  HARNESS_IDS,
  CONTEXT_RESOLUTION_FAILURE_MODES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  PARALLEL_GROUP_ADMISSION,
  PROMPT_DIAGNOSTIC_CODES,
  isContextResolutionDiagnostic,
  STEP_STATUS,
  PROMPT_TERMINAL_STATUS,
  SUB_WORKFLOW_CANCELLATION_SOURCES,
  CTRLYOKE_ENV_VARS,
  CONDITION_ACTIONS,
  ERROR_BEHAVIOR_ACTIONS,
  TOKEN_TOTAL_CONFIDENCE,
  FAILURE_KINDS,
  GUARDRAIL_STOP_CODES,
  STATUS_MESSAGE_SEVERITY,
  WORKFLOW_ATTEMPT_STATUS,
  StepOutputTextMode,
  SNAPSHOT_STRATEGIES,
  SNAPSHOT_UNAVAILABLE_REASONS,
  SCRIPT_OUTPUT_SOURCES,
  SCRIPT_SOURCE_LABELS,
  HARNESS_QUOTA_SOURCES,
  HARNESS_USAGE_WINDOW_KINDS,
  HARNESS_USAGE_UNITS,
  HARNESS_USAGE_CONFIDENCE,
  PAUSE_REASON_CODES,
  type HarnessId,
} from "../../types/DashboardConstants";
import type {
  HarnessQuotaSnapshot,
  HarnessUsageWindow,
} from "../../types/UsageTypes";
import { formatVerdictSummary } from "../../core/orchestration/ScriptExecutionReporter";
import {
  TIMELINE_ATTEMPT_START_REASONS,
  TIMELINE_ATTEMPT_TERMINAL_STATES,
  TIMELINE_EVENT_TYPES,
} from "../../types/WorkflowTimelineTypes";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { getExitCode } from "../../cli/CliExitCode";
import { configService } from "../../config/CtrlYokeConfigService";
import type { SecretGrantsTrustStore } from "../../config/SecretGrantsTrustStore";
import type { CompatibilityDiagnostic } from "../../types/CompatibilityTypes";
import { CliEvent } from "../../types/WebviewMessageTypes";
import type { CliOutput } from "../../types/WebviewMessageTypes";
import { getStepOutputText } from "../../utils/StepOutputText";
import type { UniversalCliOutput } from "../../types/CliOutputTypes";
import { createNoWorktreeExecutionWorkspace } from "../../platform/PlatformAdapter";
import { Log } from "../../utils/Log";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { ScriptProcessRunner } from "../../core/orchestration/ScriptProcessRunner";
import { calculateAttemptCost } from "../../utils/ModelPricing";
import {
  LIVE_USAGE_READ_STATUS,
  readLiveUsageFile,
} from "../../utils/LiveUsageFile";
import {
  SnapshotUnavailableError,
  WorkspaceSnapshotService,
  type RawWorkspaceState,
  type SnapshotCaptureOptions,
} from "../../utils/WorkspaceSnapshotService";
import type { WorkspaceSnapshot } from "../../types/OutputHistoryTypes";
import { MockHarnessIntegration, MockPlatform } from "../helpers/mockHarness";
import type { ResolvedProperties } from "../../types/ExecutionPropertyTypes";
import { RunStartView } from "../../utils/RunStartView";
import type {
  ChildSnapshotAccess,
  ChildSnapshotEntry,
  ChildSnapshotOutcome,
} from "../../core/orchestration/ChildSnapshotRecorder";
import type {
  ResolvedWorkflowSnapshot,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { parseChildRunSegment } from "../../utils/ChildRunSelector";
import {
  writeJoinedChildRunFixture,
  runAddressFilePath,
} from "../helpers/childRunTree";
import { childRunAddressOf } from "../../utils/ChildRunIdentity";
import type {
  ChildRunAddress,
  ChildRunPathEntry,
  RunAddress,
  SubWorkflowControl,
  SubWorkflowHandle,
  SubWorkflowHost,
  SubWorkflowLaunchRequest,
  SubWorkflowParentLink,
  SubWorkflowResult,
} from "../../types/SubWorkflowTypes";
import {
  VAR_SUBSTITUTION_KINDS,
  VAR_SUBSTITUTION_POLICY,
  VAR_SUBSTITUTION_VIEWS,
} from "../../utils/VarSubstitutionPolicy";
import { STEP_TYPES, WORKTREE_MODES } from "../../types/DashboardConstants";
import { PromptFileParser } from "../../core/PromptFileParser";
import { updateQueueStep } from "../helpers/queueStepMutation";

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function makeContext(
  integration: MockHarnessIntegration
): WorkflowExecutionContext {
  let context: WorkflowExecutionContext;
  context = {
    executionWorkspace: createNoWorktreeExecutionWorkspace(new MockPlatform()),
    workspaceFolderPath: process.cwd(),
    currentPromptFilePath: "workflow.ctrlyoke.yaml",
    shouldShowCliCommand: false,
    dynamicQueueConfig: {
      maxSteps: 100,
      maxParallelSteps: 6,
      maxWorkflowExecutionTime: 3600,
    },
    getIntegrationForPrompt: () => integration,
    historyFilePath: "",
    statusReporter: new StatusMessageReporter(
      () => context.dashboardProvider,
      () =>
        context.historyFilePath && context.outputHistoryManager
          ? {
              filePath: context.historyFilePath,
              manager: context.outputHistoryManager,
            }
          : undefined,
      (target, message, severity) => {
        if (target.kind === FINAL_STEP_PHASES.QUEUE) {
          if (target.stepIndex === undefined) {
            throw new Error("Queue status message target requires stepIndex");
          }
          context.onStatusMessage?.(target.stepIndex, message, severity);
        } else {
          if (target.loopIndex === undefined) {
            throw new Error(
              "Final-step status message target requires loopIndex"
            );
          }
          context.onFinalStepStatusMessage?.(
            target.loopIndex,
            message,
            severity
          );
        }
      }
    ),
  };
  return context;
}

function makeParallelContext(
  integrations: ReadonlyMap<number, MockHarnessIntegration>
): WorkflowExecutionContext {
  const fallback = integrations.values().next().value;
  if (!fallback) {
    throw new Error("Parallel test requires at least one integration");
  }
  const context = makeContext(fallback);
  context.parallelGroupFanOutEnabled = true;
  context.getIntegrationForPrompt = (_prompt, _harness, target) => {
    if (target?.kind !== FINAL_STEP_PHASES.QUEUE) {
      return fallback;
    }
    const integration = integrations.get(target.stepIndex);
    if (!integration) {
      throw new Error(`Missing integration for step ${target.stepIndex}`);
    }
    return integration;
  };
  context.cancelTarget = async (target) => {
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      await integrations.get(target.stepIndex)?.cancel();
    }
  };
  context.releaseTargetResources = async () => undefined;
  return context;
}

function makeExecutor(
  queue: PromptQueue,
  evaluator?: EndConditionEvaluator,
  trustStore: Pick<SecretGrantsTrustStore, "getDecision"> = {
    getDecision: () => "allow",
  },
  userFeedbackSink?: UserFeedbackSink
): WorkflowExecutor {
  const platform = new MockPlatform();
  const conditionEvaluator = evaluator ?? new EndConditionEvaluator(platform);
  const handler = new EndConditionHandler(
    conditionEvaluator,
    queue,
    new StatusMessageReporter(
      () => undefined,
      () => undefined
    )
  );
  return new WorkflowExecutor(
    queue,
    handler,
    conditionEvaluator,
    platform,
    userFeedbackSink,
    trustStore
  );
}

class InspectableWorkflowExecutor extends WorkflowExecutor {
  resolveTokens(parsedOutput: UniversalCliOutput): CliOutput["tokens"] {
    return this.resolveTokenCounts(parsedOutput);
  }
}

function makeInspectableExecutor(): InspectableWorkflowExecutor {
  const platform = new MockPlatform();
  const conditionEvaluator = new EndConditionEvaluator(platform);
  const handler = new EndConditionHandler(
    conditionEvaluator,
    new PromptQueue(),
    new StatusMessageReporter(
      () => undefined,
      () => undefined
    )
  );
  return new InspectableWorkflowExecutor(
    new PromptQueue(),
    handler,
    conditionEvaluator,
    platform
  );
}

class FixedEvaluationEvaluator extends EndConditionEvaluator {
  constructor(
    platform: MockPlatform,
    private readonly fixedResult: EvaluationResult
  ) {
    super(platform);
  }

  override async evaluateCondition(
    _condition: ScriptProperties
  ): Promise<EvaluationResult> {
    return this.fixedResult;
  }
}

class RecordingShellEvaluator extends EndConditionEvaluator {
  readonly shells: Array<string | undefined> = [];
  readonly scripts: string[] = [];

  constructor(
    platform: MockPlatform,
    private readonly results: EvaluationResult[]
  ) {
    super(platform);
  }

  override async evaluateCondition(
    condition: ScriptProperties
  ): Promise<EvaluationResult> {
    this.shells.push(condition.shell);
    this.scripts.push(condition.script);
    const result = this.results.shift();
    if (!result) {
      throw new Error("Unexpected condition evaluation");
    }
    return result;
  }
}

/** Records each condition it is asked to evaluate and answers from a fixed list; an empty list throws, so a retry loop is always bounded. */
class RecordingConditionEvaluator extends EndConditionEvaluator {
  readonly conditions: ScriptProperties[] = [];

  constructor(
    platform: MockPlatform,
    private readonly results: EvaluationResult[]
  ) {
    super(platform);
  }

  override async evaluateCondition(
    condition: ScriptProperties
  ): Promise<EvaluationResult> {
    this.conditions.push(condition);
    const result = this.results.shift();
    if (!result) {
      throw new Error("Unexpected condition evaluation");
    }
    return result;
  }
}

class RecordingScriptTimeoutEvaluator extends EndConditionEvaluator {
  result: EvaluationResult | undefined;

  override async evaluateCondition(
    ...args: Parameters<EndConditionEvaluator["evaluateCondition"]>
  ): Promise<EvaluationResult> {
    this.result = await super.evaluateCondition(...args);
    return this.result;
  }
}

function makeEvaluationResult(
  overrides: Partial<EvaluationResult> = {}
): EvaluationResult {
  return {
    passed: true,
    actual: "0",
    errored: false,
    stdout: "",
    stderr: "",
    result: "",
    duration: 1,
    exitCode: 0,
    ...overrides,
  };
}

function shellEvaluationResult(passed: boolean): EvaluationResult {
  return {
    passed,
    actual: passed ? "0" : "1",
    errored: false,
    stdout: "",
    stderr: "",
    result: "",
    duration: 1,
    exitCode: passed ? 0 : 1,
  };
}

class RecordingSnapshotService extends WorkspaceSnapshotService {
  captureCount = 0;

  override async captureWorkspaceState(
    executionRoot: string,
    strategy: "git" | "filesystem"
  ): Promise<RawWorkspaceState> {
    this.captureCount += 1;
    const git =
      strategy === SNAPSHOT_STRATEGIES.GIT
        ? { headCommit: `head-${this.captureCount}` }
        : undefined;
    const dirty =
      strategy === SNAPSHOT_STRATEGIES.GIT
        ? this.captureCount % 2 === 0
        : undefined;
    return {
      capturedAt: this.captureCount,
      strategy,
      git,
      segments: [
        {
          prefix: "",
          root: executionRoot,
          pathspec: "",
          strategy,
          git,
          dirty,
          files: new Map(),
        },
      ],
    };
  }

  override snapshotRepoInfos(): undefined {
    return undefined;
  }

  override async computeSnapshotChanges(): Promise<
    WorkspaceSnapshot["changedFiles"]
  > {
    return [
      {
        path: `member-${this.captureCount}`,
        changeType: "created",
      },
    ];
  }

  override async enrichSnapshotBeforeContent(
    snapshot: WorkspaceSnapshot
  ): Promise<WorkspaceSnapshot> {
    return snapshot;
  }
}

async function requestQueuePause(queue: PromptQueue): Promise<void> {
  if (queue.getRuntimeStateMachine().pause()) {
    await queue.commitRuntimeTransition({ persist: false });
  }
}

async function requestQueueStop(queue: PromptQueue): Promise<void> {
  if (!queue.getRuntimeStateMachine().requestStop()) {
    return;
  }

  queue.markInFlightPromptCancelled();
  await queue.commitRuntimeTransition({ persist: false });
}

async function confirmQueueStopped(queue: PromptQueue): Promise<void> {
  if (!queue.getRuntimeStateMachine().confirmStopped()) {
    return;
  }

  queue.finalizeCancelledPromptAfterStop();
  await queue.commitRuntimeTransition({ persist: false });
}

async function resumeQueueExecution(queue: PromptQueue): Promise<void> {
  if (queue.getRuntimeStateMachine().resume()) {
    await queue.commitRuntimeTransition({ persist: false });
  }
}

function parsedTokenOutput(
  harness: (typeof HARNESS_IDS)[keyof typeof HARNESS_IDS],
  usage: NonNullable<UniversalCliOutput["metadata"]["usage"]>,
  model?: string
): UniversalCliOutput {
  return {
    events: [],
    metadata: { harness, model, usage },
  };
}

suite("WorkflowExecutor token totals", () => {
  test("nets cache-subset totals for Codex and Qwen", () => {
    const executor = makeInspectableExecutor();

    for (const harness of [HARNESS_IDS.CODEX_CLI, HARNESS_IDS.QWEN_CLI]) {
      const tokens = executor.resolveTokens(
        parsedTokenOutput(harness, {
          inputTokens: 1_000,
          outputTokens: 100,
          totalTokens: 1_100,
          cachedInputTokens: 900,
          totalConfidence: TOKEN_TOTAL_CONFIDENCE.PROVIDER,
        })
      );

      assert.strictEqual(tokens?.prompt, 1_000);
      assert.strictEqual(tokens?.cached, 900);
      assert.strictEqual(tokens?.completion, 100);
      assert.strictEqual(tokens?.total, 200);
      assert.strictEqual(
        tokens?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
      );
    }
  });

  test("adds cache writes to disjoint harness totals", () => {
    const executor = makeInspectableExecutor();

    for (const harness of [
      HARNESS_IDS.CLAUDE_CLI,
      HARNESS_IDS.ANTIGRAVITY_CLI,
      HARNESS_IDS.OPENCODE_CLI,
      HARNESS_IDS.COPILOT_CLI,
    ]) {
      const tokens = executor.resolveTokens(
        parsedTokenOutput(harness, {
          inputTokens: 100,
          outputTokens: 5,
          totalTokens: 105,
          cachedInputTokens: 200,
          cacheCreatedTokens: 17,
          reasoningOutputTokens: 3,
          totalConfidence: TOKEN_TOTAL_CONFIDENCE.PROVIDER,
        })
      );

      assert.strictEqual(tokens?.prompt, 100);
      assert.strictEqual(tokens?.completion, 5);
      assert.strictEqual(tokens?.cached, 200);
      assert.strictEqual(tokens?.cacheCreated, 17);
      assert.strictEqual(tokens?.reasoning, 3);
      assert.strictEqual(tokens?.total, 122);
      assert.strictEqual(
        tokens?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.PROVIDER
      );
    }
  });

  test("leaves a disjoint total unchanged when no cache writes are reported", () => {
    const tokens = makeInspectableExecutor().resolveTokens(
      parsedTokenOutput(HARNESS_IDS.CLAUDE_CLI, {
        inputTokens: 100,
        outputTokens: 5,
        totalTokens: 105,
        cachedInputTokens: 200,
        totalConfidence: TOKEN_TOTAL_CONFIDENCE.PROVIDER,
      })
    );

    assert.strictEqual(tokens?.total, 105);
  });

  test("keeps raw prompt and cache counts for cost calculation", () => {
    const executor = makeInspectableExecutor();
    const usage = {
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: 1_100,
      cachedInputTokens: 900,
      cacheCreatedTokens: 40,
      totalConfidence: TOKEN_TOTAL_CONFIDENCE.PROVIDER,
    };
    const tokens = executor.resolveTokens(
      parsedTokenOutput(HARNESS_IDS.QWEN_CLI, usage, "qwen3.5-plus")
    );
    const expectedCost = calculateAttemptCost({
      harnessId: HARNESS_IDS.QWEN_CLI,
      modelId: "qwen3.5-plus",
      prompt: usage.inputTokens,
      completion: usage.outputTokens,
      cached: usage.cachedInputTokens,
      cacheCreated: usage.cacheCreatedTokens,
      totalConfidence: usage.totalConfidence,
    });

    assert.ok(expectedCost.cost);
    assert.deepStrictEqual(tokens?.cost, expectedCost.cost);
    assert.strictEqual(tokens?.prompt, usage.inputTokens);
    assert.strictEqual(tokens?.cached, usage.cachedInputTokens);
    assert.strictEqual(tokens?.cacheCreated, usage.cacheCreatedTokens);
    assert.strictEqual(tokens?.total, 200);
  });
});

suite("WorkflowExecutor condition shell reporting", () => {
  test("marks a no-turn target terminally, skips its end condition, and continues", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "/config",
          endCondition: { script: "must-not-run" },
          errorBehavior: { onError: CONDITION_ACTIONS.RETRY, maxRetries: 2 },
        },
        { prompt: "next step" },
      ],
    });
    let settleSend!: (outcome: { success: boolean }) => void;
    integration.onSend = (prompt) =>
      prompt.prompt === "/config"
        ? new Promise((resolve) => {
            settleSend = resolve;
          })
        : Promise.resolve({ success: true, responseText: "ok" });
    const context = makeContext(integration);
    let reuseInvalidated = false;
    context.markTargetIntegrationNotReusable = () => {
      reuseInvalidated = true;
    };
    context.cancelTarget = async () => settleSend({ success: false });
    const executor = makeExecutor(queue, evaluator);
    const execution = executor.execute(integration, context);
    while (!settleSend) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    await executor.markNoTurnStarted({
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    });
    await execution;

    assert.strictEqual(reuseInvalidated, true);
    assert.strictEqual(
      queue.getState().steps[0]._runtime?.terminalStatus,
      PROMPT_TERMINAL_STATUS.NO_TURN_STARTED
    );
    assert.strictEqual(
      queue.getState().results[0].status,
      PROMPT_TERMINAL_STATUS.NO_TURN_STARTED
    );
    assert.strictEqual(queue.getState().results[0].endCondition?.skipped, true);
    assert.strictEqual(evaluator.shells.length, 0);
    assert.deepStrictEqual(integration.sentPrompts, ["/config", "next step"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("routes a regex timeout through errorBehavior instead of onFail retry", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      {
        ...shellEvaluationResult(false),
        errored: true,
        error:
          "Regex /^(a+)+$/ timed out after 0.01s on input of 41 chars; the pattern likely backtracks catastrophically.",
      },
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "run once",
          errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, ["run once"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("names the retry or configured action when an end condition could not run", async () => {
    const run = async (
      errorBehavior: PromptStep["errorBehavior"]
    ): Promise<string[]> => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const context = makeContext(integration);
      const statusMessages: string[] = [];
      context.onStatusMessage = (_stepIndex, message) => {
        statusMessages.push(message);
      };
      queue.loadPrompts({
        steps: [
          {
            prompt: "check result",
            // A missing script never runs, so only a status row reports it.
            endCondition: { script: "" },
            errorBehavior,
          },
        ],
      });
      await makeExecutor(queue).execute(integration, context);
      return statusMessages.filter((message) =>
        message.includes("could not run")
      );
    };

    const retried = await run({
      onError: CONDITION_ACTIONS.RETRY,
      maxRetries: 1,
    });
    assert.ok(
      retried.some((message) => message.endsWith("→ retry 1 of 1")),
      retried.join("\n")
    );
    assert.ok(
      retried.some((message) => message.endsWith("→ stopWorkflow")),
      retried.join("\n")
    );
    assert.ok(retried.every((message) => !message.endsWith("→ stop")));
  });

  test("shows retry detail only when an end-condition retry will be scheduled", async () => {
    const run = async (
      endCondition: NonNullable<PromptStep["endCondition"]>,
      results: EvaluationResult[],
      errorBehavior?: PromptStep["errorBehavior"]
    ): Promise<string[]> => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const evaluator = new RecordingShellEvaluator(
        new MockPlatform(),
        results
      );
      // The end condition's own output row is the only place its verdict
      // is shown, so read the verdict summaries from there.
      const verdicts: string[] = [];
      const context = makeContext(integration);
      context.onScriptCompletedOutput = (_target, output) => {
        if (
          output.source === SCRIPT_OUTPUT_SOURCES.END_CONDITION &&
          output.scriptVerdict
        ) {
          verdicts.push(
            formatVerdictSummary(
              SCRIPT_SOURCE_LABELS[SCRIPT_OUTPUT_SOURCES.END_CONDITION],
              output.scriptVerdict
            )
          );
        }
      };
      queue.loadPrompts({
        steps: [{ prompt: "check result", endCondition, errorBehavior }],
      });
      await makeExecutor(queue, evaluator).execute(integration, context);
      return verdicts;
    };

    const defaultFailure = await run({ script: "check-result" }, [
      shellEvaluationResult(false),
    ]);
    assert.ok(
      defaultFailure.some((message) => message.includes("→ stopWorkflow"))
    );
    assert.ok(defaultFailure.every((message) => !message.includes("retry ")));

    const continuedFailure = await run(
      {
        script: "check-result",
        onFail: CONDITION_ACTIONS.CONTINUE,
        retryPrompt: "template that must not be sent",
      },
      [shellEvaluationResult(false)]
    );
    assert.ok(
      continuedFailure.some((message) => message.includes("→ continue"))
    );
    assert.ok(continuedFailure.every((message) => !message.includes("retry ")));

    const erroredEvaluation = await run(
      {
        script: "check-result",
        onFail: CONDITION_ACTIONS.RETRY,
        maxRetries: 1,
      },
      [
        {
          ...shellEvaluationResult(false),
          errored: true,
          error: "evaluation failed",
        },
      ]
    );
    assert.ok(
      erroredEvaluation.every((message) => !message.includes("retry "))
    );
    assert.ok(
      erroredEvaluation.some((message) => message.includes("→ stopWorkflow"))
    );

    const erroredRetry = await run(
      {
        script: "check-result",
      },
      [
        {
          ...shellEvaluationResult(false),
          errored: true,
          error: "evaluation failed",
        },
        shellEvaluationResult(true),
      ],
      { onError: CONDITION_ACTIONS.RETRY, maxRetries: 2 }
    );
    assert.ok(
      erroredRetry.some((message) => message.includes("→ retry 1 of 2"))
    );

    const retryBeforeExhaustion = await run(
      {
        script: "check-result",
        onFail: CONDITION_ACTIONS.RETRY,
        maxRetries: 2,
      },
      [shellEvaluationResult(false), shellEvaluationResult(true)]
    );
    assert.ok(
      retryBeforeExhaustion.some((message) =>
        message.includes("→ retry 1 of 2")
      )
    );

    const retryAfterExhaustion = await run(
      {
        script: "check-result",
        onFail: CONDITION_ACTIONS.RETRY,
        maxRetries: 1,
      },
      [shellEvaluationResult(false), shellEvaluationResult(false)]
    );
    assert.ok(
      retryAfterExhaustion.some((message) => message.includes("→ retry 1 of 1"))
    );
    assert.ok(
      retryAfterExhaustion.some((message) => message.includes("→ stopWorkflow"))
    );
    const exhaustedVerdict = retryAfterExhaustion.at(-1);
    assert.ok(exhaustedVerdict?.includes("→ stopWorkflow"));
    assert.ok(!exhaustedVerdict?.includes("retry "));

    const passRetryAfterExhaustion = await run(
      {
        script: "check-result",
        onPass: CONDITION_ACTIONS.RETRY,
        maxRetries: 1,
      },
      [shellEvaluationResult(true), shellEvaluationResult(true)]
    );
    const exhaustedPassVerdict = passRetryAfterExhaustion.at(-1);
    assert.ok(exhaustedPassVerdict?.includes("→ continue"));
    assert.ok(!exhaustedPassVerdict?.includes("retry "));
  });

  test("passes a pre-condition shell override to the evaluator", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "run after gate",
          preCondition: { script: "check-gate", shell: "pwsh" },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(evaluator.shells, ["pwsh"]);
  });

  test("passes the initial end-condition shell override to the evaluator", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "check result",
          endCondition: { script: "check-result", shell: "pwsh" },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(evaluator.shells, ["pwsh"]);
  });

  test("passes the end-condition shell override during retry re-evaluation", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "check result",
          endCondition: {
            script: "check-result",
            shell: "pwsh",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "try again",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(evaluator.shells, ["pwsh", "pwsh"]);
  });

  test("uses resumeSessionOnRetry false for a fresh-session retry", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const sentResumeValues: Array<boolean | undefined> = [];
    integration.onSend = async (_prompt, workflowContext) => {
      sentResumeValues.push(workflowContext?.resolvedProperties?.resumeSession);
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "initial",
          resumeSession: true,
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
            resumeSessionOnRetry: false,
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, ["initial", "retry"]);
    assert.deepStrictEqual(sentResumeValues, [true, false]);
  });

  test("resumes the session on end-condition retries when true or omitted", async () => {
    for (const resumeSessionOnRetry of [true, undefined]) {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const sentResumeValues: Array<boolean | undefined> = [];
      integration.onSend = async (_prompt, workflowContext) => {
        sentResumeValues.push(
          workflowContext?.resolvedProperties?.resumeSession
        );
        return { responseText: "ok" };
      };
      const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
        shellEvaluationResult(false),
        shellEvaluationResult(true),
      ]);
      queue.loadPrompts({
        steps: [
          {
            prompt: "initial",
            // A fresh first attempt isolates the retry's own resume decision.
            resumeSession: false,
            endCondition: {
              script: "check-result",
              onFail: CONDITION_ACTIONS.RETRY,
              maxRetries: 1,
              retryPrompt: "retry",
              ...(resumeSessionOnRetry === undefined
                ? {}
                : { resumeSessionOnRetry }),
            },
          },
        ],
      });

      await makeExecutor(queue, evaluator).execute(
        integration,
        makeContext(integration)
      );

      assert.deepStrictEqual(sentResumeValues, [false, true]);
    }
  });

  test("preserves step args and tool permissions on an end-condition retry", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const retryResolvedProperties: Array<{
      additionalArgs?: string;
      toolPermissions?: PromptStep["toolPermissions"];
    }> = [];
    integration.onSend = async (prompt, workflowContext) => {
      if (prompt.prompt === "retry") {
        retryResolvedProperties.push({
          additionalArgs: workflowContext?.resolvedProperties?.additionalArgs,
          toolPermissions: workflowContext?.resolvedProperties?.toolPermissions,
        });
      }
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    const toolPermissions: NonNullable<PromptStep["toolPermissions"]> = {
      mode: "custom",
      allowedTools: ["Read"],
      deniedTools: ["Write"],
    };
    queue.loadPrompts({
      steps: [
        {
          prompt: "initial",
          additionalArgs: "--effort high",
          toolPermissions,
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(retryResolvedProperties, [
      {
        additionalArgs: "--effort high",
        toolPermissions,
      },
    ]);
  });

  test("retries the whole step when an end-condition retry send fails under retry", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    let sendCount = 0;
    const sentResumeValues: Array<boolean | undefined> = [];
    integration.onSend = async (prompt, workflowContext) => {
      sendCount += 1;
      sentResumeValues.push(workflowContext?.resolvedProperties?.resumeSession);
      if (sendCount === 2) {
        integration.harnessErrorFailure = true;
        return { success: false };
      }
      integration.harnessErrorFailure = false;
      if (prompt.prompt === "step 1") {
        await queue.persistRuntimeMetadata(0, { sessionId: "session-1" });
      }
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(true),
      shellEvaluationResult(false),
      shellEvaluationResult(true),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "step 1",
          preCondition: {
            script: "count-precondition",
          },
          errorBehavior: {
            onError: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryDelaySec: 0,
          },
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "step 1",
      "retry",
      "step 1",
    ]);
    assert.strictEqual(
      evaluator.scripts.filter((script) => script === "count-precondition")
        .length,
      2
    );
    assert.strictEqual(sentResumeValues[2], false);
  });

  test("an end-condition retry resumes its own attempt's session, not the previous step's", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        { prompt: "step 1" },
        {
          prompt: "step 2",
          // Starts its own session, so auto-resume would reach step 1's.
          resumeSession: false,
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "step 1",
      "step 2",
      "retry",
    ]);
    assert.deepStrictEqual(integration.recordedSessionIds, [
      "mock-session-1",
      "mock-session-2",
      "mock-session-2",
    ]);
    assert.strictEqual(
      executionRuntime(queue.getState().steps[1])?.sessionId,
      "mock-session-2"
    );
  });

  test("a final-step end-condition retry resumes the final step's session", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [{ prompt: "step 1" }],
      finalStep: {
        prompt: "final",
        resumeSession: false,
        endCondition: {
          script: "check-result",
          onFail: CONDITION_ACTIONS.RETRY,
          maxRetries: 1,
          retryPrompt: "final retry",
        },
      },
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "step 1",
      "final",
      "final retry",
    ]);
    assert.deepStrictEqual(integration.recordedSessionIds, [
      "mock-session-1",
      "mock-session-2",
      "mock-session-2",
    ]);
  });

  test("a resuming end-condition retry with no recorded session sends the original prompt with the retry prompt", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    integration.recordsSessions = false;
    const sentSessionIds: Array<string | undefined> = [];
    integration.onSend = async (_prompt, workflowContext) => {
      sentSessionIds.push(workflowContext?.preflightSession?.sessionId);
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "the task",
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "the task",
      "the task\n\nretry",
    ]);
    assert.deepStrictEqual(sentSessionIds, [undefined, undefined]);
  });

  test("resumes the existing session when an end-condition retry send fails under retryPhase", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    let sendCount = 0;
    const retryResumeValues: Array<boolean | undefined> = [];
    integration.onSend = async (prompt, workflowContext) => {
      sendCount += 1;
      if (prompt.prompt === "retry") {
        retryResumeValues.push(
          workflowContext?.resolvedProperties?.resumeSession
        );
      }
      if (sendCount === 2) {
        integration.harnessErrorFailure = true;
        return { success: false };
      }
      integration.harnessErrorFailure = false;
      if (prompt.prompt === "step 1") {
        await queue.persistRuntimeMetadata(0, { sessionId: "session-1" });
      }
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "step 1",
          errorBehavior: {
            onError: ERROR_BEHAVIOR_ACTIONS.RETRY_PHASE,
            maxRetries: 1,
            retryDelaySec: 0,
          },
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "step 1",
      "retry",
      "retry",
    ]);
    assert.deepStrictEqual(retryResumeValues, [true, true]);
    // Both retry sends resume the session the first attempt recorded.
    assert.deepStrictEqual(integration.recordedSessionIds.slice(1), [
      "session-1",
      "session-1",
    ]);
  });

  test("prints harness failure reason when the step continues", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    integration.harnessErrorFailure = true;
    (integration as any).lastFailureReason = "harness returned an error";
    integration.onSend = async () => ({ success: false });
    queue.loadPrompts({
      steps: [
        {
          prompt: "continue after failure",
          errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
        },
      ],
    });

    const context = makeContext(integration);
    const statusMessages: string[] = [];
    const feedback: string[] = [];
    context.onStatusMessage = (_stepIndex, message) => {
      statusMessages.push(message);
    };
    await makeExecutor(queue, undefined, undefined, {
      notify: (message) => feedback.push(message.message),
    }).execute(integration, context);

    assert.strictEqual(
      queue.getState().results[0].failureKind,
      FAILURE_KINDS.HARNESS_ERROR
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.ok(
      statusMessages.some((message) =>
        message.includes("harness returned an error")
      ),
      "expected the headless status output to include the failure reason"
    );
    assert.deepStrictEqual(feedback, []);
  });

  test("shows the harness's warnings for a completed step without failing it", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    integration.lastParsedOutput = {
      events: [],
      metadata: { warnings: ["Qwen ran qwen3.6-plus instead"] },
    };
    queue.loadPrompts({ steps: [{ prompt: "warned step" }] });

    const context = makeContext(integration);
    const statusMessages: string[] = [];
    context.onStatusMessage = (_stepIndex, message) => {
      statusMessages.push(message);
    };
    await makeExecutor(queue).execute(integration, context);

    assert.strictEqual(queue.getState().results[0].failureKind, undefined);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.ok(
      statusMessages.includes("Qwen ran qwen3.6-plus instead"),
      statusMessages.join("\n")
    );
  });

  test("prints harness failure reason when the workflow stops", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    integration.harnessErrorFailure = true;
    (integration as any).lastFailureReason = "harness stopped unexpectedly";
    integration.onSend = async () => ({ success: false });
    queue.loadPrompts({ steps: [{ prompt: "stop on harness failure" }] });

    const context = makeContext(integration);
    const statusMessages: string[] = [];
    const feedback: string[] = [];
    context.onStatusMessage = (_stepIndex, message) => {
      statusMessages.push(message);
    };
    await makeExecutor(queue, undefined, undefined, {
      notify: (message) => feedback.push(message.message),
    }).execute(integration, context);

    assert.ok(
      statusMessages.some((message) =>
        message.includes("harness stopped unexpectedly")
      ),
      "expected the headless status output to include the failure reason"
    );
    assert.deepStrictEqual(feedback, []);
  });

  test("does not raise user feedback for a stopping prompt failure", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    (integration as any).lastFailureReason = "prompt transport rejected";
    integration.onSend = async () => ({ success: false });
    queue.loadPrompts({ steps: [{ prompt: "fail prompt" }] });
    const feedback: string[] = [];

    await makeExecutor(queue, undefined, undefined, {
      notify: (message) => feedback.push(message.message),
    }).execute(integration, makeContext(integration));

    assert.deepStrictEqual(feedback, []);
  });

  test("re-sends an end-condition retry after a retry harness failure on fresh attempt indices", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    let sendCount = 0;
    integration.onSend = async () => {
      sendCount += 1;
      if (sendCount === 2) {
        integration.harnessErrorFailure = true;
        return { success: false };
      }
      integration.harnessErrorFailure = false;
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    const scriptExecutionAttempts: number[] = [];
    const attemptTerminals: Array<{
      attemptIndex: number;
      terminalState: string;
    }> = [];
    const outputHistoryManager = new Proxy(
      {
        recordScriptExecution: async (...args: unknown[]) => {
          scriptExecutionAttempts.push(args[3] as number);
        },
        recordAttemptTerminal: async (...args: unknown[]) => {
          attemptTerminals.push({
            attemptIndex: args[3] as number,
            terminalState: args[4] as string,
          });
        },
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    );
    queue.loadPrompts({
      steps: [
        {
          prompt: "initial",
          errorBehavior: { onError: ERROR_BEHAVIOR_ACTIONS.RETRY_PHASE },
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 2,
            retryPrompt: "retry",
          },
        },
      ],
    });

    const context = makeContext(integration);
    context.historyFilePath = "history.json";
    context.outputHistoryManager = outputHistoryManager as any;
    await makeExecutor(queue, evaluator).execute(integration, context);

    assert.deepStrictEqual(integration.sentPrompts, [
      "initial",
      "retry",
      "retry",
      "retry",
    ]);
    assert.deepStrictEqual(scriptExecutionAttempts, [0, 2, 3]);
    assert.ok(
      attemptTerminals.some(
        ({ attemptIndex, terminalState }) =>
          attemptIndex === 3 &&
          terminalState === TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED
      )
    );
  });

  test("retryPhase recovery preserves the completed AI attempt terminal", async () => {
    for (const isFinalStep of [false, true]) {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
        makeEvaluationResult({ errored: true, error: "temporary failure" }),
        shellEvaluationResult(true),
      ]);
      const terminals: Array<{ attempt: number; state: string }> = [];
      const manager = new Proxy(
        {
          recordAttemptTerminal: async (...args: unknown[]) => {
            terminals.push({
              attempt: args[3] as number,
              state: args[4] as string,
            });
          },
        },
        {
          get: (target, property) =>
            Reflect.get(target, property) ?? (async () => undefined),
        }
      );
      queue.loadPrompts({
        steps: !isFinalStep
          ? [
              {
                prompt: "work",
                errorBehavior: { onError: "retryPhase", maxRetries: 1 },
                endCondition: { script: "check" },
              },
            ]
          : [],
        ...(isFinalStep
          ? {
              finalStep: {
                prompt: "work",
                errorBehavior: { onError: "retryPhase", maxRetries: 1 },
                endCondition: { script: "check" },
              },
            }
          : {}),
      });
      const context = makeContext(integration);
      context.historyFilePath = "history.json";
      context.outputHistoryManager = manager as any;
      await makeExecutor(queue, evaluator).execute(integration, context);
      const latest = terminals.filter(({ attempt }) => attempt === 0).at(-1);
      assert.strictEqual(
        latest?.state,
        TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED
      );
    }
  });

  test("retryPhase exhaustion fails and whole-step retry remains unchanged", async () => {
    const run = async (
      onError: "retry" | "retryPhase",
      results: EvaluationResult[]
    ) => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const terminals: string[] = [];
      const responseTerminals: string[] = [];
      const manager = new Proxy(
        {
          recordAttemptTerminal: async (...args: unknown[]) => {
            terminals.push(args[4] as string);
            if (args[3] === 0) {
              responseTerminals.push(args[4] as string);
            }
          },
        },
        {
          get: (target, property) =>
            Reflect.get(target, property) ?? (async () => undefined),
        }
      );
      queue.loadPrompts({
        steps: [
          {
            prompt: "work",
            errorBehavior: { onError, maxRetries: 1 },
            endCondition: { script: "check" },
          },
        ],
      });
      const context = makeContext(integration);
      context.historyFilePath = "history.json";
      context.outputHistoryManager = manager as any;
      await makeExecutor(
        queue,
        new RecordingShellEvaluator(new MockPlatform(), results)
      ).execute(integration, context);
      return { queue, integration, terminals, responseTerminals };
    };

    const exhausted = await run("retryPhase", [
      makeEvaluationResult({ errored: true, error: "temporary failure" }),
      makeEvaluationResult({ errored: true, error: "still failing" }),
    ]);
    assert.strictEqual(
      exhausted.queue.getState().results[0].status,
      STEP_STATUS.FAILED
    );
    assert.ok(
      exhausted.terminals.includes(TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED)
    );
    // The run projection skips condition attempts, so the AI attempt that
    // produced the response must carry the failure, as it does with
    // `maxRetries: 0` or `onError: retry`.
    assert.strictEqual(
      exhausted.responseTerminals.at(-1),
      TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED
    );

    const retried = await run("retry", [
      makeEvaluationResult({ errored: true, error: "temporary failure" }),
      shellEvaluationResult(true),
    ]);
    assert.deepStrictEqual(retried.integration.sentPrompts, ["work", "work"]);
    assert.ok(
      retried.terminals.includes(TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED)
    );
    assert.ok(
      retried.terminals.includes(TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED)
    );
  });

  test("keeps an errorBehavior harness retry separate from the end-condition retry budget", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    let sendCount = 0;
    integration.onSend = async () => {
      sendCount += 1;
      if (sendCount === 1) {
        integration.harnessErrorFailure = true;
        return { success: false };
      }
      integration.harnessErrorFailure = false;
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "initial",
          errorBehavior: { onError: CONDITION_ACTIONS.RETRY },
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "initial",
      "initial",
      "retry",
    ]);
  });

  test("keeps an errorBehavior condition-script retry separate from the end-condition retry budget", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      makeEvaluationResult({
        passed: false,
        errored: true,
        error: "condition script failed",
        exitCode: 1,
      }),
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "initial",
          errorBehavior: { onError: CONDITION_ACTIONS.RETRY },
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "initial",
      "initial",
      "retry",
    ]);
  });

  test("allows the default error retry for an end-condition error on retry 2", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      makeEvaluationResult({
        passed: false,
        errored: true,
        actual: "",
        error: "end-condition script failed",
        exitCode: 1,
      }),
      shellEvaluationResult(true),
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "initial",
          errorBehavior: { onError: CONDITION_ACTIONS.RETRY },
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 2,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, [
      "initial",
      "retry",
      "initial",
    ]);
  });
});

suite("WorkflowExecutor finalStep phase 2", () => {
  test("clears the previous pass summaries when the next pass starts", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({ finalStep: { prompt: "next pass" } });
    await queue.setFinalStepRuntime({
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 0,
      status: STEP_STATUS.COMPLETED,
      preCondition: {
        ...shellEvaluationResult(true),
        script: "pre",
        durationMs: 1,
      },
      endCondition: {
        ...shellEvaluationResult(true),
        script: "end",
        durationMs: 1,
      },
    });
    integration.onSend = async () => {
      const runtime = queue.getFinalStepRuntime();
      assert.strictEqual(runtime?.preCondition, undefined);
      assert.strictEqual(runtime?.endCondition, undefined);
      return { responseText: "done" };
    };

    await makeExecutor(queue).execute(integration, makeContext(integration));
  });

  test("retains final-step condition summaries after a completed pass", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      { ...shellEvaluationResult(true), actual: "pre", stdout: "pre" },
      { ...shellEvaluationResult(true), actual: "end", stdout: "end" },
    ]);
    queue.loadPrompts({
      finalStep: {
        prompt: "final",
        preCondition: { script: "pre" },
        endCondition: { script: "end" },
      },
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    const runtime = queue.getFinalStepRuntime();
    assert.strictEqual(runtime?.status, STEP_STATUS.COMPLETED);
    assert.strictEqual(runtime?.preCondition?.stdout, "pre");
    assert.strictEqual(runtime?.endCondition?.stdout, "end");
  });

  test("retains final-step condition summaries after a failed pass", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      { ...shellEvaluationResult(true), actual: "pre", stdout: "pre" },
      { ...shellEvaluationResult(false), actual: "end", stdout: "end" },
    ]);
    queue.loadPrompts({
      finalStep: {
        prompt: "final",
        preCondition: { script: "pre" },
        endCondition: { script: "end" },
      },
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    const runtime = queue.getFinalStepRuntime();
    assert.strictEqual(runtime?.status, STEP_STATUS.FAILED);
    assert.strictEqual(runtime?.preCondition?.stdout, "pre");
    assert.strictEqual(runtime?.endCondition?.stdout, "end");
  });

  test("claims each sequential step before sending it to the harness", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    integration.onSend = async (prompt) => {
      assert.ok(prompt._runtime?.startedAt);
      return { responseText: "sent after claim" };
    };
    queue.loadPrompts({ steps: [{ prompt: "sequential" }] });

    await makeExecutor(queue).execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, ["sequential"]);
  });

  test("claims every parallel member before sending it to the harness", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>();
    for (let stepIndex = 0; stepIndex < 2; stepIndex += 1) {
      const integration = new MockHarnessIntegration(undefined, false);
      integration.onSend = async (prompt) => {
        assert.ok(prompt._runtime?.startedAt);
        return { responseText: `sent-${stepIndex}` };
      };
      integrations.set(stepIndex, integration);
    }
    queue.loadPrompts({
      steps: [{ prompt: "parallel-one" }, { prompt: "parallel-two" }],
      parallelGroups: [
        {
          id: "claim-before-launch",
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        },
      ],
    });

    await makeExecutor(queue).execute(
      integrations.get(0)!,
      makeParallelContext(integrations)
    );

    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, ["parallel-one"]);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, ["parallel-two"]);
  });

  test("persists accepting, closing, and cleared admission across a join", async () => {
    const queue = new PromptQueue();
    const admissions: Array<
      ReturnType<PromptQueue["getActiveParallelGroupRuntime"]>
    > = [];
    queue.onDidChangeState(() => {
      admissions.push(queue.getActiveParallelGroupRuntime());
    });
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
    ]);
    queue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "two" }],
      parallelGroups: [
        {
          id: "admission-lifecycle",
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        },
      ],
    });

    await makeExecutor(queue).execute(
      integrations.get(0)!,
      makeParallelContext(integrations)
    );

    assert.ok(
      admissions.some(
        (admission) =>
          admission?.groupId === "admission-lifecycle" &&
          admission.admission === PARALLEL_GROUP_ADMISSION.ACCEPTING
      )
    );
    assert.ok(
      admissions.some(
        (admission) =>
          admission?.groupId === "admission-lifecycle" &&
          admission.admission === PARALLEL_GROUP_ADMISSION.CLOSING
      )
    );
    assert.strictEqual(queue.getActiveParallelGroupRuntime(), undefined);
  });

  test("does not advance a sequential anchor promoted before settlement", async () => {
    const queue = new PromptQueue();
    const anchor = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const tail = new MockHarnessIntegration(undefined, false);
    anchor.onSend = async () => {
      await queue.promoteStepToParallelGroup(0, { prompt: "promoted-sibling" });
      return { responseText: "anchor" };
    };

    queue.loadPrompts({
      steps: [{ prompt: "anchor" }, { prompt: "tail" }],
    });
    const context = makeParallelContext(
      new Map([
        [0, anchor],
        [1, sibling],
        [2, tail],
      ])
    );

    await makeExecutor(queue).execute(anchor, context);

    assert.deepStrictEqual(anchor.sentPrompts, ["anchor"]);
    assert.deepStrictEqual(sibling.sentPrompts, ["promoted-sibling"]);
    assert.deepStrictEqual(tail.sentPrompts, ["tail"]);
    assert.strictEqual(queue.getState().currentIndex, 3);
    assert.deepStrictEqual(
      queue
        .getState()
        .steps.map((step) => step._runtime?.completedAt !== undefined),
      [true, true, true]
    );
  });

  test("starts a promoted member beside the anchor that is still running", async () => {
    const queue = new PromptQueue();
    const anchor = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const siblingStarted = deferred();
    const anchorRelease = deferred();
    let siblingStartedBeforeAnchorSettled = false;

    anchor.onSend = async () => {
      const insertion = await queue.promoteStepToParallelGroup(
        0,
        { prompt: "promoted-sibling" },
        { failFast: false }
      );
      const join = await executor.joinRunningParallelGroup(insertion.stepIndex);
      assert.strictEqual(join.accepted, true);
      // The anchor is deliberately still in flight here. If the sibling only
      // runs after the anchor settles, this await never resolves.
      await siblingStarted.promise;
      siblingStartedBeforeAnchorSettled = true;
      await anchorRelease.promise;
      return { responseText: "anchor" };
    };
    sibling.onSend = async () => {
      siblingStarted.resolve();
      anchorRelease.resolve();
      return { responseText: "sibling" };
    };

    queue.loadPrompts({ steps: [{ prompt: "anchor" }] });

    await executor.execute(
      anchor,
      makeParallelContext(
        new Map([
          [0, anchor],
          [1, sibling],
        ])
      )
    );

    assert.strictEqual(siblingStartedBeforeAnchorSettled, true);
    assert.deepStrictEqual(anchor.sentPrompts, ["anchor"]);
    assert.deepStrictEqual(sibling.sentPrompts, ["promoted-sibling"]);
    assert.strictEqual(queue.getState().currentIndex, 2);
    assert.deepStrictEqual(
      queue
        .getState()
        .steps.map((step) => step._runtime?.completedAt !== undefined),
      [true, true]
    );
    assert.strictEqual(queue.getActiveParallelGroupRuntime(), undefined);
  });

  test("rejects a promoted join once the fan-out width is 1", async () => {
    const queue = new PromptQueue();
    const anchor = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const context = makeParallelContext(
      new Map([
        [0, anchor],
        [1, sibling],
      ])
    );
    context.dynamicQueueConfig = {
      ...context.dynamicQueueConfig,
      maxParallelSteps: 1,
    };
    let accepted: boolean | undefined;
    anchor.onSend = async () => {
      const insertion = await queue.promoteStepToParallelGroup(
        0,
        { prompt: "promoted-sibling" },
        { failFast: false }
      );
      accepted = (await executor.joinRunningParallelGroup(insertion.stepIndex))
        .accepted;
      return { responseText: "anchor" };
    };

    queue.loadPrompts({ steps: [{ prompt: "anchor" }] });
    await executor.execute(anchor, context);

    // Width 1 cannot deliver concurrency, so the member is accepted but left
    // for the queue loop to run after the anchor settles.
    assert.strictEqual(accepted, true);
    assert.deepStrictEqual(sibling.sentPrompts, ["promoted-sibling"]);
  });

  test("reconciles watcher members once when an in-process join races the merge", async () => {
    const queue = new PromptQueue();
    const first = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const late = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({
      steps: [{ prompt: "first" }, { prompt: "sibling" }, { prompt: "late" }],
      parallelGroups: [
        { id: "watcher-group", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });
    const context = makeParallelContext(
      new Map([
        [0, first],
        [1, sibling],
        [2, late],
      ])
    );
    const executor = makeExecutor(queue);
    let inProcessJoin:
      | Awaited<ReturnType<WorkflowExecutor["joinRunningParallelGroup"]>>
      | undefined;
    first.onSend = async () => {
      queue.getState().parallelGroups[0].endIndex = 2;
      const mergedStep = queue.getState().steps[2];
      assert.ok(mergedStep);
      (queue as any).onDiskStepsMergedEmitter.fire([mergedStep]);
      (queue as any).onDiskStepsMergedEmitter.fire([mergedStep]);
      inProcessJoin = await executor.joinRunningParallelGroup(2);
      return { responseText: "first" };
    };

    await executor.execute(first, context);

    assert.strictEqual(inProcessJoin?.accepted, false);
    assert.deepStrictEqual(late.sentPrompts, ["late"]);
  });

  test("preflights a pending member from its edited definition after claiming", async () => {
    const queue = new PromptQueue();
    const first = new MockHarnessIntegration(undefined, false);
    const second = new MockHarnessIntegration(undefined, false);
    first.onSend = async () => {
      await updateQueueStep(queue, 1, { prompt: "edited-before-dispatch" });
      return { responseText: "first" };
    };
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, first],
      [1, second],
    ]);
    queue.loadPrompts({
      steps: [{ prompt: "first" }, { prompt: "original" }],
      parallelGroups: [
        { id: "fresh-preflight", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });

    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 1;
    await makeExecutor(queue).execute(first, context);

    assert.deepStrictEqual(second.sentPrompts, ["edited-before-dispatch"]);
  });

  test("joins on the group's current bounds after a pending member is removed", async () => {
    const queue = new PromptQueue();
    const first = new MockHarnessIntegration(undefined, false);
    const second = new MockHarnessIntegration(undefined, false);
    const after = new MockHarnessIntegration(undefined, false);
    // Shrink the group mid-run. A join that reused the fork-time endIndex
    // would advance currentIndex past "after" and silently skip it.
    first.onSend = async () => {
      await queue.deletePrompts([2]);
      return { responseText: "first" };
    };
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, first],
      [1, second],
      [2, after],
    ]);
    queue.loadPrompts({
      steps: [
        { prompt: "member-one" },
        { prompt: "member-two" },
        { prompt: "member-three" },
        { prompt: "after-group" },
      ],
      parallelGroups: [
        { id: "shrinking", startIndex: 0, endIndex: 2, failFast: false },
      ],
    });

    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 1;
    await makeExecutor(queue).execute(first, context);

    assert.deepStrictEqual(queue.getState().parallelGroups, [
      { id: "shrinking", startIndex: 0, endIndex: 1, failFast: false },
    ]);
    assert.deepStrictEqual(after.sentPrompts, ["after-group"]);
  });

  test("joins a member mid-fan-out and waits for its settlement", async () => {
    const queue = new PromptQueue();
    const firstRelease = deferred();
    const lateStarted = deferred();
    const lateRelease = deferred();
    const boundaries = new Map<string, number | undefined>();
    const first = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const late = new MockHarnessIntegration(undefined, false);
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, first],
      [1, sibling],
      [2, late],
    ]);
    queue.loadPrompts({
      steps: [{ prompt: "first" }, { prompt: "sibling" }, { prompt: "late" }],
      parallelGroups: [
        { id: "late-join", startIndex: 0, endIndex: 1, failFast: true },
      ],
    });
    const context = makeParallelContext(integrations);
    const executor = makeExecutor(queue);

    for (const [stepIndex, integration] of integrations) {
      integration.onSend = async (prompt, workflowContext) => {
        boundaries.set(prompt.prompt, workflowContext?.groupStartBoundary);
        if (stepIndex === 0) {
          queue.getState().parallelGroups[0].endIndex = 2;
          assert.deepStrictEqual(await executor.joinRunningParallelGroup(2), {
            accepted: true,
          });
          await firstRelease.promise;
        } else if (stepIndex === 2) {
          lateStarted.resolve();
          await lateRelease.promise;
        }
        return { responseText: `ok-${stepIndex}` };
      };
    }

    let executionSettled = false;
    const execution = executor.execute(first, context).then(() => {
      executionSettled = true;
    });
    await lateStarted.promise;
    assert.strictEqual(executionSettled, false);
    assert.strictEqual(boundaries.get("late"), 0);

    firstRelease.resolve();
    await Promise.resolve();
    assert.strictEqual(executionSettled, false);
    lateRelease.resolve();
    await execution;
    assert.strictEqual(executionSettled, true);
    // Nothing orders the sibling's start before the late member's, and under
    // load it can start after, so check its boundary once the group settles.
    assert.strictEqual(boundaries.get("sibling"), 0);
    assert.deepStrictEqual(late.sentPrompts, ["late"]);
  });

  test("accepts a width-limited join and waits for a worker slot", async () => {
    const queue = new PromptQueue();
    const firstStarted = deferred();
    const firstRelease = deferred();
    const joinResolved = deferred();
    const lateStarted = deferred();
    const lateRelease = deferred();
    const first = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const late = new MockHarnessIntegration(undefined, false);
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, first],
      [1, sibling],
      [2, late],
    ]);
    queue.loadPrompts({
      steps: [{ prompt: "first" }, { prompt: "sibling" }, { prompt: "late" }],
      parallelGroups: [
        {
          id: "width-limited-join",
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        },
      ],
    });
    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 1;
    const executor = makeExecutor(queue);

    first.onSend = async () => {
      firstStarted.resolve();
      queue.getState().parallelGroups[0].endIndex = 2;
      assert.deepStrictEqual(await executor.joinRunningParallelGroup(2), {
        accepted: true,
      });
      joinResolved.resolve();
      await firstRelease.promise;
      return { responseText: "first" };
    };
    late.onSend = async () => {
      lateStarted.resolve();
      await lateRelease.promise;
      return { responseText: "late" };
    };

    const execution = executor.execute(first, context);
    await firstStarted.promise;
    await joinResolved.promise;
    assert.deepStrictEqual(late.sentPrompts, []);
    firstRelease.resolve();
    await lateStarted.promise;
    assert.deepStrictEqual(late.sentPrompts, ["late"]);
    lateRelease.resolve();
    await execution;
  });

  test("keeps a group healthy when a late admission is rejected", async () => {
    const queue = new PromptQueue();
    const releaseCalls: number[] = [];
    const first = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const late = new MockHarnessIntegration(undefined, false);
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, first],
      [1, sibling],
      [2, late],
    ]);
    queue.loadPrompts({
      steps: [
        { prompt: "first", resumeSession: true, sessionId: "shared" },
        { prompt: "sibling", resumeSession: true, sessionId: "sibling" },
        { prompt: "late", resumeSession: true, sessionId: "shared" },
      ],
      parallelGroups: [
        { id: "rejected-join", startIndex: 0, endIndex: 1, failFast: true },
      ],
    });
    const context = makeParallelContext(integrations);
    context.releaseTargetResources = async (target) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        releaseCalls.push(target.stepIndex);
      }
    };
    const executor = makeExecutor(queue);
    let joinResult:
      | Awaited<ReturnType<WorkflowExecutor["joinRunningParallelGroup"]>>
      | undefined;
    first.onSend = async () => {
      queue.getState().parallelGroups[0].endIndex = 2;
      joinResult = await executor.joinRunningParallelGroup(2);
      return { responseText: "first" };
    };

    await executor.execute(first, context);

    assert.ok(joinResult);
    assert.strictEqual(joinResult.accepted, false);
    if (!joinResult.accepted) {
      assert.match(joinResult.diagnostic, /same .* session/u);
    }
    assert.deepStrictEqual(late.sentPrompts, []);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.ok(releaseCalls.includes(2));
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.PENDING]
    );
  });

  test("settles cleanly when stopping or pausing during a late join", async () => {
    for (const mode of ["stop", "pause"] as const) {
      const queue = new PromptQueue();
      const admissions: Array<
        ReturnType<PromptQueue["getActiveParallelGroupRuntime"]>
      > = [];
      queue.onDidChangeState(() => {
        admissions.push(queue.getActiveParallelGroupRuntime());
      });
      const first = new MockHarnessIntegration(undefined, false);
      const sibling = new MockHarnessIntegration(undefined, false);
      const late = new MockHarnessIntegration(undefined, false);
      const lateStarted = deferred();
      const integrations = new Map<number, MockHarnessIntegration>([
        [0, first],
        [1, sibling],
        [2, late],
      ]);
      queue.loadPrompts({
        steps: [{ prompt: "first" }, { prompt: "sibling" }, { prompt: "late" }],
        parallelGroups: [
          {
            id: `stop-pause-${mode}`,
            startIndex: 0,
            endIndex: 1,
            failFast: true,
          },
        ],
      });
      const context = makeParallelContext(integrations);
      const executor = makeExecutor(queue);
      first.onSend = async () => {
        queue.getState().parallelGroups[0].endIndex = 2;
        assert.deepStrictEqual(await executor.joinRunningParallelGroup(2), {
          accepted: true,
        });
        return { responseText: "first" };
      };
      late.onSend = async () => {
        lateStarted.resolve();
        return {
          responseText: "late",
          afterResponse:
            mode === "stop"
              ? () => requestQueueStop(queue)
              : () => requestQueuePause(queue),
        };
      };

      await executor.execute(first, context);
      await lateStarted.promise;
      assert.ok(
        queue.getState().status ===
          (mode === "stop" ? EXECUTION_STATES.STOPPED : EXECUTION_STATES.PAUSED)
      );
      assert.ok(
        admissions.some(
          (admission) =>
            admission?.groupId === `stop-pause-${mode}` &&
            admission.admission === PARALLEL_GROUP_ADMISSION.CLOSING
        )
      );
    }
  });

  test("rejects joins without a live run and after the run closes", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const noRun = await executor.joinRunningParallelGroup(0);
    assert.strictEqual(noRun.accepted, false);
    if (!noRun.accepted) {
      assert.match(noRun.diagnostic, /No parallel group is currently running/u);
    }

    queue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "two" }],
      parallelGroups: [
        { id: "closed-join", startIndex: 0, endIndex: 1, failFast: true },
      ],
    });
    let closedRun:
      | Awaited<ReturnType<WorkflowExecutor["joinRunningParallelGroup"]>>
      | undefined;
    const context = makeParallelContext(
      new Map([
        [0, integration],
        [1, new MockHarnessIntegration(undefined, false)],
      ])
    );
    context.releaseCoordinationGroupClaims = async () => {
      closedRun = await executor.joinRunningParallelGroup(1);
    };
    await executor.execute(integration, context);
    assert.strictEqual(closedRun?.accepted, false);
    if (closedRun && !closedRun.accepted) {
      assert.match(closedRun.diagnostic, /no longer accepting/u);
    }
  });

  test("captures cumulative group snapshots at the group target", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>();
    for (let stepIndex = 0; stepIndex < 3; stepIndex += 1) {
      const integration = new MockHarnessIntegration(undefined, false);
      integration.onSend = async () => {
        await new Promise((resolve) =>
          setTimeout(resolve, (2 - stepIndex) * 5)
        );
        return { responseText: `ok-${stepIndex}` };
      };
      integrations.set(stepIndex, integration);
    }
    queue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "two" }, { prompt: "three" }],
      parallelGroups: [
        { id: "snapshots", startIndex: 0, endIndex: 2, failFast: true },
      ],
    });
    const context = makeParallelContext(integrations);
    const snapshotService = new RecordingSnapshotService();
    const captured: Array<{
      target: number;
      snapshot: WorkspaceSnapshot;
    }> = [];
    context.snapshotService = snapshotService;
    context.onSnapshotCaptured = (target, snapshot) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        captured.push({ target: target.stepIndex, snapshot });
      }
    };

    await makeExecutor(queue).execute(integrations.get(0)!, context);

    assert.strictEqual(snapshotService.captureCount, 4);
    assert.strictEqual(captured.length, 3);
    assert.deepStrictEqual(
      captured.map(({ target }) => target),
      [0, 0, 0]
    );
    assert.ok(
      captured.every(({ snapshot }) => snapshot.parallelGroupId === "snapshots")
    );
  });

  test("keeps ordinary per-step snapshots when effective width is one", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>();
    for (let stepIndex = 0; stepIndex < 3; stepIndex += 1) {
      integrations.set(stepIndex, new MockHarnessIntegration(undefined, false));
    }
    queue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "two" }, { prompt: "three" }],
      parallelGroups: [
        { id: "sequential", startIndex: 0, endIndex: 2, failFast: true },
      ],
    });
    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 1;
    const snapshotService = new RecordingSnapshotService();
    const captured: Array<{ target: number; snapshot: WorkspaceSnapshot }> = [];
    context.snapshotService = snapshotService;
    context.onSnapshotCaptured = (target, snapshot) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        captured.push({ target: target.stepIndex, snapshot });
      }
    };

    await makeExecutor(queue).execute(integrations.get(0)!, context);

    assert.deepStrictEqual(
      captured.map(({ target }) => target),
      [0, 1, 2]
    );
    assert.ok(
      captured.every(({ snapshot }) => snapshot.parallelGroupId === undefined)
    );
    assert.deepStrictEqual(captured[0]?.snapshot.gitOutcome, {
      repositories: [
        {
          headAtStart: "head-1",
          headAtEnd: "head-2",
          dirtyAtEnd: true,
        },
      ],
      dirtyAtEnd: true,
    });
  });

  test("closes settled participants and releases group claims at the join", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
    ]);
    queue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "two" }],
      parallelGroups: [
        { id: "coordination", startIndex: 0, endIndex: 1, failFast: true },
      ],
    });
    const context = makeParallelContext(integrations);
    const settled: number[] = [];
    const joined: string[] = [];
    context.closeCoordinationParticipant = async (target) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE)
        settled.push(target.stepIndex);
    };
    context.releaseCoordinationGroupClaims = async (group) => {
      joined.push(group.id);
    };

    await makeExecutor(queue).execute(integrations.get(0)!, context);

    assert.deepStrictEqual(settled.sort(), [0, 1]);
    assert.deepStrictEqual(joined, ["coordination"]);
  });

  test("joins parallel members completed in reverse order without advancing currentIndex early", async () => {
    const queue = new PromptQueue();
    const observedCurrentIndices: number[] = [];
    const integrations = new Map<number, MockHarnessIntegration>();
    for (const [stepIndex, delay] of [60, 30, 5].entries()) {
      const integration = new MockHarnessIntegration(undefined, false);
      integration.onSend = async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        observedCurrentIndices.push(queue.getState().currentIndex);
        return { responseText: `step-${stepIndex}` };
      };
      integrations.set(stepIndex, integration);
    }
    queue.loadPrompts({
      steps: [{ prompt: "slow" }, { prompt: "medium" }, { prompt: "fast" }],
      parallelGroups: [
        {
          id: "reverse",
          startIndex: 0,
          endIndex: 2,
          failFast: false,
        },
      ],
    });

    await makeExecutor(queue).execute(
      integrations.get(0)!,
      makeParallelContext(integrations)
    );

    assert.deepStrictEqual(observedCurrentIndices, [0, 0, 0]);
    assert.strictEqual(queue.getState().currentIndex, 3);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED]
    );
  });

  test("marks an errored end condition as a failed parallel member", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      {
        ...shellEvaluationResult(false),
        errored: true,
        error: "condition timed out",
      },
    ]);
    queue.loadPrompts({
      steps: [
        { prompt: "member", endCondition: { script: "check" } },
        { prompt: "sibling" },
      ],
      parallelGroups: [
        { id: "parallel-error", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeParallelContext(
        new Map([
          [0, integration],
          [1, new MockHarnessIntegration(undefined, false)],
        ])
      )
    );

    assert.strictEqual(queue.getState().results[0].status, STEP_STATUS.FAILED);
  });

  test("never broadcasts a progress boundary inside a running parallel group", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>();
    for (const [stepIndex, delay] of [40, 5].entries()) {
      const integration = new MockHarnessIntegration(undefined, false);
      integration.onSend = async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return { responseText: `step-${stepIndex}` };
      };
      integrations.set(stepIndex, integration);
    }
    queue.loadPrompts({
      steps: [{ prompt: "slow" }, { prompt: "fast" }],
      parallelGroups: [
        {
          id: "progress",
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        },
      ],
    });

    const broadcasts: number[] = [];
    const context = makeParallelContext(integrations);
    context.dashboardProvider = {
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateProgress: (current: number) => {
        broadcasts.push(current);
      },
      updateCliStreamingChunk: () => {},
      updateCliOutput: () => {},
      updateExecutionCompleted: () => {},
      updateFinalStepStatus: () => {},
      updateStatusMessage: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
    } as any;

    await makeExecutor(queue).execute(integrations.get(0)!, context);

    // `PROGRESS_UPDATE.current` is the dashboard's done/pending boundary, not a
    // count of finished steps. The fast member settling first must not move it
    // to 1: the steps panel would then own half the group in each section, with
    // no container left to draw it in.
    assert.ok(broadcasts.length > 0);
    assert.deepStrictEqual(
      broadcasts.filter((current) => current !== 0 && current !== 2),
      []
    );
    assert.strictEqual(broadcasts[broadcasts.length - 1], 2);
  });

  test("failFast cancels running siblings and never launches waiting members", async () => {
    const queue = new PromptQueue();
    const admissions: Array<
      ReturnType<PromptQueue["getActiveParallelGroupRuntime"]>
    > = [];
    queue.onDidChangeState(() => {
      admissions.push(queue.getActiveParallelGroupRuntime());
    });
    // Resolve the deferred up front rather than inside onSend: under a loaded
    // host, failFast can cancel step 1 before its onSend has run, leaving the
    // resolver unassigned and the sibling's promise permanently pending.
    let releaseSibling!: () => void;
    const siblingRelease = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    const integrations = new Map<number, MockHarnessIntegration>();
    const failing = new MockHarnessIntegration(undefined, false);
    failing.onSend = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      (failing as any).lastFailureReason = "first member failed";
      return { success: false };
    };
    integrations.set(0, failing);
    const sibling = new MockHarnessIntegration(undefined, false);
    sibling.onSend = async () => {
      await siblingRelease;
      return { success: false };
    };
    integrations.set(1, sibling);
    integrations.set(2, new MockHarnessIntegration(undefined, false));
    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 2;
    context.cancelTarget = async (target) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE && target.stepIndex === 1) {
        releaseSibling();
      }
      await integrations
        .get(target.kind === FINAL_STEP_PHASES.QUEUE ? target.stepIndex : 0)
        ?.cancel();
    };
    queue.loadPrompts({
      steps: [{ prompt: "fail" }, { prompt: "running" }, { prompt: "waiting" }],
      parallelGroups: [
        { id: "fail-fast", startIndex: 0, endIndex: 2, failFast: true },
      ],
    });

    await makeExecutor(queue).execute(failing, context);

    assert.deepStrictEqual(integrations.get(2)?.sentPrompts, []);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.FAILED, STEP_STATUS.CANCELLED, STEP_STATUS.CANCELLED]
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
    assert.ok(
      admissions.some(
        (admission) =>
          admission?.groupId === "fail-fast" &&
          admission.admission === PARALLEL_GROUP_ADMISSION.CLOSING
      )
    );
  });

  test("failFast cancels a running script process tree without an exit-code failure", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-script-fail-fast-")
    );
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const runners = new Map<number, ScriptProcessRunner>();
    const completedOutputs: Array<{ stepIndex: number; output: CliOutput }> =
      [];
    const context = makeContext(integration);
    context.workspaceFolderPath = root;
    context.executionWorkspace = createNoWorktreeExecutionWorkspace(
      new MockPlatform(root)
    );
    context.parallelGroupFanOutEnabled = true;
    context.dynamicQueueConfig.maxParallelSteps = 2;
    context.getScriptProcessRunner = (target) => {
      if (target.kind !== FINAL_STEP_PHASES.QUEUE) {
        throw new Error("Expected queue script target");
      }
      let runner = runners.get(target.stepIndex);
      if (!runner) {
        runner = new ScriptProcessRunner(root);
        runners.set(target.stepIndex, runner);
      }
      return runner;
    };
    context.cancelTarget = async (target) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await runners.get(target.stepIndex)?.cancel();
      }
    };
    context.releaseTargetResources = async (target) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        runners.get(target.stepIndex)?.dispose();
      }
    };
    context.onScriptCompletedOutput = (target, output) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        completedOutputs.push({ stepIndex: target.stepIndex, output });
      }
    };

    queue.loadPrompts({
      steps: [
        {
          type: "script",
          script: `node -e "setTimeout(() => process.exit(3), 300)"`,
        },
        {
          type: "script",
          // Far longer than the elapsed bound below: under a full `npm test`
          // load a shell-spawned `node` has taken 8s just to start, so a short
          // natural exit here is indistinguishable from a working cancel.
          script: `node -e "setTimeout(() => console.log('slow natural exit'), 120000)"`,
        },
      ],
      parallelGroups: [
        { id: "script-fail-fast", startIndex: 0, endIndex: 1, failFast: true },
      ],
    });

    try {
      const startedAt = Date.now();
      await executor.execute(integration, context);

      const elapsedMs = Date.now() - startedAt;
      assert.ok(
        elapsedMs < 25000,
        `failFast should cancel the slow sibling long before its natural exit; took ${elapsedMs}ms`
      );
      assert.deepStrictEqual(
        queue.getState().results.map((result) => result.status),
        [STEP_STATUS.FAILED, STEP_STATUS.CANCELLED]
      );
      const attempt = queue.getRuntimeStateMachine().getAttempt({
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 1,
      });
      assert.strictEqual(attempt?.status, WORKFLOW_ATTEMPT_STATUS.CANCELLED);
      assert.strictEqual(attempt?.failureReason, undefined);
      assert.strictEqual(queue.getState().results[1].error, undefined);
      assert.strictEqual(queue.getState().results[1].scriptOutput, undefined);
      const cancelledOutput = completedOutputs.find(
        ({ stepIndex }) => stepIndex === 1
      )?.output;
      assert.ok(cancelledOutput);
      assert.strictEqual(cancelledOutput.exitCode, undefined);
      assert.strictEqual(cancelledOutput.scriptVerdict, undefined);
    } finally {
      for (const runner of runners.values()) runner.dispose();
      await fs.rm(root, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    }
  });

  test("failFast cancellation of a pre-condition cancels the gated member", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-precondition-fail-fast-")
    );
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
    ]);
    const runners = new Map<number, ScriptProcessRunner>();
    const context = makeParallelContext(integrations);
    context.executionWorkspace = createNoWorktreeExecutionWorkspace(
      new MockPlatform(root)
    );
    context.workspaceFolderPath = root;
    context.dynamicQueueConfig.maxParallelSteps = 2;
    context.getScriptProcessRunner = (target) => {
      if (target.kind !== FINAL_STEP_PHASES.QUEUE) {
        throw new Error("Expected queue script target");
      }
      let runner = runners.get(target.stepIndex);
      if (!runner) {
        runner = new ScriptProcessRunner(root);
        runners.set(target.stepIndex, runner);
      }
      return runner;
    };
    context.cancelTarget = async (target) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        await runners.get(target.stepIndex)?.cancel();
      }
    };
    context.releaseTargetResources = async (target) => {
      if (target.kind === FINAL_STEP_PHASES.QUEUE) {
        runners.get(target.stepIndex)?.dispose();
      }
    };
    queue.loadPrompts({
      steps: [
        {
          prompt: "gated",
          preCondition: {
            script: `node -e "setTimeout(() => process.exit(0), 120000)"`,
          },
        },
        {
          type: "script",
          script: `node -e "setTimeout(() => process.exit(3), 300)"`,
        },
      ],
      parallelGroups: [
        {
          id: "precondition-cancel",
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        },
      ],
    });

    try {
      await makeExecutor(queue).execute(integrations.get(0)!, context);

      assert.deepStrictEqual(
        queue.getState().results.map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.FAILED]
      );
      assert.strictEqual(queue.getState().results[0].preCondition, undefined);
      assert.strictEqual(
        queue.getRuntimeStateMachine().getAttempt({
          kind: FINAL_STEP_PHASES.QUEUE,
          stepIndex: 0,
        })?.status,
        WORKFLOW_ATTEMPT_STATUS.CANCELLED
      );
    } finally {
      for (const runner of runners.values()) runner.dispose();
      await fs.rm(root, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    }
  });

  test("cancellation of an end-condition script cancels the step without a verdict", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new FixedEvaluationEvaluator(
      new MockPlatform(),
      makeEvaluationResult({ cancelled: true, exitCode: undefined })
    );
    queue.loadPrompts({
      steps: [
        {
          prompt: "initial",
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "retry",
          },
        },
      ],
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    assert.deepStrictEqual(integration.sentPrompts, ["initial"]);
    assert.strictEqual(
      queue.getState().results[0].status,
      STEP_STATUS.CANCELLED
    );
    assert.strictEqual(queue.getState().results[0].endCondition, undefined);
    assert.strictEqual(
      queue.getRuntimeStateMachine().getAttempt({
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 0,
      })?.status,
      WORKFLOW_ATTEMPT_STATUS.CANCELLED
    );
  });

  test("fail-after-settle drains waiting members before failing the workflow", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>();
    for (let stepIndex = 0; stepIndex < 3; stepIndex += 1) {
      const integration = new MockHarnessIntegration(undefined, false);
      integration.onSend = async () => {
        if (stepIndex === 0) {
          (integration as any).lastFailureReason = "member failed";
          return { success: false };
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { responseText: `ok-${stepIndex}` };
      };
      integrations.set(stepIndex, integration);
    }
    queue.loadPrompts({
      steps: [{ prompt: "fail" }, { prompt: "first" }, { prompt: "waiting" }],
      parallelGroups: [
        { id: "settle", startIndex: 0, endIndex: 2, failFast: false },
      ],
    });

    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 2;
    await makeExecutor(queue).execute(integrations.get(0)!, context);

    assert.deepStrictEqual(integrations.get(2)?.sentPrompts, ["waiting"]);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.FAILED, STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED]
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
  });

  test("does not fail the group when a member error policy continues", async () => {
    const queue = new PromptQueue();
    const continuedFailure = new MockHarnessIntegration(undefined, false);
    continuedFailure.processExitFailure = true;
    continuedFailure.onSend = async () => {
      (continuedFailure as any).lastFailureReason = "resolved member failure";
      return { success: false };
    };
    const sibling = new MockHarnessIntegration(undefined, false);
    const waiting = new MockHarnessIntegration(undefined, false);
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, continuedFailure],
      [1, sibling],
      [2, waiting],
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "continue-after-error",
          errorBehavior: { onError: "continue" },
        },
        { prompt: "sibling" },
        { prompt: "waiting" },
      ],
      parallelGroups: [
        { id: "continued-failure", startIndex: 0, endIndex: 2, failFast: true },
      ],
    });

    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 1;
    await makeExecutor(queue).execute(continuedFailure, context);

    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.FAILED, STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED]
    );
    assert.deepStrictEqual(waiting.sentPrompts, ["waiting"]);
    assert.strictEqual(
      queue.getState().steps[0]._runtime?.terminalFailure,
      false
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  suite("editing a run stopped by a failed group", () => {
    /** Members 0-2 form the group; member 1 fails until `fixed` is set. */
    async function failGroup(): Promise<{
      queue: PromptQueue;
      integrations: Map<number, MockHarnessIntegration>;
      context: WorkflowExecutionContext;
      fix: () => void;
    }> {
      const queue = new PromptQueue();
      let fixed = false;
      const integrations = new Map<number, MockHarnessIntegration>();
      for (let stepIndex = 0; stepIndex < 4; stepIndex += 1) {
        const integration = new MockHarnessIntegration(undefined, false);
        integration.onSend = async () => {
          if (stepIndex === 1 && !fixed) {
            (integration as any).lastFailureReason = "member failed";
            return { success: false };
          }
          return { responseText: `ok-${stepIndex}` };
        };
        integrations.set(stepIndex, integration);
      }
      queue.loadPrompts({
        steps: [
          { prompt: "succeeds" },
          { prompt: "fails" },
          { prompt: "also-succeeds" },
          { prompt: "after" },
        ],
        parallelGroups: [
          { id: "edit", startIndex: 0, endIndex: 2, failFast: false },
        ],
      });
      const context = makeParallelContext(integrations);
      await makeExecutor(queue).execute(integrations.get(0)!, context);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.strictEqual(queue.getState().currentIndex, 3);
      return { queue, integrations, context, fix: () => (fixed = true) };
    }

    test("an edited failed member rewinds the group and runs as edited", async () => {
      const { queue, integrations, context, fix } = await failGroup();
      await updateQueueStep(queue, 1, { prompt: "fixed" });

      assert.strictEqual(queue.getState().currentIndex, 0);

      fix();
      await makeExecutor(queue).execute(integrations.get(0)!, context);
      assert.deepStrictEqual(integrations.get(1)?.sentPrompts, [
        "fails",
        "fixed",
      ]);
      assert.deepStrictEqual(integrations.get(0)?.sentPrompts, ["succeeds"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("a disabled failed member is skipped on continue", async () => {
      const { queue, integrations, context } = await failGroup();
      await queue.updateSteps([1], { enabled: false });

      await queue.rewindTerminalFailureForContinuation();
      await makeExecutor(queue).execute(integrations.get(0)!, context);
      assert.deepStrictEqual(integrations.get(1)?.sentPrompts, ["fails"]);
      assert.deepStrictEqual(integrations.get(3)?.sentPrompts, ["after"]);
      assert.deepStrictEqual(
        queue.getState().results.map((result) => result.status),
        [
          STEP_STATUS.COMPLETED,
          STEP_STATUS.SKIPPED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
        ]
      );
    });

    test("the failed member cannot be removed", async () => {
      const { queue } = await failGroup();
      await assert.rejects(
        () => queue.deletePrompts([1]),
        /failed parallel group member.*recorded history.*disable it/i
      );
      assert.strictEqual(queue.getState().currentIndex, 3);
      assert.strictEqual(queue.getState().steps.length, 4);
    });

    test("touching a member that succeeded does not rewind the group", async () => {
      const { queue } = await failGroup();
      await assert.rejects(
        () => queue.updateSteps([2], { enabled: false }),
        /completed step/i
      );
      await assert.rejects(
        () => queue.replaceStep(2, { prompt: "edited" }),
        /already run/i
      );
      await assert.rejects(() => queue.deletePrompts([2]), /already run/i);
      assert.strictEqual(queue.getState().currentIndex, 3);
      assert.strictEqual(
        queue.getState().results[1].status,
        STEP_STATUS.FAILED
      );
    });
  });

  test("continuing after a failed group retries only the members that did not succeed", async () => {
    const queue = new PromptQueue();
    let failing = true;
    const integrations = new Map<number, MockHarnessIntegration>();
    for (let stepIndex = 0; stepIndex < 4; stepIndex += 1) {
      const integration = new MockHarnessIntegration(undefined, false);
      integration.onSend = async () => {
        if (stepIndex === 1 && failing) {
          (integration as any).lastFailureReason = "member failed";
          return { success: false };
        }
        return { responseText: `ok-${stepIndex}` };
      };
      integrations.set(stepIndex, integration);
    }
    queue.loadPrompts({
      steps: [
        { prompt: "succeeds" },
        { prompt: "fails" },
        { prompt: "also-succeeds" },
        { prompt: "after" },
      ],
      parallelGroups: [
        { id: "retry", startIndex: 0, endIndex: 2, failFast: false },
      ],
    });
    const context = makeParallelContext(integrations);

    await makeExecutor(queue).execute(integrations.get(0)!, context);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
    // The join moved the head past the whole group, so the step before it
    // is a member that succeeded.
    assert.strictEqual(queue.getState().currentIndex, 3);

    failing = false;
    assert.strictEqual(
      await queue.rewindTerminalFailureForContinuation(),
      true
    );
    assert.strictEqual(queue.getState().currentIndex, 0);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [
        STEP_STATUS.COMPLETED,
        STEP_STATUS.PENDING,
        STEP_STATUS.COMPLETED,
        STEP_STATUS.PENDING,
      ]
    );

    await makeExecutor(queue).execute(integrations.get(0)!, context);

    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, ["succeeds"]);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, [
      "fails",
      "fails",
    ]);
    assert.deepStrictEqual(integrations.get(2)?.sentPrompts, ["also-succeeds"]);
    assert.deepStrictEqual(integrations.get(3)?.sentPrompts, ["after"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      Array(4).fill(STEP_STATUS.COMPLETED)
    );
  });

  test("pauses at the group join and resumes only unfinished members", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>();
    let releaseInFlight!: () => void;
    const paused = new Promise<void>((resolve) => {
      releaseInFlight = resolve;
    });
    for (let stepIndex = 0; stepIndex < 3; stepIndex += 1) {
      const integration = new MockHarnessIntegration(undefined, false);
      integration.onSend = async () => {
        if (stepIndex === 1) await paused;
        return {
          responseText: `ok-${stepIndex}`,
          ...(stepIndex === 0
            ? {
                afterResponse: async () => {
                  await requestQueuePause(queue);
                  releaseInFlight();
                },
              }
            : {}),
        };
      };
      integrations.set(stepIndex, integration);
    }
    queue.loadPrompts({
      steps: [
        { prompt: "pause" },
        { prompt: "in-flight" },
        { prompt: "later" },
      ],
      parallelGroups: [
        { id: "pause", startIndex: 0, endIndex: 2, failFast: false },
      ],
    });
    const context = makeParallelContext(integrations);
    context.dynamicQueueConfig.maxParallelSteps = 2;

    await makeExecutor(queue).execute(integrations.get(0)!, context);

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    assert.strictEqual(queue.getState().currentIndex, 0);
    assert.deepStrictEqual(integrations.get(2)?.sentPrompts, []);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.PENDING]
    );

    await resumeQueueExecution(queue);
    await makeExecutor(queue).execute(integrations.get(0)!, context);

    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, ["pause"]);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, ["in-flight"]);
    assert.deepStrictEqual(integrations.get(2)?.sentPrompts, ["later"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(queue.getState().currentIndex, 3);
  });

  test("recovery schedules only members without terminal runtime", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
      [2, new MockHarnessIntegration(undefined, false)],
    ]);
    queue.loadPrompts({
      steps: [
        { prompt: "completed" },
        { prompt: "cancelled" },
        { prompt: "resume" },
      ],
      parallelGroups: [
        { id: "recovery", startIndex: 0, endIndex: 2, failFast: false },
      ],
    });
    await queue.persistStepOutcome({
      target: { kind: "queue", stepIndex: 0 },
      status: "completed",
    });
    await queue.cancelStep(1);

    await makeExecutor(queue).execute(
      integrations.get(0)!,
      makeParallelContext(integrations)
    );

    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, []);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, []);
    assert.deepStrictEqual(integrations.get(2)?.sentPrompts, ["resume"]);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.COMPLETED, STEP_STATUS.CANCELLED, STEP_STATUS.COMPLETED]
    );
    assert.strictEqual(queue.getState().currentIndex, 3);
  });

  test("joins an all-disabled parallel group as skipped", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
    ]);
    queue.loadPrompts({
      steps: [
        { prompt: "disabled-one", enabled: false },
        { prompt: "disabled-two", enabled: false },
      ],
      parallelGroups: [
        { id: "disabled", startIndex: 0, endIndex: 1, failFast: true },
      ],
    });

    await makeExecutor(queue).execute(
      integrations.get(0)!,
      makeParallelContext(integrations)
    );

    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, []);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, []);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.SKIPPED, STEP_STATUS.SKIPPED]
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("resolves pre-condition skip and stop outcomes before group failure", async () => {
    const queue = new PromptQueue();
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
      [2, new MockHarnessIntegration(undefined, false)],
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "skip",
          preCondition: {
            script: `node -e "process.exit(1)"`,
            onFail: CONDITION_ACTIONS.SKIP_PROMPT,
          },
        },
        {
          prompt: "stop",
          preCondition: {
            script: `node -e "process.exit(1)"`,
            onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
          },
        },
        { prompt: "complete" },
      ],
      parallelGroups: [
        { id: "preconditions", startIndex: 0, endIndex: 2, failFast: false },
      ],
    });

    await makeExecutor(queue).execute(
      integrations.get(0)!,
      makeParallelContext(integrations)
    );

    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, []);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, []);
    assert.deepStrictEqual(integrations.get(2)?.sentPrompts, ["complete"]);
    assert.deepStrictEqual(
      queue.getState().results.map((result) => result.status),
      [STEP_STATUS.SKIPPED, STEP_STATUS.FAILED, STEP_STATUS.COMPLETED]
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
  });

  test("keeps end-condition retries inside one parallel member contract", async () => {
    const queue = new PromptQueue();
    const retrying = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    const integrations = new Map<number, MockHarnessIntegration>([
      [0, retrying],
      [1, sibling],
    ]);
    queue.loadPrompts({
      steps: [
        {
          prompt: "retry-member",
          endCondition: {
            script: `node -e "process.stdout.write('ok')"`,
            compareSource: "stdout",
            expected: "ok",
            onPass: CONDITION_ACTIONS.RETRY,
            onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
            maxRetries: 1,
            passRetryPrompt: "retry-member-again",
          },
        },
        { prompt: "sibling" },
      ],
      parallelGroups: [
        { id: "retry", startIndex: 0, endIndex: 1, failFast: true },
      ],
    });

    await makeExecutor(queue).execute(
      retrying,
      makeParallelContext(integrations)
    );

    assert.deepStrictEqual(retrying.sentPrompts, [
      "retry-member",
      "retry-member-again",
    ]);
    assert.deepStrictEqual(sibling.sentPrompts, ["sibling"]);
    assert.strictEqual(queue.getState().currentIndex, 2);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("a materialized committed gate retries a step that leaves a dirty tree", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-committed-gate-")
    );
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: workspace, stdio: "ignore" });
    try {
      git(["init"]);
      git(["config", "user.email", "ctrlyoke-test@example.invalid"]);
      git(["config", "user.name", "ctrlyoke test"]);
      await fs.writeFile(path.join(workspace, "baseline.txt"), "baseline\n");
      git(["add", "baseline.txt"]);
      git(["commit", "-m", "test baseline"]);

      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      let retryCount = 0;
      integration.onSend = async () => {
        retryCount += 1;
        if (retryCount === 2) {
          git(["add", "left-dirty.txt"]);
          git(["commit", "-m", "retry cleaned the tree"]);
        }
        return { responseText: "done" };
      };
      await fs.writeFile(path.join(workspace, "left-dirty.txt"), "work\n");
      queue.loadPrompts({
        steps: [
          {
            prompt: "finish the work",
            endCondition: {
              script: "git status --porcelain",
              compareSource: "stdout",
              operator: "isEmpty",
              maxRetries: 1,
              retryPrompt:
                "You left uncommitted changes. Finish and commit them.",
              onFail: CONDITION_ACTIONS.RETRY,
            },
          },
        ],
      });

      const context = makeContext(integration);
      context.workspaceFolderPath = workspace;
      context.executionWorkspace = createNoWorktreeExecutionWorkspace(
        new MockPlatform(workspace)
      );
      await makeExecutor(
        queue,
        new EndConditionEvaluator(new MockPlatform(workspace))
      ).execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, [
        "finish the work",
        "You left uncommitted changes. Finish and commit them.",
      ]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("preflights inherited/default session collisions before any group member launches", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      resumeSession: true,
      sessionId: "shared-session",
      steps: [
        { name: "alpha", prompt: "one" },
        { name: "beta", prompt: "two" },
      ],
      parallelGroups: [
        {
          id: "group",
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    await assert.rejects(
      makeExecutor(queue).execute(integration, makeContext(integration)),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /Step 1 \("alpha"\).*Step 2 \("beta"\)/s);
        return true;
      }
    );
    assert.deepStrictEqual(integration.sentPrompts, []);
  });

  test("gates unknown MCP references in fail mode but reports and continues in warn mode", async () => {
    const promptText = "Use /mcp:missing-for-strict-resolution-test";
    const failQueue = new PromptQueue();
    failQueue.loadPrompts({ steps: [{ prompt: promptText }] });
    const failIntegration = new MockHarnessIntegration(undefined, false);
    const failDiagnostics: CompatibilityDiagnostic[] = [];
    let failIntegrationLookups = 0;

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    try {
      await assert.rejects(
        makeExecutor(failQueue).execute(failIntegration, {
          ...makeContext(failIntegration),
          getIntegrationForPrompt: () => {
            failIntegrationLookups += 1;
            return failIntegration;
          },
          reportCompatibilityDiagnostics: (diagnostics) =>
            failDiagnostics.push(...diagnostics),
        }),
        /Step blocked by execution\.contextResolutionFailure="fail"/u
      );
      assert.strictEqual(failIntegration.sentPrompts.length, 0);
      assert.strictEqual(failIntegrationLookups, 0);
      assert.strictEqual(failDiagnostics.length, 1);
      assert.strictEqual(
        failDiagnostics[0].code,
        PROMPT_DIAGNOSTIC_CODES.UNKNOWN_MCP_REFERENCE
      );
    } finally {
      configService.setCliOverlay({});
    }

    const warnQueue = new PromptQueue();
    warnQueue.loadPrompts({ steps: [{ prompt: promptText }] });
    const warnIntegration = new MockHarnessIntegration(undefined, false);
    const warnDiagnostics: CompatibilityDiagnostic[] = [];
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });
    try {
      await makeExecutor(warnQueue).execute(warnIntegration, {
        ...makeContext(warnIntegration),
        reportCompatibilityDiagnostics: (diagnostics) =>
          warnDiagnostics.push(...diagnostics),
      });
      assert.deepStrictEqual(warnIntegration.sentPrompts, [promptText]);
      assert.strictEqual(warnDiagnostics.length, 1);
      assert.strictEqual(
        warnDiagnostics[0].code,
        PROMPT_DIAGNOSTIC_CODES.UNKNOWN_MCP_REFERENCE
      );
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("gates unknown mcpServers list IDs in fail mode", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      steps: [
        { prompt: "Run this step", mcpServers: ["missing-list-id-test"] },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const diagnostics: CompatibilityDiagnostic[] = [];
    let integrationLookups = 0;

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    try {
      await assert.rejects(
        makeExecutor(queue).execute(integration, {
          ...makeContext(integration),
          getIntegrationForPrompt: () => {
            integrationLookups += 1;
            return integration;
          },
          reportCompatibilityDiagnostics: (reported) =>
            diagnostics.push(...reported),
        }),
        /Step blocked by execution\.contextResolutionFailure="fail"/u
      );
      assert.strictEqual(integration.sentPrompts.length, 0);
      assert.strictEqual(integrationLookups, 0);
      assert.strictEqual(diagnostics.length, 1);
      assert.strictEqual(
        diagnostics[0].code,
        PROMPT_DIAGNOSTIC_CODES.UNKNOWN_MCP_REFERENCE
      );
      assert.match(diagnostics[0].message, /listed in mcpServers/u);
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("rethrows a terminal step failure tagged with the step it already failed", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      steps: [
        { prompt: "Use !MISSING_TEST_SECRET_XYZ for auth" },
        { prompt: "never reached" },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    try {
      await assert.rejects(
        makeExecutor(queue).execute(integration, makeContext(integration)),
        (error: unknown) => {
          assert.ok(error instanceof RecordedTargetFailureError);
          assert.deepStrictEqual(error.target, {
            kind: FINAL_STEP_PHASES.QUEUE,
            stepIndex: 0,
          });
          assert.match(error.message, /MISSING_TEST_SECRET_XYZ/u);
          assert.ok(error.cause instanceof Error);
          return true;
        }
      );
      const { results } = queue.getState();
      assert.strictEqual(results[0].status, STEP_STATUS.FAILED);
      assert.strictEqual(results[1].status, STEP_STATUS.PENDING);
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("gates a missing declared secret in fail mode but reports and continues in warn mode", async () => {
    const promptText = "Use !MISSING_TEST_SECRET_XYZ for auth";
    const failQueue = new PromptQueue();
    failQueue.loadPrompts({ steps: [{ prompt: promptText }] });
    const failIntegration = new MockHarnessIntegration(undefined, false);

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    try {
      await assert.rejects(
        makeExecutor(failQueue).execute(
          failIntegration,
          makeContext(failIntegration)
        ),
        /MISSING_TEST_SECRET_XYZ/u
      );
      assert.strictEqual(failIntegration.sentPrompts.length, 0);
    } finally {
      configService.setCliOverlay({});
    }

    const warnQueue = new PromptQueue();
    warnQueue.loadPrompts({ steps: [{ prompt: promptText }] });
    const warnIntegration = new MockHarnessIntegration(undefined, false);
    const warnStatusMessages: Array<{ message: string; severity: string }> = [];
    const dashboardProvider = new Proxy(
      {
        updateStatusMessage: (
          _stepIndex: number,
          message: string,
          severity: string
        ) => warnStatusMessages.push({ message, severity }),
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (() => undefined),
      }
    );

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });
    try {
      const warnContext = makeContext(warnIntegration);
      warnContext.dashboardProvider = dashboardProvider as any;
      await makeExecutor(warnQueue).execute(warnIntegration, warnContext);
      assert.deepStrictEqual(warnIntegration.sentPrompts, [promptText]);
      assert.ok(
        warnStatusMessages.some((status) =>
          status.message.includes("MISSING_TEST_SECRET_XYZ")
        ),
        "expected a warning status row naming the unresolved secret"
      );
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("filters missing grants before prompt integration and condition evaluation", async () => {
    const secretName = "CTRLYOKE_TEST_WARN_MISSING_CONDITION_SECRET";
    const previousValue = process.env[secretName];
    delete process.env[secretName];
    const queue = new PromptQueue();
    queue.loadPrompts({
      steps: [
        {
          prompt: `Use !${secretName}`,
          endCondition: {
            script: `node -e "console.log('condition-ok')"`,
            compareSource: "stdout",
            expected: "condition-ok",
          },
        },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    let integrationSecrets: string[] | undefined;
    const context = makeContext(integration);
    context.getIntegrationForPrompt = (_prompt, properties) => {
      integrationSecrets = properties.secrets;
      return integration;
    };
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });
    try {
      await makeExecutor(queue).execute(integration, context);
      assert.deepStrictEqual(integration.sentPrompts, [`Use !${secretName}`]);
      assert.deepStrictEqual(integrationSecrets, []);
      assert.strictEqual(
        queue.getState().results[0].endCondition?.passed,
        true
      );
    } finally {
      configService.setCliOverlay({});
      if (previousValue === undefined) {
        delete process.env[secretName];
      } else {
        process.env[secretName] = previousValue;
      }
    }
  });

  test("filters missing grants before script-step environment resolution", async () => {
    const secretName = "CTRLYOKE_TEST_WARN_MISSING_SCRIPT_SECRET";
    const previousValue = process.env[secretName];
    delete process.env[secretName];
    const queue = new PromptQueue();
    queue.loadPrompts({
      steps: [
        {
          type: "script",
          script: `node -e "process.exit(0)"`,
          secrets: [secretName],
        },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });
    try {
      await makeExecutor(queue).execute(integration, makeContext(integration));
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      assert.deepStrictEqual(
        executionRuntime(queue.getState().steps[0])?.secrets,
        []
      );
    } finally {
      configService.setCliOverlay({});
      if (previousValue === undefined) {
        delete process.env[secretName];
      } else {
        process.env[secretName] = previousValue;
      }
    }
  });

  test("script steps receive settings-default secret grants", async () => {
    const secretName = "CTRLYOKE_TEST_DEFAULT_SCRIPT_SECRET";
    const previousValue = process.env[secretName];
    process.env[secretName] = "script-secret-value";
    const queue = new PromptQueue();
    queue.loadPrompts({
      steps: [{ type: "script", script: `node -e "process.exit(0)"` }],
    });
    configService.setCliOverlay({ defaults: { secrets: [secretName] } });
    try {
      await makeExecutor(queue).execute(
        new MockHarnessIntegration(undefined, false),
        makeContext(new MockHarnessIntegration(undefined, false))
      );
      assert.deepStrictEqual(
        executionRuntime(queue.getState().steps[0])?.secrets,
        [secretName]
      );
    } finally {
      configService.setCliOverlay({});
      if (previousValue === undefined) delete process.env[secretName];
      else process.env[secretName] = previousValue;
    }
  });

  test("an unapproved grant with no value takes the missing-secret path instead of the trust check", async () => {
    const promptText = "Use !UNAPPROVED_MISSING_TEST_SECRET for auth";
    const untrusted = { getDecision: () => undefined };

    const warnQueue = new PromptQueue();
    warnQueue.loadPrompts({ steps: [{ prompt: promptText }] });
    const warnIntegration = new MockHarnessIntegration(undefined, false);
    const warnStatusMessages: string[] = [];
    const dashboardProvider = new Proxy(
      {
        updateStatusMessage: (_stepIndex: number, message: string) =>
          warnStatusMessages.push(message),
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (() => undefined),
      }
    );
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });
    try {
      const warnContext = makeContext(warnIntegration);
      warnContext.dashboardProvider = dashboardProvider as any;
      await makeExecutor(warnQueue, undefined, untrusted).execute(
        warnIntegration,
        warnContext
      );
      assert.deepStrictEqual(warnIntegration.sentPrompts, [promptText]);
      const warning = warnStatusMessages.find((message) =>
        message.includes("UNAPPROVED_MISSING_TEST_SECRET")
      );
      assert.ok(warning, "expected a warning naming the unresolved secret");
      assert.match(warning, /also not approved for this workspace/u);
    } finally {
      configService.setCliOverlay({});
    }

    const failQueue = new PromptQueue();
    failQueue.loadPrompts({ steps: [{ prompt: promptText }] });
    const failIntegration = new MockHarnessIntegration(undefined, false);
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    try {
      await assert.rejects(
        makeExecutor(failQueue, undefined, untrusted).execute(
          failIntegration,
          makeContext(failIntegration)
        ),
        (error: unknown) => {
          const cause =
            error instanceof RecordedTargetFailureError ? error.cause : error;
          assert.ok(cause instanceof MissingSecretError);
          assert.ok(!(cause instanceof UnapprovedSecretGrantsError));
          assert.doesNotMatch(String(error), /has not been approved/u);
          return true;
        }
      );
      assert.strictEqual(failIntegration.sentPrompts.length, 0);
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("an unapproved grant whose value resolves still hard-fails in warn mode", async () => {
    const secretName = "CTRLYOKE_TEST_UNAPPROVED_RESOLVABLE_SECRET";
    const previousValue = process.env[secretName];
    process.env[secretName] = "resolvable-value";
    const queue = new PromptQueue();
    queue.loadPrompts({ steps: [{ prompt: `Use !${secretName}` }] });
    const integration = new MockHarnessIntegration(undefined, false);
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });
    try {
      await assert.rejects(
        makeExecutor(queue, undefined, {
          getDecision: () => undefined,
        }).execute(integration, makeContext(integration)),
        /has not been approved for this workspace/u
      );
      assert.strictEqual(integration.sentPrompts.length, 0);
    } finally {
      configService.setCliOverlay({});
      if (previousValue === undefined) {
        delete process.env[secretName];
      } else {
        process.env[secretName] = previousValue;
      }
    }
  });

  test("blocks a var-generated hook secret before the hook environment reaches the harness", async () => {
    const secretName = "CTRLYOKE_TEST_VAR_INJECTED_SECRET";
    const previousValue = process.env[secretName];
    process.env[secretName] = "must-not-leak";
    const queue = new PromptQueue();
    queue.loadPrompts({
      vars: { injected: "${secret:" + secretName + "}" },
      steps: [
        {
          prompt: "hi",
          hooks: [
            {
              event: "stop",
              command: "send-token",
              env: { TOKEN: "{{injected}}" },
            },
          ],
        },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);

    try {
      await assert.rejects(
        makeExecutor(queue, undefined, {
          getDecision: () => undefined,
        }).execute(integration, makeContext(integration)),
        /cannot contain a managed secret reference/u
      );
      assert.deepStrictEqual(
        integration.sentPrompts,
        [],
        "the harness and its hook env must not be started"
      );
    } finally {
      if (previousValue === undefined) {
        delete process.env[secretName];
      } else {
        process.env[secretName] = previousValue;
      }
    }
  });

  test("runs a hook with a raw workflow grant that has an ALLOW decision", async () => {
    const secretName = "CTRLYOKE_TEST_APPROVED_SECRET";
    const previousValue = process.env[secretName];
    process.env[secretName] = "approved-value";
    const queue = new PromptQueue();
    queue.loadPrompts({
      steps: [
        {
          prompt: "hi",
          hooks: [
            {
              event: "stop",
              command: "send-token",
              env: { TOKEN: "${secret:" + secretName + "}" },
            },
          ],
        },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    let resolvedHookEnv: Record<string, string> | undefined;
    const context = makeContext(integration);
    context.getIntegrationForPrompt = (_prompt, properties) => {
      resolvedHookEnv = properties.hooks?.[0]?.env;
      return integration;
    };

    try {
      await makeExecutor(queue).execute(integration, context);
      assert.deepStrictEqual(integration.sentPrompts, ["hi"]);
      assert.deepStrictEqual(resolvedHookEnv, { TOKEN: "approved-value" });
    } finally {
      if (previousValue === undefined) {
        delete process.env[secretName];
      } else {
        process.env[secretName] = previousValue;
      }
    }
  });

  test("reports prompt-text secret interpolation as an advisory without blocking, even in fail mode", async () => {
    // A prompt that merely quotes ${secret:NAME} — plans and instruction files
    // legitimately document the syntax — must never block the step.
    const promptText =
      "Explain why ${secret:X} is never substituted into prompt text";
    const queue = new PromptQueue();
    queue.loadPrompts({ steps: [{ prompt: promptText }] });
    const integration = new MockHarnessIntegration(undefined, false);
    const diagnostics: CompatibilityDiagnostic[] = [];

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    try {
      await makeExecutor(queue).execute(integration, {
        ...makeContext(integration),
        reportCompatibilityDiagnostics: (reported) =>
          diagnostics.push(...reported),
      });
    } finally {
      configService.setCliOverlay({});
    }

    assert.deepStrictEqual(integration.sentPrompts, [promptText]);
    const advisories = diagnostics.filter(
      (diagnostic) =>
        diagnostic.code === PROMPT_DIAGNOSTIC_CODES.SECRET_INTERPOLATION_IGNORED
    );
    assert.strictEqual(advisories.length, 1);
    assert.ok(advisories[0].message.includes("${secret:X}"));
    assert.strictEqual(
      isContextResolutionDiagnostic(advisories[0].code),
      false,
      "the advisory must stay outside the blocking set"
    );
  });

  test("leaves unresolved variables literal, reports their fields, and does not block in fail mode", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const diagnostics: CompatibilityDiagnostic[] = [];
    queue.loadPrompts({
      vars: { known: "value" },
      steps: [
        {
          name: "Document variables",
          prompt: "Explain {{unknownPrompt}} and ```\n{{fenced}}\n```",
          model: "{{unknownModel}}",
          additionalArgs: "--value {{unknownArgs}}",
          hooks: [
            {
              event: "stop",
              command: "notify {{unknownHookCommand}}",
              env: { HOOK_VALUE: "{{unknownHookEnv}}" },
            },
          ],
          preCondition: {
            script: `node -e "process.stdout.write('0')" # {{unknownPreScript}}\n# \`\`\`\n# {{unknownFencedScript}}\n# \`\`\``,
            env: { PRE_VALUE: "{{unknownPreEnv}}" },
            expected: "0",
          },
          endCondition: {
            script: `node -e "process.stdout.write('0')" # {{unknownEndScript}}`,
            env: { END_VALUE: "{{unknownEndEnv}}" },
            expected: "0",
            retryPrompt:
              "Retry {{unknownRetryPrompt}}\n```\n{{fencedRetryPrompt}}\n```",
            passRetryPrompt:
              "Pass {{unknownPassRetryPrompt}}\n```\n{{fencedPassRetryPrompt}}\n```",
          },
        },
      ],
    });

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    try {
      await makeExecutor(queue).execute(integration, {
        ...makeContext(integration),
        reportCompatibilityDiagnostics: (reported) =>
          diagnostics.push(...reported),
      });
    } finally {
      configService.setCliOverlay({});
    }

    assert.deepStrictEqual(integration.sentPrompts, [
      "Explain {{unknownPrompt}} and ```\n{{fenced}}\n```",
    ]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    const variableAdvisories = diagnostics.filter(
      (diagnostic) =>
        diagnostic.code ===
        PROMPT_DIAGNOSTIC_CODES.VARIABLE_SUBSTITUTION_IGNORED
    );
    assert.strictEqual(variableAdvisories.length, 2);
    const diagnosticText = variableAdvisories
      .map((item) => item.message)
      .join(" ");
    for (const field of [
      "prompt text",
      "model",
      "additionalArgs",
      "hook[0].command",
      "hook[0].env.HOOK_VALUE",
      "preCondition.script",
      "preCondition.env.PRE_VALUE",
      "endCondition.script",
      "endCondition.env.END_VALUE",
      "endCondition.retryPrompt",
      "endCondition.passRetryPrompt",
    ]) {
      assert.ok(diagnosticText.includes(field), `missing field ${field}`);
    }
    assert.ok(diagnosticText.includes('step 1 ("Document variables")'));
    assert.ok(diagnosticText.includes("{{unknownFencedScript}}"));
    for (const fenced of [
      "{{fencedRetryPrompt}}",
      "{{fencedPassRetryPrompt}}",
    ]) {
      assert.ok(
        !diagnosticText.includes(fenced),
        `fenced prompt placeholder ${fenced} must not be reported`
      );
    }
    assert.strictEqual(
      variableAdvisories.some((diagnostic) =>
        isContextResolutionDiagnostic(diagnostic.code)
      ),
      false,
      "variable advisories must stay outside the blocking set"
    );
  });

  test("runs prompts documenting every reference syntax without blocking", async () => {
    const promptText = [
      "Document these ctrlyoke reference syntaxes:",
      "```text",
      "!NAME",
      "${secret:NAME}",
      "{{var}}",
      "@src/example.ts",
      "#sym:src/example.ts:Example:1-2",
      "~diff",
      "/skill:name",
      "/mcp:name",
      "$step:1,3-5",
      "```",
    ].join("\n");

    const run = async (contextResolutionFailure: boolean): Promise<void> => {
      const queue = new PromptQueue();
      queue.loadPrompts({ steps: [{ prompt: promptText }] });
      const integration = new MockHarnessIntegration(undefined, false);
      const diagnostics: CompatibilityDiagnostic[] = [];

      configService.setCliOverlay(
        contextResolutionFailure
          ? {
              execution: {
                contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
              },
            }
          : {}
      );
      try {
        await makeExecutor(queue).execute(integration, {
          ...makeContext(integration),
          reportCompatibilityDiagnostics: (reported) =>
            diagnostics.push(...reported),
        });
      } finally {
        configService.setCliOverlay({});
      }

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      assert.deepStrictEqual(integration.sentPrompts, [promptText]);
      assert.strictEqual(
        diagnostics.some((diagnostic) =>
          isContextResolutionDiagnostic(diagnostic.code)
        ),
        false,
        "fenced reference examples must not produce blocking diagnostics"
      );
    };

    await run(false);
    await run(true);
  });

  test("leaves unresolved script-step variables literal and reports script fields", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const diagnostics: CompatibilityDiagnostic[] = [];
    queue.loadPrompts({
      vars: { known: "value" },
      steps: [
        {
          type: "script",
          name: "Document script variables",
          script: `node -e "process.exit(0)" # {{unknownScript}}`,
          env: { SCRIPT_VALUE: "{{unknownScriptEnv}}" },
        },
      ],
    });

    await makeExecutor(queue).execute(integration, {
      ...makeContext(integration),
      reportCompatibilityDiagnostics: (reported) =>
        diagnostics.push(...reported),
    });

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    const advisory = diagnostics.find(
      (diagnostic) =>
        diagnostic.code ===
        PROMPT_DIAGNOSTIC_CODES.VARIABLE_SUBSTITUTION_IGNORED
    );
    assert.ok(advisory);
    assert.ok(
      advisory.message.includes('step 1 ("Document script variables")')
    );
    assert.ok(advisory.message.includes("script-step.script"));
    assert.ok(advisory.message.includes("script-step.env.SCRIPT_VALUE"));
  });

  test("resolves prompt-file references at execution time without replacing queue state", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-executor-prompt-file-")
    );
    try {
      const sourceDefinitionPath = path.join(root, "workflow.ctrlyoke.json");
      const promptFilePath = path.join(root, "current.prompt.md");
      await fs.writeFile(promptFilePath, "first contents", "utf8");

      const integration = new MockHarnessIntegration(undefined, false);
      const queue = new PromptQueue();
      queue.loadPrompts({ steps: [{ prompt: "inline" }] });
      await updateQueueStep(queue, 0, { prompt: "./current.prompt.md" });

      await makeExecutor(queue).execute(integration, {
        ...makeContext(integration),
        workspaceFolderPath: root,
        sourceDefinitionPath,
      });

      assert.deepStrictEqual(integration.sentPrompts, ["first contents"]);
      assert.strictEqual(
        (queue.getState().steps[0] as PromptStep).prompt,
        "./current.prompt.md"
      );

      const secondIntegration = new MockHarnessIntegration(undefined, false);
      const secondQueue = new PromptQueue();
      await fs.writeFile(promptFilePath, "updated contents", "utf8");
      secondQueue.loadPrompts({ steps: [{ prompt: "./current.prompt.md" }] });
      await makeExecutor(secondQueue).execute(secondIntegration, {
        ...makeContext(secondIntegration),
        workspaceFolderPath: root,
        sourceDefinitionPath,
      });

      assert.deepStrictEqual(secondIntegration.sentPrompts, [
        "updated contents",
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("substitutes variables before resolving prompt-file references", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-executor-variable-prompt-file-")
    );
    try {
      await fs.writeFile(
        path.join(root, "current.prompt.md"),
        "variable contents",
        "utf8"
      );
      const integration = new MockHarnessIntegration(undefined, false);
      const queue = new PromptQueue();
      queue.loadPrompts({
        vars: { name: "current" },
        steps: [{ prompt: "./{{name}}.prompt.md" }],
      });

      await makeExecutor(queue).execute(integration, {
        ...makeContext(integration),
        workspaceFolderPath: root,
        sourceDefinitionPath: path.join(root, "workflow.ctrlyoke.json"),
      });

      assert.deepStrictEqual(integration.sentPrompts, ["variable contents"]);
      assert.strictEqual(
        (queue.getState().steps[0] as PromptStep).prompt,
        "./{{name}}.prompt.md"
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("substitutes variables inside prompt files and reports unresolved variables", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-executor-prompt-file-content-vars-")
    );
    try {
      const sourceDefinitionPath = path.join(root, "workflow.ctrlyoke.json");
      await fs.writeFile(
        path.join(root, "review.prompt.md"),
        "Review {{target}} and {{unknownFromFile}} carefully.",
        "utf8"
      );
      const integration = new MockHarnessIntegration(undefined, false);
      const queue = new PromptQueue();
      const diagnostics: CompatibilityDiagnostic[] = [];
      queue.loadPrompts({
        vars: { target: "lib" },
        steps: [{ prompt: "./review.prompt.md" }],
      });

      await makeExecutor(queue).execute(integration, {
        ...makeContext(integration),
        workspaceFolderPath: root,
        sourceDefinitionPath,
        reportCompatibilityDiagnostics: (reported) =>
          diagnostics.push(...reported),
      });

      assert.deepStrictEqual(integration.sentPrompts, [
        "Review lib and {{unknownFromFile}} carefully.",
      ]);
      assert.ok(
        diagnostics.some(
          (diagnostic) =>
            diagnostic.code ===
              PROMPT_DIAGNOSTIC_CODES.VARIABLE_SUBSTITUTION_IGNORED &&
            diagnostic.message.includes("{{unknownFromFile}} in prompt text")
        )
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("substitutes {{var}} in a preCondition's script and env before running it", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      vars: { token: "pre-output" },
      steps: [
        {
          prompt: "after-precondition",
          preCondition: {
            script: `node -e "process.stdout.write(process.env.CHECK_TOKEN === '{{token}}' ? '{{token}}' : 'mismatch')"`,
            env: { CHECK_TOKEN: "{{token}}" },
            compareSource: "stdout",
            expected: "pre-output",
          },
        },
      ],
    });

    await executor.execute(integration, makeContext(integration));

    // If {{token}} were not substituted, the script's stdout would compare
    // against the literal placeholder text and fail, so the default
    // onFail (skipPrompt) would leave sentPrompts empty.
    assert.deepStrictEqual(integration.sentPrompts, ["after-precondition"]);
    assert.strictEqual(
      queue.getState().results[0].status,
      STEP_STATUS.COMPLETED
    );
  });

  test("substitutes {{var}} in a script step's script and env before running it", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      vars: { greeting: "hello-world" },
      steps: [
        {
          type: "script",
          script: `node -e "process.stdout.write(process.env.GREETING || '')"`,
          env: { GREETING: "{{greeting}}" },
          compareSource: "stdout",
          expected: "hello-world",
        },
      ],
    });

    await executor.execute(integration, makeContext(integration));

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(
      queue.getState().results[0].status,
      STEP_STATUS.COMPLETED
    );
  });

  suite("script step preset references", () => {
    const echoPreset: ConditionPreset = {
      usedAs: "any",
      script: `node -e "process.stdout.write(process.env.GREETING || '')"`,
      params: ["GREETING"],
      compareSource: "stdout",
      expected: "hello-world",
      onFail: "stopWorkflow",
    };

    test("runs a referenced preset, substituting authored params", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      queue.loadPrompts({
        vars: { greeting: "hello-world" },
        conditions: { echo: echoPreset },
        steps: [
          { type: "script", use: "echo", params: { GREETING: "{{greeting}}" } },
        ],
      });

      await makeExecutor(queue).execute(integration, makeContext(integration));

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      assert.strictEqual(
        queue.getState().results[0].status,
        STEP_STATUS.COMPLETED
      );
    });

    test("leaves params named in mcpLiteralEnvKeys literal", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      queue.loadPrompts({
        vars: { greeting: "hello-world" },
        conditions: {
          echo: {
            ...echoPreset,
            operator: "matches",
            expected: "^[{][{]greeting[}][}]$",
          },
        },
        steps: [
          {
            type: "script",
            use: "echo",
            params: { GREETING: "{{greeting}}" },
            mcpLiteralEnvKeys: ["GREETING"],
          },
        ],
      });

      await makeExecutor(queue).execute(integration, makeContext(integration));

      assert.strictEqual(
        queue.getState().results[0].status,
        STEP_STATUS.COMPLETED
      );
    });

    test("applies the preset's check: a failing comparison stops the workflow", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      queue.loadPrompts({
        conditions: { echo: echoPreset },
        steps: [
          { type: "script", use: "echo", params: { GREETING: "nope" } },
          { prompt: "after" },
        ],
      });

      await makeExecutor(queue).execute(integration, makeContext(integration));

      assert.strictEqual(
        queue.getState().results[0].status,
        STEP_STATUS.FAILED
      );
      assert.deepStrictEqual(integration.sentPrompts, []);
    });

    test("an unresolved reference is an internal error under errorBehavior, never skipped", async () => {
      const unresolved = [
        {
          name: "missing",
          conditions: {},
          message: /unknown condition preset 'missing'/,
        },
        {
          name: "gate",
          conditions: { gate: { usedAs: "endCondition", script: "true" } },
          message: /used as an end condition/,
        },
      ];
      for (const { name, conditions, message } of unresolved) {
        for (const keepGoing of [false, true]) {
          const queue = new PromptQueue();
          const integration = new MockHarnessIntegration(undefined, false);
          queue.loadPrompts({
            conditions,
            steps: [
              {
                type: "script",
                use: name,
                ...(keepGoing
                  ? { errorBehavior: { onError: "continue" } }
                  : {}),
              },
              { prompt: "after" },
            ],
          } as unknown as PromptFile);

          await makeExecutor(queue).execute(
            integration,
            makeContext(integration)
          );

          const result = queue.getState().results[0];
          assert.deepStrictEqual(
            integration.sentPrompts,
            keepGoing ? ["after"] : [],
            `${name} keepGoing=${keepGoing}`
          );
          if (!keepGoing) {
            assert.strictEqual(result.status, STEP_STATUS.FAILED);
            assert.match(result.error ?? "", message);
          }
        }
      }
    });
  });

  test("passes the active working file to script-step processes", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const context = makeContext(integration);
    context.workingFilePath = path.join(
      os.tmpdir(),
      "workflow-run",
      "workflow.ctrlyoke.json"
    );
    queue.loadPrompts({
      steps: [
        {
          type: "script",
          script: `node -e "process.stdout.write(process.env.${CTRLYOKE_ENV_VARS.WORKING_FILE} || '')"`,
          compareSource: "stdout",
          expected: context.workingFilePath.replace(/\\/g, "/"),
        },
      ],
    });

    await executor.execute(integration, context);

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(
      queue.getState().results[0].status,
      STEP_STATUS.COMPLETED
    );
  });

  test("honours a script step timeoutSec below the global script timeout", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingScriptTimeoutEvaluator(new MockPlatform());
    const executor = makeExecutor(queue, evaluator);
    queue.loadPrompts({
      steps: [
        {
          type: "script",
          script: `node -e "setTimeout(() => {}, 10000)"`,
          timeoutSec: 1,
          errorBehavior: { onError: "continue" },
        },
      ],
    });

    configService.setCliOverlay({
      execution: { scriptTimeoutSec: 30 },
    });
    try {
      await executor.execute(integration, makeContext(integration));
    } finally {
      configService.setCliOverlay({});
    }

    assert.strictEqual(evaluator.result?.timeout, true);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("fails before sending missing or empty prompt-file references", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-executor-invalid-prompt-file-")
    );
    try {
      const sourceDefinitionPath = path.join(root, "workflow.ctrlyoke.json");
      const cases = [
        {
          name: "missing.prompt.md",
          content: undefined,
          error: /could not be found/,
        },
        { name: "empty.prompt.md", content: " \n\t", error: /Prompt is empty/ },
      ];
      for (const currentCase of cases) {
        if (currentCase.content !== undefined) {
          await fs.writeFile(
            path.join(root, currentCase.name),
            currentCase.content,
            "utf8"
          );
        }
        const integration = new MockHarnessIntegration(undefined, false);
        const queue = new PromptQueue();
        queue.loadPrompts({ steps: [{ prompt: `./${currentCase.name}` }] });

        await assert.rejects(
          makeExecutor(queue).execute(integration, {
            ...makeContext(integration),
            workspaceFolderPath: root,
            sourceDefinitionPath,
          }),
          currentCase.error
        );
        assert.deepStrictEqual(integration.sentPrompts, []);
      }
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("logs the effective next-step harness instead of the default integration", async () => {
    const queue = new PromptQueue();
    const defaultIntegration = new MockHarnessIntegration(undefined, false);
    const effectiveIntegration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const requestedHarnesses: Array<string | undefined> = [];
    const messages: string[] = [];

    queue.loadPrompts({
      steps: [
        {
          prompt: "uses an override",
          harness: HARNESS_IDS.ANTIGRAVITY_CLI,
        },
      ],
    });
    const context: WorkflowExecutionContext = {
      ...makeContext(effectiveIntegration),
      getIntegrationForPrompt: (_prompt, resolvedProperties) => {
        requestedHarnesses.push(resolvedProperties.harness);
        return effectiveIntegration;
      },
    };
    const originalInfo = Log.info;
    Log.info = (message: string) => {
      messages.push(message);
    };

    try {
      await executor.execute(defaultIntegration, context);
    } finally {
      Log.info = originalInfo;
    }

    const startMessage = messages.find((message) =>
      message.includes("Workflow started -")
    );
    assert.ok(startMessage);
    assert.ok(
      startMessage.includes(`next harness: ${HARNESS_IDS.ANTIGRAVITY_CLI}`),
      startMessage
    );
    assert.deepStrictEqual(requestedHarnesses, [HARNESS_IDS.ANTIGRAVITY_CLI]);
  });

  test("preserves behavior when finalStep is absent", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    const promptFile: PromptFile = {
      steps: [{ prompt: "queue-1" }, { prompt: "queue-2" }],
    };
    queue.loadPrompts(promptFile);

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, ["queue-1", "queue-2"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(queue.getFinalStepRuntime(), undefined);
  });

  test("publishes and persists pre- and end-condition output", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const liveStatuses: Array<{
      stepIndex: number;
      message: string;
      severity: string;
    }> = [];
    const persistedStatuses: Array<{
      target: unknown;
      message: string;
      severity: string;
    }> = [];

    const outputHistoryManager = new Proxy(
      {
        appendStatusMessage: async (
          _historyFilePath: string,
          target: unknown,
          statusMessage: { message: string; severity: string }
        ) => {
          persistedStatuses.push({
            target,
            message: statusMessage.message,
            severity: statusMessage.severity,
          });
        },
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    );

    queue.loadPrompts({
      steps: [
        {
          prompt: "condition-output",
          preCondition: {
            script: `node -e "process.stdout.write('pre-output')"`,
            compareSource: "stdout",
            expected: "pre-output",
          },
          endCondition: {
            script: `node -e "process.stdout.write('end-output')"`,
            compareSource: "stdout",
            expected: "end-output",
          },
        },
      ],
    });

    const context = makeContext(integration);
    context.historyFilePath = "manifest.json";
    context.outputHistoryManager = outputHistoryManager as any;
    context.onStatusMessage = (stepIndex, message, severity) => {
      liveStatuses.push({ stepIndex, message, severity });
    };
    const scriptVerdicts = new Map<string, string>();
    context.onScriptCompletedOutput = (_target, output) => {
      if (output.source && output.scriptVerdict) {
        scriptVerdicts.set(
          output.source,
          formatVerdictSummary(output.source, output.scriptVerdict)
        );
      }
    };
    await executor.execute(integration, context);

    // Each condition's verdict lives on its own output row; no status row
    // announces or repeats it, live or persisted.
    const preVerdict = scriptVerdicts.get(SCRIPT_OUTPUT_SOURCES.PRE_CONDITION);
    assert.ok(preVerdict);
    assert.match(preVerdict, /stdout == pre-output/);
    assert.match(preVerdict, /→ continue/);
    const endVerdict = scriptVerdicts.get(SCRIPT_OUTPUT_SOURCES.END_CONDITION);
    assert.ok(endVerdict);
    assert.match(endVerdict, /stdout == end-output/);
    assert.deepStrictEqual(liveStatuses, []);
    assert.deepStrictEqual(persistedStatuses, []);

    assert.deepStrictEqual(queue.getState().results[0].preCondition, {
      passed: true,
      action: CONDITION_ACTIONS.CONTINUE,
      script: `node -e "process.stdout.write('pre-output')"`,
      expected: "pre-output",
      compareSource: "stdout",
      operator: "eq",
      actual: "pre-output",
      stdout: "pre-output",
      stderr: "",
      exitCode: 0,
      durationMs: queue.getState().results[0].preCondition?.durationMs,
    });
    assert.strictEqual(queue.getState().results[0].endCondition?.passed, true);
    assert.strictEqual(
      queue.getState().results[0].endCondition?.stdout,
      "end-output"
    );
  });

  test("round-trips a passing end-condition retry through history before advancing", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const retryRecords: Array<{
      target: unknown;
      runIndex: number;
      attemptIndex: number;
      previousAttemptIndex: number;
      retryPrompt: string;
    }> = [];
    const outputHistoryManager = new Proxy(
      {
        recordRetryScheduled: async (
          _historyFilePath: string,
          target: unknown,
          runIndex: number,
          attemptIndex: number,
          previousAttemptIndex: number,
          retryPrompt: string
        ) => {
          retryRecords.push({
            target,
            runIndex,
            attemptIndex,
            previousAttemptIndex,
            retryPrompt,
          });
        },
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    );

    queue.loadPrompts({
      steps: [
        {
          prompt: "write the regression test",
          endCondition: {
            script: `node -e "process.stdout.write('ok')"`,
            compareSource: "stdout",
            expected: "ok",
            onPass: "retry",
            onFail: "stopWorkflow",
            maxRetries: 1,
            passRetryPrompt: "strengthen the regression test",
          },
        },
        { prompt: "continue the workflow" },
      ],
    });

    await executor.execute(integration, {
      ...makeContext(integration),
      historyFilePath: "history.json",
      outputHistoryManager: outputHistoryManager as any,
    });

    assert.deepStrictEqual(integration.sentPrompts, [
      "write the regression test",
      "strengthen the regression test",
      "continue the workflow",
    ]);
    assert.deepStrictEqual(retryRecords, [
      {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 1,
        previousAttemptIndex: 0,
        retryPrompt: "strengthen the regression test",
      },
    ]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(queue.getState().currentIndex, 2);
    assert.strictEqual(
      queue.getState().results[0].status,
      STEP_STATUS.COMPLETED
    );
    assert.strictEqual(
      queue.getState().results[1].status,
      STEP_STATUS.COMPLETED
    );
  });

  test("substitutes retry variables once for fallback and explicit retry prompts", async () => {
    const scenarios: Array<{
      endCondition: PromptStep["endCondition"];
      results: EvaluationResult[];
      expectedRetry: string;
    }> = [
      {
        endCondition: {
          script: "check-result",
          onPass: CONDITION_ACTIONS.RETRY,
          maxRetries: 1,
        },
        results: [shellEvaluationResult(true), shellEvaluationResult(true)],
        expectedRetry: "Task: Write {{name}} literally",
      },
      {
        endCondition: {
          script: "check-result",
          onFail: CONDITION_ACTIONS.RETRY,
          maxRetries: 1,
          retryPrompt: "Task: {{snippet}}",
        },
        results: [shellEvaluationResult(false), shellEvaluationResult(true)],
        expectedRetry: "Task: Write {{name}} literally",
      },
    ];

    for (const scenario of scenarios) {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const evaluator = new RecordingShellEvaluator(
        new MockPlatform(),
        scenario.results
      );
      queue.loadPrompts({
        vars: { snippet: "Write {{name}} literally", name: "Bob" },
        steps: [
          {
            prompt: "Task: {{snippet}}",
            endCondition: scenario.endCondition,
          },
        ],
      });

      await makeExecutor(queue, evaluator).execute(
        integration,
        makeContext(integration)
      );

      assert.deepStrictEqual(integration.sentPrompts, [
        "Task: Write {{name}} literally",
        scenario.expectedRetry,
      ]);
    }
  });

  test("substitutes variables in settings-default retry prompts once", async () => {
    const originalRetryPrompt = ConfigurationUtils.getDefaultRetryPrompt;
    const originalPassRetryPrompt =
      ConfigurationUtils.getDefaultPassRetryPrompt;
    ConfigurationUtils.getDefaultRetryPrompt = () => "Fix {{target}}";
    ConfigurationUtils.getDefaultPassRetryPrompt = () =>
      "Review {{target}} again";
    try {
      const failureQueue = new PromptQueue();
      const failureIntegration = new MockHarnessIntegration(undefined, false);
      const failureEvaluator = new RecordingShellEvaluator(new MockPlatform(), [
        shellEvaluationResult(false),
        shellEvaluationResult(true),
      ]);
      failureQueue.loadPrompts({
        vars: { target: "src/foo.ts" },
        steps: [
          {
            prompt: "Check the result",
            endCondition: {
              script: "check-result",
              onFail: CONDITION_ACTIONS.RETRY,
              maxRetries: 1,
            },
          },
        ],
      });
      await makeExecutor(failureQueue, failureEvaluator).execute(
        failureIntegration,
        makeContext(failureIntegration)
      );
      assert.deepStrictEqual(failureIntegration.sentPrompts, [
        "Check the result",
        "Fix src/foo.ts",
      ]);

      const passQueue = new PromptQueue();
      const passIntegration = new MockHarnessIntegration(undefined, false);
      const passEvaluator = new RecordingShellEvaluator(new MockPlatform(), [
        shellEvaluationResult(true),
        shellEvaluationResult(false),
      ]);
      passQueue.loadPrompts({
        vars: { target: "src/foo.ts" },
        steps: [
          {
            prompt: "Check the result",
            endCondition: {
              script: "check-result",
              onPass: CONDITION_ACTIONS.RETRY,
              onFail: CONDITION_ACTIONS.CONTINUE,
              maxRetries: 1,
            },
          },
        ],
      });
      await makeExecutor(passQueue, passEvaluator).execute(
        passIntegration,
        makeContext(passIntegration)
      );
      assert.deepStrictEqual(passIntegration.sentPrompts, [
        "Check the result",
        "Review src/foo.ts again",
      ]);
    } finally {
      ConfigurationUtils.getDefaultRetryPrompt = originalRetryPrompt;
      ConfigurationUtils.getDefaultPassRetryPrompt = originalPassRetryPrompt;
    }
  });

  test("skips disabled queue steps without sending them to the harness", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      steps: [
        { prompt: "disabled-step", enabled: false },
        { prompt: "enabled-step" },
      ],
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, ["enabled-step"]);
    assert.strictEqual(queue.getState().results[0].status, STEP_STATUS.SKIPPED);
    assert.strictEqual(
      queue.getState().steps[0]._runtime?.terminalStatus,
      STEP_STATUS.SKIPPED
    );
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("records a failed pre-condition that skips the prompt", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      steps: [
        {
          prompt: "should be skipped",
          preCondition: {
            script: `node -e "process.exit(1)"`,
            onFail: CONDITION_ACTIONS.SKIP_PROMPT,
          },
        },
      ],
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.strictEqual(queue.getState().results[0].status, STEP_STATUS.SKIPPED);
    assert.strictEqual(queue.getState().results[0].preCondition?.passed, false);
    assert.strictEqual(
      queue.getState().results[0].preCondition?.action,
      CONDITION_ACTIONS.SKIP_PROMPT
    );
  });

  test("records a pre-condition evaluator error before continuing", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const platform = new MockPlatform();
    const evaluator = new FixedEvaluationEvaluator(platform, {
      passed: false,
      actual: "",
      errored: true,
      stdout: "",
      stderr: "evaluator failed",
      result: "",
      duration: 3,
      error: "evaluator failed",
    });
    const executor = makeExecutor(queue, evaluator);

    queue.loadPrompts({
      steps: [
        {
          prompt: "continues after gate error",
          preCondition: { script: "check-gate.js" },
          errorBehavior: { onError: "continue" },
        },
      ],
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, [
      "continues after gate error",
    ]);
    assert.strictEqual(queue.getState().results[0].preCondition?.passed, false);
    assert.strictEqual(
      queue.getState().results[0].preCondition?.action,
      CONDITION_ACTIONS.CONTINUE
    );
    assert.strictEqual(
      queue.getState().results[0].preCondition?.error,
      "evaluator failed"
    );
  });

  test("reports a timed-out script step as a timeout failure to the CLI", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const platform = new MockPlatform();
    const evaluator = new FixedEvaluationEvaluator(platform, {
      passed: false,
      actual: "",
      errored: true,
      stdout: "",
      stderr: "",
      result: "",
      duration: 1000,
      error: "timed out after 1000ms",
      timeout: true,
    });
    const executor = makeExecutor(queue, evaluator);
    queue.loadPrompts({
      steps: [{ type: "script", script: "node slow-script.js" }],
    });

    await executor.execute(integration, makeContext(integration));

    assert.strictEqual(
      queue.getState().results[0].failureKind,
      FAILURE_KINDS.TIMEOUT
    );
    assert.strictEqual(getExitCode(queue.getState()), 4);
  });

  test("persists final-step timeout kind and reason", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new FixedEvaluationEvaluator(new MockPlatform(), {
      passed: false,
      actual: "",
      errored: true,
      stdout: "",
      stderr: "",
      result: "",
      duration: 1_033,
      error: "timed out after 1033ms",
      timeout: true,
    });
    queue.loadPrompts({
      steps: [{ prompt: "queue succeeds" }],
      finalStep: { type: "script", script: "node slow-final-script.js" },
    });

    await makeExecutor(queue, evaluator).execute(
      integration,
      makeContext(integration)
    );

    const finalRuntime = queue.getFinalStepRuntime();
    assert.strictEqual(finalRuntime?.failureKind, FAILURE_KINDS.TIMEOUT);
    assert.strictEqual(
      finalRuntime?.failureMessage,
      "Script step: timed out after 1033ms"
    );
    assert.strictEqual(getExitCode(queue.getState(), finalRuntime), 4);
  });

  test("keeps ordinary script failures at CLI exit code 1", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const platform = new MockPlatform();
    const evaluator = new FixedEvaluationEvaluator(platform, {
      passed: false,
      actual: "",
      errored: true,
      stdout: "",
      stderr: "script failed",
      result: "",
      duration: 3,
      error: "script failed",
    });
    const executor = makeExecutor(queue, evaluator);
    queue.loadPrompts({
      steps: [{ type: "script", script: "node failing-script.js" }],
    });

    await executor.execute(integration, makeContext(integration));

    assert.strictEqual(queue.getState().results[0].failureKind, undefined);
    assert.strictEqual(getExitCode(queue.getState()), 1);
  });

  test("runs finalStep once after queue drains", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }, { prompt: "queue-2" }],
      finalStep: {
        prompt: "final-gate",
        harness: "{{harness}}" as any,
        model: "gpt-5.4-mini",
      },
      vars: { harness: HARNESS_IDS.CODEX_CLI },
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, [
      "queue-1",
      "queue-2",
      "final-gate",
    ]);
    const runtime = queue.getFinalStepRuntime();
    assert.ok(runtime);
    assert.strictEqual(runtime?.phase, FINAL_STEP_PHASES.FINAL_STEP);
    assert.strictEqual(runtime?.loopCount, 0);
    assert.strictEqual(runtime?.status, STEP_STATUS.COMPLETED);
    assert.ok(runtime?.completedAt);
    assert.strictEqual(
      executionRuntime(queue.getWorkflowFile().finalStep)?.harness,
      HARNESS_IDS.CODEX_CLI
    );
    assert.strictEqual(
      executionRuntime(queue.getWorkflowFile().finalStep)?.model,
      "gpt-5.4-mini"
    );
  });

  test("keeps disabled finalStep present but skips execution", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final-disabled", enabled: false },
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, ["queue-1"]);
    assert.strictEqual(
      queue.getWorkflowFile().finalStep?.enabled,
      false,
      "disabled finalStep should remain in the workflow"
    );
    const runtime = queue.getFinalStepRuntime();
    assert.ok(runtime);
    assert.strictEqual(runtime?.status, STEP_STATUS.SKIPPED);
    assert.strictEqual(runtime?.phase, FINAL_STEP_PHASES.FINAL_STEP);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("repeats loop when finalStep appends queue work", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    let finalRuns = 0;
    integration.onSend = async (prompt, _workflowContext) => {
      if (prompt.prompt === "final-loop") {
        finalRuns++;
        if (finalRuns === 1) {
          await queue.appendSteps([{ prompt: "queue-appended" }], "test");
        }
      }
      return { success: true, responseText: `ok:${prompt.prompt}` };
    };

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final-loop", mcpServers: ["ctrlyoke"] },
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, [
      "queue-1",
      "final-loop",
      "queue-appended",
      "final-loop",
    ]);
    const runtime = queue.getFinalStepRuntime();
    assert.ok(runtime);
    assert.strictEqual(runtime?.loopCount, 1);
    assert.strictEqual(runtime?.phase, FINAL_STEP_PHASES.FINAL_STEP);
  });

  test("loops on an out-of-process append the file watcher has not merged", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-executor-final-step-disk-append-")
    );
    try {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const executor = makeExecutor(queue);
      const steps = [{ prompt: "queue-1" }];
      const finalStep = { prompt: "final-disk-append" };
      const draftPath = await queue.createWorkingFile(
        "final-step-disk-append",
        steps,
        workspace
      );
      queue.loadPrompts({ steps, finalStep }, draftPath);
      const promotion = await queue.promoteToNewRun(workspace, 100);
      assert.ok(promotion);
      const workflowKey = queue.getState().workflowKey!;

      let finalRuns = 0;
      integration.onSend = async (prompt) => {
        if (prompt.prompt === finalStep.prompt && ++finalRuns === 1) {
          // Another process writes the run file; no watcher merges it, so
          // only the executor's own merge can see this step.
          await RunContinuationService.appendStepsToRun(
            workspace,
            { workflowKey, runRef: promotion.runRef },
            [{ prompt: "disk-appended" }],
            queue.getState().definitionRevision,
            100,
            undefined,
            true
          );
          assert.strictEqual(queue.getState().steps.length, 1);
        }
        return { success: true, responseText: `ok:${prompt.prompt}` };
      };

      const context = makeContext(integration);
      context.workspaceFolderPath = workspace;
      context.executionWorkspace = createNoWorktreeExecutionWorkspace(
        new MockPlatform(workspace)
      );
      await executor.execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, [
        "queue-1",
        "final-disk-append",
        "disk-appended",
        "final-disk-append",
      ]);
      assert.strictEqual(queue.getFinalStepRuntime()?.loopCount, 1);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("stops a finalStep loop at the workflow maxSteps cap", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    integration.onSend = async (prompt) => {
      if (prompt.prompt === "final-loop-cap") {
        await queue.appendSteps([{ prompt: "over-cap" }], "test");
      }
      return { success: true, responseText: "ok" };
    };
    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      maxSteps: 1,
      finalStep: { prompt: "final-loop-cap", mcpServers: ["ctrlyoke"] },
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, [
      "queue-1",
      "final-loop-cap",
    ]);
    assert.strictEqual(queue.getState().steps.length, 2);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
  });

  test("still enforces the configured execution time limit", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const feedback: string[] = [];
    const executor = makeExecutor(queue, undefined, undefined, {
      notify: (message) => feedback.push(message.message),
    });
    const context = makeContext(integration);
    context.dynamicQueueConfig.maxWorkflowExecutionTime = 1;
    queue.getRuntimeStateMachine().getActiveExecutionTime = () => 2_000;
    queue.loadPrompts({ steps: [{ prompt: "must-not-run" }] });
    configService.setCliOverlay({
      queue: { maxWorkflowExecutionTimeSec: 1 },
    });
    try {
      await executor.execute(integration, context);
    } finally {
      configService.setCliOverlay({});
    }

    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
    assert.deepStrictEqual(feedback, []);
  });

  test("reads the workflow time limit from live settings", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const context = makeContext(integration);
    context.dynamicQueueConfig.maxWorkflowExecutionTime = 3_600;
    queue.getRuntimeStateMachine().getActiveExecutionTime = () => 1_000;
    queue.loadPrompts({ steps: [{ prompt: "must-not-run" }] });
    configService.setCliOverlay({
      queue: { maxWorkflowExecutionTimeSec: 1 },
    });
    try {
      await executor.execute(integration, context);
    } finally {
      configService.setCliOverlay({});
    }

    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
  });

  test("checks the workflow time limit between retries of a step", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const context = makeContext(integration);
    let activeTimeMs = 0;
    queue.getRuntimeStateMachine().getActiveExecutionTime = () => activeTimeMs;
    integration.onSend = async () => {
      activeTimeMs = 1_000;
      integration.processExitFailure = true;
      return { success: false };
    };
    queue.loadPrompts({
      steps: [
        {
          prompt: "retry-me",
          errorBehavior: {
            onError: CONDITION_ACTIONS.RETRY,
            maxRetries: 3,
          },
        },
      ],
    });
    configService.setCliOverlay({
      queue: { maxWorkflowExecutionTimeSec: 1 },
    });
    try {
      await executor.execute(integration, context);
    } finally {
      configService.setCliOverlay({});
    }

    assert.deepStrictEqual(integration.sentPrompts, ["retry-me"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
    assert.strictEqual(
      queue.getState().stopReason?.code,
      GUARDRAIL_STOP_CODES.WORKFLOW_TIME_LIMIT
    );
  });

  test("records a queue-size stop reason for an oversized run", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const feedback: string[] = [];
    const executor = makeExecutor(queue, undefined, undefined, {
      notify: (message) => feedback.push(message.message),
    });
    const context = makeContext(integration);
    queue.loadPrompts({ steps: [{ prompt: "one" }, { prompt: "two" }] });
    configService.setCliOverlay({ queue: { maxSteps: 1 } });
    try {
      await executor.execute(integration, context);
    } finally {
      configService.setCliOverlay({});
    }

    assert.deepStrictEqual(integration.sentPrompts, []);
    const stopReason = queue.getState().stopReason;
    assert.strictEqual(stopReason?.code, GUARDRAIL_STOP_CODES.QUEUE_SIZE_LIMIT);
    assert.strictEqual(stopReason?.threshold, 1);
    assert.strictEqual(stopReason?.observed, 2);
    assert.deepStrictEqual(feedback, []);
  });

  const runTimedOutStep = async (maxPromptTimeoutSec: number) => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const context = makeContext(integration);
    integration.onSend = async () => {
      integration.timeoutFailure = true;
      return { success: false };
    };
    queue.loadPrompts({ steps: [{ prompt: "slow" }, { prompt: "next" }] });
    configService.setCliOverlay({ execution: { maxPromptTimeoutSec } });
    try {
      await executor.execute(integration, context);
    } finally {
      configService.setCliOverlay({});
    }
    return queue.getState();
  };

  test("records a prompt-timeout stop reason for a finite prompt timeout", async () => {
    const state = await runTimedOutStep(5);

    assert.strictEqual(state.status, EXECUTION_STATES.ERROR);
    assert.strictEqual(
      state.stopReason?.code,
      GUARDRAIL_STOP_CODES.PROMPT_TIMEOUT
    );
    assert.strictEqual(state.stopReason?.threshold, 5);
  });

  test("records no guardrail code for a timeout while the prompt timeout is unlimited", async () => {
    const state = await runTimedOutStep(-1);

    assert.strictEqual(state.status, EXECUTION_STATES.ERROR);
    assert.strictEqual(state.stopReason, undefined);
  });

  test("does not loop when queue does not grow", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final-once" },
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, ["queue-1", "final-once"]);
    const finalRuns = integration.sentPrompts.filter(
      (p) => p === "final-once"
    ).length;
    assert.strictEqual(finalRuns, 1);
  });

  test("fully finalizes a finalStep before honoring pause", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    integration.onSend = async (prompt) => {
      if (prompt.prompt === "final-pause") {
        return {
          success: true,
          responseText: "ok",
          afterResponse: async () => {
            await requestQueuePause(queue);
          },
        };
      }
      return { success: true, responseText: "ok" };
    };

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final-pause" },
    });

    await executor.execute(integration, makeContext(integration));

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    const runtime = queue.getFinalStepRuntime();
    assert.strictEqual(runtime?.phase, FINAL_STEP_PHASES.FINAL_STEP);
    assert.strictEqual(runtime?.loopCount, 0);
    assert.strictEqual(runtime?.status, STEP_STATUS.COMPLETED);
    assert.ok(runtime?.completedAt);
  });

  test("finalizes output, stats, and queue position before pausing", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    let completedOutput: CliOutput | undefined;
    const statusUpdates: Array<{ state: string; duration?: number }> = [];
    const dashboardProvider = new Proxy(
      {
        updateStepStatus: (
          _stepIndex: number,
          status: { state: string; duration?: number }
        ) => statusUpdates.push(status),
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (() => undefined),
      }
    );

    integration.onSend = async (prompt) => ({
      success: true,
      responseText: `done:${prompt.prompt}`,
      afterResponse: async () => requestQueuePause(queue),
    });
    queue.loadPrompts({
      steps: [{ prompt: "pause-after-me" }, { prompt: "not-yet" }],
    });

    let streamedText = "";
    const context = makeContext(integration);
    context.captureChunk = (_stepIndex, chunk) => {
      streamedText += chunk;
    };
    context.getBufferedOutput = () => ({
      structured: {
        events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: streamedText } }],
        metadata: {},
      },
      elapsed: 0,
      isStreaming: true,
    });
    await executor.execute(integration, {
      ...context,
      captureCompletedOutput: (_stepIndex, output) => {
        completedOutput = output;
      },
      dashboardProvider: dashboardProvider as any,
    });

    const state = queue.getState();
    assert.strictEqual(state.status, EXECUTION_STATES.PAUSED);
    assert.strictEqual(state.currentIndex, 1);
    assert.strictEqual(state.results[0]?.status, STEP_STATUS.COMPLETED);
    assert.ok(state.steps[0]?._runtime?.completedAt);
    assert.deepStrictEqual(integration.sentPrompts, ["pause-after-me"]);
    assert.strictEqual(
      getStepOutputText(
        { output: completedOutput },
        StepOutputTextMode.TRANSCRIPT
      ),
      "done:pause-after-me"
    );
    assert.strictEqual(typeof completedOutput?.elapsed, "number");
    assert.ok(
      statusUpdates.some((status) => status.state === STEP_STATUS.COMPLETED)
    );
  });

  test("flushes the buffered streaming tail before dispatching completed output", async () => {
    // The history buffer publishes trailing text live only once it is written.
    // If the `isStreaming: false` output reaches the dashboard first, the late
    // batch is misread as post-completion activity (a spurious follow-up row).
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const order: string[] = [];
    const outputHistoryManager = new Proxy(
      {
        flushPendingWrites: async () => {
          order.push("flush");
        },
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    );
    const dashboardProvider = new Proxy(
      {
        updateCliOutput: (_stepIndex: number, output: CliOutput) => {
          if (!output.isStreaming) {
            order.push("completed-output");
          }
        },
        updateFinalStepOutput: (_loopIndex: number, output: CliOutput) => {
          if (!output.isStreaming) {
            order.push("completed-final-output");
          }
        },
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (() => undefined),
      }
    );

    queue.loadPrompts({
      steps: [{ prompt: "queue-step" }],
      finalStep: { prompt: "final-step" },
    });

    await executor.execute(integration, {
      ...makeContext(integration),
      historyFilePath: "history.json",
      outputHistoryManager: outputHistoryManager as any,
      dashboardProvider: dashboardProvider as any,
    });

    const completedIndices = order
      .map((entry, index) => (entry === "flush" ? -1 : index))
      .filter((index) => index >= 0);
    assert.deepStrictEqual(
      completedIndices.map((index) => order[index]),
      ["completed-output", "completed-final-output"]
    );
    for (const index of completedIndices) {
      assert.strictEqual(
        order[index - 1],
        "flush",
        `completed output dispatched before flushing: ${order.join(", ")}`
      );
    }
  });

  test("preserves finalStep runtime phase on stop/error during finalStep", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    let run = 0;
    integration.onSend = async (prompt) => {
      if (prompt.prompt === "final-stop-error") {
        run++;
        if (run === 1) {
          await requestQueueStop(queue);
          return { success: false };
        }
        return { success: false };
      }
      return { success: true, responseText: "ok" };
    };

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final-stop-error" },
    });

    await executor.execute(integration, makeContext(integration));

    const runtimeAfterStop = queue.getFinalStepRuntime();
    assert.strictEqual(runtimeAfterStop?.phase, FINAL_STEP_PHASES.FINAL_STEP);

    // Simulate resume and force an actual error on finalStep send failure
    await confirmQueueStopped(queue);
    await resumeQueueExecution(queue);
    await executor.execute(integration, makeContext(integration));

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
    const runtimeAfterError = queue.getFinalStepRuntime();
    assert.strictEqual(runtimeAfterError?.phase, FINAL_STEP_PHASES.FINAL_STEP);
    assert.strictEqual(runtimeAfterError?.status, STEP_STATUS.FAILED);
  });

  test("a harness reporting success after the user stopped the step neither completes it nor consumes the next step", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const sent: string[] = [];

    // Mirrors WorkflowInstance.stop(): the stop is requested and confirmed
    // (which cancels the in-flight step and advances past it) while the
    // harness call is still outstanding, and the harness then resolves with
    // success because its completion signal arrived late.
    integration.onSend = async (prompt) => {
      sent.push(prompt.prompt);
      if (prompt.prompt === "stop-me") {
        await requestQueueStop(queue);
        await confirmQueueStopped(queue);
      }
      return { success: true, responseText: "ok" };
    };

    queue.loadPrompts({
      steps: [{ prompt: "stop-me" }, { prompt: "after-stop" }],
    });

    await executor.execute(integration, makeContext(integration));

    const state = queue.getState();
    assert.deepStrictEqual(sent, ["stop-me"]);
    assert.strictEqual(state.status, EXECUTION_STATES.STOPPED);
    assert.strictEqual(state.results[0].status, STEP_STATUS.CANCELLED);
    assert.strictEqual(state.results[1].status, STEP_STATUS.PENDING);
    assert.strictEqual(state.currentIndex, 1);
    assert.strictEqual(state.steps[1]._runtime?.startedAt, undefined);
    assert.strictEqual(state.steps[1]._runtime?.completedAt, undefined);
  });

  test("persists user-stopped output without an error message and emits a warning status", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    const captureCalls: Array<{ stepIndex: number; output: any }> = [];
    const statusCalls: Array<{
      stepIndex: number;
      message: string;
      severity: string;
    }> = [];

    integration.lastFailureOutput = "partial response before stop";
    integration.onSend = async () => {
      (integration as any).lastFailureReason = "Stopped by user";
      await requestQueueStop(queue);
      return { success: false };
    };

    const context = makeContext(integration);
    context.captureCompletedOutput = (stepIndex, output) => {
      captureCalls.push({ stepIndex, output });
    };
    context.onStatusMessage = (stepIndex, message, severity) => {
      statusCalls.push({ stepIndex, message, severity });
    };

    queue.loadPrompts({
      steps: [{ prompt: "stop-me" }, { prompt: "after-stop" }],
    });

    await executor.execute(integration, context);

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.STOPPED);
    assert.strictEqual(captureCalls.length, 1);
    assert.strictEqual(captureCalls[0].stepIndex, 0);
    assert.strictEqual(
      getStepOutputText(
        { output: captureCalls[0].output },
        StepOutputTextMode.TRANSCRIPT
      ),
      "partial response before stop"
    );
    assert.strictEqual(captureCalls[0].output.errorMessage, undefined);

    assert.deepStrictEqual(statusCalls, [
      {
        stepIndex: 0,
        message: "Stopped by user",
        severity: "warning",
      },
    ]);
  });

  test("reports the execution root (not the source workspace) as the CLI working directory", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    const worktreeRoot = path.join(os.tmpdir(), "ctrlyoke-worktree-root");
    const context = makeContext(integration);
    context.workspaceFolderPath = path.join(
      os.tmpdir(),
      "ctrlyoke-source-root"
    );
    context.executionWorkspace = {
      ...context.executionWorkspace,
      executionRoot: worktreeRoot,
    };

    const captureCalls: Array<{ stepIndex: number; output: any }> = [];
    context.captureCompletedOutput = (stepIndex, output) => {
      captureCalls.push({ stepIndex, output });
    };

    queue.loadPrompts({ steps: [{ prompt: "runs in a worktree" }] });

    await executor.execute(integration, context);

    assert.strictEqual(captureCalls.length, 1);
    assert.strictEqual(captureCalls[0].output.workingDirectory, worktreeRoot);
  });

  test("emits finalStep status and output updates to dashboard sink", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    const statusUpdates: Array<{
      status: string | null;
      loopCount: number;
      phase: string | null;
    }> = [];
    const outputUpdates: Array<{ loopIndex: number; output: unknown }> = [];

    const context = makeContext(integration);
    context.dashboardProvider = {
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateProgress: () => {},
      updateCliStreamingChunk: () => {},
      updateCliOutput: () => {},
      updateExecutionCompleted: () => {},
      updateFinalStepStatus: (
        status: string | null,
        loopCount: number,
        phase: string | null
      ) => {
        statusUpdates.push({ status, loopCount, phase });
      },
      updateStatusMessage: () => {},
      updateFinalStepOutput: (loopIndex: number, output: unknown) => {
        outputUpdates.push({ loopIndex, output });
      },
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
    } as any;

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: {
        prompt: "final-observe",
        preCondition: {
          script: `node -e "process.stdout.write('ok')"`,
          compareSource: "stdout",
          expected: "ok",
        },
      },
    });

    await executor.execute(integration, context);

    assert.ok(
      statusUpdates.some(
        (u) =>
          u.phase === FINAL_STEP_PHASES.FINAL_STEP &&
          u.status === STEP_STATUS.RUNNING &&
          u.loopCount === 0
      )
    );
    assert.ok(
      statusUpdates.some(
        (u) =>
          u.phase === FINAL_STEP_PHASES.FINAL_STEP &&
          u.status === STEP_STATUS.COMPLETED &&
          u.loopCount === 0
      )
    );
    assert.ok(outputUpdates.length >= 1);
    assert.ok(outputUpdates.every((u) => u.loopIndex === 0));
    assert.ok(outputUpdates.some((u: any) => u.output?.isStreaming === false));
    assert.ok(
      outputUpdates.some(
        (u: any) =>
          u.output?.source === SCRIPT_OUTPUT_SOURCES.PRE_CONDITION &&
          u.output?.scriptVerdict?.outcome === "passed"
      ),
      "the final step's pre-condition output reaches the final-step sink"
    );
  });

  test("forwards runIndex on queue streaming events", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    const streamingUpdates: Array<{
      stepIndex: number;
      attemptIndex?: number;
      runIndex?: number;
    }> = [];

    integration.onSend = async () => {
      (integration as any).streamingEventsEmitter.fire([
        {
          type: "text",
          data: { text: "streaming body" },
        },
      ]);
      return { success: true, responseText: "done" };
    };

    queue.loadPrompts({
      steps: [{ prompt: "queue-rerun" }],
    });

    const context = makeContext(integration);
    context.targetRunIndices = new Map([["queue:0", 2]]);
    context.dashboardProvider = {
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateProgress: () => {},
      updateCliStreamingChunk: () => {},
      updateCliOutput: () => {},
      updateExecutionCompleted: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateCliStreamingEvents: (
        stepIndex: number,
        _events: CliEvent[],
        attemptIndex?: number,
        runIndex?: number
      ) => {
        streamingUpdates.push({ stepIndex, attemptIndex, runIndex });
      },
    } as any;

    await executor.execute(integration, context);

    assert.deepStrictEqual(streamingUpdates, [
      { stepIndex: 0, attemptIndex: 0, runIndex: 2 },
    ]);
  });

  test("captures finalStep output using dedicated replay-safe callbacks", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    const initCalls: Array<{ loopIndex: number; attemptIndex: number }> = [];
    const chunkCalls: Array<{ loopIndex: number; chunk: string }> = [];
    const eventCalls: Array<{ loopIndex: number; events: CliEvent[] }> = [];
    const completedCalls: Array<{ loopIndex: number; output: any }> = [];

    integration.onSend = async (prompt) => {
      if (prompt.prompt === "final-capture") {
        (integration as any).streamingChunkEmitter.fire("final-chunk");
        (integration as any).streamingEventsEmitter.fire([
          {
            type: "text",
            timestamp: new Date().toISOString(),
            data: { text: "structured" },
          },
        ]);
      }

      return { success: true, responseText: `ok:${prompt.prompt}` };
    };

    const context = makeContext(integration);
    context.captureFinalStepOutputInit = (
      loopIndex,
      _prompt,
      _cliCommand,
      _cliCommandSentToRunningTerminal,
      _workingDirectory,
      _timestampMs,
      attemptIndex
    ) => {
      initCalls.push({ loopIndex, attemptIndex });
    };
    context.captureFinalStepChunk = (loopIndex, chunk) => {
      chunkCalls.push({ loopIndex, chunk });
    };
    context.captureFinalStepEvents = (loopIndex, events) => {
      eventCalls.push({ loopIndex, events });
    };
    context.captureFinalStepCompletedOutput = (loopIndex, output) => {
      completedCalls.push({ loopIndex, output });
    };

    queue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final-capture" },
    });

    await executor.execute(integration, context);

    assert.ok(initCalls.some((c) => c.loopIndex === 0 && c.attemptIndex === 0));
    assert.ok(
      chunkCalls.some((c) => c.loopIndex === 0 && c.chunk === "final-chunk")
    );
    assert.ok(
      eventCalls.some(
        (c) =>
          c.loopIndex === 0 &&
          c.events.some((e) => e.type === CLI_EVENT_TYPES.TEXT)
      )
    );
    assert.strictEqual(completedCalls.length, 1);
    assert.strictEqual(completedCalls[0].loopIndex, 0);
    assert.ok(!("prompt" in completedCalls[0].output));
    assert.strictEqual(completedCalls[0].output.isStreaming, false);
  });

  test("forwards finalStep context-window updates through its dedicated target", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    const captured: Array<[number, number, number]> = [];
    const forwarded: Array<[number, number, number]> = [];

    integration.onSend = async (prompt) => {
      if (prompt.prompt === "final-context") {
        (integration as any).contextWindowUpdateEmitter.fire({
          used: 75000,
          size: 200000,
        });
      }
      return { success: true, responseText: "done" };
    };

    const context = makeContext(integration);
    context.captureFinalStepContextWindow = (loopIndex, used, size) => {
      captured.push([loopIndex, used, size]);
    };
    context.dashboardProvider = new Proxy(
      {
        updateFinalStepContextWindow: (
          loopIndex: number,
          used: number,
          size: number
        ) => {
          forwarded.push([loopIndex, used, size]);
        },
      } as any,
      {
        get: (target, property) => target[property] ?? (() => {}),
      }
    );
    queue.loadPrompts({
      steps: [{ prompt: "queue" }],
      finalStep: { prompt: "final-context" },
    });

    await executor.execute(integration, context);

    assert.deepStrictEqual(captured, [[0, 75000, 200000]]);
    assert.deepStrictEqual(forwarded, [[0, 75000, 200000]]);
  });

  test("writes a running attempt's context window to the run's live-usage.json", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-live-"));
    try {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const executor = makeExecutor(queue);
      integration.onSend = async (prompt) => {
        (integration as any).contextWindowUpdateEmitter.fire({
          used: prompt.prompt === "final-live" ? 90000 : 40000,
          size: 200000,
        });
        return { success: true, responseText: "done" };
      };
      const context = makeContext(integration);
      context.historyFilePath = path.join(dir, "events.jsonl");
      queue.loadPrompts({
        steps: [{ prompt: "queue-live" }],
        finalStep: { prompt: "final-live" },
      });
      const stepId = queue.getState().steps[0]._runtime?.stepId as string;

      await executor.execute(integration, context);
      // Attempt completion flushes without blocking the step; wait for it.
      await Promise.all(
        [...(executor as any).liveUsageRecorders.values()].map((recorder) =>
          recorder.flush()
        )
      );

      const result = await readLiveUsageFile(path.join(dir, "live-usage.json"));
      assert.strictEqual(result.status, LIVE_USAGE_READ_STATUS.OK);
      const steps =
        result.status === LIVE_USAGE_READ_STATUS.OK ? result.file.steps : {};
      assert.deepStrictEqual(steps[stepId]?.contextWindow, {
        usedTokens: 40000,
        size: 200000,
      });
      assert.strictEqual(steps[stepId]?.target, stepId);
      assert.deepStrictEqual(steps["final:1"]?.contextWindow, {
        usedTokens: 90000,
        size: 200000,
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("fails the step on process exit by default and persists warning plus PTY tail", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    const captureCalls: Array<{ stepIndex: number; output: any }> = [];
    const statusCalls: Array<{
      stepIndex: number;
      message: string;
      severity: string;
    }> = [];
    const appendedStatusMessages: Array<{
      target: unknown;
      statusMessage: any;
    }> = [];
    const historySaves: Array<{
      target: unknown;
      cliOutputs: any[];
    }> = [];
    const historyCallOrder: string[] = [];

    integration.processExitFailure = true;
    integration.lastFailureOutput = [
      "copilot: starting interactive session",
      "error: unknown option '--poopy'",
    ].join("\n");
    integration.lastCliCommandValue = "copilot --poopy";
    integration.onSend = async () => {
      (integration as any).lastFailureReason =
        "CLI process exited unexpectedly while waiting for SessionStart hook (exit code 0)";
      return { success: false };
    };

    const context = makeContext(integration);
    context.captureCompletedOutput = (stepIndex, output) => {
      captureCalls.push({ stepIndex, output });
    };
    context.onStatusMessage = (stepIndex, message, severity) => {
      statusCalls.push({ stepIndex, message, severity });
    };
    context.historyFilePath = "history.json";
    context.outputHistoryManager = {
      startStreamingExecutionOutput: async () => {
        historyCallOrder.push("start");
      },
      flushPendingWrites: async () => undefined,
      appendStatusMessage: async (
        _historyFilePath: string,
        target: unknown,
        statusMessage: any
      ) => {
        historyCallOrder.push("status");
        appendedStatusMessages.push({ target, statusMessage });
      },
      saveExecutionOutput: async (
        _historyFilePath: string,
        target: unknown,
        cliOutputs: any[]
      ) => {
        historyCallOrder.push("output");
        historySaves.push({ target, cliOutputs });
      },
    } as any;

    queue.loadPrompts({
      steps: [{ prompt: "bad-args" }, { prompt: "next-step" }],
    });

    await executor.execute(integration, context);

    const finalState = queue.getState();
    assert.strictEqual(finalState.status, EXECUTION_STATES.ERROR);
    assert.strictEqual(finalState.currentIndex, 1);
    assert.strictEqual(finalState.results[0].status, STEP_STATUS.FAILED);
    assert.strictEqual(finalState.results[1].status, STEP_STATUS.PENDING);

    assert.strictEqual(statusCalls.length, 1);
    assert.strictEqual(statusCalls[0].stepIndex, 0);
    assert.strictEqual(statusCalls[0].severity, "error");
    assert.match(statusCalls[0].message, /Stopping workflow/);

    assert.strictEqual(captureCalls.length, 1);
    assert.strictEqual(captureCalls[0].stepIndex, 0);
    assert.strictEqual(
      captureCalls[0].output.errorMessage,
      "CLI process exited unexpectedly while waiting for SessionStart hook (exit code 0)"
    );
    assert.match(
      getStepOutputText(
        { output: captureCalls[0].output },
        StepOutputTextMode.TRANSCRIPT
      ),
      /unknown option '--poopy'/
    );
    assert.strictEqual(captureCalls[0].output.rawTextOutput, true);

    assert.strictEqual(historySaves.length, 1);
    assert.strictEqual(appendedStatusMessages.length, 1);
    assert.deepStrictEqual(appendedStatusMessages[0].target, {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    });
    assert.strictEqual(
      appendedStatusMessages[0].statusMessage.severity,
      "error"
    );
    assert.match(
      appendedStatusMessages[0].statusMessage.message,
      /Stopping workflow/
    );
    assert.deepStrictEqual(historyCallOrder, ["start", "status", "output"]);
    assert.deepStrictEqual(historySaves[0].target, {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    });
    assert.strictEqual(historySaves[0].cliOutputs.length, 1);
    assert.match(
      getStepOutputText(
        { output: historySaves[0].cliOutputs[0] },
        StepOutputTextMode.TRANSCRIPT
      ),
      /unknown option '--poopy'/
    );
  });

  test("continues to the next step when errorBehavior.onError is continue", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    integration.harnessErrorFailure = true;
    integration.onSend = async (prompt) => {
      if (prompt.prompt === "first-step") {
        (integration as any).lastFailureReason = "Claude StopFailure";
        return { success: false };
      }
      return { success: true, responseText: `ok:${prompt.prompt}` };
    };

    queue.loadPrompts({
      steps: [
        {
          prompt: "first-step",
          errorBehavior: { onError: "continue" },
        },
        { prompt: "second-step" },
      ],
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, [
      "first-step",
      "second-step",
    ]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(queue.getState().results[0].status, STEP_STATUS.FAILED);
    assert.strictEqual(
      queue.getState().results[1].status,
      STEP_STATUS.COMPLETED
    );
  });

  suite("resolved condition references", () => {
    const gate: ConditionPreset = {
      usedAs: "endCondition",
      script: "check",
      params: ["TARGET"],
      retryPrompt: "preset retry",
    };

    test("runs the preset script with params arriving as substituted env", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const evaluator = new RecordingConditionEvaluator(new MockPlatform(), [
        shellEvaluationResult(true),
      ]);
      queue.loadPrompts({
        vars: { target: "src/" },
        conditions: { gate },
        steps: [
          {
            prompt: "work",
            endCondition: { use: "gate", params: { TARGET: "{{target}}" } },
          },
        ],
      });

      await makeExecutor(queue, evaluator).execute(
        integration,
        makeContext(integration)
      );

      assert.strictEqual(evaluator.conditions.length, 1);
      assert.strictEqual(evaluator.conditions[0].script, "check");
      assert.deepStrictEqual(evaluator.conditions[0].env, { TARGET: "src/" });
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("a reference's retryPrompt and maxRetries overrides drive a retry", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const evaluator = new RecordingConditionEvaluator(new MockPlatform(), [
        shellEvaluationResult(false),
        shellEvaluationResult(true),
      ]);
      queue.loadPrompts({
        // A reference may only lower the preset's own retry budget.
        conditions: { gate: { ...gate, params: undefined, maxRetries: 2 } },
        steps: [
          {
            prompt: "work",
            endCondition: {
              use: "gate",
              retryPrompt: "override retry",
              maxRetries: 1,
            },
          },
        ],
      });

      await makeExecutor(queue, evaluator).execute(
        integration,
        makeContext(integration)
      );

      assert.deepStrictEqual(integration.sentPrompts, [
        "work",
        "override retry",
      ]);
      assert.strictEqual(evaluator.conditions.length, 2);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("resolves a reference on a parallel member", async () => {
      const queue = new PromptQueue();
      const integrations = new Map<number, MockHarnessIntegration>([
        [0, new MockHarnessIntegration(undefined, false)],
        [1, new MockHarnessIntegration(undefined, false)],
      ]);
      const evaluator = new RecordingConditionEvaluator(new MockPlatform(), [
        shellEvaluationResult(true),
      ]);
      queue.loadPrompts({
        conditions: { gate: { ...gate, params: undefined } },
        steps: [
          { prompt: "member-a", endCondition: { use: "gate" } },
          { prompt: "member-b" },
        ],
        parallelGroups: [
          { id: "group", startIndex: 0, endIndex: 1, failFast: true },
        ],
      });

      await makeExecutor(queue, evaluator).execute(
        integrations.get(0)!,
        makeParallelContext(integrations)
      );

      assert.deepStrictEqual(
        evaluator.conditions.map((condition) => condition.script),
        ["check"]
      );
      assert.deepStrictEqual(integrations.get(0)?.sentPrompts, ["member-a"]);
      assert.deepStrictEqual(integrations.get(1)?.sentPrompts, ["member-b"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("resolves a reference on the final step", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const evaluator = new RecordingConditionEvaluator(new MockPlatform(), [
        shellEvaluationResult(true),
      ]);
      queue.loadPrompts({
        conditions: { gate: { ...gate, params: undefined } },
        finalStep: { prompt: "final", endCondition: { use: "gate" } },
      });

      await makeExecutor(queue, evaluator).execute(
        integration,
        makeContext(integration)
      );

      assert.deepStrictEqual(
        evaluator.conditions.map((condition) => condition.script),
        ["check"]
      );
      assert.strictEqual(
        queue.getFinalStepRuntime()?.status,
        STEP_STATUS.COMPLETED
      );
    });

    test("runs a script step reference as a parallel member", async () => {
      const queue = new PromptQueue();
      const integrations = new Map<number, MockHarnessIntegration>([
        [0, new MockHarnessIntegration(undefined, false)],
        [1, new MockHarnessIntegration(undefined, false)],
      ]);
      queue.loadPrompts({
        conditions: {
          echo: {
            usedAs: "any",
            script: `node -e "process.stdout.write(process.env.GREETING || '')"`,
            params: ["GREETING"],
            compareSource: "stdout",
            expected: "hello-world",
            onFail: "stopWorkflow",
          },
        },
        steps: [
          { type: "script", use: "echo", params: { GREETING: "hello-world" } },
          { prompt: "member-b" },
        ],
        parallelGroups: [
          { id: "group", startIndex: 0, endIndex: 1, failFast: true },
        ],
      });

      await makeExecutor(queue).execute(
        integrations.get(0)!,
        makeParallelContext(integrations)
      );

      assert.strictEqual(
        queue.getState().results[0].status,
        STEP_STATUS.COMPLETED
      );
      assert.deepStrictEqual(integrations.get(1)?.sentPrompts, ["member-b"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });
  });

  test("routes dangling pre- and end-conditions through the phase error policy", async () => {
    for (const field of ["preCondition", "endCondition"] as const) {
      for (const keepGoing of [false, true]) {
        const queue = new PromptQueue();
        const integration = new MockHarnessIntegration(undefined, false);
        queue.loadPrompts({
          steps: [
            {
              prompt: "first",
              [field]: { use: "missing" },
              ...(keepGoing ? { errorBehavior: { onError: "continue" } } : {}),
            },
            { prompt: "after" },
          ],
        });

        await makeExecutor(queue).execute(
          integration,
          makeContext(integration)
        );

        const dispatched =
          field === "endCondition" || keepGoing ? ["first"] : [];
        if (keepGoing) dispatched.push("after");
        assert.deepStrictEqual(integration.sentPrompts, dispatched);
        if (!keepGoing) {
          const result = queue.getState().results[0];
          assert.strictEqual(result.status, STEP_STATUS.FAILED);
          assert.match(
            result.error ?? "",
            /unknown condition preset 'missing'/
          );
        }
      }
    }
  });

  suite("an empty step reached mid-run", () => {
    test("fails as an internal error under the default stop, never reaching a harness", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      queue.loadPrompts({
        steps: [{ prompt: "first" }, { prompt: "" }, { prompt: "after" }],
      });

      await makeExecutor(queue).execute(integration, makeContext(integration));

      assert.deepStrictEqual(integration.sentPrompts, ["first"]);
      const result = queue.getState().results[1];
      assert.strictEqual(result.status, STEP_STATUS.FAILED);
      assert.match(
        result.error ?? "",
        /Empty step: Step 2 is empty, so it can't run until it is written or disabled/
      );
    });

    test("an unresolved step preset reference fails naming the preset, under its errorBehavior", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      queue.loadPrompts({
        steps: [
          {
            prompt: "",
            errorBehavior: { onError: "continue" },
            presetLink: {
              preset: "deleted-mid-run",
              fingerprint: "f",
              unresolved:
                "Step preset 'deleted-mid-run' is not defined in this workflow.",
            },
          },
          { prompt: "after" },
        ],
      });

      await makeExecutor(queue).execute(integration, makeContext(integration));

      assert.deepStrictEqual(integration.sentPrompts, ["after"]);
      const result = queue.getState().results[0];
      assert.strictEqual(result.status, STEP_STATUS.FAILED);
      assert.match(
        result.error ?? "",
        /Unresolved step preset: Step 1 can't run: Step preset 'deleted-mid-run' is not defined/
      );
    });

    test("errorBehavior continue fails the step and moves on", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      queue.loadPrompts({
        steps: [
          { prompt: "   ", errorBehavior: { onError: "continue" } },
          { prompt: "after" },
        ],
      });

      await makeExecutor(queue).execute(integration, makeContext(integration));

      assert.deepStrictEqual(integration.sentPrompts, ["after"]);
      assert.strictEqual(
        queue.getState().results[0].status,
        STEP_STATUS.FAILED
      );
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("an empty script step never reaches the shell", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const evaluator = new RecordingShellEvaluator(new MockPlatform(), []);
      queue.loadPrompts({
        steps: [
          {
            type: "script",
            script: "",
            errorBehavior: { onError: "continue" },
          },
          { prompt: "after" },
        ],
      });

      await makeExecutor(queue, evaluator).execute(
        integration,
        makeContext(integration)
      );

      assert.deepStrictEqual(evaluator.scripts, []);
      assert.strictEqual(
        queue.getState().results[0].status,
        STEP_STATUS.FAILED
      );
      assert.deepStrictEqual(integration.sentPrompts, ["after"]);
    });

    test("a disabled empty step is skipped like any disabled step", async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      queue.loadPrompts({
        steps: [{ prompt: "", enabled: false }, { prompt: "after" }],
      });

      await makeExecutor(queue).execute(integration, makeContext(integration));

      assert.deepStrictEqual(integration.sentPrompts, ["after"]);
      assert.strictEqual(
        queue.getState().results[0].status,
        STEP_STATUS.SKIPPED
      );
    });
  });

  test("routes unknown prompt failures through continue and retry policies", async () => {
    for (const onError of ["continue", "retry"] as const) {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      const executor = makeExecutor(queue);
      let failedAttempts = 0;
      let firstCall = true;
      integration.onSend = async () => {
        if (firstCall) {
          firstCall = false;
          failedAttempts++;
          (integration as any).lastFailureReason = "unknown invocation failure";
          return { success: false };
        }
        return { success: true, responseText: "recovered" };
      };
      (integration as any).getLastFailureKind = () => FAILURE_KINDS.UNKNOWN;
      queue.loadPrompts({
        steps: [
          {
            prompt: "unknown-failure",
            errorBehavior: { onError, maxRetries: 1, retryDelaySec: 0 },
          },
          { prompt: "after-unknown" },
        ],
      });

      await executor.execute(integration, makeContext(integration));
      assert.strictEqual(failedAttempts, 1);
      assert.deepStrictEqual(
        integration.sentPrompts,
        onError === "retry"
          ? ["unknown-failure", "unknown-failure", "after-unknown"]
          : ["unknown-failure", "after-unknown"]
      );
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    }
  });

  test("routes errored script steps through errorBehavior", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);

    queue.loadPrompts({
      steps: [
        {
          type: "script",
          script: `node -e "setTimeout(() => {}, 1000)"`,
          timeoutSec: 0.01,
          errorBehavior: { onError: "continue" },
        },
        { prompt: "after-script-error" },
      ],
    });

    await executor.execute(integration, makeContext(integration));

    assert.deepStrictEqual(integration.sentPrompts, ["after-script-error"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(queue.getState().results[0].status, STEP_STATUS.FAILED);
  });

  test("retries an errored script once by default and closes both attempts", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      makeEvaluationResult({
        passed: false,
        errored: true,
        actual: "",
        error: "script type is unsupported",
        exitCode: undefined,
      }),
      makeEvaluationResult(),
    ]);
    const executor = makeExecutor(queue, evaluator);
    const attemptTerminals: Array<{
      attemptIndex: number;
      terminalState: string;
      reason?: string;
    }> = [];
    const attemptStarts: Array<{ startReason: string }> = [];
    const outputHistoryManager = new Proxy(
      {
        startStreamingExecutionOutput: async (...args: unknown[]) => {
          attemptStarts.push(args[4] as { startReason: string });
        },
        recordAttemptTerminal: async (...args: unknown[]) => {
          attemptTerminals.push({
            attemptIndex: args[3] as number,
            terminalState: args[4] as string,
            reason: args[6] as string | undefined,
          });
        },
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    );

    queue.loadPrompts({
      steps: [
        {
          type: "script",
          script: "retry-script",
          errorBehavior: { onError: "retry" },
        },
      ],
    });

    const context = makeContext(integration);
    context.historyFilePath = "history.json";
    context.outputHistoryManager = outputHistoryManager as any;
    await executor.execute(integration, context);

    assert.deepStrictEqual(
      attemptTerminals.map(({ attemptIndex, terminalState }) => ({
        attemptIndex,
        terminalState,
      })),
      [
        {
          attemptIndex: 0,
          terminalState: TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED,
        },
        {
          attemptIndex: 1,
          terminalState: TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED,
        },
      ]
    );
    assert.match(attemptTerminals[0].reason ?? "", /unsupported/);
    assert.deepStrictEqual(
      attemptStarts.map(({ startReason }) => startReason),
      [
        TIMELINE_ATTEMPT_START_REASONS.INITIAL,
        TIMELINE_ATTEMPT_START_REASONS.RETRY,
      ]
    );
    assert.strictEqual(
      queue
        .getRuntimeStateMachine()
        .getAttempt({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 })?.status,
      WORKFLOW_ATTEMPT_STATUS.COMPLETED
    );
  });

  test("retries the same step when errorBehavior.onError is retry", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const feedback: string[] = [];
    const executor = makeExecutor(queue, undefined, undefined, {
      notify: (message) => feedback.push(message.message),
    });
    let firstStepAttempts = 0;

    integration.processExitFailure = true;
    integration.onSend = async (prompt) => {
      if (prompt.prompt === "retry-step") {
        firstStepAttempts++;
        if (firstStepAttempts === 1) {
          (integration as any).lastFailureReason =
            "CLI process exited unexpectedly (exit code 1)";
          return { success: false };
        }
        integration.processExitFailure = false;
      }
      return { success: true, responseText: `ok:${prompt.prompt}` };
    };

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-exec-"));
    const marker = path.join(tempDir, "gate-marker.txt");
    const markerCommand = marker.replace(/\\/g, "/");

    queue.loadPrompts({
      steps: [
        {
          prompt: "retry-step",
          preCondition: {
            script: `node -e "require('fs').appendFileSync('${markerCommand}', 'x')"`,
          },
          errorBehavior: { onError: "retry", maxRetries: 1, retryDelaySec: 0 },
        },
        { prompt: "after-retry" },
      ],
    });

    try {
      await executor.execute(integration, makeContext(integration));
    } finally {
      const markerText = await fs.readFile(marker, "utf8");
      assert.strictEqual(
        markerText,
        "xx",
        "a whole-step retry must re-run the pre-condition"
      );
      await fs.rm(tempDir, { recursive: true, force: true });
    }

    assert.deepStrictEqual(integration.sentPrompts, [
      "retry-step",
      "retry-step",
      "after-retry",
    ]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(
      queue.getState().results[0].status,
      STEP_STATUS.COMPLETED
    );
    assert.strictEqual(
      queue.getState().results[1].status,
      STEP_STATUS.COMPLETED
    );
    assert.deepStrictEqual(feedback, []);
  });

  test("a Continue that beats a confirmed pause's unwind carries on in place and clears the pause marker", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    const executor = makeExecutor(queue);
    integration.onSend = async (prompt) => ({
      responseText: `ok:${prompt.prompt}`,
      ...(prompt.prompt === "first"
        ? { afterResponse: () => requestQueuePause(queue) }
        : {}),
    });
    queue.loadPrompts({ steps: [{ prompt: "first" }, { prompt: "second" }] });

    // The executor confirms the pause (PAUSING -> PAUSED) and commits it; the
    // Continue lands inside that commit, before the queue loop has seen the
    // PAUSED state, so the loop ends on a RUNNING run with a step left.
    let resumed = false;
    const subscription = queue.onDidChangeState((state) => {
      if (!resumed && state.status === EXECUTION_STATES.PAUSED) {
        resumed = true;
        assert.ok(queue.getRuntimeStateMachine().resume());
      }
    });
    try {
      await executor.execute(integration, makeContext(integration));
    } finally {
      subscription.dispose();
    }

    assert.ok(resumed, "the pause was confirmed and resumed in place");
    assert.deepStrictEqual(integration.sentPrompts, ["first", "second"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(
      executor.endedOnPause(),
      false,
      "the carry-on clears the pause it had confirmed"
    );
  });
});

suite("WorkflowExecutor sub-workflow steps", () => {
  let tempRoot: string;
  let originalPlatform: NodeJS.Platform;

  setup(async () => {
    originalPlatform = process.platform;
    tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-subworkflow-")
    );
  });

  teardown(async () => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  /** An in-memory stand-in for the root run file's snapshots. */
  class FakeChildSnapshots implements ChildSnapshotAccess {
    readonly records: ChildSnapshotEntry[][] = [];
    private readonly held = new Map<string, ChildSnapshotEntry>();
    private static keyOf(selector: ChildSnapshotEntry["selector"]): string {
      return "stepId" in selector ? selector.stepId : "final";
    }
    async read(
      _stateRoot: string,
      _parent: RunAddress,
      selector: ChildSnapshotEntry["selector"],
      workflowRef: string
    ): Promise<ResolvedWorkflowSnapshot | undefined> {
      const entry = this.held.get(FakeChildSnapshots.keyOf(selector));
      return entry?.workflowRef === workflowRef ? entry.snapshot : undefined;
    }
    async record(
      _stateRoot: string,
      _parent: RunAddress,
      entries: readonly ChildSnapshotEntry[]
    ): Promise<ChildSnapshotOutcome[]> {
      this.records.push([...entries]);
      return entries.map((entry) => {
        const key = FakeChildSnapshots.keyOf(entry.selector);
        const previous = this.held.get(key);
        const winner =
          previous?.workflowRef === entry.workflowRef ? previous : entry;
        this.held.set(key, winner);
        return { ok: true, snapshot: winner.snapshot };
      });
    }
  }

  async function setupRun(
    steps: PromptFile["steps"] = [
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
      },
    ],
    parallelGroups?: PromptFile["parallelGroups"]
  ): Promise<{
    queue: PromptQueue;
    executor: WorkflowExecutor;
    context: WorkflowExecutionContext;
    integration: MockHarnessIntegration;
    childPath: string;
    snapshots: FakeChildSnapshots;
  }> {
    const childPath = path.join(tempRoot, "child.ctrlyoke.yaml");
    await fs.writeFile(childPath, "name: child\nsteps:\n  - prompt: hi\n");
    const queue = new PromptQueue();
    queue.loadPrompts({ steps, ...(parallelGroups ? { parallelGroups } : {}) });
    const queueState = queue as unknown as {
      state: { workflowKey?: string; runRef?: string };
    };
    queueState.state.workflowKey = "parent-key";
    queueState.state.runRef = "run-parent";
    const integration = new MockHarnessIntegration(undefined, false);
    const context = makeContext(integration);
    context.executionWorkspace = createNoWorktreeExecutionWorkspace(
      new MockPlatform(tempRoot),
      tempRoot
    );
    context.workspaceFolderPath = tempRoot;
    context.currentPromptFilePath = path.join(tempRoot, "parent.ctrlyoke.yaml");
    context.sourceDefinitionPath = context.currentPromptFilePath;
    context.ancestorPaths = [context.currentPromptFilePath];
    const snapshots = new FakeChildSnapshots();
    context.childSnapshots = snapshots;
    return {
      queue,
      executor: makeExecutor(queue),
      context,
      integration,
      childPath,
      snapshots,
    };
  }

  test("records a file parallelWithCurrent promotion before launching it", async () => {
    const run = await setupRun([{ prompt: "anchor" }]);
    run.context.dynamicQueueConfig.maxParallelSteps = 3;
    run.context.parallelGroupFanOutEnabled = true;
    let launched = false;
    run.context.subWorkflowHost = {
      launch: async () => {
        assert.strictEqual(
          run.snapshots.records.length,
          1,
          "a promoted file member must record before launch"
        );
        launched = true;
        return fakeHandle(completedResult());
      },
    };
    run.integration.onSend = async () => {
      const insertion = await run.queue.promoteStepToParallelGroup(
        0,
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: run.childPath,
        },
        { failFast: false }
      );
      const joined = await run.executor.joinRunningParallelGroup(
        insertion.stepIndex
      );
      assert.strictEqual(joined.accepted, true);
      return { responseText: "anchor" };
    };
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(
      launched,
      true,
      JSON.stringify(run.queue.getState().results)
    );
    assert.strictEqual(run.queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("a re-pointed wrapper ignores its old file snapshot", async () => {
    const run = await setupRun();
    const step = run.queue.getState().steps[0];
    assert.ok(isSubWorkflowStep(step));
    const oldPath = run.childPath;
    const nextPath = path.join(tempRoot, "next.ctrlyoke.yaml");
    await fs.writeFile(nextPath, "name: next\nsteps:\n  - prompt: new file\n");
    await run.snapshots.record(tempRoot, queueRunAddressForTest(run.queue), [
      {
        selector: { stepId: step._runtime!.stepId! },
        workflowRef: oldPath,
        snapshot: {
          definition: { steps: [{ prompt: "old file" }] },
          sourcePath: oldPath,
          sourceHash: "old",
          loadedAt: 1,
        },
      },
    ]);
    step.workflow = nextPath;
    const requests: SubWorkflowLaunchRequest[] = [];
    run.context.subWorkflowHost = fakeHost(completedResult(), (request) =>
      requests.push(request)
    );
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(
      requests[0]?.source.referenceBase.sourceDefinitionPath,
      nextPath
    );
    assert.strictEqual(requests[0]?.source.displayName, "next");
    assert.strictEqual(run.snapshots.records.length, 2);
  });

  function queueRunAddressForTest(queue: PromptQueue): RunAddress {
    const { workflowKey, runRef } = queue.getState();
    assert.ok(workflowKey && runRef);
    return { workflowKey, runRef };
  }

  test("a cycle through a reused snapshot is refused without reading the file", async () => {
    const run = await setupRun();
    run.snapshots.read = async () => ({
      definition: { steps: [{ prompt: "cached" }] },
      sourcePath: run.context.currentPromptFilePath!,
      sourceHash: "cached",
      loadedAt: 1,
    });
    await fs.unlink(run.childPath);
    let launched = false;
    run.context.subWorkflowHost = fakeHost(completedResult(), () => {
      launched = true;
    });
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(launched, false);
    assert.match(
      run.queue.getState().steps[0]._runtime?.failureMessage ?? "",
      /cycle detected/
    );
    assert.strictEqual(run.snapshots.records.length, 0);
  });

  test("a sequential race checks the winning snapshot's cycle", async () => {
    const run = await setupRun();
    const record = run.snapshots.record.bind(run.snapshots);
    run.snapshots.record = (root, parent, entries) =>
      record(
        root,
        parent,
        entries.map((entry) => ({
          ...entry,
          snapshot: {
            ...entry.snapshot,
            sourcePath: run.context.currentPromptFilePath!,
          },
        }))
      );
    let launched = false;
    run.context.subWorkflowHost = fakeHost(completedResult(), () => {
      launched = true;
    });
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(launched, false);
    assert.match(
      run.queue.getState().steps[0]._runtime?.failureMessage ?? "",
      /cycle detected/
    );
  });

  /** The run a fake handle reports: attempt 1 under the parent run. */
  const CHILD_ENTRY: ChildRunPathEntry = {
    segment: "0123456789ab",
    attempt: 1,
  };

  function fakeHandle(
    result: Promise<SubWorkflowResult>,
    entry: ChildRunPathEntry = CHILD_ENTRY
  ): SubWorkflowHandle {
    return {
      address: WorkflowPaths.childAddressOf(
        {
          workflowKey: "parent-key" as WorkflowKey,
          runRef: "run-parent" as RunRef,
        },
        [entry]
      ),
      done: result,
      pause: async () => undefined,
      cancelPause: async () => undefined,
      stop: async () => undefined,
    };
  }

  function fakeHost(
    result: Promise<SubWorkflowResult>,
    observe?: (request: SubWorkflowLaunchRequest) => void
  ): SubWorkflowHost {
    return {
      launch: async (request) => {
        observe?.(request);
        return fakeHandle(result);
      },
    };
  }

  const completedResult = (): Promise<SubWorkflowResult> =>
    Promise.resolve({
      status: PROMPT_TERMINAL_STATUS.COMPLETED,
    });

  test("completes when the child completes and passes the resolved path and ancestor chain", async () => {
    const { queue, executor, context, integration, childPath } =
      await setupRun();
    let request: SubWorkflowLaunchRequest | undefined;
    context.subWorkflowHost = fakeHost(
      completedResult(),
      (value) => (request = value)
    );
    await executor.execute(integration, context);
    assert.strictEqual(
      queue.getState().results[0]?.status,
      STEP_STATUS.COMPLETED
    );
    assert.strictEqual(request?.source.kind, "file");
    assert.strictEqual(request?.source.displayName, "child");
    assert.deepStrictEqual(request?.source.referenceBase, {
      sourceDefinitionPath: childPath,
      trustIdentityPath: childPath,
      sourceCheckoutRoot: tempRoot,
    });
    assert.strictEqual(
      request?.source.definitionSeed?.wrapper.resolvedWorkflow?.sourcePath,
      childPath
    );
    assert.strictEqual(request?.concurrent, false);
    assert.deepStrictEqual(request?.ancestorPaths, [
      context.currentPromptFilePath,
      childPath,
    ]);
    assert.deepStrictEqual(request?.parent, {
      workflowKey: "parent-key",
      runRef: "run-parent",
      phase: FINAL_STEP_PHASES.QUEUE,
      stepId: queue.getState().steps[0]?._runtime?.stepId,
    });
  });

  test("in a worktree, warns about a child's undecided folders under the main checkout's file", async () => {
    const { executor, context, integration, childPath } = await setupRun();
    const mainRoot = path.join(tempRoot, "main");
    const outside = path.join(tempRoot, "outside");
    await fs.writeFile(
      childPath,
      `name: child\ntrustedExternalRoots:\n  - ${JSON.stringify(outside)}\nsteps:\n  - prompt: hi\n`
    );
    context.executionWorkspace = {
      ...context.executionWorkspace,
      stateRoot: mainRoot,
      executionRoot: tempRoot,
      executionCheckoutRoot: tempRoot,
      sourceCheckoutRoot: mainRoot,
    };
    const messages: Array<[string, string]> = [];
    context.onStatusMessage = (_index, message, severity) =>
      messages.push([severity, message]);
    let request: SubWorkflowLaunchRequest | undefined;
    context.subWorkflowHost = fakeHost(
      completedResult(),
      (value) => (request = value)
    );

    await executor.execute(integration, context);

    const mainChild = path.join(mainRoot, path.basename(childPath));
    assert.strictEqual(
      request?.source.referenceBase.sourceDefinitionPath,
      childPath
    );
    assert.strictEqual(request?.launchContext?.trustIdentityPath, mainChild);
    const warnings = messages.filter(([, text]) => text.includes(outside));
    assert.strictEqual(warnings.length, 1, JSON.stringify(messages));
    assert.strictEqual(warnings[0][0], "warning");
    assert.ok(warnings[0][1].includes(mainChild));
  });

  test("continues after a worktree child start failure when onFail is continue", async () => {
    const { queue, executor, context, integration } = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
        onFail: CONDITION_ACTIONS.CONTINUE,
      },
    ]);
    context.subWorkflowHost = {
      launch: async (request) => {
        const check = request.parentExecution.prepareWorktreeChild;
        assert.ok(check);
        await assert.rejects(check(), /dirty parent/);
        throw new Error("dirty parent");
      },
    };
    context.prepareSubWorkflowWorktreeChild = async () => {
      throw new Error("dirty parent");
    };

    await executor.execute(integration, context);

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(
      queue.getState().results[0]?.status,
      STEP_STATUS.COMPLETED
    );
  });

  test("records one settled event payload for each launched child outcome", async () => {
    const results: SubWorkflowResult[] = [
      {
        status: PROMPT_TERMINAL_STATUS.COMPLETED,
        worktree: {
          mode: "managed" as never,
          branchName: "child-branch",
          baseCommit: "base",
          finalBranchTip: "tip",
          changedFileCount: 2,
          landingOutcome: "merged" as never,
          mergeOutcome: "merged" as never,
          conflictFiles: [],
        },
      },
      { status: PROMPT_TERMINAL_STATUS.FAILED, failureMessage: "failed" },
      {
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failedToStart: true,
        failureMessage: "bad child",
      },
      { status: PROMPT_TERMINAL_STATUS.CANCELLED, cancelledBy: "parent" },
    ];
    for (const result of results) {
      const run = await setupRun();
      const recorded: unknown[] = [];
      run.context.historyFilePath = path.join(tempRoot, "events.jsonl");
      run.context.outputHistoryManager = new Proxy(
        {
          recordSubWorkflowSettled: async (...args: unknown[]) => {
            recorded.push(args);
          },
        },
        {
          get: (target, property) =>
            Reflect.get(target, property) ?? (async () => undefined),
        }
      ) as never;
      run.context.subWorkflowHost = fakeHost(Promise.resolve(result));
      await run.executor.execute(run.integration, run.context);
      assert.strictEqual(recorded.length, 1);
      const payload = (recorded[0] as unknown[])[4] as {
        resolvedWorkflowPath: string;
        child?: ChildRunPathEntry;
        outcome: SubWorkflowResult;
        worktree?: SubWorkflowResult["worktree"];
      };
      assert.strictEqual(payload.resolvedWorkflowPath, run.childPath);
      assert.deepStrictEqual(payload.child, CHILD_ENTRY);
      const { worktree: _worktree, ...expectedOutcome } = result;
      assert.deepStrictEqual(payload.outcome, expectedOutcome);
      assert.deepStrictEqual(payload.worktree, result.worktree);
    }
  });

  test("records a child stopped while loading as CANCELLED by the parent, as its step settles", async () => {
    const run = await setupRun();
    const recorded: unknown[] = [];
    run.context.historyFilePath = path.join(tempRoot, "events.jsonl");
    run.context.outputHistoryManager = new Proxy(
      {
        recordSubWorkflowSettled: async (...args: unknown[]) => {
          recorded.push(args);
        },
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    ) as never;
    let control: SubWorkflowControl | undefined;
    run.context.registerActiveTarget = (_target, _attempt, subWorkflow) => {
      if (subWorkflow) control = subWorkflow;
    };
    run.context.subWorkflowHost = {
      launch: async () => {
        // The parent's stop arrives while the child loads, and the load then
        // fails after the child allocated its run identity.
        await control?.stop();
        return fakeHandle(
          Promise.resolve({
            status: PROMPT_TERMINAL_STATUS.FAILED,
            failedToStart: true,
            failureMessage: "load interrupted",
          })
        );
      },
    };
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(
      run.queue.getState().results[0]?.status,
      STEP_STATUS.CANCELLED
    );
    assert.strictEqual(recorded.length, 1);
    const payload = (recorded[0] as unknown[])[4] as {
      outcome: SubWorkflowResult;
    };
    assert.deepStrictEqual(payload.outcome, {
      status: PROMPT_TERMINAL_STATUS.CANCELLED,
      cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT,
    });
  });

  test("records a childless failed settlement when failure happens before child launch", async () => {
    const run = await setupRun();
    const recorded: unknown[][] = [];
    run.context.historyFilePath = path.join(tempRoot, "events.jsonl");
    run.context.outputHistoryManager = new Proxy(
      {
        recordSubWorkflowSettled: async (...args: unknown[]) =>
          recorded.push(args),
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    ) as never;
    // No host: the step fails before any child run exists (D12a).
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(recorded.length, 1);
    const payload = recorded[0][4] as SubWorkflowOutput;
    assert.strictEqual(payload.child, undefined);
    assert.strictEqual(payload.outcome.status, PROMPT_TERMINAL_STATUS.FAILED);
    assert.match(payload.outcome.failureMessage ?? "", /not supported/);
  });

  test("records one childless settlement for a cycle failure under onFail: continue, and none when a child settled", async () => {
    const cycle = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
        onFail: CONDITION_ACTIONS.CONTINUE,
      },
    ]);
    const recorded: unknown[][] = [];
    cycle.context.historyFilePath = path.join(tempRoot, "events.jsonl");
    cycle.context.outputHistoryManager = new Proxy(
      {
        recordSubWorkflowSettled: async (...args: unknown[]) =>
          recorded.push(args),
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    ) as never;
    cycle.context.subWorkflowHost = fakeHost(completedResult());
    cycle.context.ancestorPaths = [cycle.childPath];
    await cycle.executor.execute(cycle.integration, cycle.context);
    assert.strictEqual(
      cycle.queue.getState().results[0]?.status,
      STEP_STATUS.COMPLETED
    );
    assert.strictEqual(recorded.length, 1);
    const payload = recorded[0][4] as SubWorkflowOutput;
    assert.strictEqual(payload.child, undefined);
    assert.match(payload.outcome.failureMessage ?? "", /cycle detected/i);

    // A child that launched and failed records its own event only.
    const failedChild = await setupRun();
    const childRecorded: unknown[][] = [];
    failedChild.context.historyFilePath = path.join(tempRoot, "events.jsonl");
    failedChild.context.outputHistoryManager = new Proxy(
      {
        recordSubWorkflowSettled: async (...args: unknown[]) =>
          childRecorded.push(args),
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    ) as never;
    failedChild.context.subWorkflowHost = fakeHost(
      Promise.resolve({
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failureMessage: "child broke",
      })
    );
    await failedChild.executor.execute(
      failedChild.integration,
      failedChild.context
    );
    assert.strictEqual(childRecorded.length, 1);
    assert.deepStrictEqual(
      (childRecorded[0][4] as SubWorkflowOutput).child,
      CHILD_ENTRY
    );
  });

  test("records a failed settlement addressed to a launched child whose run throws", async () => {
    const run = await setupRun();
    const recorded: unknown[][] = [];
    run.context.historyFilePath = path.join(tempRoot, "events.jsonl");
    run.context.outputHistoryManager = new Proxy(
      {
        recordSubWorkflowSettled: async (...args: unknown[]) =>
          recorded.push(args),
      },
      {
        get: (target, property) =>
          Reflect.get(target, property) ?? (async () => undefined),
      }
    ) as never;
    const crashed = Promise.reject(new Error("child host crashed"));
    // Handled by the executor's await; this only keeps Node from flagging it
    // as unhandled before the step reaches it.
    crashed.catch(() => undefined);
    run.context.subWorkflowHost = fakeHost(crashed);
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(
      run.queue.getState().results[0]?.status,
      STEP_STATUS.FAILED
    );
    assert.strictEqual(recorded.length, 1);
    const payload = recorded[0][4] as SubWorkflowOutput;
    assert.deepStrictEqual(payload.child, CHILD_ENTRY);
    assert.deepStrictEqual(payload.outcome, {
      status: PROMPT_TERMINAL_STATUS.FAILED,
      failureMessage: "child host crashed",
    });
  });

  test("fails by default for a failed child and continues with failure metadata when requested", async () => {
    const stopped = await setupRun();
    stopped.context.subWorkflowHost = fakeHost(
      Promise.resolve({
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failureMessage: "child broke",
      })
    );
    await stopped.executor.execute(stopped.integration, stopped.context);
    assert.strictEqual(
      stopped.queue.getState().results[0]?.status,
      STEP_STATUS.FAILED
    );

    const continued = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
        onFail: CONDITION_ACTIONS.CONTINUE,
      },
    ]);
    continued.context.subWorkflowHost = fakeHost(
      Promise.resolve({
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failureMessage: "child broke",
      })
    );
    await continued.executor.execute(continued.integration, continued.context);
    assert.strictEqual(
      continued.queue.getState().results[0]?.status,
      STEP_STATUS.COMPLETED
    );
    assert.strictEqual(
      continued.queue.getState().steps[0]?._runtime?.failureMessage,
      "child broke"
    );
  });

  test("prefixes failed-to-start messages and treats cancellation as a parent stop", async () => {
    const failed = await setupRun();
    failed.context.subWorkflowHost = fakeHost(
      Promise.resolve({
        status: PROMPT_TERMINAL_STATUS.FAILED,
        failedToStart: true,
        failureMessage: "invalid workflow",
      })
    );
    await failed.executor.execute(failed.integration, failed.context);
    assert.match(
      failed.queue.getState().steps[0]?._runtime?.failureMessage ?? "",
      /^Sub-workflow could not start: /
    );

    const cancelled = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
        onFail: CONDITION_ACTIONS.CONTINUE,
      },
    ]);
    cancelled.context.subWorkflowHost = fakeHost(
      Promise.resolve({
        status: PROMPT_TERMINAL_STATUS.CANCELLED,
      })
    );
    await cancelled.executor.execute(cancelled.integration, cancelled.context);
    assert.strictEqual(
      cancelled.queue.getState().results[0]?.status,
      STEP_STATUS.CANCELLED
    );
    assert.strictEqual(
      cancelled.queue.getState().status,
      EXECUTION_STATES.STOPPED
    );
  });

  test("inline sub-workflows launch with the materialized child definition", async () => {
    const succeeded = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "inline child" },
      },
    ]);
    let request: SubWorkflowLaunchRequest | undefined;
    succeeded.context.subWorkflowHost = fakeHost(completedResult(), (value) => {
      request = value;
    });
    await succeeded.executor.execute(succeeded.integration, succeeded.context);
    assert.strictEqual(
      succeeded.queue.getState().results[0]?.status,
      STEP_STATUS.COMPLETED
    );
    assert.strictEqual(request?.source.kind, "inline");
    if (request?.source.kind === "inline") {
      assert.deepStrictEqual(request.source.definition?.steps, [
        { prompt: "inline child" },
      ]);
      assert.deepStrictEqual(request.ancestorPaths, [
        succeeded.context.currentPromptFilePath,
      ]);
    }
  });

  test("a file reference inside an inline child that names the outer file is still refused", async () => {
    const inline = await setupRun([
      { type: STEP_TYPES.WORKFLOW, workflow: { prompt: "inline child" } },
    ]);
    let inlineRequest: SubWorkflowLaunchRequest | undefined;
    inline.context.subWorkflowHost = fakeHost(
      completedResult(),
      (value) => (inlineRequest = value)
    );
    await inline.executor.execute(inline.integration, inline.context);
    const outerPath = inline.context.currentPromptFilePath;
    assert.ok(outerPath);
    await fs.writeFile(outerPath, "name: outer\nsteps: []\n");
    // An inline child appends nothing, so the outer file stays in its chain.
    assert.deepStrictEqual(inlineRequest?.ancestorPaths, [outerPath]);

    // A file step run under that chain, as the inline child would run it.
    const nested = await setupRun([
      { type: STEP_TYPES.WORKFLOW, workflow: outerPath },
    ]);
    nested.context.ancestorPaths = inlineRequest?.ancestorPaths;
    let launches = 0;
    nested.context.subWorkflowHost = fakeHost(
      completedResult(),
      () => (launches += 1)
    );
    await nested.executor.execute(nested.integration, nested.context);
    assert.strictEqual(launches, 0);
    assert.strictEqual(
      nested.queue.getState().results[0]?.status,
      STEP_STATUS.FAILED
    );
  });

  test("a cancelled child stops the parent before its next step", async () => {
    const run = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
      },
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
      },
    ]);
    let launches = 0;
    run.context.subWorkflowHost = fakeHost(
      Promise.resolve({ status: PROMPT_TERMINAL_STATUS.CANCELLED }),
      () => (launches += 1)
    );
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(launches, 1);
    assert.strictEqual(run.queue.getState().status, EXECUTION_STATES.STOPPED);
    assert.strictEqual(
      run.queue.getState().results[1]?.status,
      STEP_STATUS.PENDING
    );
  });

  test("a launch that throws before the child exists is a start failure", async () => {
    const run = await setupRun();
    run.context.subWorkflowHost = {
      launch: async () => {
        throw new Error("Failed to parse child.ctrlyoke.yaml");
      },
    } satisfies SubWorkflowHost;
    await run.executor.execute(run.integration, run.context);
    assert.strictEqual(
      run.queue.getState().results[0]?.status,
      STEP_STATUS.FAILED
    );
    assert.strictEqual(
      run.queue.getState().steps[0]?._runtime?.failureMessage,
      "Sub-workflow could not start: Failed to parse child.ctrlyoke.yaml"
    );
  });

  test("fails cleanly without a host or when the workflow path cannot resolve", async () => {
    const missingHost = await setupRun();
    await missingHost.executor.execute(
      missingHost.integration,
      missingHost.context
    );
    assert.match(
      missingHost.queue.getState().steps[0]?._runtime?.failureMessage ?? "",
      /not supported in this host/
    );

    const missing = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "missing.ctrlyoke.yaml"),
      },
    ]);
    missing.context.subWorkflowHost = fakeHost(completedResult());
    await missing.executor.execute(missing.integration, missing.context);
    assert.strictEqual(
      missing.queue.getState().results[0]?.status,
      STEP_STATUS.FAILED
    );
  });

  test("detects cycles case-insensitively on Windows and permits repeated queued children", async () => {
    const cycle = await setupRun();
    const launches: SubWorkflowLaunchRequest[] = [];
    cycle.context.subWorkflowHost = fakeHost(completedResult(), (request) =>
      launches.push(request)
    );
    Object.defineProperty(process, "platform", { value: "win32" });
    cycle.context.ancestorPaths = [
      path.join(tempRoot, "PARENT.CTRLYOKE.YAML"),
      cycle.childPath.toUpperCase(),
    ];
    await cycle.executor.execute(cycle.integration, cycle.context);
    assert.strictEqual(launches.length, 0);
    assert.match(
      cycle.queue.getState().steps[0]?._runtime?.failureMessage ?? "",
      /cycle detected/i
    );
    Object.defineProperty(process, "platform", { value: originalPlatform });

    const repeated = await setupRun([
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
      },
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: path.join(tempRoot, "child.ctrlyoke.yaml"),
      },
    ]);
    let count = 0;
    repeated.context.subWorkflowHost = fakeHost(
      completedResult(),
      () => count++
    );
    await repeated.executor.execute(repeated.integration, repeated.context);
    assert.strictEqual(count, 2);
  });

  test("persists child linkage before done resolves with finalStep phase and loopIndex, keeping each pass's record", async () => {
    let resolvePending!: (result: SubWorkflowResult) => void;
    const pending = new Promise<SubWorkflowResult>((resolve) => {
      resolvePending = resolve;
    });
    const run = await setupRun([]);
    const finalStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: run.childPath,
    } as PromptFile["finalStep"];
    run.queue.loadPrompts({ steps: [], finalStep });
    const queueState = run.queue as unknown as {
      state: { workflowKey?: string; runRef?: string };
    };
    queueState.state.workflowKey = "parent-key";
    queueState.state.runRef = "run-parent";
    run.context.subWorkflowHost = fakeHost(pending, (request) => {
      assert.deepStrictEqual(request.parent, {
        workflowKey: "parent-key",
        runRef: "run-parent",
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: 0,
      });
    });
    const dispatch = run.executor as unknown as {
      executeTargetContract: (
        target: { kind: string; loopIndex: number },
        step: NonNullable<PromptFile["finalStep"]>,
        context: WorkflowExecutionContext
      ) => Promise<boolean>;
    };
    const execution = dispatch.executeTargetContract(
      { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
      finalStep!,
      run.context
    );
    const finalRuntime = () =>
      (
        run.queue.getWorkflowFile().finalStep as
          { _runtime?: SubWorkflowRuntimeMetadata } | undefined
      )?._runtime;
    for (
      let index = 0;
      index < 10 && !finalRuntime()?.childRunsByPass?.[1];
      index++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // finalStep runtime is stored at the steps.length slot, including an
    // empty queue, keyed by its 1-based pass.
    assert.deepStrictEqual(finalRuntime()?.childRunsByPass, {
      1: { attempt: 1, resolvedWorkflowPath: run.childPath },
    });
    assert.strictEqual(finalRuntime()?.childRun, undefined);
    resolvePending({ status: PROMPT_TERMINAL_STATUS.COMPLETED });
    await execution;

    // Pass 2 publishes its own child (its own `final-2` segment) and
    // records it beside pass 1's, which it must not overwrite.
    const secondEntry: ChildRunPathEntry = { segment: "final-2", attempt: 1 };
    run.context.subWorkflowHost = {
      launch: async (request) => {
        assert.deepStrictEqual(request.parent, {
          workflowKey: "parent-key",
          runRef: "run-parent",
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopIndex: 1,
        });
        return fakeHandle(completedResult(), secondEntry);
      },
    };
    await dispatch.executeTargetContract(
      { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
      finalStep!,
      run.context
    );
    assert.deepStrictEqual(finalRuntime()?.childRunsByPass, {
      1: { attempt: 1, resolvedWorkflowPath: run.childPath },
      2: { attempt: 1, resolvedWorkflowPath: run.childPath },
    });
  });

  suite("parallel members", () => {
    const group = (endIndex: number) => [
      { id: "lanes", startIndex: 0, endIndex, failFast: false },
    ];

    async function writeLane(name: string, content: string): Promise<string> {
      const lanePath = path.join(tempRoot, name);
      await fs.writeFile(lanePath, content);
      return lanePath;
    }

    /** The file a prepared file child was read from. */
    const sourcePathOf = (request: SubWorkflowLaunchRequest): string =>
      request.source.kind === "file"
        ? (request.source.referenceBase.sourceDefinitionPath ?? "")
        : "";

    function recordingHost(
      requests: SubWorkflowLaunchRequest[],
      onLaunch?: () => void
    ): SubWorkflowHost {
      return {
        launch: async (request) => {
          onLaunch?.();
          requests.push(request);
          return fakeHandle(completedResult());
        },
      };
    }

    test("launches every file member concurrently from the snapshot its preflight read and the group recorded once", async () => {
      const lanePath = await writeLane(
        "lane.ctrlyoke.yaml",
        "steps:\n  - prompt: lane work\n"
      );
      const run = await setupRun(
        [
          { type: STEP_TYPES.WORKFLOW, workflow: lanePath },
          { type: STEP_TYPES.WORKFLOW, workflow: lanePath },
        ],
        group(1)
      );
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);
      const parses: string[] = [];
      const originalParse = PromptFileParser.prototype.parsePromptFileContent;
      PromptFileParser.prototype.parsePromptFileContent = function (
        filePath,
        bytes,
        options
      ) {
        parses.push(filePath);
        return originalParse.call(this, filePath, bytes, options);
      };
      try {
        await run.executor.execute(run.integration, run.context);
      } finally {
        PromptFileParser.prototype.parsePromptFileContent = originalParse;
      }

      assert.strictEqual(
        run.queue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(requests.length, 2);
      for (const request of requests) {
        assert.strictEqual(request.concurrent, true);
        assert.strictEqual(request.source.kind, "file");
        assert.strictEqual(parsedPrompt(request), "lane work");
      }
      // Group preflight and each dispatch preflight share one parse per member,
      // and the group records both snapshots in one call.
      assert.deepStrictEqual(parses, [lanePath, lanePath]);
      assert.deepStrictEqual(
        run.snapshots.records.map((entries) => entries.length),
        [2]
      );
    });

    test("a member that cannot start fails alone under its own onFail", async () => {
      const lanePath = await writeLane(
        "lane.ctrlyoke.yaml",
        "steps:\n  - prompt: lane work\n"
      );
      const invalidPath = await writeLane(
        "invalid.ctrlyoke.yaml",
        "steps: 5\n"
      );
      // The parent's own file: a member naming it closes a cycle (D10).
      const parentPath = path.join(tempRoot, "parent.ctrlyoke.yaml");
      await fs.writeFile(parentPath, "steps: []\n");
      const run = await setupRun(
        [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: path.join(tempRoot, "missing.ctrlyoke.yaml"),
            onFail: CONDITION_ACTIONS.CONTINUE,
          },
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: parentPath,
            onFail: CONDITION_ACTIONS.CONTINUE,
          },
          { type: STEP_TYPES.WORKFLOW, workflow: invalidPath },
          { type: STEP_TYPES.WORKFLOW, workflow: lanePath },
        ],
        group(3)
      );
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);

      await run.executor.execute(run.integration, run.context);

      const state = run.queue.getState();
      assert.deepStrictEqual(requests.map(sourcePathOf), [lanePath]);
      assert.deepStrictEqual(
        state.results.map((result) => result.status),
        [
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.FAILED,
          STEP_STATUS.COMPLETED,
        ]
      );
      assert.match(
        state.steps[0]?._runtime?.failureMessage ?? "",
        /could not resolve/
      );
      assert.match(
        state.steps[1]?._runtime?.failureMessage ?? "",
        /Sub-workflow cycle detected: parent\.ctrlyoke\.yaml → parent\.ctrlyoke\.yaml/
      );
      assert.match(
        state.steps[2]?._runtime?.failureMessage ?? "",
        /invalid\.ctrlyoke\.yaml is invalid/
      );
      // The stopWorkflow member stops the parent once the group has joined.
      assert.strictEqual(state.status, EXECUTION_STATES.ERROR);
    });

    const inlineLane = (
      script: string,
      worktree: boolean,
      onFail?: typeof CONDITION_ACTIONS.CONTINUE
    ): WorkflowStep => ({
      type: STEP_TYPES.WORKFLOW,
      ...(onFail ? { onFail } : {}),
      workflow: {
        type: STEP_TYPES.SCRIPT,
        script,
        ...(worktree ? { worktree: { mode: WORKTREE_MODES.MANAGED } } : {}),
      },
    });

    test("checks a dirty parent once for the group before any worktree member launches", async () => {
      const run = await setupRun(
        [
          inlineLane("echo one", true),
          inlineLane("echo two", true),
          inlineLane("echo shared", false),
        ],
        group(2)
      );
      const order: string[] = [];
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.prepareSubWorkflowWorktreeChild = async () => {
        order.push("check");
      };
      run.context.subWorkflowHost = recordingHost(requests, () =>
        order.push("launch")
      );

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(
        run.queue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.deepStrictEqual(order, ["check", "launch", "launch", "launch"]);
      const byScript = new Map(
        requests.map((request) => [
          request.source.kind === "inline"
            ? (request.source.definition?.steps?.[0] as { script?: string })
                ?.script
            : undefined,
          request,
        ])
      );
      // The checked lanes skip the launcher's own check; the member without a
      // worktree keeps it, where the launcher finds nothing to check.
      assert.strictEqual(
        byScript.get("echo one")?.parentExecution.prepareWorktreeChild,
        undefined
      );
      assert.strictEqual(
        byScript.get("echo two")?.parentExecution.prepareWorktreeChild,
        undefined
      );
      assert.ok(
        byScript.get("echo shared")?.parentExecution.prepareWorktreeChild
      );
    });

    test("a refused parent checkout fails only the worktree members, each under its onFail", async () => {
      const run = await setupRun(
        [
          inlineLane("echo one", true, CONDITION_ACTIONS.CONTINUE),
          inlineLane("echo two", true),
          inlineLane("echo shared", false),
        ],
        group(2)
      );
      let checks = 0;
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.prepareSubWorkflowWorktreeChild = async () => {
        checks += 1;
        throw new Error(
          "Commit or stash the parent's changes before starting worktree sub-workflows (dirty: 1 files)"
        );
      };
      run.context.subWorkflowHost = recordingHost(requests);

      await run.executor.execute(run.integration, run.context);

      const state = run.queue.getState();
      assert.strictEqual(checks, 1);
      assert.strictEqual(requests.length, 1);
      assert.deepStrictEqual(
        state.results.map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.FAILED, STEP_STATUS.COMPLETED]
      );
      for (const index of [0, 1]) {
        assert.match(
          state.steps[index]?._runtime?.failureMessage ?? "",
          /Sub-workflow could not start: Commit or stash/
        );
      }
      assert.strictEqual(state.status, EXECUTION_STATES.ERROR);
    });

    test("members of a group that does not fan out launch as sequential children", async () => {
      const run = await setupRun(
        [inlineLane("echo one", false), inlineLane("echo two", false)],
        group(1)
      );
      run.context.parallelGroupFanOutEnabled = false;
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);

      await run.executor.execute(run.integration, run.context);

      assert.deepStrictEqual(
        requests.map((request) => request.concurrent),
        [false, false]
      );
    });

    /** The first prompt of the snapshot a launch's seed carries. */
    const parsedPrompt = (request: SubWorkflowLaunchRequest | undefined) =>
      (
        request?.source.definitionSeed?.wrapper.resolvedWorkflow?.definition
          .steps?.[0] as PromptStep | undefined
      )?.prompt;

    test("a rejected late file admission leaves no snapshot for its later sequential start", async () => {
      const run = await setupRun(
        [
          { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
          { prompt: "quick" },
          { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
        ],
        group(2)
      );
      run.queue.getState().parallelGroups[0].endIndex = 1;
      run.context.dynamicQueueConfig.maxParallelSteps = 3;
      await fs.writeFile(
        run.childPath,
        "worktree: {mode: named, branch: refs/heads/shared}\nsteps:\n  - prompt: old\n"
      );
      const started = deferred();
      let finish!: (result: SubWorkflowResult) => void;
      const held = new Promise<SubWorkflowResult>((resolve) => {
        finish = resolve;
      });
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = {
        launch: async (request) => {
          requests.push(request);
          started.resolve();
          return fakeHandle(requests.length === 1 ? held : completedResult());
        },
      };
      let rejected = false;
      let recordsAtRejection = 0;
      run.integration.onSend = async () => {
        await started.promise;
        run.queue.getState().parallelGroups[0].endIndex = 2;
        const before = run.snapshots.records.length;
        const joined = await run.executor.joinRunningParallelGroup(2);
        rejected = !joined.accepted;
        recordsAtRejection = run.snapshots.records.length - before;
        run.queue.getState().parallelGroups[0].endIndex = 1;
        await fs.writeFile(run.childPath, "steps:\n  - prompt: fresh\n");
        finish(await completedResult());
        return { responseText: "quick" };
      };
      await run.executor.execute(run.integration, run.context);
      assert.strictEqual(rejected, true);
      assert.strictEqual(
        recordsAtRejection,
        0,
        "a rejected admission must not record"
      );
      assert.strictEqual(parsedPrompt(requests[1]), "fresh");
    });

    test("a rejected parallelWithCurrent promotion of a file member records no snapshot", async () => {
      const run = await setupRun([
        { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
      ]);
      run.context.dynamicQueueConfig.maxParallelSteps = 3;
      run.context.parallelGroupFanOutEnabled = true;
      // Both wrappers want the same named branch, so the promoted one cannot
      // run beside the anchor.
      await fs.writeFile(
        run.childPath,
        "worktree: {mode: named, branch: refs/heads/shared}\nsteps:\n  - prompt: old\n"
      );
      let rejected = false;
      let recordsAtRejection = -1;
      let launches = 0;
      run.context.subWorkflowHost = {
        launch: async () => {
          launches++;
          if (launches === 1) {
            const insertion = await run.queue.promoteStepToParallelGroup(
              0,
              { type: STEP_TYPES.WORKFLOW, workflow: run.childPath },
              { failFast: false }
            );
            const before = run.snapshots.records.length;
            const joined = await run.executor.joinRunningParallelGroup(
              insertion.stepIndex
            );
            rejected = !joined.accepted;
            recordsAtRejection = run.snapshots.records.length - before;
          }
          return fakeHandle(completedResult());
        },
      };
      await run.executor.execute(run.integration, run.context);
      assert.strictEqual(rejected, true, "the promotion must be rejected");
      assert.strictEqual(
        recordsAtRejection,
        0,
        "a rejected promotion must not record"
      );
    });

    test("a thrown batch record settles every member under its own onFail", async () => {
      const run = await setupRun(
        [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: "child.ctrlyoke.yaml",
            onFail: "continue",
          },
          { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
        ],
        group(1)
      );
      run.snapshots.record = async () => {
        throw new Error("snapshot storage unavailable");
      };
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);
      await run.executor.execute(run.integration, run.context);
      assert.strictEqual(requests.length, 0);
      for (const step of run.queue.getState().steps)
        assert.match(
          step._runtime?.failureMessage ?? "",
          /snapshot storage unavailable/
        );
      assert.deepStrictEqual(
        run.queue.getState().results.map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.FAILED]
      );
      assert.strictEqual(run.queue.getState().status, EXECUTION_STATES.ERROR);
    });

    test("a batch entry refusal fails only that member under onFail continue", async () => {
      const run = await setupRun(
        [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: "child.ctrlyoke.yaml",
            onFail: "continue",
          },
          { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
        ],
        group(1)
      );
      const record = run.snapshots.record.bind(run.snapshots);
      run.snapshots.record = async (root, parent, entries) => {
        const results = await record(root, parent, entries.slice(1));
        return [
          {
            ok: false,
            failureMessage: "the step changed since it was dispatched",
          },
          ...results,
        ];
      };
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);
      await run.executor.execute(run.integration, run.context);
      assert.strictEqual(requests.length, 1);
      assert.match(
        run.queue.getState().steps[0]._runtime?.failureMessage ?? "",
        /changed since/
      );
      assert.strictEqual(
        run.queue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
    });

    test("a batch race rebuilds the winner's name, path, plan and D4c authorization", async () => {
      const run = await setupRun(
        [
          { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
          { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
        ],
        group(1)
      );
      await fs.writeFile(
        run.childPath,
        "name: loser\nworktree: true\nsteps:\n  - prompt: loser\n"
      );
      let groupChecks = 0;
      run.context.prepareSubWorkflowWorktreeChild = async () => {
        groupChecks++;
      };
      const record = run.snapshots.record.bind(run.snapshots);
      const winnerPath = path.join(tempRoot, "winner.ctrlyoke.yaml");
      run.snapshots.record = (root, parent, entries) =>
        record(
          root,
          parent,
          entries.map((entry) => ({
            ...entry,
            snapshot: {
              definition: {
                name: "winner",
                worktree: false,
                steps: [{ prompt: "winner" }],
              },
              sourcePath: winnerPath,
              sourceHash: "winner",
              loadedAt: 1,
            },
          }))
        );
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);
      await run.executor.execute(run.integration, run.context);
      assert.strictEqual(groupChecks, 1);
      assert.strictEqual(requests.length, 2);
      for (const request of requests) {
        assert.strictEqual(request.source.displayName, "winner");
        assert.strictEqual(sourcePathOf(request), winnerPath);
        assert.strictEqual(parsedPrompt(request), "winner");
        assert.strictEqual(
          request.source.definitionSeed?.wrapper.resolvedWorkflow?.definition
            .worktree,
          false
        );
        assert.strictEqual(
          request.parentExecution.prepareWorktreeChild,
          run.context.prepareSubWorkflowWorktreeChild
        );
      }
    });

    test("dispatch collision preflight uses the winning batch snapshot's worktree plan", async () => {
      const run = await setupRun(
        [
          { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
          { prompt: "quick" },
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: "child.ctrlyoke.yaml",
            onFail: "continue",
          },
        ],
        group(2)
      );
      run.context.dynamicQueueConfig.maxParallelSteps = 2;
      const firstLaunched = deferred();
      run.integration.onSend = async () => {
        await firstLaunched.promise;
        return { responseText: "quick" };
      };
      const record = run.snapshots.record.bind(run.snapshots);
      run.snapshots.record = (root, parent, entries) =>
        record(
          root,
          parent,
          entries.map((entry) => ({
            ...entry,
            snapshot: {
              ...entry.snapshot,
              definition: {
                ...entry.snapshot.definition,
                worktree: { mode: "named", branch: "refs/heads/shared" },
              },
            },
          }))
        );
      let finishFirst!: (result: SubWorkflowResult) => void;
      const firstDone = new Promise<SubWorkflowResult>((resolve) => {
        finishFirst = resolve;
      });
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = {
        launch: async (request) => {
          requests.push(request);
          firstLaunched.resolve();
          return fakeHandle(
            requests.length === 1 ? firstDone : completedResult()
          );
        },
      };
      // The first member holds its branch until the second has settled its
      // preflight refusal, making the reservation deterministic.
      run.context.releaseTargetResources = async (target) => {
        if (target.kind === FINAL_STEP_PHASES.QUEUE && target.stepIndex === 2) {
          finishFirst(await completedResult());
        }
      };
      await run.executor.execute(run.integration, run.context);
      assert.strictEqual(requests.length, 1);
      assert.match(
        run.queue.getState().steps[2]._runtime?.failureMessage ?? "",
        /use the same named worktree "shared"/
      );
      assert.strictEqual(
        run.queue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
    });

    test("a Continue after a failed group preflight prepares every child afresh", async () => {
      const missingPath = path.join(tempRoot, "missing-lane.ctrlyoke.yaml");
      const editedPath = await writeLane(
        "edited-lane.ctrlyoke.yaml",
        "steps:\n  - prompt: before the fix\n"
      );
      const run = await setupRun(
        [
          { prompt: "sibling" },
          { type: STEP_TYPES.WORKFLOW, workflow: missingPath },
          { type: STEP_TYPES.WORKFLOW, workflow: editedPath },
        ],
        group(2)
      );
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);
      // A group issue: the prompt member's harness is not ready, so the
      // group preflight throws after preparing both sub-workflow members.
      run.context.ensureHarnessReady = async () => "not installed";
      await assert.rejects(
        run.executor.execute(run.integration, run.context),
        /not ready: not installed/
      );
      assert.strictEqual(requests.length, 0);

      // The author installs the harness, creates the missing child and edits
      // the other, then continues.
      await writeLane(
        "missing-lane.ctrlyoke.yaml",
        "steps:\n  - prompt: created\n"
      );
      await writeLane(
        "edited-lane.ctrlyoke.yaml",
        "steps:\n  - prompt: after the fix\n"
      );
      run.context.ensureHarnessReady = undefined;
      await run.executor.execute(run.integration, run.context);

      const state = run.queue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(state.results)
      );
      const byPath = new Map(
        requests.map((request) => [sourcePathOf(request), request])
      );
      assert.strictEqual(parsedPrompt(byPath.get(missingPath)), "created");
      assert.strictEqual(parsedPrompt(byPath.get(editedPath)), "after the fix");
    });

    test("a member waiting for a slot launches the snapshot its group preflight read, not the file as edited since", async () => {
      // Every child creates a worktree, so the group's fan-out check covers
      // the members as they were prepared, and a run uses one definition.
      const laneContent = (prompt: string) =>
        `worktree:\n  mode: managed\nsteps:\n  - prompt: ${prompt}\n`;
      const lanePaths = await Promise.all(
        ["a", "b", "c"].map((name) =>
          writeLane(`${name}.ctrlyoke.yaml`, laneContent(name))
        )
      );
      const run = await setupRun(
        lanePaths.map((workflow) => ({ type: STEP_TYPES.WORKFLOW, workflow })),
        group(2)
      );
      // Width 2: the third member waits for a slot, long after the group
      // preflight parsed its file.
      run.context.dynamicQueueConfig.maxParallelSteps = 2;
      let groupChecks = 0;
      run.context.prepareSubWorkflowWorktreeChild = async () => {
        groupChecks += 1;
      };
      const requests: SubWorkflowLaunchRequest[] = [];
      let edited = false;
      run.context.subWorkflowHost = recordingHost(requests, () => {
        if (edited) return;
        edited = true;
        writeFileSync(lanePaths[2]!, laneContent("edited"));
      });

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(
        run.queue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(groupChecks, 1);
      const byPath = new Map(
        requests.map((request) => [sourcePathOf(request), request])
      );
      assert.strictEqual(parsedPrompt(byPath.get(lanePaths[2]!)), "c");
      // Every member relies on the group's one D4c check.
      for (const lanePath of lanePaths) {
        assert.strictEqual(
          byPath.get(lanePath)?.parentExecution.prepareWorktreeChild,
          undefined
        );
      }
    });

    test("a group at width 1 leaves the D4c check to each worktree member's launch", async () => {
      const run = await setupRun(
        [inlineLane("echo one", true), inlineLane("echo two", true)],
        group(1)
      );
      run.context.dynamicQueueConfig.maxParallelSteps = 1;
      let groupChecks = 0;
      run.context.prepareSubWorkflowWorktreeChild = async () => {
        groupChecks += 1;
      };
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests);

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(
        run.queue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      // Nothing checked before the first member; every lane is checked at
      // its own launch (the recording host never runs the check itself).
      assert.strictEqual(groupChecks, 0);
      assert.strictEqual(requests.length, 2);
      for (const request of requests) {
        assert.strictEqual(
          request.parentExecution.prepareWorktreeChild,
          run.context.prepareSubWorkflowWorktreeChild
        );
        assert.strictEqual(request.concurrent, false);
      }
    });

    test("lowering maxParallelSteps mid-group keeps every member concurrent", async () => {
      const run = await setupRun(
        [inlineLane("echo one", false), inlineLane("echo two", false)],
        group(1)
      );
      const requests: SubWorkflowLaunchRequest[] = [];
      run.context.subWorkflowHost = recordingHost(requests, () => {
        // The group already fanned out at width 6; a later member still runs
        // beside the one launching now.
        run.context.dynamicQueueConfig.maxParallelSteps = 1;
      });

      await run.executor.execute(run.integration, run.context);

      assert.deepStrictEqual(
        requests.map((request) => request.concurrent),
        [true, true]
      );
    });
  });

  suite("D6 reattach to the recorded child run", () => {
    const parentRunRef = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 26, 12));
    const parentRoot = {
      workflowKey: "parent-key" as WorkflowKey,
      runRef: parentRunRef,
    };
    /** The attempt a fresh launch publishes beside the recorded attempt 1. */
    const FRESH_ATTEMPT = 2;
    const histories: OutputHistoryManager[] = [];

    /**
     * Records every launch. A resumed launch returns the address it was asked
     * to continue; a fresh one publishes the next attempt under the parent
     * step's segment, as `WorkingFileManager.promoteChildRun` would.
     */
    class RecordingSubWorkflowHost implements SubWorkflowHost {
      readonly requests: SubWorkflowLaunchRequest[] = [];
      constructor(
        private readonly result: SubWorkflowResult = {
          status: PROMPT_TERMINAL_STATUS.COMPLETED,
        }
      ) {}
      async launch(
        request: SubWorkflowLaunchRequest
      ): Promise<SubWorkflowHandle> {
        this.requests.push(request);
        const target = WorkflowPaths.childLaunchTargetOf(request.parent);
        return {
          address:
            request.resumeChildRun ??
            WorkflowPaths.childAddressOf(parentRoot, [
              ...(target.parent.child ?? []),
              { segment: target.segment, attempt: FRESH_ATTEMPT },
            ]),
          done: Promise.resolve(this.result),
          pause: async () => undefined,
          cancelPause: async () => undefined,
          stop: async () => undefined,
        };
      }
    }

    teardown(async () => {
      for (const history of histories.splice(0)) {
        await history.flushPendingIndexRefresh();
      }
      await fs.rm(path.dirname(WorkflowPaths.runsRoot(tempRoot)), {
        recursive: true,
        force: true,
      });
    });

    /**
     * A parent run with a real timeline whose step (queue step 0, or pass 1
     * of the finalStep when `finalStep` is set) recorded attempt 1 of its
     * child (`childRun` / `childRunsByPass`).
     */
    async function setupRecordedRun(
      finalStep = false,
      /** What the step names now, when it was edited since the stop. */
      currentWorkflowPath: SubWorkflowStep["workflow"] = path.join(
        tempRoot,
        "child.ctrlyoke.yaml"
      ),
      /** `null`: the launch recorded no file (an inline step, say). */
      recordedWorkflowPath: string | null = path.join(
        tempRoot,
        "child.ctrlyoke.yaml"
      )
    ) {
      // A launch records the file it resolved beside the child's attempt.
      const record: ChildRunRecord = {
        attempt: 1,
        ...(recordedWorkflowPath === null
          ? {}
          : { resolvedWorkflowPath: recordedWorkflowPath }),
      };
      const run = await setupRun(
        finalStep
          ? []
          : [
              {
                type: STEP_TYPES.WORKFLOW,
                workflow: currentWorkflowPath,
                _runtime: { stepId: "step-1", childRun: record },
              },
            ]
      );
      const workflowStep = {
        type: STEP_TYPES.WORKFLOW,
        workflow: currentWorkflowPath,
        _runtime: { childRunsByPass: { 1: record } },
      } as NonNullable<PromptFile["finalStep"]>;
      if (finalStep) {
        run.queue.loadPrompts({ steps: [], finalStep: workflowStep });
      }
      const queueState = run.queue as unknown as {
        state: { workflowKey?: string; runRef?: string };
      };
      queueState.state.workflowKey = parentRoot.workflowKey;
      queueState.state.runRef = parentRunRef;
      const parentRunDir = WorkflowPaths.runDir(
        tempRoot,
        parentRoot.workflowKey,
        parentRunRef
      );
      await fs.mkdir(parentRunDir, { recursive: true });
      run.context.historyFilePath =
        await new TimelineRecorder().initializeRunAt(
          parentRunDir,
          parentRoot.workflowKey,
          1,
          Date.now(),
          EXECUTION_STATES.RUNNING
        );
      const history = new OutputHistoryManager(tempRoot);
      histories.push(history);
      run.context.outputHistoryManager = history;
      const stepId = run.queue.getState().steps[0]?._runtime?.stepId;
      const queueParent: SubWorkflowParentLink = {
        ...parentRoot,
        phase: FINAL_STEP_PHASES.QUEUE,
        stepId: stepId ?? "",
      };
      const recordedAddress = childRunAddressOf(
        finalStep
          ? (workflowStep._runtime as SubWorkflowRuntimeMetadata)
          : { stepId, childRun: record },
        parentRoot,
        finalStep ? 1 : undefined
      ) as ChildRunAddress;
      await writeTrustedRunFile(runAddressFilePath(tempRoot, parentRoot), {
        steps: run.queue.getState().steps,
        ...(finalStep ? { finalStep: workflowStep } : {}),
        definitionRevision: 1,
        _runtime: {
          currentIndex: 0,
          executionState: EXECUTION_STATES.RUNNING,
        },
      });
      // Every published attempt has a manifest, including self-contained runs.
      // A missing manifest is unreadable, never evidence of a file child.
      await new TimelineRecorder().initializeRunAt(
        WorkflowPaths.runAddressDir(tempRoot, recordedAddress),
        parentRoot.workflowKey,
        1,
        Date.now(),
        EXECUTION_STATES.STOPPED
      );
      return { ...run, history, queueParent, workflowStep, recordedAddress };
    }

    /**
     * Writes the recorded attempt as a joined child in `executionState`: the
     * root's wrapper gains the snapshot a file launch records, and the child
     * its `run.json` and a launch record built from that wrapper. `unreadable`
     * writes only the child's empty directory, with no `run.json`: an
     * unreadable child that is never continued (design §8).
     */
    async function writeChildRunFile(
      address: ChildRunAddress,
      executionState: (typeof EXECUTION_STATES)[keyof typeof EXECUTION_STATES],
      options: {
        runtime?: Record<string, unknown>;
        body?: WorkflowStep[];
        runtimeById?: Record<string, Record<string, unknown>>;
        unreadable?: boolean;
      } = {}
    ): Promise<void> {
      if (options.unreadable) {
        await fs.mkdir(WorkflowPaths.runAddressDir(tempRoot, address), {
          recursive: true,
        });
        return;
      }
      const rootPath = runAddressFilePath(tempRoot, parentRoot);
      const rootFile = JSON.parse(
        await fs.readFile(rootPath, "utf8")
      ) as WorkingFile;
      const final =
        parseChildRunSegment(address.child[0].segment)?.pass !== undefined;
      const authored = (
        final ? rootFile.finalStep : rootFile.steps?.[0]
      ) as SubWorkflowStep;
      const wrapper: SubWorkflowStep =
        typeof authored.workflow === "string"
          ? {
              ...authored,
              resolvedWorkflow: {
                definition: {
                  steps: options.body ?? [],
                  finalStep: { prompt: "final" },
                },
                sourcePath: authored.workflow,
                sourceHash: "a".repeat(64),
                loadedAt: 1,
              },
            }
          : authored;
      if (final) rootFile.finalStep = wrapper;
      else rootFile.steps![0] = wrapper;
      await writeTrustedRunFile(rootPath, rootFile);
      // The setup's manifest has no launch record; the fixture writes one.
      await fs.rm(WorkflowPaths.runAddressDir(tempRoot, address), {
        recursive: true,
        force: true,
      });
      await writeJoinedChildRunFixture({
        stateRoot: tempRoot,
        workflowKey: parentRoot.workflowKey,
        runRef: parentRunRef,
        child: address.child,
        wrapper,
        state: executionState,
        currentIndex: 0,
        runtime: options.runtime,
        runtimeById: options.runtimeById,
      });
    }

    function recordedChildRun(queue: PromptQueue): ChildRunRecord | undefined {
      const step = queue.getState().steps[0];
      return step && isSubWorkflowStep(step)
        ? step._runtime?.childRun
        : undefined;
    }

    async function settledEvents(historyFilePath: string) {
      return (await new TimelineRecorder().readEvents(historyFilePath)).filter(
        (event) => event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
      );
    }

    async function resetRuns(): Promise<void> {
      await fs.rm(WorkflowPaths.runsRoot(tempRoot), {
        recursive: true,
        force: true,
      });
    }

    /** What every launch from `setupRecordedRun`'s queue step must carry. */
    function assertFreshLaunchShape(
      request: SubWorkflowLaunchRequest | undefined,
      run: Awaited<ReturnType<typeof setupRecordedRun>>
    ): void {
      assert.ok(request);
      assert.deepStrictEqual(request.parent, run.queueParent);
      assert.strictEqual(request.source.kind, "file");
      assert.strictEqual(
        request.source.referenceBase.sourceDefinitionPath,
        run.childPath
      );
      assert.strictEqual(
        request.source.definitionSeed?.wrapper.resolvedWorkflow?.sourcePath,
        run.childPath
      );
      assert.strictEqual(request.stateRoot, tempRoot);
      assert.deepStrictEqual(
        {
          executionRoot: request.parentExecution.executionRoot,
          executionCheckoutRoot: request.parentExecution.executionCheckoutRoot,
        },
        { executionRoot: tempRoot, executionCheckoutRoot: tempRoot }
      );
      assert.deepStrictEqual(request.delegationChain, []);
      assert.deepStrictEqual(request.ancestorPaths, [
        run.context.currentPromptFilePath,
        run.childPath,
      ]);
    }

    test("a recorded COMPLETED attempt settles the step without a launch and records one settlement", async () => {
      for (const alreadyRecorded of [false, true]) {
        const run = await setupRecordedRun();
        const entry = run.recordedAddress.child[0];
        await writeChildRunFile(
          run.recordedAddress,
          EXECUTION_STATES.COMPLETED
        );
        if (alreadyRecorded) {
          await run.history.recordSubWorkflowSettled(
            run.context.historyFilePath,
            { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            0,
            0,
            {
              resolvedWorkflowPath: run.childPath,
              child: entry,
              outcome: { status: PROMPT_TERMINAL_STATUS.COMPLETED },
            }
          );
        }
        const host = new RecordingSubWorkflowHost();
        run.context.subWorkflowHost = host;

        await run.executor.execute(run.integration, run.context);

        assert.strictEqual(host.requests.length, 0);
        assert.strictEqual(
          run.queue.getState().results[0]?.status,
          STEP_STATUS.COMPLETED
        );
        assert.strictEqual(
          run.queue.getState().status,
          EXECUTION_STATES.COMPLETED
        );
        const settled = await settledEvents(run.context.historyFilePath);
        assert.strictEqual(
          settled.length,
          1,
          `alreadyRecorded=${alreadyRecorded}`
        );
        assert.deepStrictEqual(settled[0]?.payload.child, entry);
        assert.deepStrictEqual(recordedChildRun(run.queue)?.attempt, 1);
        await resetRuns();
      }
    });

    test("a recorded COMPLETED attempt's settlement carries the worktree and ran-with its run file records", async () => {
      const run = await setupRecordedRun();
      await writeChildRunFile(run.recordedAddress, EXECUTION_STATES.COMPLETED, {
        body: [{ prompt: "lane", _runtime: { stepId: "lane" } }],
        runtimeById: { lane: { harness: "claude-cli", model: "opus" } },
        runtime: {
          currentIndex: 1,
          worktree: {
            schemaVersion: 1,
            mode: WORKTREE_MODES.MANAGED,
            origin: "created",
            branchName: "ctrlyoke/lane/run-1",
            worktreePath: "/tmp/worktree",
            executionRoot: "/tmp/worktree",
            executionCheckoutRoot: "/tmp/worktree",
            sourceCheckoutRoot: "/tmp/source",
            namedWorkspaceRoots: [],
            baseCommit: "abc",
            finalBranchTip: "def",
            mergeOutcome: "merged",
            lifecycleOwner: "ctrlyoke",
            lifecycleState: "settled",
            directoryState: "removed",
            branchState: "present",
            updatedAt: 1,
          },
        },
      });
      // The real launcher, whose factory must never be asked for an
      // instance: a COMPLETED child is read, not relaunched.
      run.context.subWorkflowHost = new SubWorkflowLauncher(() => {
        throw new Error("a COMPLETED child must not be launched");
      });

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(
        run.queue.getState().results[0]?.status,
        STEP_STATUS.COMPLETED
      );
      const settled = await settledEvents(run.context.historyFilePath);
      assert.strictEqual(settled.length, 1);
      const payload = settled[0]!.payload as SubWorkflowOutput;
      assert.strictEqual(payload.stepCount, 1);
      assert.deepStrictEqual(payload.child, run.recordedAddress.child[0]);
      assert.strictEqual(payload.worktree?.branchName, "ctrlyoke/lane/run-1");
      assert.strictEqual(payload.worktree?.mergeOutcome, "merged");
      assert.deepStrictEqual(payload.ranWith, {
        harness: "claude-cli",
        model: "opus",
      });
    });

    test("a recorded STOPPED or ERROR attempt is continued with the same launch request a fresh launch gets", async () => {
      for (const state of [EXECUTION_STATES.STOPPED, EXECUTION_STATES.ERROR]) {
        const run = await setupRecordedRun();
        await writeChildRunFile(run.recordedAddress, state);
        const host = new RecordingSubWorkflowHost();
        run.context.subWorkflowHost = host;

        await run.executor.execute(run.integration, run.context);

        assert.strictEqual(host.requests.length, 1, state);
        const [request] = host.requests;
        assertFreshLaunchShape(request, run);
        // The same attempt, by path: no parent-link comparison any more.
        assert.deepStrictEqual(request?.resumeChildRun, run.recordedAddress);
        assert.deepStrictEqual(recordedChildRun(run.queue), {
          attempt: 1,
          resolvedWorkflowPath: run.childPath,
        });
        assert.strictEqual(
          run.queue.getState().results[0]?.status,
          STEP_STATUS.COMPLETED
        );
        await resetRuns();
      }
    });

    test("a recorded attempt that is missing or unreadable launches a new attempt", async () => {
      for (const variant of ["missing", "unreadable"] as const) {
        const run = await setupRecordedRun();
        if (variant === "unreadable") {
          const runFile = runAddressFilePath(tempRoot, run.recordedAddress);
          await fs.mkdir(path.dirname(runFile), { recursive: true });
          await fs.writeFile(runFile, "{ not json");
        }
        const host = new RecordingSubWorkflowHost();
        run.context.subWorkflowHost = host;

        await run.executor.execute(run.integration, run.context);

        assert.strictEqual(host.requests.length, 1, variant);
        const [request] = host.requests;
        assertFreshLaunchShape(request, run);
        assert.strictEqual(request?.resumeChildRun, undefined, variant);
        assert.strictEqual(
          recordedChildRun(run.queue)?.attempt,
          FRESH_ATTEMPT,
          variant
        );
        await resetRuns();
      }
    });

    test("a step whose runtime a rewind cleared launches a new attempt beside the old one", async () => {
      const run = await setupRecordedRun();
      await writeChildRunFile(run.recordedAddress, EXECUTION_STATES.STOPPED);
      // A rewind clears the step's `_runtime` (keeping only its identity),
      // so the record that named attempt 1 is gone.
      const step = run.queue.getState().steps[0];
      assert.ok(step && isSubWorkflowStep(step));
      step._runtime = { stepId: step._runtime?.stepId };
      const host = new RecordingSubWorkflowHost();
      run.context.subWorkflowHost = host;

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(host.requests.length, 1);
      assert.strictEqual(host.requests[0]?.resumeChildRun, undefined);
      assert.strictEqual(recordedChildRun(run.queue)?.attempt, FRESH_ATTEMPT);
      // Attempt 1 stays where it was.
      await fs.access(
        WorkflowPaths.childRunStatePath(tempRoot, run.recordedAddress)
      );
    });

    test("a file child whose step now names another file launches a new attempt instead of continuing the recorded one", async () => {
      const otherPath = path.join(tempRoot, "other.ctrlyoke.yaml");
      await fs.writeFile(otherPath, "name: other\nsteps:\n  - prompt: other\n");
      for (const state of [
        EXECUTION_STATES.STOPPED,
        EXECUTION_STATES.COMPLETED,
      ]) {
        const run = await setupRecordedRun(false, otherPath);
        await writeChildRunFile(run.recordedAddress, state);
        const host = new RecordingSubWorkflowHost();
        run.context.subWorkflowHost = host;

        await run.executor.execute(run.integration, run.context);

        assert.strictEqual(host.requests.length, 1, state);
        const [request] = host.requests;
        assert.strictEqual(request?.resumeChildRun, undefined, state);
        assert.strictEqual(request?.source.kind, "file", state);
        assert.strictEqual(
          request?.source.referenceBase.sourceDefinitionPath,
          otherPath,
          state
        );
        assert.deepStrictEqual(
          recordedChildRun(run.queue),
          { attempt: FRESH_ATTEMPT, resolvedWorkflowPath: otherPath },
          state
        );
        const step = run.queue.getState().steps[0];
        assert.ok(step && isSubWorkflowStep(step));
        assert.strictEqual(step._runtime?.resolvedWorkflowPath, otherPath);
        await resetRuns();
      }
    });

    test("a file child under a step since edited to an inline definition launches a new attempt", async () => {
      const run = await setupRecordedRun(false, { prompt: "inline now" });
      await writeChildRunFile(run.recordedAddress, EXECUTION_STATES.STOPPED);
      const host = new RecordingSubWorkflowHost();
      run.context.subWorkflowHost = host;

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(host.requests.length, 1);
      const [request] = host.requests;
      assert.strictEqual(request?.resumeChildRun, undefined);
      assert.strictEqual(request?.source.kind, "inline");
      // The inline launch records no file, so a later Continue reattaches.
      assert.deepStrictEqual(recordedChildRun(run.queue), {
        attempt: FRESH_ATTEMPT,
      });
      const step = run.queue.getState().steps[0];
      assert.ok(step && isSubWorkflowStep(step));
      assert.strictEqual(step._runtime?.resolvedWorkflowPath, undefined);
    });

    test("an unreadable inline child recorded with no resolved path launches a new attempt", async () => {
      const run = await setupRecordedRun(
        false,
        { prompt: "inline child" },
        null
      );
      await writeChildRunFile(run.recordedAddress, EXECUTION_STATES.STOPPED, {
        unreadable: true,
      });
      const host = new RecordingSubWorkflowHost();
      run.context.subWorkflowHost = host;

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(host.requests.length, 1);
      assert.strictEqual(host.requests[0]?.resumeChildRun, undefined);
      assert.strictEqual(recordedChildRun(run.queue)?.attempt, FRESH_ATTEMPT);
    });

    test("a file child recorded with no resolved path cannot be confirmed and launches a new attempt", async () => {
      const run = await setupRecordedRun(
        false,
        path.join(tempRoot, "child.ctrlyoke.yaml"),
        null
      );
      await writeChildRunFile(run.recordedAddress, EXECUTION_STATES.STOPPED);
      const host = new RecordingSubWorkflowHost();
      run.context.subWorkflowHost = host;

      await run.executor.execute(run.integration, run.context);

      assert.strictEqual(host.requests.length, 1);
      assert.strictEqual(host.requests[0]?.resumeChildRun, undefined);
    });

    test("a finalStep child reattaches only within its own pass and keeps the other passes' records", async () => {
      for (const loopIndex of [0, 1]) {
        const run = await setupRecordedRun(true);
        await writeChildRunFile(run.recordedAddress, EXECUTION_STATES.STOPPED);
        const host = new RecordingSubWorkflowHost();
        run.context.subWorkflowHost = host;
        const dispatch = run.executor as unknown as {
          executeTargetContract: (
            target: { kind: string; loopIndex: number },
            step: NonNullable<PromptFile["finalStep"]>,
            context: WorkflowExecutionContext
          ) => Promise<boolean>;
        };

        await dispatch.executeTargetContract(
          { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
          run.workflowStep,
          run.context
        );

        assert.strictEqual(host.requests.length, 1);
        assert.deepStrictEqual(host.requests[0]?.parent, {
          ...parentRoot,
          phase: FINAL_STEP_PHASES.FINAL_STEP,
          loopIndex,
        });
        assert.deepStrictEqual(
          host.requests[0]?.resumeChildRun,
          loopIndex === 0 ? run.recordedAddress : undefined,
          `loopIndex=${loopIndex}`
        );
        const recorded = (
          run.queue.getWorkflowFile().finalStep as
            { _runtime?: SubWorkflowRuntimeMetadata } | undefined
        )?._runtime?.childRunsByPass;
        assert.deepStrictEqual(
          recorded,
          loopIndex === 0
            ? { 1: { attempt: 1, resolvedWorkflowPath: run.childPath } }
            : {
                1: { attempt: 1, resolvedWorkflowPath: run.childPath },
                2: {
                  attempt: FRESH_ATTEMPT,
                  resolvedWorkflowPath: run.childPath,
                },
              },
          `loopIndex=${loopIndex}`
        );
        await resetRuns();
      }
    });
  });
});

suite("WorkflowExecutor workspace snapshot capture", () => {
  class UnavailableSnapshotService extends WorkspaceSnapshotService {
    captureCount = 0;

    override async selectStrategy(): Promise<"filesystem"> {
      return SNAPSHOT_STRATEGIES.FILESYSTEM;
    }

    override async captureWorkspaceState(): Promise<RawWorkspaceState> {
      this.captureCount += 1;
      throw new SnapshotUnavailableError(
        SNAPSHOT_UNAVAILABLE_REASONS.FILE_COUNT,
        "filesystem walk hit its file-count limit"
      );
    }
  }

  class BlockingSnapshotService extends WorkspaceSnapshotService {
    readonly started = deferred();
    receivedSignal: AbortSignal | undefined;

    override async selectStrategy(): Promise<"filesystem"> {
      return SNAPSHOT_STRATEGIES.FILESYSTEM;
    }

    override captureWorkspaceState(
      _executionRoot: string,
      _strategy: "git" | "filesystem",
      _namedRoots?: unknown,
      options: SnapshotCaptureOptions = {}
    ): Promise<RawWorkspaceState> {
      this.receivedSignal = options.signal;
      this.started.resolve();
      return new Promise<RawWorkspaceState>((_resolve, reject) => {
        options.signal?.addEventListener(
          "abort",
          () =>
            reject(
              new SnapshotUnavailableError(
                SNAPSHOT_UNAVAILABLE_REASONS.ABORTED,
                "stopped"
              )
            ),
          { once: true }
        );
      });
    }
  }

  test("runs the step without a snapshot when the before-state is unavailable", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({ steps: [{ prompt: "one" }] });
    const context = makeContext(integration);
    const snapshotService = new UnavailableSnapshotService();
    const captured: WorkspaceSnapshot[] = [];
    context.snapshotService = snapshotService;
    context.onSnapshotCaptured = (_target, snapshot) => {
      captured.push(snapshot);
    };

    await makeExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(integration.sentPrompts, ["one"]);
    assert.strictEqual(
      queue.getState().results[0].status,
      STEP_STATUS.COMPLETED
    );
    // No before-state, so no after-state walk and no snapshot.
    assert.strictEqual(snapshotService.captureCount, 1);
    assert.deepStrictEqual(captured, []);
  });

  test("stopping the run aborts an in-flight before-state capture", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({ steps: [{ prompt: "one" }] });
    const context = makeContext(integration);
    const snapshotService = new BlockingSnapshotService();
    context.snapshotService = snapshotService;

    const execution = makeExecutor(queue).execute(integration, context);
    await snapshotService.started.promise;
    assert.strictEqual(snapshotService.receivedSignal?.aborted, false);

    queue.getRuntimeStateMachine().requestStop();
    await execution;

    assert.strictEqual(snapshotService.receivedSignal?.aborted, true);
  });
});

suite("WorkflowExecutor variable substitution of inherited fields", () => {
  const PASSING_EVALUATION = {
    passed: true,
    actual: "0",
    errored: false,
    stdout: "0",
    stderr: "",
    result: "0",
    duration: 1,
  } as const;

  /** Run `workflow` and return the properties each prompt dispatched with. */
  async function runCapturingProperties(
    workflow: Parameters<PromptQueue["loadPrompts"]>[0],
    overlay?: Parameters<typeof configService.setCliOverlay>[0]
  ): Promise<{ queue: PromptQueue; dispatched: ResolvedProperties[] }> {
    const queue = new PromptQueue();
    queue.loadPrompts(workflow);
    const integration = new MockHarnessIntegration(undefined, false);
    const context = makeContext(integration);
    const dispatched: ResolvedProperties[] = [];
    context.getIntegrationForPrompt = (_prompt, properties) => {
      dispatched.push(properties);
      return integration;
    };
    if (overlay) configService.setCliOverlay(overlay);
    try {
      await makeExecutor(
        queue,
        new FixedEvaluationEvaluator(new MockPlatform(), PASSING_EVALUATION)
      ).execute(integration, context);
    } finally {
      if (overlay) configService.setCliOverlay({});
    }
    return { queue, dispatched };
  }

  test("workflow-level executionMode placeholder dispatches the typed value", async () => {
    const { queue, dispatched } = await runCapturingProperties({
      executionMode: "{{mode}}" as never,
      vars: { mode: EXECUTION_MODES.HEADLESS },
      steps: [{ prompt: "one" }],
    });
    assert.strictEqual(dispatched[0]?.executionMode, EXECUTION_MODES.HEADLESS);
    assert.strictEqual(
      executionRuntime(queue.getState().steps[0])?.executionMode,
      EXECUTION_MODES.HEADLESS
    );
    assert.strictEqual(queue.getWorkflowFile().executionMode, "{{mode}}");
  });

  test("workflow-level errorBehavior.maxRetries placeholder is coerced to a number", async () => {
    const { dispatched } = await runCapturingProperties({
      errorBehavior: { onError: "retry", maxRetries: "{{n}}" as never },
      vars: { n: "2" },
      steps: [{ prompt: "one" }],
    });
    assert.deepStrictEqual(dispatched[0]?.errorBehavior, {
      onError: "retry",
      maxRetries: 2,
    });
  });

  test("workflow-level endCondition.onFail placeholder reaches the dispatched step", async () => {
    const { queue, dispatched } = await runCapturingProperties({
      endCondition: {
        script: "node -e 0",
        onFail: "{{f}}" as never,
      },
      vars: { f: "continue" },
      steps: [{ prompt: "one" }],
    });
    assert.strictEqual(dispatched[0]?.endCondition?.onFail, "continue");
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("a settings defaults placeholder is substituted with the workflow's vars", async () => {
    const { dispatched } = await runCapturingProperties(
      {
        vars: { mode: EXECUTION_MODES.HEADLESS },
        steps: [{ prompt: "one" }],
      },
      { defaults: { executionMode: "{{mode}}" as never } }
    );
    assert.strictEqual(dispatched[0]?.executionMode, EXECUTION_MODES.HEADLESS);
  });

  test("a workflow-level value placeholder with an invalid value fails before dispatch", async () => {
    const { queue, dispatched } = await runCapturingProperties({
      executionMode: "{{mode}}" as never,
      vars: { mode: "sideways" },
      steps: [{ prompt: "one" }],
    });
    assert.deepStrictEqual(dispatched, []);
    const result = queue.getState().results[0];
    assert.strictEqual(result?.status, STEP_STATUS.FAILED);
    assert.strictEqual(
      result?.error,
      'Variable substitution: executionMode: variable "mode" is "sideways", expected one of "interactive", "headless".'
    );
  });

  test("_runtime never records a placeholder for any policy value field", async () => {
    const vars = {
      h: HARNESS_IDS.CLAUDE_CLI,
      max: "20",
      on: "true",
      mode: EXECUTION_MODES.HEADLESS,
      resume: "false",
      detail: "summary",
      onError: "stopWorkflow",
      n: "1",
      delay: "1",
      timeout: "30",
      src: "exitCode",
      op: "eq",
      icase: "false",
      prePass: "continue",
      preFail: "skipPrompt",
      endPass: "continue",
      endFail: "stopWorkflow",
      scriptPass: "continue",
      scriptFail: "stopWorkflow",
    };
    const condition = {
      script: "node -e 0",
      timeoutSec: "{{timeout}}",
      compareSource: "{{src}}",
      operator: "{{op}}",
      ignoreCase: "{{icase}}",
    };
    const errorBehavior = {
      onError: "{{onError}}",
      maxRetries: "{{n}}",
      retryDelaySec: "{{delay}}",
    };
    const promptStep = {
      prompt: "one",
      harness: "{{h}}",
      enabled: "{{on}}",
      executionMode: "{{mode}}",
      timeoutSec: "{{timeout}}",
      errorBehavior,
    };
    const scriptStep = {
      type: "script",
      script: "node -e 0",
      enabled: "{{on}}",
      executionMode: "{{mode}}",
      timeoutSec: "{{timeout}}",
      compareSource: "{{src}}",
      operator: "{{op}}",
      ignoreCase: "{{icase}}",
      onPass: "{{scriptPass}}",
      onFail: "{{scriptFail}}",
      errorBehavior,
    };
    const workflow = {
      harness: "{{h}}",
      maxSteps: "{{max}}",
      executionMode: "{{mode}}",
      resumeSession: "{{resume}}",
      priorContextDetail: "{{detail}}",
      errorBehavior,
      preCondition: {
        ...condition,
        onPass: "{{prePass}}",
        onFail: "{{preFail}}",
      },
      endCondition: {
        ...condition,
        maxRetries: "{{n}}",
        onPass: "{{endPass}}",
        onFail: "{{endFail}}",
      },
      vars,
      steps: [promptStep, scriptStep],
      finalStep: { prompt: "final", harness: "{{h}}" },
    };

    // Every value entry of the policy table has a placeholder in the fixture,
    // so a value field added later is covered here too.
    const readPath = (node: unknown, path: readonly string[]): unknown =>
      path.reduce<unknown>(
        (value, key) =>
          value && typeof value === "object"
            ? (value as Record<string, unknown>)[key]
            : undefined,
        node
      );
    const holders: Record<string, readonly unknown[]> = {
      [VAR_SUBSTITUTION_VIEWS.WORKFLOW]: [workflow],
      [VAR_SUBSTITUTION_VIEWS.RESOLVED_PROPERTIES]: [workflow],
      [VAR_SUBSTITUTION_VIEWS.STEP]: [promptStep, scriptStep],
    };
    for (const [field, entry] of Object.entries(VAR_SUBSTITUTION_POLICY)) {
      if (entry.kind !== VAR_SUBSTITUTION_KINDS.VALUE) continue;
      assert.ok(
        (holders[entry.view] ?? []).some((holder) =>
          /^\{\{\w+\}\}$/.test(String(readPath(holder, entry.path)))
        ),
        `fixture has no placeholder for ${field}`
      );
    }

    const { queue, dispatched } = await runCapturingProperties(
      workflow as unknown as Parameters<PromptQueue["loadPrompts"]>[0]
    );

    assert.strictEqual(dispatched.length, 2, "prompt step and finalStep ran");
    assert.strictEqual(dispatched[0]?.harness, HARNESS_IDS.CLAUDE_CLI);
    assert.strictEqual(dispatched[0]?.resumeSession, false);
    assert.strictEqual(dispatched[0]?.priorContextDetail, "summary");
    assert.strictEqual(dispatched[0]?.endCondition?.maxRetries, 1);
    assert.strictEqual(dispatched[0]?.preCondition?.ignoreCase, false);
    const state = queue.getState();
    assert.strictEqual(state.results[1]?.status, STEP_STATUS.COMPLETED);
    const runtimes = [
      ...state.steps.map((step) => step._runtime),
      queue.getWorkflowFile().finalStep?._runtime,
      queue.getFinalStepRuntime(),
    ];
    assert.strictEqual(
      executionRuntime(state.steps[0])?.harness,
      HARNESS_IDS.CLAUDE_CLI
    );
    assert.strictEqual(
      executionRuntime(state.steps[1])?.executionMode,
      EXECUTION_MODES.HEADLESS
    );
    for (const runtime of runtimes)
      assert.ok(
        !JSON.stringify(runtime ?? {}).includes("{{"),
        `_runtime records a placeholder: ${JSON.stringify(runtime)}`
      );
    // The authored definition keeps its placeholders.
    assert.strictEqual(queue.getWorkflowFile().harness, "{{h}}");
    assert.strictEqual(queue.getState().steps[0]?.enabled, "{{on}}");
  });
});

suite("WorkflowExecutor run-start view", () => {
  test("consumes the supplied run-start view instead of re-resolving run-start fields", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: "{{h}}" as never,
      vars: { h: HARNESS_IDS.CLAUDE_CLI },
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const context = makeContext(integration);
    // Built from other vars, as a continue with changed --var values does.
    context.runStartView = RunStartView.resolve(
      queue.getWorkflowFile(),
      undefined,
      {
        h: HARNESS_IDS.CODEX_CLI,
      }
    );
    const harnesses: string[] = [];
    context.getIntegrationForPrompt = (_prompt, properties) => {
      harnesses.push(properties.harness);
      return integration;
    };

    await makeExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(harnesses, [
      HARNESS_IDS.CODEX_CLI,
      HARNESS_IDS.CODEX_CLI,
    ]);
    assert.strictEqual(queue.getWorkflowFile().harness, "{{h}}");
  });

  test("a re-run with changed vars re-resolves; the definition keeps its placeholder", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      vars: { h: HARNESS_IDS.CLAUDE_CLI },
      steps: [{ prompt: "one", harness: "{{h}}" as never }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const run = async (): Promise<string | undefined> => {
      const context = makeContext(integration);
      context.runStartView = RunStartView.resolve(queue.getWorkflowFile());
      let harness: string | undefined;
      context.getIntegrationForPrompt = (_prompt, properties) => {
        harness = properties.harness;
        return integration;
      };
      await makeExecutor(queue).execute(integration, context);
      return harness;
    };

    assert.strictEqual(await run(), HARNESS_IDS.CLAUDE_CLI);
    assert.strictEqual(
      (queue.getState().steps[0] as PromptStep).harness,
      "{{h}}"
    );

    await queue.restart();
    queue.getWorkflowFile().vars = { h: HARNESS_IDS.CODEX_CLI };
    assert.strictEqual(await run(), HARNESS_IDS.CODEX_CLI);
    assert.strictEqual(
      (queue.getState().steps[0] as PromptStep).harness,
      "{{h}}"
    );
    assert.strictEqual(
      executionRuntime(queue.getState().steps[0])?.harness,
      HARNESS_IDS.CODEX_CLI
    );
  });
});

suite("WorkflowExecutor dispatch substitution failures", () => {
  /** Counts every condition/script evaluation; each one would spawn a process. */
  class CountingEvaluator extends EndConditionEvaluator {
    calls = 0;

    override async evaluateCondition(
      _condition: ScriptProperties
    ): Promise<EvaluationResult> {
      this.calls += 1;
      return makeEvaluationResult();
    }
  }

  interface FailureRun {
    readonly queue: PromptQueue;
    readonly integration: MockHarnessIntegration;
    readonly evaluator: CountingEvaluator;
    readonly messages: Array<{ stepIndex: number; message: string }>;
  }

  async function run(
    workflow: Parameters<PromptQueue["loadPrompts"]>[0]
  ): Promise<FailureRun> {
    const queue = new PromptQueue();
    queue.loadPrompts(workflow);
    const integration = new MockHarnessIntegration(undefined, false);
    const context = makeContext(integration);
    const messages: FailureRun["messages"] = [];
    context.onStatusMessage = (stepIndex, message) =>
      messages.push({ stepIndex, message });
    const evaluator = new CountingEvaluator(new MockPlatform());
    await makeExecutor(queue, evaluator).execute(integration, context);
    return { queue, integration, evaluator, messages };
  }

  const TIMEOUT_FAILURE =
    'steps[0].timeoutSec: variable "timeout" is "soon", expected';

  test("a bad timeoutSec var with onError: continue fails the step without launching and moves on", async () => {
    const { queue, integration, evaluator, messages } = await run({
      vars: { timeout: "soon" },
      steps: [
        {
          prompt: "one",
          timeoutSec: "{{timeout}}",
          errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
          preCondition: { script: "node -e 0" },
          hooks: [{ event: "Stop", command: "node -e 0" }],
        } as never,
        { prompt: "two" },
      ],
    });

    assert.deepStrictEqual(integration.sentPrompts, ["two"]);
    assert.strictEqual(evaluator.calls, 0, "no pre-condition script ran");
    const state = queue.getState();
    assert.strictEqual(state.results[0]?.status, STEP_STATUS.FAILED);
    assert.ok(
      state.results[0]?.error?.startsWith(
        `Variable substitution: ${TIMEOUT_FAILURE}`
      ),
      String(state.results[0]?.error)
    );
    assert.strictEqual(state.steps[0]?._runtime?.terminalFailure, false);
    assert.strictEqual(state.results[1]?.status, STEP_STATUS.COMPLETED);
    assert.strictEqual(state.status, EXECUTION_STATES.COMPLETED);
    assert.ok(
      messages.some(
        ({ stepIndex, message }) =>
          stepIndex === 0 &&
          message.includes(TIMEOUT_FAILURE) &&
          message.endsWith("→ continue")
      ),
      JSON.stringify(messages)
    );
  });

  test("onError: retry retries up to maxRetries, then fails the workflow", async () => {
    const { queue, integration, evaluator, messages } = await run({
      vars: { timeout: "soon" },
      steps: [
        {
          prompt: "one",
          timeoutSec: "{{timeout}}",
          errorBehavior: { onError: CONDITION_ACTIONS.RETRY, maxRetries: 2 },
        } as never,
        { prompt: "two" },
      ],
    });

    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.strictEqual(evaluator.calls, 0);
    assert.deepStrictEqual(
      messages
        .filter(({ message }) => message.includes(TIMEOUT_FAILURE))
        .map(({ message }) => message.slice(message.lastIndexOf("→ "))),
      ["→ retry 1 of 2", "→ retry 2 of 2", "→ stopWorkflow"]
    );
    const state = queue.getState();
    assert.strictEqual(state.results[0]?.status, STEP_STATUS.FAILED);
    assert.strictEqual(state.results[1]?.status, STEP_STATUS.PENDING);
    assert.notStrictEqual(state.status, EXECUTION_STATES.COMPLETED);
  });

  test("a bad errorBehavior.maxRetries var falls back to the workflow-level policy", async () => {
    const { queue, integration, messages } = await run({
      vars: { n: "many" },
      errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
      steps: [
        {
          prompt: "one",
          errorBehavior: {
            onError: CONDITION_ACTIONS.RETRY,
            maxRetries: "{{n}}" as never,
          },
        },
        { prompt: "two" },
      ],
    });

    assert.deepStrictEqual(integration.sentPrompts, ["two"]);
    const failure = messages.filter(({ message }) =>
      message.includes(
        'steps[0].errorBehavior.maxRetries: variable "n" is "many"'
      )
    );
    assert.strictEqual(failure.length, 1, JSON.stringify(messages));
    assert.ok(failure[0]!.message.endsWith("→ continue"));
    assert.strictEqual(queue.getState().results[0]?.status, STEP_STATUS.FAILED);
    assert.strictEqual(
      queue.getState().results[1]?.status,
      STEP_STATUS.COMPLETED
    );
  });

  test("an errorBehavior that cannot be resolved at any level uses the built-in stop", async () => {
    const { queue, integration, messages } = await run({
      vars: { n: "many" },
      errorBehavior: {
        onError: CONDITION_ACTIONS.CONTINUE,
        maxRetries: "{{n}}" as never,
      },
      steps: [{ prompt: "one" }, { prompt: "two" }],
    });

    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.ok(
      messages.some(({ message }) => message.endsWith("→ stopWorkflow")),
      JSON.stringify(messages)
    );
    assert.strictEqual(queue.getState().results[0]?.status, STEP_STATUS.FAILED);
    assert.strictEqual(
      queue.getState().results[1]?.status,
      STEP_STATUS.PENDING
    );
  });

  test("a script step with a bad onPass var never spawns its script", async () => {
    const { queue, evaluator, integration, messages } = await run({
      vars: { pass: "sideways" },
      steps: [
        {
          type: "script",
          script: "node -e 0",
          onPass: "{{pass}}",
          errorBehavior: { onError: CONDITION_ACTIONS.RETRY, maxRetries: 1 },
        } as never,
        { prompt: "two" },
      ],
    });

    assert.strictEqual(evaluator.calls, 0, "the script never ran");
    assert.deepStrictEqual(integration.sentPrompts, []);
    const failures = messages.filter(({ message }) =>
      message.includes('steps[0].onPass: variable "pass" is "sideways"')
    );
    assert.deepStrictEqual(
      failures.map(({ message }) => message.slice(message.lastIndexOf("→ "))),
      ["→ retry 1 of 1", "→ stopWorkflow"]
    );
    assert.strictEqual(queue.getState().results[0]?.status, STEP_STATUS.FAILED);
  });

  test("a bad finalStep var fails the final step without launching", async () => {
    const { queue, integration } = await run({
      vars: { mode: "sideways" },
      steps: [{ prompt: "one" }],
      finalStep: { prompt: "final", executionMode: "{{mode}}" as never },
    });

    assert.deepStrictEqual(integration.sentPrompts, ["one"]);
    assert.strictEqual(queue.getFinalStepRuntime()?.status, STEP_STATUS.FAILED);
    assert.ok(
      queue
        .getFinalStepRuntime()
        ?.failureMessage?.includes(
          'finalStep.executionMode: variable "mode" is "sideways"'
        ),
      String(queue.getFinalStepRuntime()?.failureMessage)
    );
  });

  test("a parallel member's bad var fails that member alone under its errorBehavior", async () => {
    const queue = new PromptQueue();
    const failing = new MockHarnessIntegration(undefined, false);
    const sibling = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({
      vars: { mode: "sideways" },
      steps: [
        {
          prompt: "bad-member",
          executionMode: "{{mode}}" as never,
          errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
        },
        { prompt: "sibling" },
      ],
      parallelGroups: [
        { id: "group", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });
    const context = makeParallelContext(
      new Map([
        [0, failing],
        [1, sibling],
      ])
    );
    await makeExecutor(queue).execute(failing, context);

    assert.deepStrictEqual(failing.sentPrompts, []);
    assert.deepStrictEqual(sibling.sentPrompts, ["sibling"]);
    const state = queue.getState();
    assert.deepStrictEqual(
      state.results.map((result) => result.status),
      [STEP_STATUS.FAILED, STEP_STATUS.COMPLETED]
    );
    assert.ok(
      state.results[0]?.error?.includes(
        'steps[0].executionMode: variable "mode" is "sideways"'
      ),
      String(state.results[0]?.error)
    );
    assert.strictEqual(state.status, EXECUTION_STATES.COMPLETED);
  });
});

suite("WorkflowExecutor usage guard", () => {
  const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
  const RESET_AT = NOW + 2 * 60 * 60 * 1000;

  class ClockedWorkflowExecutor extends WorkflowExecutor {
    constructor(
      queue: PromptQueue,
      evaluator: EndConditionEvaluator = new EndConditionEvaluator(
        new MockPlatform()
      )
    ) {
      const platform = new MockPlatform();
      super(
        queue,
        new EndConditionHandler(
          evaluator,
          queue,
          new StatusMessageReporter(
            () => undefined,
            () => undefined
          )
        ),
        evaluator,
        platform,
        undefined,
        { getDecision: () => "allow" }
      );
    }

    protected override usageGuardNow(): number {
      return NOW;
    }

    protected override usageGuardModelIds(
      harnessId: HarnessId
    ): readonly string[] {
      return FALLBACK_MODELS[harnessId] ?? [];
    }
  }

  const FALLBACK_MODELS: Partial<Record<HarnessId, readonly string[]>> = {
    [HARNESS_IDS.COPILOT_CLI]: ["claude-sonnet-5.5", "claude-opus-5.5"],
    [HARNESS_IDS.CODEX_CLI]: ["gpt-6.2-sol"],
  };

  /** Records the harness and model of every integration the executor selects. */
  function recordSelections(
    context: WorkflowExecutionContext
  ): Array<[number | undefined, HarnessId, string | undefined]> {
    const selections: Array<
      [number | undefined, HarnessId, string | undefined]
    > = [];
    const select = context.getIntegrationForPrompt;
    context.getIntegrationForPrompt = (prompt, properties, target, session) => {
      selections.push([
        target?.kind === FINAL_STEP_PHASES.QUEUE ? target.stepIndex : undefined,
        properties.harness,
        properties.model,
      ]);
      return select(prompt, properties, target, session);
    };
    return selections;
  }

  function quota(
    harnessId: HarnessId,
    percentUsed: number,
    overrides: Partial<HarnessQuotaSnapshot> = {},
    windowOverrides: Pick<HarnessUsageWindow, "resetAt"> = {}
  ): HarnessQuotaSnapshot {
    return {
      harnessId,
      source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
      fetchedAt: NOW - 60_000,
      staleAfterMs: 60 * 60 * 1000,
      windows: [
        {
          id: "five_hour",
          kind: HARNESS_USAGE_WINDOW_KINDS.ROLLING,
          label: "5-hour",
          percentUsed,
          resetAt: RESET_AT,
          unit: HARNESS_USAGE_UNITS.PERCENT,
          confidence: HARNESS_USAGE_CONFIDENCE.EXACT,
          ...windowOverrides,
        },
      ],
      ...overrides,
    };
  }

  /** A context whose quota reader answers from `quotas` and records each read. */
  function guardedContext(
    integration: MockHarnessIntegration,
    quotas: Map<HarnessId, HarnessQuotaSnapshot | undefined>,
    reads: HarnessId[] = [],
    base: WorkflowExecutionContext = makeContext(integration)
  ): WorkflowExecutionContext {
    base.readHarnessQuota = async (harnessId) => {
      reads.push(harnessId);
      return quotas.get(harnessId);
    };
    return base;
  }

  function pauseReason(queue: PromptQueue) {
    return queue.getRuntimeStateMachine().getSnapshot().pauseReason;
  }

  setup(() => {
    configService.setCliOverlay({ usageTracking: { enabled: true } });
  });

  teardown(() => {
    configService.setCliOverlay({});
  });

  test("pauses before a sequential step over the threshold and leaves it pending", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [{ prompt: "first" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const quotas = new Map([
      [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 93)],
    ]);
    const context = guardedContext(integration, quotas);

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    const state = queue.getState();
    assert.strictEqual(state.status, EXECUTION_STATES.PAUSED);
    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.strictEqual(state.currentIndex, 0);
    assert.strictEqual(state.results[0]?.status, STEP_STATUS.PENDING);
    assert.strictEqual(state.steps[0]?._runtime?.startedAt, undefined);
    const reason = pauseReason(queue);
    assert.ok(reason);
    assert.strictEqual(reason.code, PAUSE_REASON_CODES.USAGE_GUARD);
    assert.strictEqual(reason.harnessId, HARNESS_IDS.CLAUDE_CLI);
    assert.strictEqual(reason.windowLabel, "5-hour");
    assert.strictEqual(reason.percentUsed, 93);
    assert.strictEqual(reason.threshold, 90);
    assert.strictEqual(reason.resetAt, RESET_AT);
    assert.strictEqual(reason.resumeAt, RESET_AT + 60_000);
    assert.match(reason.message, /Claude Code's 5-hour window is 93% used/);

    // Resuming once the window has room dispatches the same step.
    quotas.set(HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 10));
    await resumeQueueExecution(queue);
    assert.strictEqual(pauseReason(queue), undefined);
    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(integration.sentPrompts, ["first"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("skips an overridden harness but still pauses for another one", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [
        { prompt: "on claude" },
        { prompt: "on codex", harness: HARNESS_IDS.CODEX_CLI },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const overrideChecks: Array<[HarnessId, number]> = [];
    const context = guardedContext(
      integration,
      new Map([
        [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 99)],
        [HARNESS_IDS.CODEX_CLI, quota(HARNESS_IDS.CODEX_CLI, 99)],
      ])
    );
    context.isUsageGuardOverridden = (harnessId, now) => {
      overrideChecks.push([harnessId, now]);
      return harnessId === HARNESS_IDS.CLAUDE_CLI;
    };

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(integration.sentPrompts, ["on claude"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    assert.strictEqual(pauseReason(queue)?.harnessId, HARNESS_IDS.CODEX_CLI);
    assert.ok(overrideChecks.every(([, now]) => now === NOW));
  });

  test("an override that no longer applies does not skip the guard", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [{ prompt: "first" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const context = guardedContext(
      integration,
      new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 99)]])
    );
    context.isUsageGuardOverridden = () => false;

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
  });

  test("pauses only at the step whose harness is over the threshold", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [
        { prompt: "on claude" },
        { prompt: "on codex", harness: HARNESS_IDS.CODEX_CLI },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const context = guardedContext(
      integration,
      new Map([
        [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 50)],
        [HARNESS_IDS.CODEX_CLI, quota(HARNESS_IDS.CODEX_CLI, 95)],
      ])
    );

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(integration.sentPrompts, ["on claude"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    assert.strictEqual(queue.getState().currentIndex, 1);
    assert.strictEqual(pauseReason(queue)?.harnessId, HARNESS_IDS.CODEX_CLI);
  });

  test("records no resumeAt without a reset time or with resumeAtReset false", async () => {
    for (const { guard, windowOverrides, expectMessage } of [
      {
        guard: { pauseAtPercentUsed: 80 },
        windowOverrides: { resetAt: undefined },
        expectMessage: /won't resume on its own/,
      },
      {
        guard: { pauseAtPercentUsed: 80, resumeAtReset: false },
        windowOverrides: {},
        expectMessage: /resets at/,
      },
    ]) {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CLAUDE_CLI,
        usageGuard: guard,
        steps: [{ prompt: "first" }],
      });
      const integration = new MockHarnessIntegration(undefined, false);
      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        guardedContext(
          integration,
          new Map([
            [
              HARNESS_IDS.CLAUDE_CLI,
              quota(HARNESS_IDS.CLAUDE_CLI, 85, {}, windowOverrides),
            ],
          ])
        )
      );
      const reason = pauseReason(queue);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(reason?.resumeAt, undefined);
      assert.match(reason?.message ?? "", expectMessage);
    }
  });

  test("does not pause below the threshold", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [{ prompt: "first" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const reads: HarnessId[] = [];
    await new ClockedWorkflowExecutor(queue).execute(
      integration,
      guardedContext(
        integration,
        new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 89)]]),
        reads
      )
    );

    assert.deepStrictEqual(reads, [HARNESS_IDS.CLAUDE_CLI]);
    assert.deepStrictEqual(integration.sentPrompts, ["first"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("fails open on stale, missing or unreadable quota", async () => {
    const readers: Array<WorkflowExecutionContext["readHarnessQuota"]> = [
      async () =>
        quota(HARNESS_IDS.CLAUDE_CLI, 99, { fetchedAt: NOW - 2 * 3_600_000 }),
      async () =>
        quota(HARNESS_IDS.CLAUDE_CLI, 99, {}, { resetAt: NOW - 1_000 }),
      async () => undefined,
      async () => {
        throw new Error("snapshot file unreadable");
      },
    ];
    for (const readHarnessQuota of readers) {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CLAUDE_CLI,
        usageGuard: { pauseAtPercentUsed: 90 },
        steps: [{ prompt: "first" }],
      });
      const integration = new MockHarnessIntegration(undefined, false);
      const context = makeContext(integration);
      context.readHarnessQuota = readHarnessQuota;

      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, ["first"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    }
  });

  test("does nothing when usage tracking is off", async () => {
    configService.setCliOverlay({ usageTracking: { enabled: false } });
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [{ prompt: "first" }, { prompt: "second" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const reads: HarnessId[] = [];
    const warnings: string[] = [];
    const originalWarn = Log.warn;
    Log.warn = (message: string) => {
      warnings.push(message);
    };
    try {
      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        guardedContext(
          integration,
          new Map([
            [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 99)],
          ]),
          reads
        )
      );
    } finally {
      Log.warn = originalWarn;
    }

    assert.deepStrictEqual(reads, []);
    assert.deepStrictEqual(integration.sentPrompts, ["first", "second"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(
      warnings.filter((message) => message.includes("usageTracking.enabled"))
        .length,
      1
    );
  });

  test("does not repeat the tracking-disabled notice on resume", async () => {
    configService.setCliOverlay({ usageTracking: { enabled: false } });
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [{ prompt: "first" }, { prompt: "second" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    integration.onSend = async (prompt) => ({
      success: true,
      responseText: "ok",
      ...(prompt.prompt === "first"
        ? { afterResponse: () => requestQueuePause(queue) }
        : {}),
    });
    const executor = new ClockedWorkflowExecutor(queue);
    const warnings: string[] = [];
    const originalWarn = Log.warn;
    Log.warn = (message: string) => {
      warnings.push(message);
    };
    try {
      await executor.execute(integration, makeContext(integration));
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      await resumeQueueExecution(queue);
      await executor.execute(integration, makeContext(integration));
      assert.strictEqual(
        warnings.filter((message) => message.includes("usageTracking.enabled"))
          .length,
        1
      );
      queue.loadPrompts({
        harness: HARNESS_IDS.CLAUDE_CLI,
        usageGuard: { pauseAtPercentUsed: 90 },
        steps: [{ prompt: "new run" }],
      });
      await executor.execute(integration, makeContext(integration));
    } finally {
      Log.warn = originalWarn;
    }
    assert.strictEqual(
      warnings.filter((message) => message.includes("usageTracking.enabled"))
        .length,
      2
    );
    assert.deepStrictEqual(integration.sentPrompts, [
      "first",
      "second",
      "new run",
    ]);
  });

  test("checks a final pass before marking it running", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      finalStep: { prompt: "final pass" },
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const quotas = new Map([
      [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 95)],
    ]);
    const context = guardedContext(integration, quotas);

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.notStrictEqual(
      queue.getFinalStepRuntime()?.status,
      STEP_STATUS.RUNNING
    );
    assert.strictEqual(pauseReason(queue)?.harnessId, HARNESS_IDS.CLAUDE_CLI);

    quotas.set(HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 20));
    await resumeQueueExecution(queue);
    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(integration.sentPrompts, ["final pass"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("pauses before a parallel group when any prompt member is over the threshold", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [
        { prompt: "member on claude" },
        { prompt: "member on codex", harness: HARNESS_IDS.CODEX_CLI },
      ],
      parallelGroups: [
        { id: "guarded", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });
    const integrations = new Map([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
    ]);
    const quotas = new Map([
      [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 10)],
      [HARNESS_IDS.CODEX_CLI, quota(HARNESS_IDS.CODEX_CLI, 97)],
    ]);
    const reads: HarnessId[] = [];
    const context = guardedContext(
      integrations.get(0)!,
      quotas,
      reads,
      makeParallelContext(integrations)
    );

    await new ClockedWorkflowExecutor(queue).execute(
      integrations.get(0)!,
      context
    );

    const state = queue.getState();
    assert.strictEqual(state.status, EXECUTION_STATES.PAUSED);
    assert.deepStrictEqual(reads, [
      HARNESS_IDS.CLAUDE_CLI,
      HARNESS_IDS.CODEX_CLI,
    ]);
    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, []);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, []);
    assert.deepStrictEqual(
      state.steps.map((step) => step._runtime?.startedAt),
      [undefined, undefined]
    );
    assert.strictEqual(pauseReason(queue)?.harnessId, HARNESS_IDS.CODEX_CLI);

    quotas.set(HARNESS_IDS.CODEX_CLI, quota(HARNESS_IDS.CODEX_CLI, 40));
    await resumeQueueExecution(queue);
    await new ClockedWorkflowExecutor(queue).execute(
      integrations.get(0)!,
      context
    );

    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, [
      "member on claude",
    ]);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, [
      "member on codex",
    ]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("moves a sequential step to a fallback harness with the mapped model", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "opus",
      usageGuard: {
        pauseAtPercentUsed: 90,
        fallbackHarnesses: [HARNESS_IDS.CODEX_CLI, HARNESS_IDS.COPILOT_CLI],
      },
      steps: [{ prompt: "first" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const context = guardedContext(
      integration,
      new Map([
        [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 95)],
        [HARNESS_IDS.COPILOT_CLI, quota(HARNESS_IDS.COPILOT_CLI, 10)],
      ])
    );
    const selections = recordSelections(context);

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    const state = queue.getState();
    assert.strictEqual(state.status, EXECUTION_STATES.COMPLETED);
    assert.strictEqual(pauseReason(queue), undefined);
    assert.deepStrictEqual(integration.sentPrompts, ["first"]);
    assert.deepStrictEqual(selections, [
      [0, HARNESS_IDS.COPILOT_CLI, "claude-opus-5.5"],
    ]);
    assert.strictEqual(
      getExecutionRuntime(state.steps[0])?.harness,
      HARNESS_IDS.COPILOT_CLI
    );
    assert.strictEqual(
      getExecutionRuntime(state.steps[0])?.model,
      "claude-opus-5.5"
    );
    // The definition itself is not edited.
    assert.strictEqual(queue.getWorkflowFile().harness, HARNESS_IDS.CLAUDE_CLI);
    assert.strictEqual((state.steps[0] as PromptStep).harness, undefined);
    assert.strictEqual((state.steps[0] as PromptStep).model, undefined);
  });

  test("keeps a step's retries on its fallback harness", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "opus",
      usageGuard: {
        pauseAtPercentUsed: 90,
        fallbackHarnesses: [HARNESS_IDS.COPILOT_CLI],
      },
      steps: [
        {
          prompt: "first",
          endCondition: {
            script: "check-result",
            onFail: CONDITION_ACTIONS.RETRY,
            maxRetries: 1,
            retryPrompt: "try again",
          },
        },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const sends: Array<[string | undefined, string | undefined]> = [];
    integration.onSend = async (_prompt, workflowContext) => {
      sends.push([
        workflowContext?.resolvedProperties?.harness,
        workflowContext?.resolvedProperties?.model,
      ]);
      return { responseText: "ok" };
    };
    const evaluator = new RecordingShellEvaluator(new MockPlatform(), [
      shellEvaluationResult(false),
      shellEvaluationResult(true),
    ]);
    const context = guardedContext(
      integration,
      new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 95)]])
    );

    await new ClockedWorkflowExecutor(queue, evaluator).execute(
      integration,
      context
    );

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.deepStrictEqual(integration.sentPrompts.length, 2);
    assert.deepStrictEqual(sends, [
      [HARNESS_IDS.COPILOT_CLI, "claude-opus-5.5"],
      [HARNESS_IDS.COPILOT_CLI, "claude-opus-5.5"],
    ]);
  });

  test("moves a final pass to a fallback harness", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "sonnet",
      usageGuard: {
        pauseAtPercentUsed: 90,
        fallbackHarnesses: [HARNESS_IDS.COPILOT_CLI],
      },
      finalStep: { prompt: "final pass" },
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const context = guardedContext(
      integration,
      new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 95)]])
    );
    const selections = recordSelections(context);

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    assert.deepStrictEqual(integration.sentPrompts, ["final pass"]);
    assert.deepStrictEqual(selections, [
      [undefined, HARNESS_IDS.COPILOT_CLI, "claude-sonnet-5.5"],
    ]);
  });

  test("pauses rather than falling back for a step that resumes a session", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "opus",
      usageGuard: {
        pauseAtPercentUsed: 90,
        fallbackHarnesses: [HARNESS_IDS.COPILOT_CLI],
      },
      steps: [
        {
          prompt: "resumed",
          resumeSession: true,
          sessionId: "existing-session",
        },
      ],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const context = guardedContext(
      integration,
      new Map([
        [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 95)],
        // A ready fallback with room and a same-family model: only the
        // session rule keeps the step from moving.
        [HARNESS_IDS.COPILOT_CLI, quota(HARNESS_IDS.COPILOT_CLI, 10)],
      ])
    );
    const selections = recordSelections(context);

    await new ClockedWorkflowExecutor(queue).execute(integration, context);

    const state = queue.getState();
    assert.strictEqual(state.status, EXECUTION_STATES.PAUSED);
    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.deepStrictEqual(selections, []);
    assert.strictEqual(getExecutionRuntime(state.steps[0])?.harness, undefined);
    const reason = pauseReason(queue);
    assert.ok(reason);
    assert.strictEqual(reason.code, PAUSE_REASON_CODES.USAGE_GUARD);
    assert.strictEqual(reason.harnessId, HARNESS_IDS.CLAUDE_CLI);
    assert.strictEqual(queue.getWorkflowFile().harness, HARNESS_IDS.CLAUDE_CLI);
  });

  test("pauses a parallel group when one over-threshold member can't fall back", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "opus",
      usageGuard: {
        pauseAtPercentUsed: 90,
        fallbackHarnesses: [HARNESS_IDS.COPILOT_CLI],
      },
      steps: [
        { prompt: "member on claude" },
        {
          prompt: "member on codex",
          harness: HARNESS_IDS.CODEX_CLI,
          model: "custom-model",
        },
      ],
      parallelGroups: [
        { id: "guarded", startIndex: 0, endIndex: 1, failFast: false },
      ],
    });
    const integrations = new Map([
      [0, new MockHarnessIntegration(undefined, false)],
      [1, new MockHarnessIntegration(undefined, false)],
    ]);
    const quotas = new Map([
      [HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 95)],
      [HARNESS_IDS.CODEX_CLI, quota(HARNESS_IDS.CODEX_CLI, 95)],
      [HARNESS_IDS.COPILOT_CLI, quota(HARNESS_IDS.COPILOT_CLI, 10)],
    ]);
    const context = guardedContext(
      integrations.get(0)!,
      quotas,
      [],
      makeParallelContext(integrations)
    );
    const selections = recordSelections(context);

    await new ClockedWorkflowExecutor(queue).execute(
      integrations.get(0)!,
      context
    );

    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    assert.strictEqual(pauseReason(queue)?.harnessId, HARNESS_IDS.CODEX_CLI);
    assert.strictEqual(selections.length, 0);
    assert.deepStrictEqual(integrations.get(0)?.sentPrompts, []);
    assert.deepStrictEqual(integrations.get(1)?.sentPrompts, []);

    // Once Codex has room, the Claude member still moves on its own.
    quotas.set(HARNESS_IDS.CODEX_CLI, quota(HARNESS_IDS.CODEX_CLI, 20));
    await resumeQueueExecution(queue);
    await new ClockedWorkflowExecutor(queue).execute(
      integrations.get(0)!,
      context
    );

    const state = queue.getState();
    assert.strictEqual(state.status, EXECUTION_STATES.COMPLETED);
    assert.ok(
      selections.every(([stepIndex, harness, model]) =>
        stepIndex === 0
          ? harness === HARNESS_IDS.COPILOT_CLI && model === "claude-opus-5.5"
          : harness === HARNESS_IDS.CODEX_CLI && model === "custom-model"
      ),
      JSON.stringify(selections)
    );
    assert.ok(selections.some(([stepIndex]) => stepIndex === 0));
    assert.strictEqual(
      getExecutionRuntime(state.steps[0])?.harness,
      HARNESS_IDS.COPILOT_CLI
    );
    assert.strictEqual(
      getExecutionRuntime(state.steps[1])?.harness,
      HARNESS_IDS.CODEX_CLI
    );
  });

  test("never checks a script step", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 90 },
      steps: [{ type: "script", script: `node -e "process.exit(0)"` }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const reads: HarnessId[] = [];
    await new ClockedWorkflowExecutor(queue).execute(
      integration,
      guardedContext(
        integration,
        new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 99)]]),
        reads
      )
    );

    assert.deepStrictEqual(reads, []);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("reads no quota when the workflow has no usageGuard", async () => {
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      steps: [{ prompt: "first" }],
      finalStep: { prompt: "final" },
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const reads: HarnessId[] = [];
    await new ClockedWorkflowExecutor(queue).execute(
      integration,
      guardedContext(
        integration,
        new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 99)]]),
        reads
      )
    );

    assert.deepStrictEqual(reads, []);
    assert.deepStrictEqual(integration.sentPrompts, ["first", "final"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("uses defaults.usageGuard when the workflow sets none", async () => {
    configService.setCliOverlay({
      usageTracking: { enabled: true },
      defaults: { usageGuard: { pauseAtPercentUsed: 80 } },
    });
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      steps: [{ prompt: "first" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    await new ClockedWorkflowExecutor(queue).execute(
      integration,
      guardedContext(
        integration,
        new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 85)]])
      )
    );

    assert.deepStrictEqual(integration.sentPrompts, []);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    assert.strictEqual(pauseReason(queue)?.threshold, 80);
  });

  test("a workflow's usageGuard: null turns off the settings default", async () => {
    configService.setCliOverlay({
      usageTracking: { enabled: true },
      defaults: { usageGuard: { pauseAtPercentUsed: 80 } },
    });
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: null,
      steps: [{ prompt: "first" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    const reads: HarnessId[] = [];
    await new ClockedWorkflowExecutor(queue).execute(
      integration,
      guardedContext(
        integration,
        new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 99)]]),
        reads
      )
    );

    assert.deepStrictEqual(reads, []);
    assert.deepStrictEqual(integration.sentPrompts, ["first"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });

  test("a workflow's own usageGuard replaces the settings default", async () => {
    configService.setCliOverlay({
      usageTracking: { enabled: true },
      defaults: { usageGuard: { pauseAtPercentUsed: 50 } },
    });
    const queue = new PromptQueue();
    queue.loadPrompts({
      harness: HARNESS_IDS.CLAUDE_CLI,
      usageGuard: { pauseAtPercentUsed: 95 },
      steps: [{ prompt: "first" }],
    });
    const integration = new MockHarnessIntegration(undefined, false);
    await new ClockedWorkflowExecutor(queue).execute(
      integration,
      guardedContext(
        integration,
        new Map([[HARNESS_IDS.CLAUDE_CLI, quota(HARNESS_IDS.CLAUDE_CLI, 85)]])
      )
    );

    assert.deepStrictEqual(integration.sentPrompts, ["first"]);
    assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
  });
  suite("--wait-for-quota", () => {
    const TEXT_RESET_AT = NOW + 60 * 60 * 1000;
    const LIMIT_TEXT = `You've hit your usage limit. Try again at ${new Date(TEXT_RESET_AT).toISOString()}.`;
    const LIMIT_TEXT_NO_RESET = "You've hit your usage limit.";

    /** A harness that fails its first `failures` sends with `text`, then succeeds. */
    function limitedIntegration(
      failures: number,
      text: string = LIMIT_TEXT
    ): MockHarnessIntegration {
      const integration = new MockHarnessIntegration(undefined, false);
      let sends = 0;
      integration.onSend = async () => {
        sends += 1;
        const failing = sends <= failures;
        integration.harnessErrorFailure = failing;
        (integration as any).lastFailureReason = failing ? text : undefined;
        return failing ? { success: false } : { responseText: "ok" };
      };
      return integration;
    }

    function waitContext(
      integration: MockHarnessIntegration,
      quotas: Map<HarnessId, HarnessQuotaSnapshot | undefined> = new Map(),
      base?: WorkflowExecutionContext
    ): WorkflowExecutionContext {
      const context = guardedContext(integration, quotas, [], base);
      context.waitForQuota = true;
      return context;
    }

    test("pauses with the parsed reset time and resumes the same step", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1);
      const context = waitContext(integration);

      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      const state = queue.getState();
      assert.strictEqual(state.status, EXECUTION_STATES.PAUSED);
      assert.deepStrictEqual(integration.sentPrompts, ["first"]);
      assert.strictEqual(state.currentIndex, 0);
      assert.strictEqual(state.results[0]?.status, STEP_STATUS.PENDING);
      const reason = pauseReason(queue);
      assert.ok(reason);
      assert.strictEqual(reason.code, PAUSE_REASON_CODES.USAGE_GUARD);
      assert.strictEqual(reason.harnessId, HARNESS_IDS.CODEX_CLI);
      assert.strictEqual(reason.resetAt, TEXT_RESET_AT);
      assert.strictEqual(reason.resumeAt, TEXT_RESET_AT + 60_000);

      await resumeQueueExecution(queue);
      assert.strictEqual(pauseReason(queue), undefined);
      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, ["first", "first"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("held failures name their attempt and the pause message names no attempt", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1);
      const context = waitContext(integration);
      context.targetRunIndices = new Map([["queue:0", 2]]);
      const reports: Array<{ message: string; attempt?: string }> = [];
      const originalReport = context.statusReporter.report.bind(
        context.statusReporter
      );
      context.statusReporter.report = (target, message, severity, options) => {
        reports.push({
          message,
          attempt: options?.attempt
            ? `${options.attempt.runIndex}:${options.attempt.attemptIndex}`
            : undefined,
        });
        originalReport(target, message, severity, options);
      };

      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.ok(
        reports.some(
          ({ message, attempt }) =>
            message.includes("usage limit") && attempt === "2:0"
        )
      );
      const pauseMessage = pauseReason(queue)?.message;
      assert.ok(
        reports.some(
          ({ message, attempt }) =>
            message === pauseMessage && attempt === undefined
        ),
        "expected the usage-limit pause announcement to describe the run"
      );
    });

    test("without the option the same failure ends the run in error", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        guardedContext(integration, new Map())
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.strictEqual(pauseReason(queue), undefined);
      assert.strictEqual(
        queue.getState().results[0]?.status,
        STEP_STATUS.FAILED
      );
    });

    test("an exhausted stored window's reset wins over the time in the error text", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(
          integration,
          new Map([[HARNESS_IDS.CODEX_CLI, quota(HARNESS_IDS.CODEX_CLI, 100)]])
        )
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(pauseReason(queue)?.resumeAt, RESET_AT + 60_000);
    });

    test("an unknown reset time ends the run in error as before", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1, LIMIT_TEXT_NO_RESET);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(integration)
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.strictEqual(pauseReason(queue), undefined);
    });

    test("recognizes the error by the step's own harness, not by trying every harness", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.COPILOT_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(integration)
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);

      const stepQueue = new PromptQueue();
      stepQueue.loadPrompts({
        harness: HARNESS_IDS.COPILOT_CLI,
        steps: [{ prompt: "on codex", harness: HARNESS_IDS.CODEX_CLI }],
      });
      const stepIntegration = limitedIntegration(1);
      await new ClockedWorkflowExecutor(stepQueue).execute(
        stepIntegration,
        waitContext(stepIntegration)
      );
      assert.strictEqual(stepQueue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(
        pauseReason(stepQueue)?.harnessId,
        HARNESS_IDS.CODEX_CLI
      );
    });

    test("a usage limit spends none of the step's error retries", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [
          {
            prompt: "first",
            errorBehavior: { onError: CONDITION_ACTIONS.RETRY, maxRetries: 3 },
          },
        ],
      });
      const integration = limitedIntegration(1);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(integration)
      );

      assert.deepStrictEqual(integration.sentPrompts, ["first"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
    });

    test("onError continue does not skip a step that hit the limit", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [
          {
            prompt: "first",
            errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
          },
          { prompt: "second" },
        ],
      });
      const integration = limitedIntegration(1);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(integration)
      );

      assert.deepStrictEqual(integration.sentPrompts, ["first"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(queue.getState().currentIndex, 0);
    });

    test("a lane that hits the limit pauses the group; resuming re-runs only that lane", async () => {
      const queue = new PromptQueue();
      const limited = limitedIntegration(1);
      const steady = limitedIntegration(0);
      const integrations = new Map([
        [0, limited],
        [1, steady],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "quota-lanes", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const context = waitContext(
        limited,
        new Map(),
        makeParallelContext(integrations)
      );

      await new ClockedWorkflowExecutor(queue).execute(limited, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(pauseReason(queue)?.resumeAt, TEXT_RESET_AT + 60_000);
      assert.strictEqual(
        queue.getState().results[0]?.status,
        STEP_STATUS.PENDING
      );
      assert.strictEqual(
        queue.getState().results[1]?.status,
        STEP_STATUS.COMPLETED
      );

      await resumeQueueExecution(queue);
      await new ClockedWorkflowExecutor(queue).execute(limited, context);

      assert.deepStrictEqual(limited.sentPrompts, ["lane-one", "lane-one"]);
      assert.deepStrictEqual(steady.sentPrompts, ["lane-two"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("a final-step pass that hits the limit pauses and runs again at the same pass", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        finalStep: { prompt: "final" },
      });
      const integration = limitedIntegration(1);
      const context = waitContext(integration);

      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(pauseReason(queue)?.resumeAt, TEXT_RESET_AT + 60_000);
      assert.strictEqual(queue.getFinalStepRuntime()?.loopCount, 0);

      await resumeQueueExecution(queue);
      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, ["final", "final"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    /** Lane integrations for a two-member group, with lane 0 hitting the limit. */
    function quotaLaneContext(
      lanes: ReadonlyMap<number, MockHarnessIntegration>
    ): WorkflowExecutionContext {
      return waitContext(lanes.get(0)!, new Map(), makeParallelContext(lanes));
    }

    function leftoverQuotaPauses(executor: WorkflowExecutor): number {
      return (executor as any).targetQuotaPauses.size;
    }

    test("a group whose other lane failed for a real reason ends in error, not paused", async () => {
      const queue = new PromptQueue();
      const lanes = new Map([
        [0, limitedIntegration(1)],
        [1, limitedIntegration(1, "Something else broke")],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "mixed", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const context = quotaLaneContext(lanes);
      const released: string[] = [];
      context.releaseCoordinationGroupClaims = async (group) => {
        released.push(group.id);
      };
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(lanes.get(0)!, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.strictEqual(pauseReason(queue), undefined);
      assert.deepStrictEqual(
        queue.getState().results.map((result) => result.status),
        [STEP_STATUS.FAILED, STEP_STATUS.FAILED]
      );
      assert.deepStrictEqual(released, ["mixed"]);
      assert.strictEqual(leftoverQuotaPauses(executor), 0);
    });

    test("a lane resolved by onError continue does not keep the group from pausing", async () => {
      const queue = new PromptQueue();
      const lanes = new Map([
        [0, limitedIntegration(1)],
        [1, limitedIntegration(1, "Something else broke")],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [
          { prompt: "lane-one" },
          {
            prompt: "lane-two",
            errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
          },
        ],
        parallelGroups: [
          { id: "lenient", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });

      await new ClockedWorkflowExecutor(queue).execute(
        lanes.get(0)!,
        quotaLaneContext(lanes)
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(pauseReason(queue)?.resumeAt, TEXT_RESET_AT + 60_000);
    });

    test("a fail-fast group pauses with its cancelled siblings and re-runs them on resume", async () => {
      const queue = new PromptQueue();
      // Created up front: under load the limited lane's cancel can arrive
      // before the sibling's send starts, and a release assigned inside that
      // send would then be missed and the sibling would wait forever.
      let releaseSibling!: () => void;
      const siblingReleased = new Promise<void>((resolve) => {
        releaseSibling = resolve;
      });
      // The limited lane fails only once the sibling's send is under way, so the
      // sibling is always cancelled mid-turn, however loaded the machine is.
      let markSiblingStarted!: () => void;
      const siblingStarted = new Promise<void>((resolve) => {
        markSiblingStarted = resolve;
      });
      let siblingSends = 0;
      const limited = new MockHarnessIntegration(undefined, false);
      let limitedSends = 0;
      limited.onSend = async () => {
        limitedSends += 1;
        if (limitedSends > 1) {
          limited.harnessErrorFailure = false;
          (limited as any).lastFailureReason = undefined;
          return { responseText: "ok" };
        }
        await siblingStarted;
        limited.harnessErrorFailure = true;
        (limited as any).lastFailureReason = LIMIT_TEXT;
        return { success: false };
      };
      const sibling = new MockHarnessIntegration(undefined, false);
      sibling.onSend = async () => {
        siblingSends += 1;
        if (siblingSends > 1) return { responseText: "ok" };
        markSiblingStarted();
        await siblingReleased;
        return { success: false };
      };
      const lanes = new Map([
        [0, limited],
        [1, sibling],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "fail-fast", startIndex: 0, endIndex: 1, failFast: true },
        ],
      });
      const context = quotaLaneContext(lanes);
      context.cancelTarget = async (target) => {
        if (target.kind === FINAL_STEP_PHASES.QUEUE && target.stepIndex === 1) {
          releaseSibling();
        }
        if (target.kind === FINAL_STEP_PHASES.QUEUE) {
          await lanes.get(target.stepIndex)?.cancel();
        }
      };
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(limited, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.deepStrictEqual(
        queue.getState().results.map((result) => result.status),
        // The rewind returns the cancelled sibling to pending with the failed lane.
        [STEP_STATUS.PENDING, STEP_STATUS.PENDING]
      );

      await resumeQueueExecution(queue);
      await executor.execute(limited, context);

      assert.deepStrictEqual(limited.sentPrompts, ["lane-one", "lane-one"]);
      assert.deepStrictEqual(sibling.sentPrompts, ["lane-two", "lane-two"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("a group paused on a usage limit keeps its coordination claims until it joins", async () => {
      const queue = new PromptQueue();
      const lanes = new Map([
        [0, limitedIntegration(1)],
        [1, limitedIntegration(0)],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "claims", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const context = quotaLaneContext(lanes);
      const released: string[] = [];
      context.releaseCoordinationGroupClaims = async (group) => {
        released.push(group.id);
      };
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(lanes.get(0)!, context);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.deepStrictEqual(released, []);

      await resumeQueueExecution(queue);
      await executor.execute(lanes.get(0)!, context);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      assert.deepStrictEqual(released, ["claims"]);
    });

    test("a group paused by the user drops the usage-limit pause its failed lane recorded", async () => {
      const queue = new PromptQueue();
      const limited = limitedIntegration(1);
      const steady = new MockHarnessIntegration(undefined, false);
      steady.onSend = async () => {
        while (limited.sentPrompts.length === 0) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        await requestQueuePause(queue);
        return { responseText: "ok" };
      };
      const lanes = new Map([
        [0, limited],
        [1, steady],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "user-paused", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(limited, quotaLaneContext(lanes));

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(leftoverQuotaPauses(executor), 0);
    });

    test("ends in error, with the failure recorded, when the rewind finds nothing to re-run", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      (queue as any).rewindTerminalFailureForQuotaPause = async () => false;
      const integration = limitedIntegration(1);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(integration)
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.strictEqual(pauseReason(queue), undefined);
      assert.strictEqual(
        queue.getState().results[0]?.status,
        STEP_STATUS.FAILED
      );
      assert.strictEqual(
        selectQueueRunEndFailure(
          queue.getState(),
          queue.getFinalStepRuntime(),
          undefined
        )?.selector,
        "0"
      );
    });

    test("a stop that reaches the run first leaves the failure recorded and nothing rewound", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }, { prompt: "second" }],
      });
      const integration = limitedIntegration(1);
      const context = waitContext(integration);
      const messages: string[] = [];
      const report = context.statusReporter.report.bind(context.statusReporter);
      context.statusReporter.report = (target, message, ...rest) => {
        messages.push(message);
        return report(target, message, ...rest);
      };
      // Settling the coordination participant runs just before the decision.
      context.closeCoordinationParticipant = async () => {
        queue.getRuntimeStateMachine().requestStop();
      };

      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.strictEqual(
        queue.getState().results[0]?.status,
        STEP_STATUS.FAILED
      );
      assert.strictEqual(queue.getState().currentIndex, 1);
      assert.deepStrictEqual(integration.sentPrompts, ["first"]);
      assert.ok(!messages.some((message) => message.startsWith("Paused:")));
    });

    test("a stop that races the rewind stops the run instead of failing it", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const rewind = queue.rewindTerminalFailureForQuotaPause.bind(queue);
      (queue as any).rewindTerminalFailureForQuotaPause = async () => {
        const rewound = await rewind();
        queue.getRuntimeStateMachine().requestStop();
        return rewound;
      };
      const integration = limitedIntegration(1);

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(integration)
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.STOPPED);
      assert.strictEqual(pauseReason(queue), undefined);
    });

    test("reports the pause only once the run has paused", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1);
      const context = waitContext(integration);
      const messages: string[] = [];
      const report = context.statusReporter.report.bind(context.statusReporter);
      context.statusReporter.report = (target, message, ...rest) => {
        messages.push(message);
        return report(target, message, ...rest);
      };

      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(
        messages.filter((message) => message.startsWith("Paused:")).length,
        1
      );
      assert.ok(
        !messages.some((message) => message.includes("Stopping workflow"))
      );
    });

    test("refuses a reset further ahead than any usage window", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const farReset = NOW + 300 * 24 * 60 * 60 * 1000;
      const integration = limitedIntegration(
        1,
        `You've hit your usage limit. Try again at ${new Date(farReset).toISOString()}.`
      );

      await new ClockedWorkflowExecutor(queue).execute(
        integration,
        waitContext(integration)
      );

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.strictEqual(pauseReason(queue), undefined);
    });

    test("refuses a second pause whose reset is the first one rolled over a day", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const rolled = new Date(TEXT_RESET_AT + 24 * 60 * 60 * 1000);
      const integration = new MockHarnessIntegration(undefined, false);
      let sends = 0;
      integration.onSend = async () => {
        sends += 1;
        integration.harnessErrorFailure = true;
        (integration as any).lastFailureReason =
          sends === 1
            ? LIMIT_TEXT
            : `You've hit your usage limit. Try again at ${rolled.toISOString()}.`;
        return { success: false };
      };
      const context = waitContext(integration);
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(integration, context);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);

      await resumeQueueExecution(queue);
      await executor.execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, ["first", "first"]);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
    });

    /**
     * A final step whose second pass appends a step and then fails on the
     * harness's usage limit. `failPass` says how the failure is handled.
     */
    async function failSecondFinalPass(waitForQuota: boolean): Promise<{
      queue: PromptQueue;
      integration: MockHarnessIntegration;
      context: WorkflowExecutionContext;
      executor: WorkflowExecutor;
    }> {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "queue-1" }],
        finalStep: { prompt: "final", mcpServers: ["ctrlyoke"] },
      });
      const integration = new MockHarnessIntegration(undefined, false);
      let finalSends = 0;
      integration.onSend = async (prompt) => {
        integration.harnessErrorFailure = false;
        (integration as any).lastFailureReason = undefined;
        if (prompt.prompt !== "final") return { responseText: "ok" };
        finalSends += 1;
        if (finalSends <= 2) {
          await queue.appendSteps([{ prompt: `appended-${finalSends}` }], "t");
        }
        if (finalSends === 2) {
          integration.harnessErrorFailure = true;
          (integration as any).lastFailureReason = LIMIT_TEXT;
          return { success: false };
        }
        return { responseText: "ok" };
      };
      const context = waitForQuota
        ? waitContext(integration)
        : guardedContext(integration, new Map());
      const executor = new ClockedWorkflowExecutor(queue);
      await executor.execute(integration, context);
      return { queue, integration, context, executor };
    }

    const BEFORE_FAILURE = ["queue-1", "final", "appended-1", "final"];

    test("continue after a failed later final pass drains the steps it appended, then re-runs it under its number", async () => {
      const { queue, integration, context, executor } =
        await failSecondFinalPass(false);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.ERROR);
      assert.deepStrictEqual(integration.sentPrompts, BEFORE_FAILURE);

      // What `ctrlyoke continue` applies to the run before executing it.
      await queue.rewindTerminalFailureForContinuation();
      await executor.execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, [
        ...BEFORE_FAILURE,
        "appended-2",
        "final",
      ]);
      assert.strictEqual(queue.getFinalStepRuntime()?.loopCount, 1);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    test("resuming a usage-limit pause of a later final pass runs exactly what continue runs", async () => {
      const { queue, integration, context, executor } =
        await failSecondFinalPass(true);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.deepStrictEqual(integration.sentPrompts, BEFORE_FAILURE);
      assert.strictEqual(queue.getFinalStepRuntime()?.loopCount, 1);

      await resumeQueueExecution(queue);
      await executor.execute(integration, context);

      assert.deepStrictEqual(integration.sentPrompts, [
        ...BEFORE_FAILURE,
        "appended-2",
        "final",
      ]);
      assert.strictEqual(queue.getFinalStepRuntime()?.loopCount, 1);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
    });

    /** Every status message the executor posts, with its target and severity. */
    function captureMessages(
      context: WorkflowExecutionContext
    ): Array<{ stepIndex?: number; message: string; severity: string }> {
      const messages: Array<{
        stepIndex?: number;
        message: string;
        severity: string;
      }> = [];
      const report = context.statusReporter.report.bind(context.statusReporter);
      context.statusReporter.report = (target, message, severity, options) => {
        messages.push({
          stepIndex:
            target.kind === FINAL_STEP_PHASES.QUEUE
              ? target.stepIndex
              : undefined,
          message,
          severity,
        });
        return report(target, message, severity, options);
      };
      return messages;
    }

    function recordedQuotaResets(
      executor: WorkflowExecutor
    ): Map<string, number> {
      return (executor as any).quotaWaitResetsByHarness;
    }

    /**
     * Run `flip` inside the first runtime commit after the quota rewind: the
     * window in which a stop or a dashboard Resume can reach a pausing run
     * before the pause is confirmed.
     */
    function flipDuringPostRewindCommit(
      queue: PromptQueue,
      flip: () => void
    ): void {
      let armed = false;
      const rewind = queue.rewindTerminalFailureForQuotaPause.bind(queue);
      (queue as any).rewindTerminalFailureForQuotaPause = async () => {
        const rewound = await rewind();
        armed = true;
        return rewound;
      };
      const commit = queue.commitRuntimeTransition.bind(queue);
      (queue as any).commitRuntimeTransition = async (
        ...args: Parameters<PromptQueue["commitRuntimeTransition"]>
      ) => {
        if (armed) {
          armed = false;
          flip();
        }
        return commit(...args);
      };
    }

    test("a stop during the commit after the rewind stops the run instead of failing it", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      flipDuringPostRewindCommit(queue, () => {
        queue.getRuntimeStateMachine().requestStop();
      });
      const integration = limitedIntegration(1);
      const context = waitContext(integration);
      const messages = captureMessages(context);

      await new ClockedWorkflowExecutor(queue).execute(integration, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.STOPPED);
      assert.strictEqual(pauseReason(queue), undefined);
      // Rewound before the stop: Continue runs the step again.
      assert.strictEqual(
        queue.getState().results[0]?.status,
        STEP_STATUS.PENDING
      );
      assert.deepStrictEqual(integration.sentPrompts, ["first"]);
      assert.ok(!messages.some(({ message }) => message.startsWith("Paused:")));
    });

    test("a resume during the commit after the rewind runs the failed step again", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }, { prompt: "second" }],
      });
      flipDuringPostRewindCommit(queue, () => {
        queue.getRuntimeStateMachine().cancelPause();
      });
      const integration = limitedIntegration(1);
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(integration, waitContext(integration));

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      assert.deepStrictEqual(integration.sentPrompts, [
        "first",
        "first",
        "second",
      ]);
      assert.strictEqual(recordedQuotaResets(executor).size, 0);
    });

    test("a resume during the commit after a final pass's rewind runs the pass again", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        finalStep: { prompt: "final" },
      });
      let armed = false;
      const setRuntime = (WorkflowExecutor.prototype as any)
        .rewindFinalPassForQuotaPause;
      const executor = new ClockedWorkflowExecutor(queue);
      (executor as any).rewindFinalPassForQuotaPause = async function (
        this: WorkflowExecutor,
        ...args: unknown[]
      ) {
        const rewound = await setRuntime.apply(this, args);
        armed = true;
        return rewound;
      };
      const commit = queue.commitRuntimeTransition.bind(queue);
      (queue as any).commitRuntimeTransition = async (
        ...args: Parameters<PromptQueue["commitRuntimeTransition"]>
      ) => {
        if (armed) {
          armed = false;
          queue.getRuntimeStateMachine().cancelPause();
        }
        return commit(...args);
      };
      const integration = limitedIntegration(1);

      await executor.execute(integration, waitContext(integration));

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      assert.deepStrictEqual(integration.sentPrompts, ["final", "final"]);
      assert.strictEqual(queue.getFinalStepRuntime()?.loopCount, 0);
    });

    test("a user pause already under way keeps its reason; no usage-limit pause is announced or recorded", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      });
      const integration = limitedIntegration(1);
      const context = waitContext(integration);
      const messages = captureMessages(context);
      // Settling the coordination participant runs just before the decision.
      context.closeCoordinationParticipant = async () => {
        queue.getRuntimeStateMachine().pause();
      };
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(integration, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(pauseReason(queue), undefined);
      assert.strictEqual(
        queue.getState().results[0]?.status,
        STEP_STATUS.PENDING
      );
      assert.ok(!messages.some(({ message }) => message.startsWith("Paused:")));
      assert.strictEqual(recordedQuotaResets(executor).size, 0);
    });

    test("a mixed group reports the limited lane as a stop and ends with the real lane's own stop reason", async () => {
      configService.setCliOverlay({
        usageTracking: { enabled: true },
        execution: { maxPromptTimeoutSec: 5 },
      });
      const queue = new PromptQueue();
      const timedOut = new MockHarnessIntegration(undefined, false);
      timedOut.onSend = async () => {
        timedOut.timeoutFailure = true;
        return { success: false };
      };
      const lanes = new Map([
        [0, limitedIntegration(1)],
        [1, timedOut],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "mixed", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const context = quotaLaneContext(lanes);
      const messages = captureMessages(context);

      await new ClockedWorkflowExecutor(queue).execute(lanes.get(0)!, context);

      const state = queue.getState();
      assert.strictEqual(state.status, EXECUTION_STATES.ERROR);
      assert.strictEqual(
        state.stopReason?.code,
        GUARDRAIL_STOP_CODES.PROMPT_TIMEOUT
      );
      const limitedLane = messages.filter(
        ({ stepIndex, message }) =>
          stepIndex === 0 && message.includes(LIMIT_TEXT)
      );
      assert.strictEqual(limitedLane.length, 1);
      assert.match(limitedLane[0].message, /Stopping workflow\./);
      assert.strictEqual(
        limitedLane[0].severity,
        STATUS_MESSAGE_SEVERITY.ERROR
      );
    });

    test("a paused group records the reset of every limited harness", async () => {
      const queue = new PromptQueue();
      const lanes = new Map([
        [0, limitedIntegration(1)],
        [1, limitedIntegration(1)],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [
          { prompt: "on codex" },
          { prompt: "on claude", harness: HARNESS_IDS.CLAUDE_CLI },
        ],
        parallelGroups: [
          { id: "two-harnesses", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(lanes.get(0)!, quotaLaneContext(lanes));

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.deepStrictEqual(
        [...recordedQuotaResets(executor).entries()].sort(),
        [
          [HARNESS_IDS.CLAUDE_CLI, TEXT_RESET_AT],
          [HARNESS_IDS.CODEX_CLI, TEXT_RESET_AT],
        ]
      );
    });

    test("an anchor promoted while it ran drains its usage-limit pause when it settles", async () => {
      const queue = new PromptQueue();
      const anchor = new MockHarnessIntegration(undefined, false);
      anchor.onSend = async () => {
        await queue.promoteStepToParallelGroup(0, {
          prompt: "promoted-sibling",
        });
        anchor.harnessErrorFailure = true;
        (anchor as any).lastFailureReason = LIMIT_TEXT;
        return { success: false };
      };
      const lanes = new Map([
        [0, anchor],
        [1, limitedIntegration(0)],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "anchor" }],
      });
      const context = quotaLaneContext(lanes);
      const drained: number[] = [];
      const executor = new ClockedWorkflowExecutor(queue);
      const take = (executor as any).takeQuotaPauses.bind(executor);
      (executor as any).takeQuotaPauses = (
        targets: readonly WorkflowAttemptTarget[]
      ) => {
        const taken = take(targets);
        for (const pause of taken.values()) {
          if (pause.target.kind === FINAL_STEP_PHASES.QUEUE) {
            drained.push(pause.target.stepIndex);
          }
        }
        return taken;
      };

      await executor.execute(anchor, context);

      assert.deepStrictEqual(anchor.sentPrompts, ["anchor"]);
      assert.deepStrictEqual(drained, [0]);
      assert.strictEqual(leftoverQuotaPauses(executor), 0);
    });

    test("a group stopped by the user drains the usage-limit pause its failed lane recorded", async () => {
      const queue = new PromptQueue();
      const limited = limitedIntegration(1);
      const stopping = new MockHarnessIntegration(undefined, false);
      stopping.onSend = async () => {
        while (limited.sentPrompts.length === 0) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        await requestQueueStop(queue);
        return { responseText: "ok" };
      };
      const lanes = new Map([
        [0, limited],
        [1, stopping],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "user-stopped", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const context = quotaLaneContext(lanes);
      const messages = captureMessages(context);
      const executor = new ClockedWorkflowExecutor(queue);

      await executor.execute(limited, context);

      assert.strictEqual(queue.getState().status, EXECUTION_STATES.STOPPED);
      assert.strictEqual(pauseReason(queue), undefined);
      assert.strictEqual(leftoverQuotaPauses(executor), 0);
      // Without a pause decision the failure reads as it would without the flag.
      assert.ok(
        messages.some(
          ({ stepIndex, message }) =>
            stepIndex === 0 &&
            message.includes("Stopping workflow.") &&
            message.includes(LIMIT_TEXT)
        )
      );
    });

    test("a group whose run rejects still drains its members' usage-limit pauses", async () => {
      const queue = new PromptQueue();
      const lanes = new Map([
        [0, limitedIntegration(1)],
        [1, limitedIntegration(0)],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "rejects", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const context = quotaLaneContext(lanes);
      context.releaseTargetResources = async (target) => {
        if (target.kind === FINAL_STEP_PHASES.QUEUE && target.stepIndex === 0) {
          throw new Error("release failed");
        }
      };
      const executor = new ClockedWorkflowExecutor(queue);

      await assert.rejects(
        executor.execute(lanes.get(0)!, context),
        /release failed/
      );

      assert.strictEqual(leftoverQuotaPauses(executor), 0);
    });

    test("a group paused on a usage limit keeps the promoted anchor's held snapshot until it joins", async () => {
      const queue = new PromptQueue();
      const lanes = new Map([
        [0, limitedIntegration(1)],
        [1, limitedIntegration(0)],
      ]);
      queue.loadPrompts({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "lane-one" }, { prompt: "lane-two" }],
        parallelGroups: [
          { id: "held", startIndex: 0, endIndex: 1, failFast: false },
        ],
      });
      const anchorId = queue.getState().steps[0]?._runtime?.stepId;
      assert.ok(anchorId);
      const context = quotaLaneContext(lanes);
      const executor = new ClockedWorkflowExecutor(queue);
      const held: Map<string, unknown> = (executor as any)
        .pendingSequentialSnapshotBeforeStates;
      held.set(anchorId, { files: new Map() });

      await executor.execute(lanes.get(0)!, context);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(held.has(anchorId), true);

      await resumeQueueExecution(queue);
      await executor.execute(lanes.get(0)!, context);
      assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      assert.strictEqual(held.has(anchorId), false);
    });

    test("merges a step appended on disk before rewinding a failed final pass, so it runs first", async () => {
      const workspace = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-quota-final-disk-append-")
      );
      try {
        const queue = new PromptQueue();
        const steps = [{ prompt: "queue-1" }];
        const finalStep = { prompt: "final" };
        const draftPath = await queue.createWorkingFile(
          "quota-final-disk-append",
          steps,
          workspace
        );
        queue.loadPrompts(
          { harness: HARNESS_IDS.CODEX_CLI, steps, finalStep },
          draftPath
        );
        const promotion = await queue.promoteToNewRun(workspace, 100);
        assert.ok(promotion);
        const workflowKey = queue.getState().workflowKey!;

        const integration = new MockHarnessIntegration(undefined, false);
        let finalSends = 0;
        integration.onSend = async (prompt) => {
          integration.harnessErrorFailure = false;
          (integration as any).lastFailureReason = undefined;
          if (prompt.prompt !== finalStep.prompt) {
            return { responseText: `ok:${prompt.prompt}` };
          }
          if (++finalSends > 1) return { responseText: "ok:final" };
          integration.harnessErrorFailure = true;
          (integration as any).lastFailureReason = LIMIT_TEXT;
          return { success: false };
        };

        const base = makeContext(integration);
        base.workspaceFolderPath = workspace;
        base.executionWorkspace = createNoWorktreeExecutionWorkspace(
          new MockPlatform(workspace)
        );
        const context = waitContext(integration, new Map(), base);
        // Another process appends after the pass's failure was written and
        // before the pause is decided. No watcher merges it: the rewind must,
        // so that it runs ahead of the retried pass on resume.
        let appended = false;
        context.closeCoordinationParticipant = async (target) => {
          if (target.kind !== FINAL_STEP_PHASES.FINAL_STEP || appended) return;
          appended = true;
          await RunContinuationService.appendStepsToRun(
            workspace,
            { workflowKey, runRef: promotion.runRef },
            [{ prompt: "disk-appended" }],
            queue.getState().definitionRevision,
            100,
            undefined,
            true
          );
          assert.strictEqual(queue.getState().steps.length, 1);
        };
        const executor = new ClockedWorkflowExecutor(queue);

        await executor.execute(integration, context);
        assert.strictEqual(queue.getState().status, EXECUTION_STATES.PAUSED);

        await resumeQueueExecution(queue);
        await executor.execute(integration, context);

        assert.deepStrictEqual(integration.sentPrompts, [
          "queue-1",
          "final",
          "disk-appended",
          "final",
        ]);
        assert.strictEqual(queue.getFinalStepRuntime()?.loopCount, 0);
        assert.strictEqual(queue.getState().status, EXECUTION_STATES.COMPLETED);
      } finally {
        await fs.rm(workspace, { recursive: true, force: true });
      }
    });
  });
});

suite("WorkflowExecutor status message attempts", () => {
  /** Each status message with the attempt it was reported for. */
  function recordStatusAttempts(context: WorkflowExecutionContext) {
    const reports: Array<{ message: string; attempt: string }> = [];
    const report = context.statusReporter.report.bind(context.statusReporter);
    context.statusReporter.report = (target, message, severity, options) => {
      const attempt = options?.attempt;
      reports.push({
        message: message.split(".")[0],
        attempt: attempt
          ? `${attempt.runIndex}:${attempt.attemptIndex}`
          : "run",
      });
      report(target, message, severity, options);
    };
    return reports;
  }

  for (const runIndex of [0, 2]) {
    const run = runIndex === 0 ? "the original run" : "a re-run";

    async function runFailingStep(
      onError: "retry" | "continue",
      stopOnSend?: number
    ) {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      let sends = 0;
      integration.processExitFailure = true;
      integration.onSend = async () => {
        if (++sends === stopOnSend) await requestQueueStop(queue);
        return { success: false };
      };
      queue.loadPrompts({
        steps: [
          {
            prompt: "fails",
            errorBehavior: { onError, maxRetries: 1, retryDelaySec: 0 },
          },
        ],
      });
      const context = makeContext(integration);
      context.targetRunIndices = new Map([["queue:0", runIndex]]);
      const reports = recordStatusAttempts(context);
      await makeExecutor(queue).execute(integration, context);
      return reports.map(({ attempt }, index) => ({
        kind: /Retrying|Stopping|Continuing|Stopped by user/.exec(
          reports[index].message
        )?.[0],
        attempt,
      }));
    }

    test(`failure messages name the attempt that failed in ${run}`, async () => {
      const reports = await runFailingStep("retry");

      assert.deepStrictEqual(
        reports.map(({ attempt }) => attempt),
        [`${runIndex}:0`, `${runIndex}:1`]
      );
    });

    test(`continuing past a failure names the failed attempt in ${run}`, async () => {
      const reports = await runFailingStep("continue");

      assert.deepStrictEqual(
        reports.map(({ attempt }) => attempt),
        [`${runIndex}:0`]
      );
    });

    test(`"Stopped by user" names the running retry in ${run}`, async () => {
      const reports = await runFailingStep("retry", 2);

      assert.deepStrictEqual(reports.at(-1), {
        kind: "Stopped by user",
        attempt: `${runIndex}:1`,
      });
    });

    test(`harness warnings name the running attempt in ${run}`, async () => {
      const queue = new PromptQueue();
      const integration = new MockHarnessIntegration(undefined, false);
      integration.lastParsedOutput = {
        events: [],
        metadata: { warnings: ["Harness warning"] },
      } as unknown as UniversalCliOutput;
      queue.loadPrompts({ steps: [{ prompt: "warns" }] });
      const context = makeContext(integration);
      context.targetRunIndices = new Map([["queue:0", runIndex]]);
      const reports = recordStatusAttempts(context);

      await makeExecutor(queue).execute(integration, context);

      assert.deepStrictEqual(reports, [
        { message: "Harness warning", attempt: `${runIndex}:0` },
      ]);
    });
  }

  test("a step skipped before any attempt began names none", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({ steps: [{ prompt: "off", enabled: false }] });
    const context = makeContext(integration);
    const reports = recordStatusAttempts(context);

    await makeExecutor(queue).execute(integration, context);

    assert.deepStrictEqual(
      reports.map(({ attempt }) => attempt),
      ["run"]
    );
  });

  test("a pre-condition skip names the attempt that evaluated it", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({
      steps: [{ prompt: "skipped", preCondition: { script: "check-gate" } }],
    });
    const context = makeContext(integration);
    context.targetRunIndices = new Map([["queue:0", 2]]);
    const reports = recordStatusAttempts(context);

    await makeExecutor(
      queue,
      new FixedEvaluationEvaluator(new MockPlatform(), {
        passed: false,
        actual: "",
        errored: false,
        stdout: "",
        stderr: "",
        result: "",
        duration: 1,
      })
    ).execute(integration, context);

    assert.deepStrictEqual(
      reports.map(({ attempt }) => attempt),
      ["2:0"]
    );
  });

  test("a condition evaluation error names the attempt evaluating it", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({
      steps: [{ prompt: "checks result", endCondition: { script: "" } }],
    });
    const context = makeContext(integration);
    context.targetRunIndices = new Map([["queue:0", 2]]);
    const reports = recordStatusAttempts(context);

    await makeExecutor(queue).execute(integration, context);

    assert.ok(reports.some(({ message }) => message.includes("could not run")));
    assert.ok(
      reports
        .filter(({ message }) => message.includes("could not run"))
        .every(({ attempt }) => attempt === "2:0")
    );
  });

  test("a missing declared secret names the dispatched attempt", async () => {
    const queue = new PromptQueue();
    const integration = new MockHarnessIntegration(undefined, false);
    queue.loadPrompts({ steps: [{ prompt: "Use !MISSING_TEST_SECRET_XYZ" }] });
    const context = makeContext(integration);
    context.targetRunIndices = new Map([["queue:0", 2]]);
    const reports = recordStatusAttempts(context);
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });
    try {
      await makeExecutor(queue).execute(integration, context);
    } finally {
      configService.setCliOverlay({});
    }

    assert.ok(
      reports.some(
        ({ message, attempt }) =>
          message.includes("declared secret") && attempt === "2:0"
      )
    );
  });
});
