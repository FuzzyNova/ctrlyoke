import * as assert from "assert";
import { suite, test } from "mocha";
import { type HarnessIntegration } from "../../core/HarnessIntegration";
import { PromptQueue } from "../../core/PromptQueue";
import { ChildRunDirectActionError } from "../../core/orchestration/ChildRunDirectAction";
import { WorkflowStateMachine } from "../../core/WorkflowStateMachine";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import {
  WorkflowStartupPipeline,
  type ManagedWorktreeCleanup,
  type WorkflowStartupExecutionPort,
  type WorkflowStartupHistoryPort,
  type WorkflowStartupPipelinePort,
  type WorkflowStartupQueuePort,
  type WorkflowStartupStatusPort,
  type WorkflowStartupLifecyclePort,
  type WorkflowStartupWorktreeManagerPort,
  type WorkflowStartupWorktreePort,
} from "../../core/orchestration/WorkflowStartupPipeline";
import { MockHarnessIntegration, MockPlatform } from "../helpers/mockHarness";
import type {
  PromptFile,
  QueueState,
  RunRef,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  STEP_STATUS,
  WORKTREE_MODES,
  type HarnessId,
} from "../../types/DashboardConstants";
import type { CompatibilityDiagnostic } from "../../types/CompatibilityTypes";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type { UserFeedbackSink } from "../../core/UserFeedbackSink";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { VarSubstitutor } from "../../utils/VarSubstitutor";
import { RunStartView } from "../../utils/RunStartView";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import type { WorkspaceWorktreeResolution } from "../../utils/WorktreeResolution";
import type { WorktreeInfo } from "../../core/orchestration/WorktreeManager";
import type { ExecutionLeaseHandle } from "../../core/orchestration/ExecutionRootLeaseManager";
import type { DefinitionRevisionContext } from "../../core/orchestration/OutputHistoryManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import type { WorkflowEventTarget } from "../../core/orchestration/StatusMessageReporter";
import { RecordedTargetFailureError } from "../../core/RecordedTargetFailureError";
import {
  HARNESS_IDS,
  HARNESS_QUOTA_SOURCES,
  HARNESS_USAGE_CONFIDENCE,
  HARNESS_USAGE_UNITS,
  HARNESS_USAGE_WINDOW_KINDS,
} from "../../types/DashboardConstants";
import type { HarnessUsageSnapshot } from "../../types/UsageTypes";
import {
  HEARTBEAT_INTERVAL_MS,
  STALE_HEARTBEAT_MS,
} from "../../utils/LockSafetyPrimitives";

class TestStatus implements WorkflowStartupStatusPort {
  resetCalls = 0;
  reportCalls = 0;
  readonly reports: Array<{ target: WorkflowEventTarget; message: string }> =
    [];

  resetDedupeState(): void {
    this.resetCalls += 1;
  }

  report(target: WorkflowEventTarget, message: string): void {
    this.reportCalls += 1;
    this.reports.push({ target, message });
  }
}

class TestWorktreeManager implements WorkflowStartupWorktreeManagerPort {
  releaseRuntimeTrust(_worktree: WorktreeInfo): void {}
}

class TestWorktree implements WorkflowStartupWorktreePort {
  resolution: WorkspaceWorktreeResolution = { origin: "default" };
  readonly manager = new TestWorktreeManager();
  readonly settlements: ManagedWorktreeCleanup[] = [];
  activeWorktree: WorktreeInfo | undefined;
  ensureCalls = 0;
  releaseCalls = 0;

  getResolution(): WorkspaceWorktreeResolution {
    return this.resolution;
  }

  setResolution(resolution: WorkspaceWorktreeResolution): void {
    this.resolution = resolution;
  }

  getActiveWorktree(): WorktreeInfo | undefined {
    return this.activeWorktree;
  }

  clearActiveWorktree(): void {
    this.activeWorktree = undefined;
  }

  getExecutionLease(): ExecutionLeaseHandle | undefined {
    return undefined;
  }

  clearExecutionLease(): void {}

  async settleManagedWorktree(
    _worktree: WorktreeInfo,
    cleanup: ManagedWorktreeCleanup
  ): Promise<void> {
    this.settlements.push(cleanup);
  }

  async ensureRunnerLock(_workingFilePath: string | undefined): Promise<void> {
    this.ensureCalls += 1;
  }

  async releaseRunnerLock(): Promise<void> {
    this.releaseCalls += 1;
  }
}

class TestExecution implements WorkflowStartupExecutionPort {
  lifecycle: WorkflowStartupLifecyclePort | undefined;
  duringSetup: (() => void) | undefined;
  currentPrompt: { filePath: string; promptFile: PromptFile } | undefined = {
    filePath: "workflow.prompt.md",
    promptFile: { steps: [{ prompt: "one" }] },
  };
  preparedWorktree = "";
  started = false;
  cleared = false;
  readonly integration = new MockHarnessIntegration(undefined, false);

  currentPromptFile():
    { filePath: string; promptFile: PromptFile } | undefined {
    return this.currentPrompt;
  }

  executionState: QueueState["status"] = EXECUTION_STATES.IDLE;
  stopRequestCount = 0;

  getAuthoritativeExecutionState(): QueueState["status"] {
    return this.executionState;
  }

  getStopRequestCount(): number {
    return this.stopRequestCount;
  }

  async closeRetainedTerminalsForFreshRun(): Promise<void> {}

  syncCurrentPromptFileFromQueue(): void {}

  setExecutionRunRef(
    _runRef: Parameters<
      NonNullable<WorkflowStartupExecutionPort["setExecutionRunRef"]>
    >[0]
  ): void {}

  clearOutputBuffers(): void {
    this.cleared = true;
  }

  async prepareExecutionWorktree(historyFilePath: string): Promise<void> {
    this.preparedWorktree = historyFilePath;
    this.duringSetup?.();
  }

  createIntegrationForMode(_modeOverride?: HarnessId): HarnessIntegration {
    return this.integration;
  }

  async startWorkflowExecution(
    _integration: HarnessIntegration,
    _historyFilePath: string,
    _workingFilePath: string | undefined,
    _targetRunIndices: Map<string, number>
  ): Promise<void> {
    this.started = true;
  }

  reportMissingAssetWarning(): void {}

  getMissingAssetDirectories(): readonly string[] {
    return [];
  }

  getMissingAssetDedupeKey(missingDirectories: readonly string[]): string {
    return JSON.stringify(missingDirectories);
  }

  getDefinitionRevisionContext(): DefinitionRevisionContext {
    throw new Error("definition context is not used in this test");
  }

  getResolvedHistoryFilePath(): string {
    return "";
  }

  getActiveHistoryFilePath(): string {
    return "";
  }

  setActiveHistoryFilePath(_filePath: string): void {}

  startPending(): boolean {
    return false;
  }
}

class TestPort implements WorkflowStartupPipelinePort {
  readonly id = "pipeline-test";
  readonly platform = new MockPlatform();
  readonly workspaceFolderPath = process.cwd();
  readonly dashboardSink: IDashboardSink | undefined = undefined;
  readonly feedback: Array<{ severity: string; message: string }> = [];
  readonly userFeedbackSink: UserFeedbackSink = {
    notify: ({ severity, message }) =>
      this.feedback.push({ severity, message }),
  };
  usageSnapshots: readonly HarnessUsageSnapshot[] = [];
  readonly getHarnessUsageSnapshots = () => this.usageSnapshots;
  readonly queue: WorkflowStartupQueuePort;
  readonly history: WorkflowStartupHistoryPort;
  readonly execution = new TestExecution();
  readonly worktree = new TestWorktree();
  readonly status = new TestStatus();
  readonly detector = new MockHarnessIntegration(undefined, false);
  diagnostics: CompatibilityDiagnostic[] = [];
  approveCalls = 0;
  failed = false;

  constructor() {
    const queue = new PromptQueue(new WorkflowStateMachine());
    queue.loadPrompts({ steps: [{ prompt: "one" }] });
    this.queue = queue;
    this.history = new OutputHistoryManager(process.cwd());
  }

  getDetectorIntegration(): HarnessIntegration {
    return this.detector;
  }

  async analyzeWorkflowCompatibility(): Promise<CompatibilityDiagnostic[]> {
    return this.diagnostics;
  }

  async approveSecretGrants(): Promise<void> {
    this.approveCalls += 1;
  }

  failRuntime(): void {
    this.failed = true;
  }

  readonly hostCanProvidePty = true;
}

function createPipeline(): {
  pipeline: WorkflowStartupPipeline;
  port: TestPort;
} {
  const port = new TestPort();
  return { pipeline: new WorkflowStartupPipeline(port), port };
}

suite("WorkflowStartupPipeline", () => {
  function freshHighUsageSnapshot(): HarnessUsageSnapshot {
    const now = Date.now();
    return {
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      updatedAt: now,
      quota: {
        harnessId: HARNESS_IDS.CLAUDE_CLI,
        source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
        fetchedAt: now,
        staleAfterMs: 60_000,
        windows: [
          {
            id: "five-hour",
            kind: HARNESS_USAGE_WINDOW_KINDS.ROLLING,
            label: "5h",
            percentUsed: 95,
            resetAt: now + 60_000,
            windowMinutes: 300,
            unit: HARNESS_USAGE_UNITS.PERCENT,
            confidence: HARNESS_USAGE_CONFIDENCE.EXACT,
          },
        ],
      },
      observed: {},
    };
  }

  function configureUsageTracking(enabled: boolean): () => void {
    const original = ConfigurationUtils.getHarnessUsageSettings;
    ConfigurationUtils.getHarnessUsageSettings = () => ({
      ...CTRLYOKE_SETTINGS_DEFAULTS.usageTracking,
      enabled,
    });
    return () => {
      ConfigurationUtils.getHarnessUsageSettings = original;
    };
  }

  test("suppresses a fresh near-limit warning when usage tracking is disabled", () => {
    const restoreSettings = configureUsageTracking(false);
    try {
      const { pipeline, port } = createPipeline();
      port.usageSnapshots = [freshHighUsageSnapshot()];

      pipeline.warnBeforeWorkflowStart(
        port.queue.getState(),
        { harness: HARNESS_IDS.CLAUDE_CLI, steps: [{ prompt: "one" }] },
        undefined,
        false
      );

      assert.deepStrictEqual(port.feedback, []);
    } finally {
      restoreSettings();
    }
  });

  test("warns about a fresh near-limit snapshot when usage tracking is enabled", () => {
    const restoreSettings = configureUsageTracking(true);
    try {
      const { pipeline, port } = createPipeline();
      port.usageSnapshots = [freshHighUsageSnapshot()];

      pipeline.warnBeforeWorkflowStart(
        port.queue.getState(),
        { harness: HARNESS_IDS.CLAUDE_CLI, steps: [{ prompt: "one" }] },
        undefined,
        false
      );

      assert.strictEqual(port.feedback.length, 1);
      assert.match(port.feedback[0].message, /Quota warning/);
    } finally {
      restoreSettings();
    }
  });

  test("classifies a fresh start", () => {
    const { pipeline } = createPipeline();
    const result = pipeline.classifyContinuation(false, {
      steps: [{ prompt: "one" }],
    });

    assert.strictEqual(result.isAppendContinuation, false);
    assert.strictEqual(result.isIdleContinuation, false);
  });

  test("a published child run is never restarted in place: Re-run is refused before anything starts", async () => {
    // A child is re-run only by re-running its parent, which publishes a new
    // attempt beside it (plan, "Re-run applies only to top-level runs").
    class ChildQueue extends PromptQueue {
      override getState(): QueueState {
        return {
          ...super.getState(),
          childRun: {
            workflowKey: "root" as WorkflowKey,
            runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
            child: [{ segment: "abc123def456", attempt: 1 }],
          },
        };
      }
    }
    const port = new TestPort();
    const queue = new ChildQueue(new WorkflowStateMachine());
    queue.loadPrompts({ steps: [{ prompt: "one" }] });
    Object.defineProperty(port, "queue", { value: queue });

    await assert.rejects(
      () => new WorkflowStartupPipeline(port).execute(),
      (error: unknown) =>
        error instanceof ChildRunDirectActionError &&
        /Cannot re-run/.test(error.message)
    );
    assert.strictEqual(port.execution.started, false);
  });

  suite("unfinished steps", () => {
    function portWith(workflow: PromptFile): TestPort {
      const port = new TestPort();
      (port.queue as PromptQueue).loadPrompts(workflow);
      port.execution.currentPrompt = {
        filePath: "workflow.prompt.md",
        promptFile: workflow,
      };
      return port;
    }

    test("a start is refused, naming each enabled empty step and the final step", async () => {
      const port = portWith({
        steps: [
          { prompt: "one" },
          { prompt: "" },
          { type: "script", script: "  " },
          { prompt: "", enabled: false },
        ],
        finalStep: { prompt: "" },
      });

      await assert.rejects(
        () => new WorkflowStartupPipeline(port).execute(),
        /Step 2, Step 3 and Final step are empty/
      );
      assert.strictEqual(port.execution.started, false);
      assert.strictEqual(port.failed, false, "a refusal is not a failed run");
      assert.ok(
        port.feedback.some(
          (entry) =>
            entry.severity === "error" && /Step 2, Step 3/.test(entry.message)
        )
      );
    });

    test("a start is refused for an unresolved step preset reference, naming why", async () => {
      const unresolved = (extra = {}) => ({
        prompt: "",
        presetLink: {
          preset: "nowhere",
          fingerprint: "f",
          unresolved: "Step preset 'nowhere' is not defined in this workflow.",
        },
        ...extra,
      });
      const port = portWith({
        steps: [{ prompt: "one" }, unresolved()],
      } as PromptFile);

      await assert.rejects(
        () => new WorkflowStartupPipeline(port).execute(),
        /Step 2 can't be used: Step preset 'nowhere' is not defined/
      );
      assert.strictEqual(port.execution.started, false);

      const disabled = portWith({
        steps: [{ prompt: "one" }, unresolved({ enabled: false })],
      } as PromptFile);
      await new WorkflowStartupPipeline(disabled).execute();
      assert.strictEqual(disabled.execution.started, true);
    });

    test("a continue is refused the same way", async () => {
      const port = portWith({ steps: [{ prompt: "one" }, { prompt: "" }] });

      await assert.rejects(
        () => new WorkflowStartupPipeline(port).execute(undefined, true),
        /Step 2 is empty, so this workflow can't run until it is written, disabled or deleted/
      );
      assert.strictEqual(port.execution.started, false);
    });

    test("a disabled empty step does not stop a start", async () => {
      const port = portWith({
        steps: [{ prompt: "one" }, { prompt: "", enabled: false }],
      });

      await new WorkflowStartupPipeline(port).execute();

      assert.ok(
        !port.feedback.some((entry) => /is empty|are empty/.test(entry.message))
      );
    });
  });

  test("runs the secrets preflight after approval", async () => {
    const { pipeline, port } = createPipeline();

    await pipeline.preflightSecrets();

    assert.strictEqual(port.approveCalls, 1);
  });

  test("resolves and stores the worktree selection", async () => {
    const { pipeline, port } = createPipeline();

    await pipeline.resolveWorktree();

    assert.strictEqual(port.worktree.resolution.origin, "default");
  });

  test("resolves a substituted run-start branch before worktree preflight", async () => {
    const { pipeline, port } = createPipeline();
    const authored = {
      worktree: { mode: "named" as const, branch: "{{branch}}" },
      vars: { branch: "feature/substituted" },
    };
    const resolved = VarSubstitutor.applyToRunStartWorktree(
      authored,
      false,
      authored.vars
    );
    await pipeline.resolveWorktree(
      false,
      resolved.workflow,
      resolved.defaultWorktree
    );
    assert.strictEqual(
      port.worktree.resolution.config?.mode === WORKTREE_MODES.NAMED
        ? port.worktree.resolution.config.branch
        : undefined,
      "feature/substituted"
    );
    assert.strictEqual(authored.worktree.branch, "{{branch}}");
  });

  test("a root preset reference resolves at run start with its fields substituted", async () => {
    const { pipeline, port } = createPipeline();
    const authored: PromptFile = {
      vars: { lane: "docs" },
      worktreePresets: {
        lane: { mode: "named", branch: "agent/{{lane}}", setup: "npm ci" },
      },
      worktree: { use: "lane" },
      steps: [{ prompt: "one" }],
    };
    const view = RunStartView.resolve(authored, false);
    await pipeline.resolveWorktree(false, view.workflow, view.defaultWorktree);
    assert.deepStrictEqual(port.worktree.resolution.config, {
      mode: WORKTREE_MODES.NAMED,
      branch: "agent/docs",
      setup: "npm ci",
    });
    assert.strictEqual(port.worktree.resolution.origin, "authored");
    assert.deepStrictEqual(authored.worktree, { use: "lane" });
  });

  test("a root reference its own catalog lacks fails the run before anything starts", async () => {
    const { pipeline, port } = createPipeline();
    (port.queue as PromptQueue).loadPrompts({
      worktree: { use: "missing" },
      steps: [{ prompt: "one" }],
    });

    await pipeline.execute();

    assert.strictEqual(port.execution.started, false);
    assert.strictEqual(port.execution.preparedWorktree, "");
    assert.strictEqual(port.failed, true);
    assert.deepStrictEqual(port.status.reports.at(-1), {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      message:
        "Execution failed: worktree: Preset 'missing' isn't defined in this workflow.",
    });
  });

  test("allows a compatible workflow through the hard-fail preflight", async () => {
    const { pipeline, port } = createPipeline();

    assert.strictEqual(await pipeline.preflightCompatibility(), true);
    assert.strictEqual(port.failed, false);
  });

  test("accepts a ready harness", async () => {
    const { pipeline } = createPipeline();

    assert.strictEqual(
      await pipeline.ensureHarnessReadiness(undefined, "workflow.prompt.md"),
      true
    );
  });

  test("settles run identity before acquiring the runner lock", async () => {
    const { pipeline, port } = createPipeline();

    await pipeline.promoteRunAndInitializeHistory(
      undefined,
      false,
      true,
      pipeline.classifyContinuation(false, { steps: [{ prompt: "one" }] })
    );

    assert.strictEqual(port.worktree.ensureCalls, 1);
  });

  test("starts the lock heartbeat before worktree setup outlasts the stale window", async () => {
    const { pipeline, port } = createPipeline();
    let heartbeatStarted = false;
    let heartbeatCount = 0;
    port.execution.lifecycle = {
      isStartPending: () => false,
      beginExecution: () => {},
      getRunIdentity: () => ({
        workflowKey: "workflow-key" as WorkflowKey,
        runRef: "run-ref" as RunRef,
        lockWorkspaceRoot: process.cwd(),
      }),
      acquireExecutionLease: async () => {},
      ownsExecutionReservation: () => true,
      startRunnerLockHeartbeat: () => {
        heartbeatStarted = true;
      },
      restoreRetainedIntegrations: async () => {},
      executeWorkflow: async () => {},
      settleExecution: async () => {},
    };
    port.execution.duringSetup = () => {
      let elapsed = 0;
      while (elapsed <= STALE_HEARTBEAT_MS) {
        if (heartbeatStarted) heartbeatCount += 1;
        elapsed += HEARTBEAT_INTERVAL_MS;
      }
    };
    const classification = pipeline.classifyContinuation(false, {
      steps: [{ prompt: "one" }],
    });
    const startup = await pipeline.promoteRunAndInitializeHistory(
      undefined,
      false,
      true,
      classification
    );

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.ok(heartbeatCount > 1);
  });

  test("prepares the worktree, creates integration, and dispatches", async () => {
    const { pipeline, port } = createPipeline();
    const classification = pipeline.classifyContinuation(false, {
      steps: [{ prompt: "one" }],
    });
    const startup = await pipeline.promoteRunAndInitializeHistory(
      undefined,
      false,
      true,
      classification
    );

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.strictEqual(port.execution.preparedWorktree, "");
    assert.strictEqual(port.execution.started, true);
  });

  async function prepareStartup(pipeline: WorkflowStartupPipeline) {
    return pipeline.promoteRunAndInitializeHistory(
      undefined,
      false,
      true,
      pipeline.classifyContinuation(false, { steps: [{ prompt: "one" }] })
    );
  }

  // Continuing a stopped run stays STOPPED until the executor flips it to
  // RUNNING at dispatch. A setup-stop guard keyed on that state silently
  // refused every Continue / appended prompt on a stopped run.
  test("dispatches a run that was already STOPPED before startup began", async () => {
    const { pipeline, port } = createPipeline();
    port.execution.executionState = EXECUTION_STATES.STOPPED;
    const startup = await prepareStartup(pipeline);

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.strictEqual(port.execution.started, true);
    assert.strictEqual(port.worktree.releaseCalls, 0);
  });

  test("does not dispatch when stop is requested during worktree setup", async () => {
    const { pipeline, port } = createPipeline();
    port.execution.executionState = EXECUTION_STATES.STOPPED;
    port.execution.duringSetup = () => {
      port.execution.stopRequestCount += 1;
    };
    const startup = await prepareStartup(pipeline);

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.strictEqual(port.execution.started, false);
    assert.strictEqual(port.worktree.releaseCalls, 1);
  });

  // The header shows Stop only for a running run, and Stop/Pause resolve the
  // executing instance by its RUNNING registration — so a long setup must
  // already be RUNNING, for continuations as well as fresh starts.
  test("is RUNNING for the whole worktree setup", async () => {
    const { pipeline, port } = createPipeline();
    let statusDuringSetup: string | undefined;
    port.execution.duringSetup = () => {
      statusDuringSetup = port.queue.getRuntimeStateMachine().status;
    };
    const startup = await prepareStartup(pipeline);

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.strictEqual(statusDuringSetup, EXECUTION_STATES.RUNNING);
    assert.strictEqual(port.execution.started, true);
  });

  test("a pause during worktree setup takes effect before any step dispatches", async () => {
    const { pipeline, port } = createPipeline();
    port.execution.duringSetup = () => {
      port.queue.getRuntimeStateMachine().pause();
    };
    const startup = await prepareStartup(pipeline);

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.strictEqual(port.execution.started, false);
    assert.strictEqual(
      port.queue.getRuntimeStateMachine().status,
      EXECUTION_STATES.PAUSED
    );
    // A paused run keeps its reservations for Resume.
    assert.strictEqual(port.worktree.releaseCalls, 0);
  });

  test("announces a continuation before setup and re-announces only for terminal reuse", async () => {
    const { pipeline, port } = createPipeline();
    const announcements: Array<{ order: string; reuse: unknown }> = [];
    (port as any).dashboardSink = {
      updateExecutionStarted: (...args: unknown[]) =>
        announcements.push({ order: "announce", reuse: args[5] }),
    };
    port.execution.duringSetup = () => {
      announcements.push({ order: "setup", reuse: undefined });
    };
    port.execution.integration.canReuseRunningTerminal = () => true;
    const startup = await prepareStartup(pipeline);

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      { ...startup, isAppendContinuation: true, prevSettledStepCount: 0 }
    );

    assert.deepStrictEqual(announcements, [
      { order: "announce", reuse: undefined },
      { order: "setup", reuse: undefined },
      { order: "announce", reuse: true },
    ]);
  });

  test("skips worktree setup when stop is requested before it starts", async () => {
    const { pipeline, port } = createPipeline();
    const startup = await prepareStartup(pipeline);
    port.execution.stopRequestCount += 1;
    let setupRan = false;
    port.execution.duringSetup = () => {
      setupRan = true;
    };

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.strictEqual(setupRan, false);
    assert.strictEqual(port.execution.started, false);
    assert.strictEqual(port.worktree.releaseCalls, 1);
  });

  test("reports the failed step before the queue status advances", () => {
    const { pipeline, port } = createPipeline();
    const state = (port.queue as any).state as QueueState;
    state.results[0].status = STEP_STATUS.RUNNING;
    const reported: number[] = [];
    (port as any).dashboardSink = {
      updateStepStatus: (stepIndex: number) => reported.push(stepIndex),
    };

    const failedStepIndex =
      pipeline.finalizeFailedStepBeforeStatusFlip("startup failed");

    assert.strictEqual(failedStepIndex, 0);
    assert.deepStrictEqual(reported, [0]);
    assert.strictEqual(port.queue.getState().currentIndex, 1);
  });

  // The executor fails the step, advances past it, and only then rethrows.
  // Treating that rethrow as a startup failure used to fail the next,
  // never-started step with the same message, putting error icons on two steps.
  test("leaves the next step alone when the executor already recorded the failure", async () => {
    const { pipeline, port } = createPipeline();
    const steps = [{ prompt: "one" }, { prompt: "two" }];
    (port.queue as PromptQueue).loadPrompts({ steps });
    port.execution.currentPrompt = {
      filePath: "workflow.prompt.md",
      promptFile: { steps },
    };
    const state = (port.queue as any).state as QueueState;
    port.execution.startWorkflowExecution = async () => {
      state.results[0].status = STEP_STATUS.FAILED;
      state.currentIndex = 1;
      throw new RecordedTargetFailureError(
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        new Error('Secret "B" is missing')
      );
    };

    await pipeline.execute();

    assert.strictEqual(port.failed, true);
    assert.strictEqual(state.results[1].status, STEP_STATUS.PENDING);
    assert.strictEqual(port.queue.getState().currentIndex, 1);
    assert.deepStrictEqual(port.status.reports.at(-1), {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      message: 'Execution failed: Secret "B" is missing',
    });
  });

  suite(
    "a run-start variable that fails substitution fails the start before any side effect",
    () => {
      const CASES: ReadonlyArray<{
        readonly field: string;
        readonly workflow: PromptFile;
        readonly message: RegExp;
      }> = [
        {
          field: "steps[].harness",
          workflow: {
            vars: { h: "not-a-harness" },
            steps: [{ prompt: "one", harness: "{{h}}" as never }],
          },
          message: /steps\[0\]\.harness: variable "h" is "not-a-harness"/,
        },
        {
          field: "steps[].enabled",
          workflow: {
            vars: { on: "maybe" },
            steps: [{ prompt: "one", enabled: "{{on}}" as never }],
          },
          message: /steps\[0\]\.enabled: variable "on" is "maybe"/,
        },
        {
          field: "maxSteps",
          workflow: {
            vars: { max: "lots" },
            maxSteps: "{{max}}" as never,
            steps: [{ prompt: "one" }],
          },
          message: /maxSteps: variable "max" is "lots"/,
        },
        {
          field: "worktree.branch",
          workflow: {
            worktree: { mode: WORKTREE_MODES.NAMED, branch: "{{branch}}" },
            steps: [{ prompt: "one" }],
          },
          message:
            /worktree\.branch: variable "branch" in "\{\{branch\}\}" is not defined/,
        },
      ];

      for (const { field, workflow, message } of CASES) {
        test(field, async () => {
          const { pipeline, port } = createPipeline();
          (port.queue as PromptQueue).loadPrompts(workflow);
          port.execution.currentPrompt = {
            filePath: "workflow.prompt.md",
            promptFile: workflow,
          };
          await pipeline.execute();

          assert.strictEqual(port.failed, true);
          assert.match(port.status.reports.at(-1)?.message ?? "", message);
          assert.strictEqual(port.approveCalls, 0, "secrets were not approved");
          assert.strictEqual(port.worktree.ensureCalls, 0, "no runner lock");
          assert.strictEqual(port.execution.preparedWorktree, "");
          assert.strictEqual(port.execution.started, false);
        });
      }
    }
  );

  test("fails and reports the in-flight step for a startup failure", async () => {
    const { pipeline, port } = createPipeline();
    const state = (port.queue as any).state as QueueState;
    port.execution.startWorkflowExecution = async () => {
      state.results[0].status = STEP_STATUS.RUNNING;
      throw new Error("EPERM");
    };

    await pipeline.execute();

    assert.strictEqual(state.results[0].status, STEP_STATUS.FAILED);
    assert.deepStrictEqual(port.status.reports.at(-1), {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      message: "Execution failed: EPERM",
    });
  });

  test("settles a provisioned managed worktree on an early failure", async () => {
    const { pipeline, port } = createPipeline();
    port.worktree.activeWorktree = {
      mode: WORKTREE_MODES.MANAGED,
    } as WorktreeInfo;

    await pipeline.settleProvisionedWorktreeAfterEarlyFailure();

    assert.deepStrictEqual(port.worktree.settlements, [
      { artifactsClean: true },
    ]);
    assert.strictEqual(port.worktree.activeWorktree, undefined);
  });

  // The port's settlement is the instance's stop-abortable one; calling the
  // manager directly is what left a stopped lane waiting out its siblings.
  test("settles a provisioned managed worktree through the port when stopped during setup", async () => {
    const { pipeline, port } = createPipeline();
    port.execution.duringSetup = () => {
      port.worktree.activeWorktree = {
        mode: WORKTREE_MODES.MANAGED,
      } as WorktreeInfo;
      port.execution.stopRequestCount += 1;
    };
    const startup = await prepareStartup(pipeline);

    await pipeline.prepareWorktreeAndDispatch(
      undefined,
      false,
      "workflow.prompt.md",
      startup
    );

    assert.strictEqual(port.execution.started, false);
    assert.deepStrictEqual(port.worktree.settlements, [
      { artifactsClean: true },
    ]);
    assert.strictEqual(port.worktree.activeWorktree, undefined);
    assert.strictEqual(port.worktree.releaseCalls, 1);
  });

  test("releases the lineage lock on an early failure", async () => {
    const { pipeline, port } = createPipeline();

    await pipeline.releaseLineageLockAfterEarlyFailure();

    assert.strictEqual(port.worktree.releaseCalls, 1);
  });

  test("finalizes a promoted run when history initialization never assigned its path", async () => {
    const { pipeline, port } = createPipeline();
    const workflowKey = "workflow-key" as WorkflowKey;
    const runRef = WorkflowPaths.formatRunRef(Date.now()) as RunRef;
    (port.queue as any).state.workflowKey = workflowKey;
    (pipeline as any).promotedRunAddress = { workflowKey, runRef };
    const finalizedPaths: string[] = [];
    (port.history as any).finalizeRun = async (filePath: string) => {
      finalizedPaths.push(filePath);
    };

    const finalizedPath = await pipeline.finalizePromotedRunAfterEarlyFailure();

    assert.strictEqual(
      finalizedPath,
      port.history.getHistoryFilePath(workflowKey, runRef)
    );
    assert.deepStrictEqual(finalizedPaths, [finalizedPath]);
  });

  // A prompt appended to a run whose final step already finished is an append
  // continuation, not Continue, but it must leave the final step in the same
  // state: back in the QUEUE phase, with the next pass numbered after the
  // finished one. Left in FINAL_STEP, a client loading the run mid-step drew
  // no running row and the drained queue re-ran the finished pass.
  test("an append continuation after a finished final step returns it to the queue phase", async () => {
    const { pipeline, port } = createPipeline();
    const queue = new PromptQueue(new WorkflowStateMachine());
    queue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "appended" }],
      finalStep: { prompt: "final" },
    });
    const state = (queue as any).state;
    state.results[0].status = STEP_STATUS.COMPLETED;
    state.currentIndex = 1;
    state.workflowKey = "workflow-key" as WorkflowKey;
    state.runRef = WorkflowPaths.formatRunRef(Date.now()) as RunRef;
    await queue.setFinalStepRuntime({
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 8,
      status: STEP_STATUS.COMPLETED,
    });
    (port as any).queue = queue;
    (port.history as any).loadHistory = async () => ({ orderedEntries: [] });
    port.execution.executionState = EXECUTION_STATES.COMPLETED;

    const classification = pipeline.classifyContinuation(false, {
      steps: [{ prompt: "one" }, { prompt: "appended" }],
    });
    assert.strictEqual(classification.isAppendContinuation, true);
    await pipeline.promoteRunAndInitializeHistory(
      undefined,
      false,
      false,
      classification
    );

    const runtime = queue.getFinalStepRuntime();
    assert.strictEqual(runtime?.phase, FINAL_STEP_PHASES.QUEUE);
    assert.strictEqual(runtime?.loopCount, 9);
  });
});
