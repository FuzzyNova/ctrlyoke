import * as assert from "assert";
import { ChildRunDirectActionError } from "../../core/orchestration/ChildRunDirectAction";
import { SubWorkflowControlRelay } from "../../core/orchestration/SubWorkflowControlRelay";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import type { IEvent, IPty } from "node-pty";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import {
  allowNewWork,
  ProcessReplacingError,
  refuseNewWork,
} from "../../utils/ProcessReplacementGate";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import type { WorkflowExecutionContext } from "../../core/WorkflowExecutor";
import { PromptFileResolver } from "../../core/PromptFileResolver";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import {
  HarnessIntegration,
  HarnessStatus,
} from "../../core/HarnessIntegration";
import { IntegrationFactory } from "../../core/IntegrationFactory";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { ScriptProcessRunner } from "../../core/orchestration/ScriptProcessRunner";
import { WorkflowStartupPipeline } from "../../core/orchestration/WorkflowStartupPipeline";
import { PlatformAdapter } from "../../platform/PlatformAdapter";
import {
  APPROVAL_DECISIONS,
  CLI_EVENT_TYPES,
  ACTION_TYPES,
  CONTEXT_RESOLUTION_FAILURE_MODES,
  DERIVED_NOTIFICATION_EVENTS,
  EXECUTION_MODES,
  EXECUTION_PHASES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HEADLESS_APPROVAL_POLICIES,
  HEADLESS_STEER_DELIVERIES,
  HOOK_EVENT_NAMES,
  WORKFLOW_ATTEMPT_COMMANDS,
  MESSAGE_TYPES,
  PARALLEL_GROUP_ADMISSION,
  RUN_CANCEL_CAUSES,
  STEP_STATUS,
  HARNESS_IDS,
  STATUS_MESSAGE_SEVERITY,
  TERMINAL_END_REASONS,
  USER_FEEDBACK_SEVERITY,
  WORKTREE_MODES,
  type HarnessId,
  type TerminalEndReason,
  INTERACTIVE_TERMINAL_MODES,
} from "../../types/DashboardConstants";
import {
  PromptStep,
  WorkflowStep,
  type RunRef,
  type WorkflowKey,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunAddress,
  SubWorkflowControl,
  ChildRunPath,
} from "../../types/SubWorkflowTypes";
import type {
  UserFeedback,
  UserFeedbackSink,
} from "../../core/UserFeedbackSink";
import type { ResolvedProperties } from "../../types/ExecutionPropertyTypes";
import type { CompatibilityDiagnostic } from "../../types/CompatibilityTypes";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type { HeadlessControlTargetMessage } from "../../types/WebviewMessageTypes";
import { PostMessageDashboardSink } from "../../ui/PostMessageDashboardSink";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { parseAtReferences } from "../../utils/FileReferenceParser";
import type { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { ExecutionLeaseConflictError } from "../../core/orchestration/ExecutionRootLeaseManager";
import { configService } from "../../config/CtrlYokeConfigService";
import { captureRunSettingsSnapshot } from "../../core/orchestration/SettingsDefaultsSources";
import { secretGrantsTrustStore } from "../../config/SecretGrantsTrustStore";
import {
  initPtyProcessManager,
  PtySession,
} from "../../core/harness/PtyProcessManager";
import { spawnIdentityHash } from "../../types/ExecutionSpawnIdentity";
import type { CliEvent } from "../../types/CliOutputTypes";

function createResolvedProperties(
  overrides: Partial<ResolvedProperties> = {}
): ResolvedProperties {
  return {
    harness: HARNESS_IDS.COPILOT_CLI,
    model: "test-model",
    executionMode: EXECUTION_MODES.INTERACTIVE,
    resumeSession: true,
    mcpServers: null,
    hooks: null,
    toolPermissions: null,
    ...overrides,
  };
}

function integrationCacheKey(props: ResolvedProperties): string {
  return `${props.harness}::${spawnIdentityHash(props)}`;
}

/** Integrations a fresh-session prompt displaced from `props`' spawn identity. */
function supersededIntegrations(
  instance: WorkflowInstance,
  props: ResolvedProperties
): HarnessIntegration[] {
  const key = integrationCacheKey(props);
  const registries: Map<string, HarnessIntegration>[] = [
    (instance as any).executionIntegrations,
    (instance as any).liveReusableIntegrations,
  ];
  return registries.flatMap((registry) =>
    [...registry]
      .filter(([candidate]) => candidate.startsWith(`${key}::superseded:`))
      .map(([, integration]) => integration)
  );
}

async function loadPromptFileForTest(
  instance: WorkflowInstance,
  filePath: string,
  promptFile: { steps?: unknown[] }
): Promise<void> {
  const loader = (instance as any).promptFileLoader;
  const parser = (instance as any).promptFileParser;
  const parsePromptFile = parser.parsePromptFile.bind(parser);
  loader.loadPromptFile = async () => `${filePath}.working`;
  parser.parsePromptFile = async (requestedPath: string) =>
    requestedPath === filePath ? promptFile : parsePromptFile(requestedPath);
  (instance as any).setupPromptFileWatcher = () => {};
  const queue = instance.promptQueue;
  const clearQueue = queue.clearQueue.bind(queue);
  queue.clearQueue = () => {};
  try {
    assert.strictEqual(await instance.loadPromptFile(filePath), true);
  } finally {
    queue.clearQueue = clearQueue;
  }
}

/** Test-only shim mirroring OutputHistoryManager.test.ts's initTestRun helper. */
async function initTestRun(
  manager: OutputHistoryManager,
  workspaceRoot: string,
  nameHint: string
): Promise<{ filePath: string; runCount: number }> {
  const workflowKey = await WorkflowPaths.allocateWorkflowKey(
    workspaceRoot,
    nameHint
  );
  const runRef = WorkflowPaths.formatRunRef(Date.now());
  const runDir = WorkflowPaths.runDir(workspaceRoot, workflowKey, runRef);
  return manager.initializeRunAt(workflowKey, runRef, runDir, 1, Date.now());
}

class MockPlatform implements PlatformAdapter {
  readonly interactiveTerminal = INTERACTIVE_TERMINAL_MODES.EMBEDDED_PTY;
  getConfig<T>(_key: string, defaultValue: T): T {
    return defaultValue;
  }
  getWorkspaceRoot(): string {
    return process.cwd();
  }
  getWorkspaceRoots(): string[] {
    return [process.cwd()];
  }
  getNamedWorkspaceRoots() {
    return [{ name: "root", fsPath: process.cwd() }];
  }
  getExtensionPath(): string {
    return process.cwd();
  }
}

class IneligibleMockPlatform extends MockPlatform {
  override getNamedWorkspaceRoots() {
    return [];
  }
}

class MockHarnessIntegration extends HarnessIntegration {
  async initialize(): Promise<void> {}

  async sendPrompt(
    _prompt: PromptStep,
    _needsCompletionDetection?: boolean
  ): Promise<boolean> {
    return true;
  }

  getStatus(): { available: boolean; message: string; strategy: string } {
    return { available: true, message: "ready", strategy: "mock" };
  }

  isIntegrationAvailable(): boolean {
    return true;
  }

  getIntegrationMode(): string {
    return HARNESS_IDS.COPILOT_CLI;
  }

  getInitializationStatus(): HarnessStatus {
    return HarnessStatus.Ready;
  }

  isReady(): boolean {
    return true;
  }

  protected async cancelImplementation(): Promise<void> {}
}

class SteerableMockHarnessIntegration extends MockHarnessIntegration {
  private activitySessionId?: string;
  private headlessControlSessionId?: string;
  readonly steerMessages: string[] = [];
  readonly steerSessionIds: Array<string | undefined> = [];
  readonly interruptedSessionIds: Array<string | undefined> = [];
  interruptResult = false;

  setActivitySessionId(sessionId: string): void {
    this.activitySessionId = sessionId;
  }

  override getActivitySessionId(): string | undefined {
    return this.activitySessionId;
  }

  setHeadlessControlSessionId(sessionId: string): void {
    this.headlessControlSessionId = sessionId;
  }

  override getHeadlessControlSessionId(): string | undefined {
    return this.headlessControlSessionId;
  }

  publishHeadlessControlTarget(target: HeadlessControlTargetMessage): void {
    this.headlessControlTargetEmitter.fire(target);
  }

  override async sendSteerMessage(
    text: string,
    sessionId?: string
  ): Promise<boolean> {
    this.steerMessages.push(text);
    this.steerSessionIds.push(sessionId);
    return true;
  }

  override async interruptHeadlessTurn(sessionId?: string): Promise<boolean> {
    this.interruptedSessionIds.push(sessionId);
    return this.interruptResult;
  }
}

class MockPty implements IPty {
  readonly pid = 1;
  readonly cols = 80;
  readonly rows = 24;
  readonly process = "test";
  handleFlowControl = false;
  readonly onData: IEvent<string> = () => ({ dispose: () => {} });
  readonly onExit: IEvent<{ exitCode: number; signal?: number }> = () => ({
    dispose: () => {},
  });

  resize(): void {}
  clear(): void {}
  write(): void {}
  kill(): void {}
  pause(): void {}
  resume(): void {}
}

function createPtySession(
  sessionId: string,
  workflowId: string,
  kind: "ai-cli" | "shell" = "ai-cli"
): PtySession {
  return new PtySession(
    sessionId,
    workflowId,
    "test session",
    0,
    kind,
    new MockPty()
  );
}

/**
 * Stands in for a `CliIntegration` holding a live interactive PTY, so
 * cross-integration session takeover can be exercised without a real harness.
 */
class SessionHoldingMockHarnessIntegration extends MockHarnessIntegration {
  private heldAiSessionId?: string;
  private heldPtySessionId?: string;
  readonly releasedAiSessions: string[] = [];

  holdAiSession(aiSessionId: string, ptySessionId: string): void {
    this.heldAiSessionId = aiSessionId;
    this.heldPtySessionId = ptySessionId;
  }

  override ownsLiveAiSession(aiSessionId: string): boolean {
    return this.heldAiSessionId === aiSessionId;
  }

  override async releaseLiveAiSession(
    aiSessionId: string
  ): Promise<string | undefined> {
    if (!this.ownsLiveAiSession(aiSessionId)) {
      return undefined;
    }
    this.releasedAiSessions.push(aiSessionId);
    const ptySessionId = this.heldPtySessionId;
    this.heldAiSessionId = undefined;
    this.heldPtySessionId = undefined;
    return ptySessionId;
  }
}

class MockIntegrationFactory extends IntegrationFactory {
  constructor(platform: PlatformAdapter) {
    super(platform);
  }

  override createForExecution(_harness: HarnessId): HarnessIntegration {
    return new SessionHoldingMockHarnessIntegration(undefined, false);
  }
}

async function startQueueExecution(instance: WorkflowInstance): Promise<void> {
  const queue = instance.promptQueue;
  if (queue.getState().steps.length === 0) {
    return;
  }

  if (queue.getRuntimeStateMachine().startExecution()) {
    await queue.commitRuntimeTransition({ persist: false });
  }
}

function createSummaryTestInstance(): WorkflowInstance {
  const platform = new MockPlatform();
  return new WorkflowInstance(
    platform,
    {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    } as any,
    new MockIntegrationFactory(platform),
    () => new MockHarnessIntegration(undefined, false),
    () => {},
    () => {},
    process.cwd()
  );
}

async function markQueueCompleted(instance: WorkflowInstance): Promise<void> {
  const queue = instance.promptQueue;
  queue.getRuntimeStateMachine().complete();
  await queue.commitRuntimeTransition({ persist: false });
}

suite("WorkflowInstance target resources", () => {
  test("forwards stop and pause controls to a registered sub-workflow", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const calls: string[] = [];
    const handle = {
      workflowKey: "child",
      runRef: "run-child",
      done: new Promise(() => {}),
      async stop() {
        calls.push("stop");
      },
      async pause() {
        calls.push("pause");
      },
      async cancelPause() {
        calls.push("cancelPause");
      },
    };
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    try {
      (instance as any).registerActiveTarget(target, 0, handle);
      const runtime = instance.promptQueue.getRuntimeStateMachine();
      runtime.startExecution();
      await instance.pause();
      assert.strictEqual(runtime.status, EXECUTION_STATES.PAUSING);
      await instance.resume();
      assert.strictEqual(runtime.status, EXECUTION_STATES.RUNNING);
      await instance.pause();
      await instance.cancelPause();
      assert.ok(calls.includes("pause"));
      assert.ok(calls.includes("cancelPause"));
      (instance as any).registerActiveTarget(target, 0, null);
      const forwardedBeforeClearCheck = calls.length;
      await instance.pause();
      await instance.cancelPause();
      assert.strictEqual(calls.length, forwardedBeforeClearCheck);
      (instance as any).registerActiveTarget(target, 0, handle);
      const stopStartedAt = Date.now();
      await instance.stop();
      assert.ok(Date.now() - stopStartedAt < 8000);
      assert.ok(calls.includes("stop"));
    } finally {
      instance.dispose();
    }
  });

  test("stopChild stops exactly the named descendant and hands a deeper path down", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const workflowKey = "root-lineage" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    instance.getRunAddress = () => ({ workflowKey, runRef });
    const calls: string[] = [];
    const handleFor = (segment: string) => ({
      address: {
        workflowKey,
        runRef,
        child: [{ segment, attempt: 1 }],
      } as ChildRunAddress,
      done: new Promise(() => {}),
      async stop() {
        calls.push(`stop:${segment}`);
      },
      async pause() {},
      async cancelPause() {},
      async stopChild(childPath: ChildRunPath) {
        calls.push(
          `below:${segment}:${childPath.map((entry) => entry.segment).join("/")}`
        );
      },
    });
    try {
      (instance as any).registerActiveTarget(
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        0,
        handleFor("member-a")
      );
      (instance as any).registerActiveTarget(
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        0,
        handleFor("member-b")
      );

      await instance.stopChild([{ segment: "member-b", attempt: 1 }]);
      assert.deepStrictEqual(calls, ["stop:member-b"]);

      await instance.stopChild([
        { segment: "member-a", attempt: 1 },
        { segment: "p2", attempt: 1 },
      ]);
      assert.deepStrictEqual(calls, ["stop:member-b", "below:member-a:p2"]);

      // A different attempt, or a child that already settled, is a no-op.
      await instance.stopChild([{ segment: "member-b", attempt: 2 }]);
      await instance.stopChild([{ segment: "gone", attempt: 1 }]);
      assert.strictEqual(calls.length, 2);
    } finally {
      instance.dispose();
    }
  });

  test("release of an unstarted child removes its staging directory", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cy-child-staging-"));
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      root
    );
    try {
      const target = {
        parent: {
          workflowKey: "parent" as WorkflowKey,
          runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
        },
        segment: "p1",
      };
      const dir = WorkflowPaths.childStagingRunDir(root, target, "token");
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, WorkflowPaths.WORKING_FILE_NAME);
      await fs.writeFile(file, "{}");
      (instance.promptQueue as any).pendingChildRunLaunch = target;
      (instance.promptQueue as any).state.workingFilePath = file;
      await instance.releaseLaunchReservation();
      await assert.rejects(fs.access(dir));
    } finally {
      instance.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("stopChild while a step launches ignores only an attempt older than the recorded one", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    instance.getRunAddress = () => ({
      workflowKey: "root-lineage" as WorkflowKey,
      runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
    });
    const target = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 1,
    } as const;
    try {
      const relay = new SubWorkflowControlRelay();
      (instance as any).registerActiveTarget(target, 0, relay);
      (instance.promptQueue as any).workflowFile = {
        steps: [],
        finalStep: { _runtime: { childRunsByPass: { 2: { attempt: 2 } } } },
      };
      // Older than the recorded attempt: a settled attempt's stale stop.
      assert.strictEqual(
        await instance.stopChild([{ segment: "final-2", attempt: 1 }]),
        false
      );
      assert.strictEqual(relay.wasStopRequested, false);
      // Naming the recorded attempt: the attempt being resumed, so it latches.
      assert.strictEqual(
        await instance.stopChild([{ segment: "final-2", attempt: 2 }]),
        true
      );
      assert.strictEqual(relay.wasStopRequested, true);
    } finally {
      instance.dispose();
    }
  });

  test("stopChild while a step launches latches a newer attempt than the recorded one", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    instance.getRunAddress = () => ({
      workflowKey: "root-lineage" as WorkflowKey,
      runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
    });
    try {
      const relay = new SubWorkflowControlRelay();
      (instance as any).registerActiveTarget(
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        0,
        relay
      );
      (instance.promptQueue as any).workflowFile = {
        steps: [],
        finalStep: { _runtime: { childRunsByPass: { 2: { attempt: 2 } } } },
      };
      assert.strictEqual(
        await instance.stopChild([{ segment: "final-2", attempt: 3 }]),
        true
      );
      assert.strictEqual(relay.wasStopRequested, true);
    } finally {
      instance.dispose();
    }
  });

  test("stopChild while a step launches with no record latches any attempt", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    instance.getRunAddress = () => ({
      workflowKey: "root-lineage" as WorkflowKey,
      runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
    });
    try {
      const relay = new SubWorkflowControlRelay();
      (instance as any).registerActiveTarget(
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        0,
        relay
      );
      (instance.promptQueue as any).workflowFile = {
        steps: [],
        finalStep: { _runtime: {} },
      };
      assert.strictEqual(
        await instance.stopChild([{ segment: "final-2", attempt: 7 }]),
        true
      );
      assert.strictEqual(relay.wasStopRequested, true);
    } finally {
      instance.dispose();
    }
  });

  test("stopChild latches a stop for a child still launching and replays it when the handle binds", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const workflowKey = "root-lineage" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    instance.getRunAddress = () => ({ workflowKey, runRef });
    try {
      // The step registered its relay before its child exists: no address.
      const relay = new SubWorkflowControlRelay();
      (instance as any).registerActiveTarget(
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        0,
        relay
      );
      assert.strictEqual(relay.address, undefined);

      // A path naming nothing live or launching reports false (the request
      // is then dropped), and a path below a launching child has no target.
      assert.strictEqual(
        await instance.stopChild([{ segment: "final-3", attempt: 1 }]),
        false
      );
      assert.strictEqual(
        await instance.stopChild([
          { segment: "final-2", attempt: 1 },
          { segment: "p1", attempt: 1 },
        ]),
        false
      );
      assert.strictEqual(relay.wasStopRequested, false);

      assert.strictEqual(
        await instance.stopChild([{ segment: "final-2", attempt: 1 }]),
        true
      );
      assert.strictEqual(relay.wasStopRequested, true);

      const calls: string[] = [];
      await relay.attach({
        address: {
          workflowKey,
          runRef,
          child: [{ segment: "final-2", attempt: 1 }],
        } as ChildRunAddress,
        async stop() {
          calls.push("stop");
        },
        async pause() {},
        async cancelPause() {},
      } as SubWorkflowControl);
      assert.deepStrictEqual(calls, ["stop"]);
    } finally {
      instance.dispose();
    }
  });

  test("a relocated child builds its coordination address from its run address, with the child selector", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const workflowKey = "root-lineage" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    try {
      assert.strictEqual(
        (instance as any).getCoordinationAddress(target),
        undefined
      );
      instance.getRunAddress = () => ({ workflowKey, runRef });
      assert.deepStrictEqual((instance as any).getCoordinationAddress(target), {
        workflowKey,
        runRef,
        stepIndex: 0,
      });
      instance.getRunAddress = () => ({
        workflowKey,
        runRef,
        child: [{ segment: "abc123def456", attempt: 2 }],
      });
      assert.deepStrictEqual((instance as any).getCoordinationAddress(target), {
        workflowKey,
        runRef,
        child: "abc123def456#2",
        stepIndex: 0,
      });
    } finally {
      instance.dispose();
    }
  });

  test("resume refuses a relocated child run in place, restored launch context or not", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const workflowKey = "root-lineage" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    instance.getRunAddress = () => ({
      workflowKey,
      runRef,
      child: [{ segment: "abc123def456", attempt: 1 }],
    });
    try {
      const runtime = instance.promptQueue.getRuntimeStateMachine();
      // An idle child repositioned past step 0.
      const queue = instance.promptQueue as any;
      const getState = queue.getState;
      queue.getState = function (this: unknown) {
        return { ...getState.call(this), currentIndex: 1 };
      };
      assert.strictEqual(runtime.status, EXECUTION_STATES.IDLE);
      await assert.rejects(() => instance.resume(), ChildRunDirectActionError);
      queue.getState = getState;

      // A stopped child with no restored launch context or parent run.
      runtime.startExecution();
      runtime.requestStop();
      runtime.confirmStopped();
      assert.strictEqual(runtime.status, EXECUTION_STATES.STOPPED);
      await assert.rejects(() => instance.resume(), ChildRunDirectActionError);
    } finally {
      instance.dispose();
    }
  });

  // A parallel group can hold a script member (process runner only) beside a
  // prompt member (harness integration). The script-only fast path in stop()
  // must not skip cancelling the prompt member's integration.
  test("stop cancels a harness integration running beside a script", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    let integrationCancelled = false;
    const integration = new (class extends MockHarnessIntegration {
      protected override async cancelImplementation(): Promise<void> {
        integrationCancelled = true;
        this.responseCompleteEmitter.fire(undefined);
      }
    })(undefined, false);
    let runnerCancelled = false;
    const runner = new (class extends ScriptProcessRunner {
      override async cancel(): Promise<void> {
        runnerCancelled = true;
      }
      override async waitForProcessShutdown(): Promise<void> {}
    })(process.cwd());
    try {
      instance.promptQueue.getRuntimeStateMachine().startExecution();
      (instance as any).activeTargetResources.set("prompt", {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        integration,
      });
      (instance as any).activeTargetResources.set("script", {
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        processRunner: runner,
      });
      await instance.stop();
      assert.strictEqual(runnerCancelled, true, "script runner cancelled");
      assert.strictEqual(
        integrationCancelled,
        true,
        "prompt member's harness integration cancelled"
      );
    } finally {
      runner.dispose();
      instance.dispose();
    }
  });

  test("gives same-harness target-keyed executions isolated integrations", () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    try {
      const sequentialProperties = createResolvedProperties();
      const first = (instance as any).createIntegrationForMode(
        HARNESS_IDS.COPILOT_CLI,
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
        sequentialProperties
      ) as HarnessIntegration;
      const second = (instance as any).createIntegrationForMode(
        HARNESS_IDS.COPILOT_CLI,
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 },
        sequentialProperties
      ) as HarnessIntegration;
      const sequentialFirst = (instance as any).createIntegrationForMode(
        HARNESS_IDS.COPILOT_CLI,
        undefined,
        sequentialProperties
      ) as HarnessIntegration;
      const sequentialSecond = (instance as any).createIntegrationForMode(
        HARNESS_IDS.COPILOT_CLI,
        undefined,
        sequentialProperties
      ) as HarnessIntegration;

      assert.notStrictEqual(first, second);
      assert.strictEqual(sequentialFirst, sequentialSecond);
    } finally {
      instance.dispose();
    }
  });

  test("selects same-harness integrations by spawn identity", () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const initial = new MockHarnessIntegration(undefined, false);
    const context = new WorkflowStartupPipeline(
      (instance as any).createWorkflowStartupPipelinePort()
    ).buildWorkflowExecutionContext(initial, "", undefined);
    const firstProperties = createResolvedProperties({ model: "model-one" });
    const secondProperties = createResolvedProperties({ model: "model-two" });

    try {
      const first = context.getIntegrationForPrompt(
        { name: "step one", prompt: "one" },
        firstProperties
      );
      const second = context.getIntegrationForPrompt(
        { name: "step two", prompt: "two" },
        secondProperties
      );
      const third = context.getIntegrationForPrompt(
        { name: "step three", prompt: "three" },
        firstProperties
      );

      assert.notStrictEqual(first, second);
      assert.strictEqual(third, first);
      assert.strictEqual(
        (instance as any).executionIntegrations.size,
        2,
        "each live spawn identity must retain its own integration"
      );
    } finally {
      instance.dispose();
    }
  });

  test("always creates a fresh integration when resumeSession is false", () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const properties = createResolvedProperties({ resumeSession: false });

    try {
      const first = (instance as any).createIntegrationForMode(
        properties.harness,
        undefined,
        properties
      );
      const second = (instance as any).createIntegrationForMode(
        properties.harness,
        undefined,
        properties
      );

      assert.notStrictEqual(first, second);
      // The newest fresh session is the conversation that spawn identity now
      // names; the one it displaced keeps its terminal under a superseded key,
      // reachable only by a prompt resuming its own session.
      assert.strictEqual(
        (instance as any).executionIntegrations.get(
          integrationCacheKey(properties)
        ),
        second
      );
      assert.ok(
        supersededIntegrations(instance, properties).includes(first),
        "a superseded integration must still be owned by the run"
      );
    } finally {
      instance.dispose();
    }
  });

  // The bug this covers: prompt 2 opens a fresh session, prompt 3 auto-resumes
  // *that* session, and selecting the pre-fresh integration made prompt 3 kill
  // prompt 1's terminal to restart on a session it did not own.
  test("continues a fresh session's integration on the next compatible prompt", () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const initial = new MockHarnessIntegration(undefined, false);
    const context = new WorkflowStartupPipeline(
      (instance as any).createWorkflowStartupPipelinePort()
    ).buildWorkflowExecutionContext(initial, "", undefined);
    const resuming = createResolvedProperties();
    const fresh = createResolvedProperties({ resumeSession: false });

    try {
      const first = context.getIntegrationForPrompt(
        { name: "step one", prompt: "one" },
        resuming
      );
      const second = context.getIntegrationForPrompt(
        { name: "step two", prompt: "two" },
        fresh
      );
      const third = context.getIntegrationForPrompt(
        { name: "step three", prompt: "three" },
        resuming
      );

      assert.notStrictEqual(second, first);
      assert.strictEqual(
        third,
        second,
        "a resuming prompt must continue the newest session for its spawn identity"
      );
      assert.ok(
        supersededIntegrations(instance, resuming).includes(first),
        "the superseded terminal must stay owned rather than be reused or dropped"
      );
    } finally {
      instance.dispose();
    }
  });

  // The bug this covers: after a fresh-session step took the spawn identity, a
  // later step explicitly resuming the *older* session was handed the newer
  // integration, which killed its own unrelated terminal and spawned a third
  // one with `--resume` instead of reusing the terminal still holding it.
  test("routes a prompt resuming a superseded session back to its terminal", () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const initial = new MockHarnessIntegration(undefined, false);
    const context = new WorkflowStartupPipeline(
      (instance as any).createWorkflowStartupPipelinePort()
    ).buildWorkflowExecutionContext(initial, "", undefined);
    const resuming = createResolvedProperties();
    const fresh = createResolvedProperties({ resumeSession: false });

    try {
      const first = context.getIntegrationForPrompt(
        { name: "step one", prompt: "one" },
        resuming
      ) as SessionHoldingMockHarnessIntegration;
      first.holdAiSession("ai-session-1", "pty-1");
      const second = context.getIntegrationForPrompt(
        { name: "step two", prompt: "two" },
        fresh
      ) as SessionHoldingMockHarnessIntegration;
      second.holdAiSession("ai-session-2", "pty-2");

      const resumesFirst = context.getIntegrationForPrompt(
        { name: "step two again", prompt: "two" },
        resuming,
        undefined,
        "ai-session-1"
      );
      assert.strictEqual(resumesFirst, first);
      assert.strictEqual(
        (instance as any).executionIntegrations.get(
          integrationCacheKey(resuming)
        ),
        first,
        "the reclaimed conversation must own the spawn identity again"
      );
      assert.deepStrictEqual(supersededIntegrations(instance, resuming), [
        second,
      ]);

      const resumesSecond = context.getIntegrationForPrompt(
        { name: "step three", prompt: "three" },
        resuming,
        undefined,
        "ai-session-2"
      );
      assert.strictEqual(
        resumesSecond,
        second,
        "the displaced conversation must stay reachable in turn"
      );
    } finally {
      instance.dispose();
    }
  });

  // Resuming a session nothing holds any more (its terminal was closed) used
  // to restart on whichever integration owned the spawn identity, killing that
  // unrelated conversation's reusable terminal. It is superseded instead, the
  // same as for a fresh-session prompt — while an ordinary resume of the
  // session the holder already runs, or a holder whose terminal cannot be
  // reused, keeps today's single integration.
  for (const { name, heldSession, canReuse, expectFresh } of [
    {
      name: "supersedes a reusable terminal running another conversation",
      heldSession: "ai-session-2",
      canReuse: true,
      expectFresh: true,
    },
    {
      name: "keeps the integration already running the resumed session",
      heldSession: "ai-session-1",
      canReuse: true,
      expectFresh: false,
    },
    {
      name: "keeps the integration when its terminal cannot be reused",
      heldSession: "ai-session-2",
      canReuse: false,
      expectFresh: false,
    },
  ]) {
    test(`resuming a session nothing else holds ${name}`, () => {
      const platform = new MockPlatform();
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        process.cwd()
      );
      const initial = new MockHarnessIntegration(undefined, false);
      const context = new WorkflowStartupPipeline(
        (instance as any).createWorkflowStartupPipelinePort()
      ).buildWorkflowExecutionContext(initial, "", undefined);
      const resuming = createResolvedProperties();

      try {
        const holder = context.getIntegrationForPrompt(
          { name: "step two", prompt: "two" },
          resuming
        ) as SessionHoldingMockHarnessIntegration;
        holder.holdAiSession(heldSession, "pty-2");
        holder.canReuseRunningTerminal = () => canReuse;

        const resumed = context.getIntegrationForPrompt(
          { name: "step three", prompt: "three" },
          resuming,
          undefined,
          "ai-session-1"
        );

        if (expectFresh) {
          assert.notStrictEqual(resumed, holder);
          assert.deepStrictEqual(supersededIntegrations(instance, resuming), [
            holder,
          ]);
        } else {
          assert.strictEqual(resumed, holder);
          assert.deepStrictEqual(
            supersededIntegrations(instance, resuming),
            []
          );
        }
      } finally {
        instance.dispose();
      }
    });
  }

  // Sibling terminals are only safe while they own different conversations. A
  // step that changes a spawn-time property but still resumes the previous
  // step's session must take that session over, because every harness rejects a
  // `--resume` of a session another process still holds open.
  test("retires the sibling terminal holding the session a prompt resumes", async () => {
    const platform = new MockPlatform();
    const posted: unknown[] = [];
    const ptyManager = initPtyProcessManager((message) => posted.push(message));
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const initial = new MockHarnessIntegration(undefined, false);
    const context = new WorkflowStartupPipeline(
      (instance as any).createWorkflowStartupPipelinePort()
    ).buildWorkflowExecutionContext(initial, "", undefined);

    try {
      const holder = context.getIntegrationForPrompt(
        { name: "step one", prompt: "one" },
        createResolvedProperties({ model: "model-one" })
      ) as SessionHoldingMockHarnessIntegration;
      const taker = context.getIntegrationForPrompt(
        { name: "step two", prompt: "two" },
        createResolvedProperties({ model: "model-two" })
      ) as SessionHoldingMockHarnessIntegration;
      holder.holdAiSession("ai-session-1", "pty-1");
      taker.holdAiSession("ai-session-2", "pty-2");

      await context.releaseConflictingAiSession!("ai-session-1", taker);

      assert.deepStrictEqual(holder.releasedAiSessions, ["ai-session-1"]);
      assert.deepStrictEqual(
        taker.releasedAiSessions,
        [],
        "the requester retires its own PTY through its own paths"
      );
      assert.deepStrictEqual(posted, [
        {
          type: MESSAGE_TYPES.TERMINAL_REMOVED,
          workflowId: instance.id,
          sessionId: "pty-1",
        },
      ]);

      posted.length = 0;
      await context.releaseConflictingAiSession!("ai-session-unrelated", taker);
      assert.deepStrictEqual(
        posted,
        [],
        "a sibling owning another conversation must be left alone"
      );
    } finally {
      instance.dispose();
      ptyManager.dispose();
    }
  });
});

suite("WorkflowInstance steer dispatch", () => {
  function createInstance(dashboardSink?: IDashboardSink): WorkflowInstance {
    const platform = new MockPlatform();
    return new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
  }

  test("publishes and clears an open headless target through the tagged sink", () => {
    const messages: unknown[] = [];
    const instance = createInstance(
      new PostMessageDashboardSink((message) => messages.push(message))
    );
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    (instance as any).configureExecutionIntegration(integration);
    const target: HeadlessControlTargetMessage = {
      type: MESSAGE_TYPES.HEADLESS_CONTROL_TARGET_CHANGED,
      workflowId: "untrusted-workflow",
      controlSessionId: "control-1",
      stepIndex: 2,
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      steerDelivery: HEADLESS_STEER_DELIVERIES.INJECT,
      canInterruptTurn: true,
      isOpen: true,
    };

    try {
      integration.publishHeadlessControlTarget(target);
      integration.publishHeadlessControlTarget({
        ...target,
        isOpen: false,
      });

      assert.deepStrictEqual(messages, [
        { ...target, workflowId: instance.id },
        { ...target, workflowId: instance.id, isOpen: false },
      ]);
    } finally {
      instance.dispose();
    }
  });

  // `ptySessionId` is only populated for interactive *script* PTYs, so a
  // mid-run AI-CLI steer has to resolve through the integration's own activity
  // session id. Seeding `ptySessionId` here would test a shape production
  // never produces.
  test("resolves an active target integration by PTY session", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    const session = createPtySession("active-session", instance.id);
    integration.setActivitySessionId(session.id);
    const ptyManager = initPtyProcessManager(() => undefined);
    ptyManager.getSession = () => session;
    (instance as any).activeTargetResources.set("active", {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      integration,
    });

    try {
      await instance.sendSteerMessage(session.id, "active steer");
      assert.deepStrictEqual(integration.steerMessages, ["active steer"]);
    } finally {
      instance.dispose();
      ptyManager.dispose();
    }
  });

  test("resolves a harness-keyed execution integration by PTY session", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    const session = createPtySession("execution-session", instance.id);
    integration.setActivitySessionId(session.id);
    const ptyManager = initPtyProcessManager(() => undefined);
    ptyManager.getSession = () => session;
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.COPILOT_CLI })
      ),
      integration
    );

    try {
      await instance.sendSteerMessage(session.id, "execution steer");
      assert.deepStrictEqual(integration.steerMessages, ["execution steer"]);
    } finally {
      instance.dispose();
      ptyManager.dispose();
    }
  });

  test("resolves a retained integration by activity PTY session", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    const session = createPtySession("retained-session", instance.id);
    integration.setActivitySessionId(session.id);
    const ptyManager = initPtyProcessManager(() => undefined);
    ptyManager.getSession = () => session;
    (instance as any).liveReusableIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.COPILOT_CLI })
      ),
      integration
    );

    try {
      await instance.sendSteerMessage(session.id, "retained steer");
      assert.deepStrictEqual(integration.steerMessages, ["retained steer"]);
    } finally {
      instance.dispose();
      ptyManager.dispose();
    }
  });

  test("resolves an open headless control channel without a PTY", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    const controlSessionId = "headless-control-session";
    integration.setHeadlessControlSessionId(controlSessionId);
    const ptyManager = initPtyProcessManager(() => undefined);
    ptyManager.getSession = () => undefined;
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
      ),
      integration
    );

    try {
      await instance.sendSteerMessage(controlSessionId, "headless steer");
      assert.deepStrictEqual(integration.steerMessages, ["headless steer"]);
      assert.deepStrictEqual(integration.steerSessionIds, [controlSessionId]);
    } finally {
      instance.dispose();
      ptyManager.dispose();
    }
  });

  test("interrupts a live headless control session through its integration", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    const controlSessionId = "interruptible-headless-session";
    integration.setHeadlessControlSessionId(controlSessionId);
    integration.interruptResult = true;
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
      ),
      integration
    );

    try {
      await instance.interruptHeadlessTurn(controlSessionId);
      assert.deepStrictEqual(integration.interruptedSessionIds, [
        controlSessionId,
      ]);
    } finally {
      instance.dispose();
    }
  });

  test("rejects ended and unsupported headless turns", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    integration.setHeadlessControlSessionId("open-but-unsupported");
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
      ),
      integration
    );

    try {
      await assert.rejects(
        instance.interruptHeadlessTurn("ended-session"),
        /headless turn has ended/
      );
      await assert.rejects(
        instance.interruptHeadlessTurn("open-but-unsupported"),
        /does not support turn interruption/
      );
    } finally {
      instance.dispose();
    }
  });

  test("rejects foreign, shell, and dead PTY sessions without writing", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    const ptyManager = initPtyProcessManager(() => undefined);
    const foreignSession = createPtySession(
      "foreign-session",
      "other-workflow"
    );
    const shellSession = createPtySession(
      "shell-session",
      instance.id,
      "shell"
    );
    let currentSession: PtySession | undefined = foreignSession;
    ptyManager.getSession = () => currentSession;
    integration.setActivitySessionId(foreignSession.id);
    (instance as any).activeTargetResources.set("active", {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      integration,
    });

    try {
      await assert.rejects(
        instance.sendSteerMessage(foreignSession.id, "foreign steer")
      );
      currentSession = shellSession;
      await assert.rejects(
        instance.sendSteerMessage(shellSession.id, "shell steer")
      );
      currentSession = undefined;
      await assert.rejects(
        instance.sendSteerMessage("dead-session", "dead steer")
      );
      assert.deepStrictEqual(integration.steerMessages, []);
    } finally {
      instance.dispose();
      ptyManager.dispose();
    }
  });

  test("rejects a live session no integration claims", async () => {
    const instance = createInstance();
    const integration = new SteerableMockHarnessIntegration(undefined, false);
    integration.setActivitySessionId("some-other-session");
    const session = createPtySession("unclaimed-session", instance.id);
    const ptyManager = initPtyProcessManager(() => undefined);
    ptyManager.getSession = () => session;
    (instance as any).activeTargetResources.set("active", {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      integration,
    });

    try {
      await assert.rejects(
        instance.sendSteerMessage(session.id, "unclaimed steer"),
        /No live harness session/
      );
      assert.deepStrictEqual(integration.steerMessages, []);
    } finally {
      instance.dispose();
      ptyManager.dispose();
    }
  });
});

suite("WorkflowInstance finalStep replay", () => {
  test("replays finalStep completed output, in-flight buffer, and status messages on workflow switch", async () => {
    const platform = new MockPlatform();

    const sessionRestoredCalls: any[] = [];
    const finalStepOutputCalls: Array<{ loopIndex: number; output: any }> = [];
    const statusMessageCalls: Array<{
      stepIndex: number;
      message: string;
      severity: string;
    }> = [];

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async (...args: any[]) => {
        sessionRestoredCalls.push(args);
      },
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: (loopIndex: number, output: any) => {
        finalStepOutputCalls.push({ loopIndex, output });
      },
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: (
        stepIndex: number,
        message: string,
        severity: string
      ) => {
        statusMessageCalls.push({ stepIndex, message, severity });
      },
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final-loop" },
    });

    await startQueueExecution(instance);
    await instance.promptQueue.setFinalStepRuntime({
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 0,
      status: STEP_STATUS.RUNNING,
      startedAt: Date.now(),
    });

    (instance as any).outputCaptureBuffer.finalStepCompletedOutputs.set(0, {
      outputs: [
        {
          output: {
            structured: {
              events: [
                { type: "text", data: { text: "completed-final-output" } },
              ],
              metadata: {},
            },
            elapsed: 1.2,
            isStreaming: false,
            attemptIndex: 0,
          },
          prompt: "final-loop",
        },
      ],
    });

    (instance as any).outputCaptureBuffer.finalStepOutputBuffer.set(0, {
      prompt: "final-loop",
      cliCommand: "mock final cmd",
      workingDirectory: process.cwd(),
      timestampMs: Date.now(),
      attemptIndex: 0,
      accumulatedText: "streaming-final-output",
      accumulatedEvents: [
        {
          type: "text",
          timestamp: new Date().toISOString(),
          data: { text: "streaming-final-output" },
        },
      ],
      rawTextOutput: true,
    });

    (instance as any).outputCaptureBuffer.finalStepStatusMessages.set(0, [
      {
        message: "final step validating",
        severity: "info",
        timestamp: Date.now(),
      },
    ]);

    instance.replayFullStateTo(dashboardSink);

    assert.strictEqual(sessionRestoredCalls.length, 1);
    assert.strictEqual(
      sessionRestoredCalls[0][3],
      EXECUTION_STATES.RUNNING,
      "session restore should reflect running state"
    );
    assert.strictEqual(
      sessionRestoredCalls[0][12],
      instance.promptQueue.getState().definitionRevision,
      "session restore should carry the queue definition revision"
    );

    assert.strictEqual(finalStepOutputCalls.length, 2);
    assert.ok(
      finalStepOutputCalls.some(
        (c) =>
          c.loopIndex === 0 &&
          c.output.structured?.events?.some(
            (event: CliEvent) =>
              event.type === CLI_EVENT_TYPES.TEXT &&
              "text" in event.data &&
              event.data.text === "completed-final-output"
          ) &&
          c.output.isStreaming === false
      )
    );
    assert.ok(
      finalStepOutputCalls.some(
        (c) =>
          c.loopIndex === 0 &&
          c.output.structured?.events?.some(
            (event: CliEvent) =>
              event.type === CLI_EVENT_TYPES.TEXT &&
              "text" in event.data &&
              event.data.text === "streaming-final-output"
          ) &&
          c.output.isStreaming === true
      )
    );

    assert.deepStrictEqual(statusMessageCalls, [
      {
        stepIndex: -1,
        message: "final step validating",
        severity: "info",
      },
    ]);
  });
});

suite("WorkflowInstance replay classification", () => {
  test("omits the definition revision when the replay replaces the client's workflow", () => {
    const platform = new MockPlatform();
    const sessionRestoredCalls: any[] = [];
    const sink: any = {
      updateSessionRestored: async (...args: any[]) => {
        sessionRestoredCalls.push(args);
      },
      updateCliOutput: () => {},
      updateStatusMessage: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateFileSelected: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      sink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    instance.promptQueue.loadPrompts({ steps: [{ prompt: "queue-1" }] });
    const revision = instance.promptQueue.getState().definitionRevision;

    // A replay of the workflow the client already displays: the revision is
    // what arms the webview's regressive-snapshot guard against this
    // in-memory snapshot overwriting a newer addressed one.
    instance.replayFullStateTo(sink);
    assert.strictEqual(sessionRestoredCalls[0][12], revision);

    // A replacement (a brand-new workflow, which has no lineage and therefore
    // no preceding address publish) must send none, or the webview reads it as
    // a replay and keeps the outgoing workflow's view address — every later
    // rename and prompt then lands on the workflow the user just left.
    instance.replayFullStateTo(sink, { asReplacement: true });
    assert.strictEqual(sessionRestoredCalls[1][12], undefined);
  });
});

suite("WorkflowInstance runtime transitions", () => {
  test("getSummary names the failed queue step after a final-step pass", async () => {
    const instance = createSummaryTestInstance();
    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "two" }],
      finalStep: { prompt: "final" },
    });
    const state = instance.promptQueue.getState();
    (instance as any).workflowRuntime.fail();
    (state as any).results[0].status = STEP_STATUS.COMPLETED;
    (state as any).results[1].status = STEP_STATUS.FAILED;
    (state as any).results[1].error = "queue failed";
    await instance.promptQueue.setFinalStepRuntime({
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 1,
      status: STEP_STATUS.COMPLETED,
    });

    assert.deepStrictEqual(instance.getSummary().failure, {
      stepLabel: "Step 2",
      kind: "unknown",
      message: "queue failed",
    });
  });

  test("getSummary labels a failed final-step pass", async () => {
    const instance = createSummaryTestInstance();
    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue" }],
      finalStep: { prompt: "final" },
    });
    (instance as any).workflowRuntime.fail();
    await instance.promptQueue.setFinalStepRuntime({
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 2,
      status: STEP_STATUS.FAILED,
      failureMessage: "final failed",
      failureKind: "harnessError",
    });

    assert.deepStrictEqual(instance.getSummary().failure, {
      stepLabel: "Final Step Pass 3",
      kind: "harnessError",
      message: "final failed",
    });
  });

  test("getSummary reports final-step definition and runtime state", async () => {
    const instance = createSummaryTestInstance();
    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue" }],
      finalStep: { prompt: "final" },
    });
    await startQueueExecution(instance);

    const queueSummary = instance.getSummary();
    assert.strictEqual(queueSummary.hasFinalStep, true);
    assert.strictEqual(queueSummary.finalStepRunning, false);

    await instance.promptQueue.setFinalStepRuntime({
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 0,
      status: STEP_STATUS.RUNNING,
    });
    const finalStepSummary = instance.getSummary();
    assert.strictEqual(finalStepSummary.hasFinalStep, true);
    assert.strictEqual(finalStepSummary.finalStepRunning, true);

    instance.promptQueue.loadPrompts({ steps: [{ prompt: "queue-only" }] });
    const noFinalStepSummary = instance.getSummary();
    assert.strictEqual(noFinalStepSummary.hasFinalStep, false);
    assert.strictEqual(noFinalStepSummary.finalStepRunning, false);

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue" }],
      finalStep: { prompt: "disabled", enabled: false },
    });
    const disabledFinalStepSummary = instance.getSummary();
    assert.strictEqual(disabledFinalStepSummary.hasFinalStep, false);
    assert.strictEqual(disabledFinalStepSummary.finalStepRunning, false);
  });

  test("getSummary reports the workflow-level harness instead of a step override", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      {
        updateFileSelected: async () => {},
        updateSessionRestored: async () => {},
        updateExecutionStarted: () => {},
        updateProgress: () => {},
        updateExecutionState: () => {},
        updateStepStatus: () => {},
        updateRetryAttempt: () => {},
        updateCliOutput: () => {},
        updateCliStreamingChunk: () => {},
        updateCliStreamingEvents: () => {},
        updateStepsExtended: () => {},
        updatePromptDeleted: () => {},
        updateFinalStep: () => {},
        updateFinalStepStatus: () => {},
        updateFinalStepOutput: () => {},
        updateFinalStepStreamingChunk: () => {},
        updateFinalStepStreamingEvents: () => {},
        updateStatusMessage: () => {},
        notifyPromptsReordered: () => {},
      } as any,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    const promptFile = {
      harness: HARNESS_IDS.CLAUDE_CLI,
      steps: [
        { prompt: "step-1" },
        { prompt: "step-2", harness: HARNESS_IDS.CODEX_CLI },
      ],
    };

    instance.promptQueue.loadPrompts(promptFile);
    await loadPromptFileForTest(
      instance,
      "/workspace/example.ctrlyoke.yaml",
      promptFile
    );
    (instance.promptQueue as any).state.currentIndex = 1;

    const summary = instance.getSummary();

    assert.strictEqual(summary.harness, HARNESS_IDS.CLAUDE_CLI);
  });

  test("loading a stale running working file restores it as stopped without starting execution", async () => {
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-stale-running-")
    );
    const workingFilePath = path.join(tempDir, "stale.ctrlyoke.json");

    try {
      await fs.writeFile(
        workingFilePath,
        JSON.stringify(
          {
            workflowName: "stale",
            startedAt: Date.now(),
            lastModifiedAt: Date.now(),
            steps: [{ prompt: "unfinished" }],
            _runtime: {
              currentIndex: 0,
              executionState: EXECUTION_STATES.RUNNING,
            },
          },
          null,
          2
        ),
        "utf8"
      );

      const dashboardSink: any = {
        updateFileSelected: async () => {},
        updateSessionRestored: async () => {},
        updateExecutionStarted: () => {},
        updateProgress: () => {},
        updateExecutionState: () => {},
        updateWorkflowName: () => {},
        updateStepStatus: () => {},
        updateRetryAttempt: () => {},
        updateCliOutput: () => {},
        updateCliStreamingChunk: () => {},
        updateCliStreamingEvents: () => {},
        updateStepsExtended: () => {},
        updatePromptDeleted: () => {},
        updateFinalStep: () => {},
        updateFinalStepStatus: () => {},
        updateFinalStepOutput: () => {},
        updateFinalStepStreamingChunk: () => {},
        updateFinalStepStreamingEvents: () => {},
        updateStatusMessage: () => {},
        notifyPromptsReordered: () => {},
      };

      const instance = new WorkflowInstance(
        platform,
        dashboardSink,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );

      let autoStarted = false;
      (instance as any).startWorkflowExecution = async () => {
        autoStarted = true;
      };

      await instance.loadWorkingFile(workingFilePath);

      assert.strictEqual(autoStarted, false);
      assert.strictEqual(
        instance.getQueueState().status,
        EXECUTION_STATES.STOPPED
      );

      const persisted = JSON.parse(await fs.readFile(workingFilePath, "utf8"));
      assert.strictEqual(
        persisted._runtime.executionState,
        EXECUTION_STATES.STOPPED
      );
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("records runtime transitions to the run manifest after restoring a paused run", async () => {
    // Reproduces the post-restart shape: the previous host died while this run
    // was paused, so the instance is rebuilt from the run's working file and has
    // never called startWorkflowExecution. Its history file path is therefore
    // unset, and before resolveHistoryFilePath() every history write silently
    // no-op'd — the run resumed and completed on disk while manifest.json stayed
    // frozen at "paused", which is what desynced the run panel from the header.
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-restored-paused-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      const dashboardSink: any = {
        updateFileSelected: async () => {},
        updateSessionRestored: async () => {},
        updateExecutionStarted: () => {},
        updateProgress: () => {},
        updateExecutionState: () => {},
        updateWorkflowName: () => {},
        updateStepStatus: () => {},
        updateRetryAttempt: () => {},
        updateCliOutput: () => {},
        updateCliStreamingChunk: () => {},
        updateCliStreamingEvents: () => {},
        updateStepsExtended: () => {},
        updatePromptDeleted: () => {},
        updateFinalStep: () => {},
        updateFinalStepStatus: () => {},
        updateFinalStepOutput: () => {},
        updateFinalStepStreamingChunk: () => {},
        updateFinalStepStreamingEvents: () => {},
        updateStatusMessage: () => {},
        notifyPromptsReordered: () => {},
      };

      instance = new WorkflowInstance(
        platform,
        dashboardSink,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );

      // A promoted run on disk: lineage, run directory, manifest, and the run's
      // own working file left behind mid-run at PAUSED.
      const workflowKey = await WorkflowPaths.allocateWorkflowKey(
        tempDir,
        "restored-paused"
      );
      const runRef = WorkflowPaths.formatRunRef(Date.now());
      const runDir = WorkflowPaths.runDir(tempDir, workflowKey, runRef);
      await instance.outputHistoryManager.initializeRunAt(
        workflowKey,
        runRef,
        runDir,
        1,
        Date.now()
      );

      // initializeRunAt seeds RUNNING; the dead process left it at PAUSED, and
      // starting there is what makes the assertion below meaningful.
      const manifestPath = WorkflowPaths.manifestPath(
        tempDir,
        workflowKey,
        runRef
      );
      await new TimelineRecorder().updateManifest(manifestPath, (manifest) => ({
        ...manifest,
        executionState: EXECUTION_STATES.PAUSED,
      }));

      const runFilePath = path.join(runDir, "workflow.ctrlyoke.json");
      await fs.writeFile(
        runFilePath,
        JSON.stringify(
          {
            workflowName: "restored-paused",
            startedAt: Date.now(),
            lastModifiedAt: Date.now(),
            definitionRevision: 1,
            steps: [{ prompt: "done" }, { prompt: "pending" }],
            _runtime: {
              currentIndex: 1,
              executionState: EXECUTION_STATES.PAUSED,
            },
          },
          null,
          2
        ),
        "utf8"
      );

      let started = false;
      (instance as any).startWorkflowExecution = async () => {
        started = true;
      };

      await instance.loadWorkingFile(runFilePath);
      assert.strictEqual(
        instance.getQueueState().status,
        EXECUTION_STATES.PAUSED,
        "restored run should still be paused"
      );
      assert.strictEqual(started, false, "restore must not auto-start");
      assert.strictEqual(
        JSON.parse(await fs.readFile(manifestPath, "utf8")).executionState,
        EXECUTION_STATES.PAUSED,
        "manifest must start stale-paused or the assertion below proves nothing"
      );

      await instance.resume();
      // The transition write is queued off the transition callback, not awaited
      // by resume() itself.
      await (instance as any).pendingRuntimeTransitionHistoryWrite;

      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      assert.strictEqual(
        manifest.executionState,
        EXECUTION_STATES.RUNNING,
        "resuming a restored run must advance its manifest, not leave it stale"
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("resuming a paused run with an enabled empty pending step is refused and stays paused", async () => {
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-resume-empty-step-")
    );
    const feedback: UserFeedback[] = [];
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      (instance as any).userFeedbackSink = {
        notify: (message: UserFeedback) => feedback.push(message),
      } satisfies UserFeedbackSink;
      const workflowKey = await WorkflowPaths.allocateWorkflowKey(
        tempDir,
        "resume-empty"
      );
      const runRef = WorkflowPaths.formatRunRef(Date.now());
      const runDir = WorkflowPaths.runDir(tempDir, workflowKey, runRef);
      await instance.outputHistoryManager.initializeRunAt(
        workflowKey,
        runRef,
        runDir,
        1,
        Date.now()
      );
      const runFilePath = path.join(runDir, "workflow.ctrlyoke.json");
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          workflowName: "resume-empty",
          startedAt: Date.now(),
          lastModifiedAt: Date.now(),
          definitionRevision: 1,
          steps: [
            { prompt: "done", _runtime: { completedAt: 1 } },
            { prompt: "" },
            { prompt: "", enabled: false },
          ],
          _runtime: {
            currentIndex: 1,
            executionState: EXECUTION_STATES.PAUSED,
          },
        }),
        "utf8"
      );
      let started = false;
      (instance as any).startWorkflowExecution = async () => {
        started = true;
      };

      await instance.loadWorkingFile(runFilePath);
      await instance.resume();

      assert.strictEqual(started, false);
      assert.strictEqual(
        instance.getQueueState().status,
        EXECUTION_STATES.PAUSED
      );
      assert.ok(
        feedback.some((entry) =>
          /Step 2 is empty, so this workflow can't run until it is written, disabled or deleted/.test(
            entry.message
          )
        ),
        JSON.stringify(feedback)
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("launching an authored file with an enabled empty step loads it, then refuses to run it by name", async () => {
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-launch-empty-step-")
    );
    const feedback: UserFeedback[] = [];
    let instance: WorkflowInstance | undefined;

    try {
      const authored = path.join(tempDir, "unfinished.ctrlyoke.json");
      await fs.writeFile(
        authored,
        JSON.stringify({
          steps: [
            { prompt: "written" },
            { prompt: "" },
            { type: "script", script: "" },
            { prompt: "", enabled: false },
          ],
        }),
        "utf8"
      );
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      (instance as any).userFeedbackSink = {
        notify: (message: UserFeedback) => feedback.push(message),
      } satisfies UserFeedbackSink;
      let started = false;
      (instance as any).startWorkflowExecution = async () => {
        started = true;
      };

      assert.strictEqual(await instance.loadPromptFile(authored), true);
      await instance.executeLoadedPromptFile().catch(() => undefined);

      assert.strictEqual(started, false);
      assert.ok(
        feedback.some((entry) =>
          /Step 2 and Step 3 are empty, so this workflow can't run until they are written, disabled or deleted/.test(
            entry.message
          )
        ),
        JSON.stringify(feedback)
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("shutdown leaves a paused run paused on disk", async () => {
    // Closing VS Code used to stop() every paused run without a worktree, so a
    // deliberate pause came back as STOPPED after the restart.
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-shutdown-paused-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      const steps: PromptStep[] = [{ prompt: "done" }, { prompt: "pending" }];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "shutdown-paused",
        steps,
        tempDir
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);

      const runtime = instance.promptQueue.getRuntimeStateMachine();
      await startQueueExecution(instance);
      assert.strictEqual(runtime.pause(), true);
      assert.strictEqual(runtime.confirmPaused(), true);
      await instance.promptQueue.commitRuntimeTransition();

      await instance.shutdown();

      assert.strictEqual(
        instance.getQueueState().status,
        EXECUTION_STATES.PAUSED
      );
      const persisted = JSON.parse(await fs.readFile(workingFilePath, "utf8"));
      assert.strictEqual(
        persisted._runtime.executionState,
        EXECUTION_STATES.PAUSED
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("shutdown records the host-shutdown cause on the run it cancelled", async () => {
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-shutdown-cause-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      const steps: PromptStep[] = [{ prompt: "one" }, { prompt: "two" }];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "shutdown-cause",
        steps,
        tempDir
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);
      // The run's file lives at its own address, which the queue does not
      // carry for a draft-built fixture.
      const workflowKey = "shutdown-cause-2026-01-01T00-00-00" as WorkflowKey;
      const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        tempDir,
        workflowKey,
        runRef
      );
      await writeTrustedRunFile(runFilePath, {
        steps,
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
      });
      (instance as any).getRunAddress = () => ({ workflowKey, runRef });
      await startQueueExecution(instance);

      await instance.shutdown(RUN_CANCEL_CAUSES.HOST_SHUTDOWN);

      const persisted = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.strictEqual(
        persisted._runtime.cancelCause,
        RUN_CANCEL_CAUSES.HOST_SHUTDOWN
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("shutdown without a cause (the CLI's Ctrl+C) records no cancel cause", async () => {
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-shutdown-nocause-cli-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      const steps: PromptStep[] = [{ prompt: "one" }, { prompt: "two" }];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "shutdown-nocause-cli",
        steps,
        tempDir
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);
      const workflowKey = "shutdown-nocause-2026-01-01T00-00-00" as WorkflowKey;
      const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        tempDir,
        workflowKey,
        runRef
      );
      await writeTrustedRunFile(runFilePath, {
        steps,
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
      });
      (instance as any).getRunAddress = () => ({ workflowKey, runRef });
      await startQueueExecution(instance);

      await instance.shutdown();

      const persisted = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.strictEqual(persisted._runtime.cancelCause, undefined);
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("shutdown leaves a run that was not executing without a cancel cause", async () => {
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-shutdown-nocause-")
    );
    try {
      const workflowKey = "nocause-2026-01-01T00-00-00" as WorkflowKey;
      const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        tempDir,
        workflowKey,
        runRef
      );
      await writeTrustedRunFile(runFilePath, {
        steps: [{ prompt: "one" }],
        _runtime: {
          currentIndex: 1,
          executionState: EXECUTION_STATES.COMPLETED,
        },
      });

      await WorkingFileManager.markCancelCauseAtRun(
        tempDir,
        workflowKey,
        runRef,
        RUN_CANCEL_CAUSES.HOST_SHUTDOWN
      );

      const persisted = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.strictEqual(persisted._runtime.cancelCause, undefined);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("shutdown stops and waits for a pre-dispatch startup", async () => {
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-shutdown-startup-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      instance.promptQueue.loadPrompts(
        { steps: [{ type: "script", script: "touch should-not-run" }] },
        path.join(tempDir, "workflow.working")
      );
      const startup = await (instance as any).beginPreDispatchStartup();
      let shutdownSettled = false;
      const shutdown = instance.shutdown().then(() => {
        shutdownSettled = true;
      });

      await Promise.resolve();
      await Promise.resolve();
      assert.strictEqual(
        instance.getQueueState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.strictEqual(shutdownSettled, false);
      (instance as any).endPreDispatchStartup(startup);
      await shutdown;
      assert.strictEqual(shutdownSettled, true);
      assert.strictEqual(instance.getQueueState().currentIndex, 0);
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("resuming an errored run rewinds its terminal failed step before startup", async () => {
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-resume-terminal-failure-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      const steps: WorkflowStep[] = [
        { type: "script", name: "fails", script: "exit 1" },
        { type: "script", name: "after", script: "echo after" },
      ];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "resume-terminal-failure",
        steps,
        tempDir
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);
      await startQueueExecution(instance);
      await instance.promptQueue.markStepAsSent(0);
      instance.promptQueue.finalizeFailedInFlightPrompt("script failed");
      instance.promptQueue.getRuntimeStateMachine().fail();

      let startupState: ReturnType<typeof instance.getQueueState> | undefined;
      (instance as any).executeLoadedPromptFile = async () => {
        startupState = instance!.getQueueState();
      };

      await instance.resume();

      assert.strictEqual(startupState?.currentIndex, 0);
      assert.strictEqual(startupState?.results[0].status, STEP_STATUS.PENDING);
      assert.strictEqual(startupState?.results[1].status, STEP_STATUS.PENDING);
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("a resume whose setup fails lands in ERROR instead of hanging in RUNNING", async () => {
    // Resuming before a trusted external root's drive mounted threw
    // `realpath 'Z:\'` from worktree setup after the runtime had already flipped
    // PAUSED -> RUNNING; the error escaped and the run sat RUNNING forever with
    // nothing dispatched until the user pressed Stop.
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-resume-setup-fail-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      const steps: PromptStep[] = [{ prompt: "done" }, { prompt: "pending" }];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "resume-setup-fail",
        steps,
        tempDir
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);

      const runtime = instance.promptQueue.getRuntimeStateMachine();
      await startQueueExecution(instance);
      assert.strictEqual(runtime.pause(), true);
      assert.strictEqual(runtime.confirmPaused(), true);
      await instance.promptQueue.commitRuntimeTransition();

      let started = false;
      (instance as any).startWorkflowExecution = async () => {
        started = true;
      };
      (instance as any).prepareExecutionWorktree = async () => {
        throw Object.assign(
          new Error("ENOENT: no such file or directory, realpath 'Z:\\'"),
          { code: "ENOENT" }
        );
      };

      await instance.resume();

      assert.strictEqual(started, false, "nothing may dispatch after setup");
      assert.strictEqual(
        instance.getQueueState().status,
        EXECUTION_STATES.ERROR,
        "a failed resume must leave a retryable ERROR, not a dead RUNNING"
      );
      const persisted = JSON.parse(await fs.readFile(workingFilePath, "utf8"));
      assert.strictEqual(
        persisted._runtime.executionState,
        EXECUTION_STATES.ERROR
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("a continue whose run-start variable fails substitution fails before the lock or worktree", async () => {
    // Continue re-resolves run-start fields from the run file's vars, which a
    // continue with changed --var values has rewritten.
    const platform = new MockPlatform();
    const tempDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-resume-run-start-fail-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempDir
      );
      const steps: PromptStep[] = [
        { prompt: "done" },
        { prompt: "pending", harness: "{{h}}" as never },
      ];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "resume-run-start-fail",
        steps,
        tempDir
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);

      const runtime = instance.promptQueue.getRuntimeStateMachine();
      await startQueueExecution(instance);
      assert.strictEqual(runtime.pause(), true);
      assert.strictEqual(runtime.confirmPaused(), true);
      await instance.promptQueue.commitRuntimeTransition();
      instance.promptQueue.getWorkflowFile().vars = { h: "not-a-harness" };

      let started = false;
      let lockCalls = 0;
      let worktreeCalls = 0;
      (instance as any).startWorkflowExecution = async () => {
        started = true;
      };
      (instance as any).ensureRunnerLock = async () => {
        lockCalls += 1;
      };
      (instance as any).prepareExecutionWorktree = async () => {
        worktreeCalls += 1;
      };

      await instance.resume();

      assert.strictEqual(started, false, "nothing may dispatch");
      assert.strictEqual(lockCalls, 0, "the runner lock was not taken");
      assert.strictEqual(worktreeCalls, 0, "no worktree was prepared");
      assert.strictEqual(
        instance.getQueueState().status,
        EXECUTION_STATES.ERROR
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test("drives execution-state updates and cancelled-step status from runtime transitions", async () => {
    const platform = new MockPlatform();

    const executionStates: string[] = [];
    const stepStatuses: Array<{ stepIndex: number; state: string }> = [];

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: (state: string) => {
        executionStates.push(state);
      },
      updateStepStatus: (stepIndex: number, details: { state: string }) => {
        stepStatuses.push({ stepIndex, state: details.state });
      },
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
    });

    const runtime = instance.promptQueue.getRuntimeStateMachine();
    assert.strictEqual(runtime.startExecution(), true);
    await instance.promptQueue.commitRuntimeTransition({ persist: false });

    await instance.promptQueue.markStepAsSent(
      instance.promptQueue.getState().currentIndex
    );
    runtime.beginAttempt({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 }, 0);
    instance.promptQueue.markInFlightPromptCancelled();
    assert.strictEqual(runtime.requestStop(), true);
    await instance.promptQueue.commitRuntimeTransition({ persist: false });

    assert.deepStrictEqual(executionStates, [
      EXECUTION_STATES.RUNNING,
      EXECUTION_STATES.CANCELLING,
    ]);
    assert.deepStrictEqual(stepStatuses, [
      { stepIndex: 0, state: STEP_STATUS.CANCELLED },
    ]);
  });

  test("uses runtime-owned execution state when queue growth piggybacks prompt updates", async () => {
    const platform = new MockPlatform();

    const promptsExtendedCalls: Array<{
      promptCount: number;
      executionState: string | undefined;
      definitionRevision: number | undefined;
    }> = [];
    const executionStates: string[] = [];

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: (state: string) => {
        executionStates.push(state);
      },
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: (
        prompts: PromptStep[],
        _finalStep: PromptStep | null,
        executionState?: string,
        definitionRevision?: number
      ) => {
        promptsExtendedCalls.push({
          promptCount: prompts.length,
          executionState,
          definitionRevision,
        });
      },
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
      updateWorkflowName: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
    });

    const runtime = instance.promptQueue.getRuntimeStateMachine();
    assert.strictEqual(runtime.startExecution(), true);
    await instance.promptQueue.commitRuntimeTransition({ persist: false });

    (instance as any).lastKnownStepCount = 1;

    (instance as any).onQueueStateChanged({
      ...instance.promptQueue.getState(),
      status: EXECUTION_STATES.IDLE,
      steps: [{ prompt: "queue-1" }, { prompt: "queue-2" }],
      definitionRevision: 3,
    });

    assert.deepStrictEqual(executionStates, [EXECUTION_STATES.RUNNING]);
    assert.ok(
      promptsExtendedCalls.some(
        (call) =>
          call.promptCount === 2 &&
          call.executionState === EXECUTION_STATES.RUNNING &&
          call.definitionRevision === 3
      )
    );
  });

  test("emits completion notifications from runtime transitions", async () => {
    const platform = new MockPlatform();

    const executionStates: string[] = [];
    let completionNotifications = 0;

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: (state: string) => {
        executionStates.push(state);
      },
      updateExecutionCompleted: () => {
        completionNotifications++;
      },
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
      updateWorkflowName: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
    });

    const runtime = instance.promptQueue.getRuntimeStateMachine();
    assert.strictEqual(runtime.startExecution(), true);
    await instance.promptQueue.commitRuntimeTransition({ persist: false });

    assert.strictEqual(runtime.complete(), true);
    await instance.promptQueue.commitRuntimeTransition({ persist: false });

    assert.deepStrictEqual(executionStates, [
      EXECUTION_STATES.RUNNING,
      EXECUTION_STATES.COMPLETED,
    ]);
    assert.strictEqual(completionNotifications, 1);
  });

  test("persists authoritative runtime transitions through OutputHistoryManager when a run history is active", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-instance-runtime-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      const platform = new MockPlatform();
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );

      instance.promptQueue.loadPrompts({
        steps: [{ prompt: "queue-1" }],
      });

      const historyInit = await initTestRun(
        instance.outputHistoryManager,
        tempWorkspace,
        "wf-runtime-instance"
      );
      const appendCalls: Array<{ historyFilePath: string; command: string }> =
        [];
      const originalAppendRuntimeTransition =
        instance.outputHistoryManager.appendRuntimeTransition.bind(
          instance.outputHistoryManager
        );

      (instance.outputHistoryManager as any).appendRuntimeTransition = async (
        historyFilePath: string,
        transition: { command: string }
      ) => {
        appendCalls.push({ historyFilePath, command: transition.command });
        return originalAppendRuntimeTransition(
          historyFilePath,
          transition as any
        );
      };

      (instance as any).activeHistoryFilePath = historyInit.filePath;

      const runtimeTransitions: Array<{ timestampMs: number }> = [];
      const runtime = instance.promptQueue.getRuntimeStateMachine();
      runtime.onDidTransition((transition) => {
        runtimeTransitions.push({ timestampMs: transition.timestampMs });
      });

      assert.strictEqual(runtime.startExecution(), true);
      await instance.promptQueue.commitRuntimeTransition({ persist: false });

      assert.strictEqual(runtime.pause(), true);
      await instance.promptQueue.commitRuntimeTransition({ persist: false });
      await (instance as any).pendingRuntimeTransitionHistoryWrite;

      const recorder = new TimelineRecorder();
      const events = await recorder.readEvents(historyInit.filePath);

      assert.deepStrictEqual(appendCalls, [
        {
          historyFilePath: historyInit.filePath,
          command: "startExecution",
        },
        {
          historyFilePath: historyInit.filePath,
          command: "pause",
        },
      ]);
      assert.deepStrictEqual(
        events.map((event) => event.eventType),
        [
          TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED,
          TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED,
        ]
      );
      assert.deepStrictEqual(
        events.map((event) => event.timestampMs),
        runtimeTransitions.map((transition) => transition.timestampMs)
      );
    } finally {
      // The runtime-transition writes above each kick off a fire-and-forget
      // search-index refresh (OutputHistoryManager.refreshSearchIndex). Await
      // it before deleting the workspace, or the background refresh can still
      // be writing into `.ctrlyoke/.search-index` mid-rmdir, causing an
      // intermittent ENOTEMPTY on Windows. Same pattern as
      // OutputHistoryManager.test.ts's teardown.
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("updates retry badges from attempt transitions and clears them after retry completion", () => {
    const platform = new MockPlatform();

    const retryUpdates: Array<{
      stepIndex: number;
      currentRetry: number;
      maxRetries: number;
    }> = [];
    const stepStatuses: Array<{ stepIndex: number; state: string }> = [];

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: (stepIndex: number, details: { state: string }) => {
        stepStatuses.push({ stepIndex, state: details.state });
      },
      updateRetryAttempt: (
        stepIndex: number,
        currentRetry: number,
        maxRetries: number
      ) => {
        retryUpdates.push({ stepIndex, currentRetry, maxRetries });
      },
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
    });

    const runtime = instance.promptQueue.getRuntimeStateMachine();
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 };

    runtime.scheduleRetry(target, 1, 1, 2);
    runtime.beginAttempt(target, 1);
    runtime.completeAttempt(target, 1);

    assert.deepStrictEqual(retryUpdates, [
      { stepIndex: 0, currentRetry: 1, maxRetries: 2 },
      { stepIndex: 0, currentRetry: 0, maxRetries: 0 },
    ]);
    assert.deepStrictEqual(stepStatuses, [
      { stepIndex: 0, state: STEP_STATUS.RUNNING },
    ]);
  });

  test("pushes the signed final-step index when a final-step attempt begins and completes", () => {
    // A final step starts while the run stays `running`, so no runtime
    // transition carries activeStepIndices — the attempt transition is the
    // only signal that gates the final step's terminal against closing.
    const platform = new MockPlatform();
    const activeUpdates: number[][] = [];

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateActiveStepIndices: (activeStepIndices: number[]) => {
        activeUpdates.push([...activeStepIndices]);
      },
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "queue-1" }],
      finalStep: { prompt: "final" },
    });

    const runtime = instance.promptQueue.getRuntimeStateMachine();
    const target = { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 };

    runtime.beginAttempt(target, 0);
    runtime.completeAttempt(target, 0);

    assert.deepStrictEqual(activeUpdates, [[-1], []]);
  });
});

suite("WorkflowInstance eager working file creation", () => {
  test("updateFinalStepInQueue clears a prompt final-step name", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    let updatedFinalStep: unknown;

    (instance as any).ensureEphemeralWorkingFile = async () => {};
    (instance.promptQueue as any).getWorkflowFile = () => ({
      finalStep: { prompt: "final prompt", name: "Wrap-up" },
    });
    (instance.promptQueue as any).updateWorkflowProperty = (
      property: string,
      value: unknown
    ) => {
      if (property === "finalStep") updatedFinalStep = value;
    };
    (instance.promptQueue as any).updateWorkingFileProperties = async () => {};

    await instance.updateFinalStepInQueue({ prompt: "updated final prompt" }, [
      "name",
    ]);

    assert.strictEqual(
      (updatedFinalStep as any).prompt,
      "updated final prompt"
    );
    assert.strictEqual((updatedFinalStep as any).name, undefined);
  });

  test("updateFinalStepInQueue writes a presets patch in the same save as the final step", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const gate = { usedAs: "any", script: "npm test" } as any;
    const memory: Record<string, unknown> = {};
    let written: Record<string, unknown> | undefined;

    (instance as any).ensureEphemeralWorkingFile = async () => {};
    (instance.promptQueue as any).getWorkflowFile = () => ({
      conditions: { tests: gate },
    });
    (instance.promptQueue as any).updateWorkflowProperty = (
      property: string,
      value: unknown
    ) => {
      memory[property] = value;
    };
    (instance.promptQueue as any).updateWorkingFileProperties = async (
      properties: Record<string, unknown>
    ) => {
      written = properties;
    };

    await instance.updateFinalStepInQueue({ prompt: "wrap up" }, undefined, {
      conditions: { tests: gate, lint: { usedAs: "any", script: "x" } as any },
      worktreePresets: { isolated: { mode: "isolated" } as any },
    });

    assert.deepStrictEqual(Object.keys(written!), [
      "finalStep",
      "conditions",
      "worktreePresets",
    ]);
    assert.deepStrictEqual(Object.keys(written!.conditions as object), [
      "tests",
      "lint",
    ]);
    assert.deepStrictEqual(memory.worktreePresets, written!.worktreePresets);
  });

  test("updateFinalStepInQueue refuses a conflicting presets patch before changing anything", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    let touched = false;

    (instance as any).ensureEphemeralWorkingFile = async () => {};
    (instance.promptQueue as any).getWorkflowFile = () => ({
      worktreePresets: { isolated: { mode: "isolated" } },
    });
    (instance.promptQueue as any).updateWorkflowProperty = () => {
      touched = true;
    };
    (instance.promptQueue as any).updateWorkingFileProperties = async () => {
      touched = true;
    };

    await assert.rejects(
      () =>
        instance.updateFinalStepInQueue({ prompt: "wrap up" }, undefined, {
          worktreePresets: { isolated: { mode: "merge-back" } as any },
        }),
      /different worktree preset named 'isolated'/
    );
    assert.strictEqual(touched, false);
  });

  test("a final step being removed ignores a presets patch", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const writes: Record<string, unknown>[] = [];

    (instance as any).ensureEphemeralWorkingFile = async () => {};
    (instance.promptQueue as any).getWorkflowFile = () => ({});
    (instance.promptQueue as any).updateWorkflowProperty = () => {};
    (instance.promptQueue as any).setFinalStepRuntime = async () => {};
    (instance.promptQueue as any).updateWorkingFileProperties = async (
      properties: Record<string, unknown>
    ) => {
      writes.push(properties);
    };

    await instance.updateFinalStepInQueue(null, undefined, {
      conditions: { tests: { usedAs: "any", script: "x" } as any },
    });

    assert.deepStrictEqual(writes, [{ finalStep: undefined }]);
  });

  test("Run in Parallel refuses a presets patch rather than dropping it", async () => {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    await assert.rejects(
      () =>
        instance.executeEphemeralPrompt(
          "go",
          {},
          ACTION_TYPES.RUN_PARALLEL,
          undefined,
          { conditions: { tests: { usedAs: "any", script: "x" } as any } }
        ),
      /Run in Parallel cannot add presets/
    );
  });

  suite("a new workflow's first step with a presets patch", () => {
    const seeded = { usedAs: "any", script: "npm test" } as any;
    let library: typeof ConfigurationUtils.getConditionPresets;
    let defaults: typeof ConfigurationUtils.getDefaultConditions;
    let workspace: string;

    const newInstance = () => {
      const platform = new MockPlatform();
      return new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        workspace
      );
    };

    setup(async () => {
      workspace = await fs.mkdtemp(
        path.join(os.tmpdir(), "cy-first-step-presets-")
      );
      library = ConfigurationUtils.getConditionPresets;
      defaults = ConfigurationUtils.getDefaultConditions;
      ConfigurationUtils.getConditionPresets = () => ({ tests: seeded });
      ConfigurationUtils.getDefaultConditions = () => ["tests"];
    });

    teardown(async () => {
      ConfigurationUtils.getConditionPresets = library;
      ConfigurationUtils.getDefaultConditions = defaults;
      await fs.rm(workspace, { recursive: true, force: true });
    });

    test("writes the patch with the seeded defaults in the one creation write", async () => {
      const instance = newInstance();
      const lint = { usedAs: "any", script: "npm run lint" } as any;

      await instance.executeEphemeralPrompt(
        "go",
        {},
        ACTION_TYPES.QUEUE,
        undefined,
        {
          conditions: { lint, tests: seeded },
          worktreePresets: { isolated: { mode: "managed" } as any },
        }
      );

      const written = JSON.parse(
        await fs.readFile(
          instance.promptQueue.getState().workingFilePath!,
          "utf8"
        )
      );
      assert.deepStrictEqual(Object.keys(written.conditions).sort(), [
        "lint",
        "tests",
      ]);
      assert.deepStrictEqual(Object.keys(written.worktreePresets), [
        "isolated",
      ]);
      assert.strictEqual(written.steps.length, 1);
      assert.deepStrictEqual(
        instance.promptQueue.getWorkflowFile().worktreePresets,
        written.worktreePresets
      );
    });

    test("a patch conflicting with a seeded preset refuses before anything is written", async () => {
      const instance = newInstance();

      await assert.rejects(
        () =>
          instance.executeEphemeralPrompt(
            "go",
            {},
            ACTION_TYPES.QUEUE,
            undefined,
            { conditions: { tests: { usedAs: "any", script: "other" } as any } }
          ),
        /different condition preset named 'tests'/
      );

      const state = instance.promptQueue.getState();
      assert.strictEqual(state.workingFilePath, undefined);
      assert.strictEqual(state.steps.length, 0);
      assert.deepStrictEqual(await fs.readdir(workspace), []);
    });
  });

  test("deduplicates concurrent ensureEphemeralWorkingFile calls", async () => {
    const platform = new MockPlatform();

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    let createCallCount = 0;
    let resolveCreate!: (value: string) => void;
    const createPromise = new Promise<string>((resolve) => {
      resolveCreate = resolve;
    });

    (instance.promptQueue as any).getState = () => ({
      workingFilePath: undefined,
      workflowName: undefined,
    });
    (instance.promptQueue as any).createWorkingFile = async () => {
      createCallCount += 1;
      return createPromise;
    };
    (instance.promptQueue as any).updateWorkingFileProperties = async () =>
      null;

    const firstEnsure = instance.ensureEphemeralWorkingFile({
      initialProperties: { harness: HARNESS_IDS.CLAUDE_CLI },
    });
    const secondEnsure = instance.ensureEphemeralWorkingFile({
      initialProperties: { model: "sonnet" },
    });

    resolveCreate("mock-working-file.ctrlyoke.json");
    await Promise.all([firstEnsure, secondEnsure]);

    assert.strictEqual(createCallCount, 1);
  });
});

suite("WorkflowInstance root settings snapshot", () => {
  let workspace: string;

  const newInstance = () => {
    const platform = new MockPlatform();
    return new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      workspace
    );
  };

  const readRoot = async (instance: WorkflowInstance) =>
    JSON.parse(
      await fs.readFile(
        instance.promptQueue.getState().workingFilePath!,
        "utf8"
      )
    );

  setup(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "cy-root-snapshot-"));
  });

  teardown(async () => {
    configService.setCliOverlay({});
    await fs.rm(workspace, { recursive: true, force: true });
  });

  test("an eagerly created working file records the snapshot its defaults came from", async () => {
    configService.setCliOverlay({
      defaults: { models: { [HARNESS_IDS.CLAUDE_CLI]: "snapshot-model" } },
    });
    const instance = newInstance();
    await instance.ensureEphemeralWorkingFile({
      initialProperties: { harness: HARNESS_IDS.CLAUDE_CLI },
    });

    const root = await readRoot(instance);
    assert.deepStrictEqual(
      root._runtime.settingsSnapshot,
      captureRunSettingsSnapshot()
    );
    assert.strictEqual(root.model, "snapshot-model");
    assert.ok(root._runtime.settingsDefaultedKeys.includes("model"));
  });

  test("a first prompt on a new workflow records the snapshot", async () => {
    const instance = newInstance();
    await instance.initializeEphemeralPrompt("go", {});
    const root = await readRoot(instance);
    assert.deepStrictEqual(
      root._runtime.settingsSnapshot,
      captureRunSettingsSnapshot()
    );
  });

  test("a prompt added to an eagerly created file keeps its snapshot", async () => {
    configService.setCliOverlay({
      defaults: { models: { [HARNESS_IDS.CLAUDE_CLI]: "first" } },
    });
    const instance = newInstance();
    await instance.ensureEphemeralWorkingFile({
      initialProperties: { harness: HARNESS_IDS.CLAUDE_CLI },
    });
    const first = (await readRoot(instance))._runtime.settingsSnapshot;

    configService.setCliOverlay({
      defaults: { models: { [HARNESS_IDS.CLAUDE_CLI]: "second" } },
    });
    await instance.executeEphemeralPrompt("go", {}, ACTION_TYPES.QUEUE);

    const root = await readRoot(instance);
    assert.deepStrictEqual(root._runtime.settingsSnapshot, first);
    assert.strictEqual(
      root._runtime.settingsSnapshot.modelByHarness[HARNESS_IDS.CLAUDE_CLI],
      "first"
    );
  });
});

suite("WorkflowInstance append-and-continue", () => {
  function createReconcileInstance(): WorkflowInstance {
    const platform = new MockPlatform();
    return new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
  }

  test("appendFromFile preserves the active workflow properties and appends only source steps", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-append-props-")
    );

    try {
      const platform = new MockPlatform();
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );

      const baseSourcePath = path.join(
        tempWorkspace,
        "base-workflow.ctrlyoke.yaml"
      );
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "base-workflow.ctrlyoke.yaml",
        [{ prompt: "base prompt" }],
        tempWorkspace,
        baseSourcePath
      );

      const baseProperties = {
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "base-model",
        agent: "base-agent",
        skills: ["base-skill"],
        resumeSession: true,
        mcpServers: ["base-mcp"],
        sessionId: "base-session",
        additionalArgs: "--base-workflow",
        vars: { env: "base" },
        toolPermissions: {
          mode: "custom",
          allowedTools: ["base_read"],
          deniedTools: ["base_write"],
        },
        hooks: [{ event: "stop", command: "echo base" }],
        preCondition: {
          script: "base-pre.js",
          expected: "true",
          compareSource: "stdout",
          onPass: "continue",
          onFail: "skipPrompt",
        },
        endCondition: {
          script: "base-end.js",
          expected: "done",
          compareSource: "stdout",
          onPass: "continue",
          onFail: "retry",
          maxRetries: 1,
        },
        finalStep: { prompt: "base final" },
      };
      await instance.promptQueue.updateWorkingFileProperties(baseProperties);

      const baseWorkingFile =
        await instance.promptQueue.readWorkingFile(workingFilePath);
      instance.promptQueue.loadPrompts(baseWorkingFile, workingFilePath);
      await loadPromptFileForTest(instance, baseSourcePath, baseWorkingFile);

      const appendPath = path.join(
        tempWorkspace,
        "append-workflow.ctrlyoke.yaml"
      );
      await fs.writeFile(
        appendPath,
        [
          "harness: codex-cli",
          "model: append-workflow-model",
          "agent: append-agent",
          "resumeSession: false",
          "mcpServers:",
          "  - append-mcp",
          'additionalArgs: "--append-workflow"',
          "vars:",
          "  env: append",
          "toolPermissions:",
          "  mode: custom",
          "  allowedTools:",
          "    - append_workflow_read",
          "  deniedTools:",
          "    - append_workflow_write",
          "preCondition:",
          "  script: append-pre.js",
          '  expected: "true"',
          "  compareSource: stdout",
          "  onPass: continue",
          "  onFail: skipPrompt",
          "endCondition:",
          "  script: append-end.js",
          "  expected: done",
          "  compareSource: stdout",
          "  onPass: continue",
          "  onFail: retry",
          "  maxRetries: 3",
          "finalStep:",
          "  prompt: append final",
          "steps:",
          "  - name: appended step",
          "    prompt: appended prompt",
          "    harness: antigravity-cli",
          "    model: append-step-model",
          '    additionalArgs: "--append-step"',
          "    toolPermissions:",
          "      mode: custom",
          "      allowedTools:",
          "        - append_step_read",
          "      deniedTools:",
          "        - append_step_write",
          "",
        ].join("\n")
      );

      await instance.appendFromFile(appendPath);

      const assertBaseWorkflowProperties = (workflow: any) => {
        assert.strictEqual(workflow.harness, HARNESS_IDS.CLAUDE_CLI);
        assert.strictEqual(workflow.model, "base-model");
        assert.strictEqual(workflow.agent, "base-agent");
        assert.deepStrictEqual(workflow.skills, ["base-skill"]);
        assert.strictEqual(workflow.resumeSession, true);
        assert.deepStrictEqual(workflow.mcpServers, ["base-mcp"]);
        assert.strictEqual(workflow.sessionId, "base-session");
        assert.strictEqual(workflow.additionalArgs, "--base-workflow");
        assert.deepStrictEqual(workflow.vars, { env: "base" });
        assert.deepStrictEqual(workflow.toolPermissions, {
          mode: "custom",
          allowedTools: ["base_read"],
          deniedTools: ["base_write"],
        });
        assert.deepStrictEqual(workflow.hooks, [
          { event: "stop", command: "echo base" },
        ]);
        assert.deepStrictEqual(workflow.preCondition, {
          script: "base-pre.js",
          expected: "true",
          compareSource: "stdout",
          onPass: "continue",
          onFail: "skipPrompt",
        });
        assert.deepStrictEqual(workflow.endCondition, {
          script: "base-end.js",
          expected: "done",
          compareSource: "stdout",
          onPass: "continue",
          onFail: "retry",
          maxRetries: 1,
        });
        assert.deepStrictEqual(workflow.finalStep, { prompt: "base final" });
      };

      const state = instance.promptQueue.getState();
      const workflowFile = instance.promptQueue.getWorkflowFile();
      const workingFile =
        await instance.promptQueue.readWorkingFile(workingFilePath);
      const appendedStep = state.steps[1] as PromptStep;
      const persistedAppendedStep = workingFile.steps?.[1] as PromptStep;

      assert.strictEqual(state.workingFilePath, workingFilePath);
      assert.strictEqual(
        (instance as any).currentPromptFile?.filePath,
        baseSourcePath
      );
      assert.deepStrictEqual(
        state.steps.map((step) => (step as PromptStep).prompt),
        ["base prompt", "appended prompt"]
      );
      assertBaseWorkflowProperties(workflowFile);
      assertBaseWorkflowProperties(workingFile);
      const { _runtime: appendedRuntime, ...appendedDefinition } = appendedStep;
      assert.deepStrictEqual(appendedDefinition, {
        name: "appended step",
        prompt: "appended prompt",
        harness: HARNESS_IDS.ANTIGRAVITY_CLI,
        model: "append-step-model",
        additionalArgs: "--append-step",
        toolPermissions: {
          mode: "custom",
          allowedTools: ["append_step_read"],
          deniedTools: ["append_step_write"],
        },
      });
      assert.ok(appendedRuntime?.stepId);
      assert.deepStrictEqual(persistedAppendedStep, appendedStep);
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("appendFromFile onto a zero-step draft adopts linked steps against the draft's own presets", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-append-zero-step-draft-")
    );

    try {
      const platform = new MockPlatform();
      platform.getWorkspaceRoot = () => tempWorkspace;
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );

      // Zero-step draft that already defines `fix`, not present in settings defaults.
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "empty-draft",
        [],
        tempWorkspace
      );
      await instance.promptQueue.updateWorkingFileProperties({
        stepPresets: {
          fix: { step: { prompt: "Fix tests." } },
        },
      });
      const draftWorkingFile =
        await instance.promptQueue.readWorkingFile(workingFilePath);
      instance.promptQueue.loadPrompts(draftWorkingFile, workingFilePath);
      (instance as any).setupPromptFileWatcher = () => {};

      const appendPath = path.join(tempWorkspace, "linked-steps.ctrlyoke.yaml");
      await fs.writeFile(
        appendPath,
        [
          "stepPresets:",
          "  fix:",
          "    step:",
          '      prompt: "Fix tests."',
          "  other:",
          "    step:",
          '      prompt: "Run lint."',
          "steps:",
          "  - preset: fix",
          "  - preset: other",
        ].join("\n"),
        "utf8"
      );

      await instance.appendFromFile(appendPath);

      const loaded = instance.promptQueue.getState().steps;
      assert.strictEqual(loaded.length, 2);
      assert.strictEqual((loaded[0] as any).presetLink?.preset, "fix");
      assert.strictEqual((loaded[0] as PromptStep).prompt, "Fix tests.");
      assert.strictEqual((loaded[1] as any).presetLink, undefined);
      assert.strictEqual((loaded[1] as PromptStep).prompt, "Run lint.");
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("appendFromFile rebases prompt and inline references from a subfolder", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-append-relative-paths-")
    );

    try {
      const platform = new MockPlatform();
      platform.getWorkspaceRoot = () => workspaceRoot;
      platform.getWorkspaceRoots = () => [workspaceRoot];
      platform.getNamedWorkspaceRoots = () => [
        { name: path.basename(workspaceRoot), fsPath: workspaceRoot },
      ];
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        workspaceRoot
      );

      const destinationPath = path.join(workspaceRoot, "main.ctrlyoke.yaml");
      await fs.writeFile(destinationPath, "steps:\n  - prompt: main\n");
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "main.ctrlyoke.yaml",
        [{ prompt: "main" }],
        workspaceRoot,
        destinationPath
      );
      const workingFile =
        await instance.promptQueue.readWorkingFile(workingFilePath);
      instance.promptQueue.loadPrompts(workingFile, workingFilePath);
      await loadPromptFileForTest(instance, destinationPath, {
        steps: [{ prompt: "main" }],
      });

      const sourceDirectory = path.join(workspaceRoot, "sub");
      await fs.mkdir(sourceDirectory);
      await fs.writeFile(
        path.join(sourceDirectory, "task.prompt.md"),
        "subfolder prompt"
      );
      await fs.writeFile(
        path.join(workspaceRoot, "task.prompt.md"),
        "wrong prompt"
      );
      await fs.writeFile(path.join(sourceDirectory, "asset.md"), "sub asset");
      await fs.writeFile(
        path.join(sourceDirectory, "retry.prompt.md"),
        "subfolder retry"
      );
      await fs.writeFile(
        path.join(sourceDirectory, "extra.ctrlyoke.yaml"),
        [
          "steps:",
          "  - prompt: ./task.prompt.md",
          '  - prompt: "Read @./asset.md"',
          "    endCondition:",
          "      script: echo done",
          "      retryPrompt: ./retry.prompt.md",
          "",
        ].join("\n")
      );

      await instance.appendFromFile(
        path.join(sourceDirectory, "extra.ctrlyoke.yaml")
      );

      const appendedSteps = instance.promptQueue
        .getState()
        .steps.slice(1) as PromptStep[];
      const promptFileStep = appendedSteps.find((step) =>
        step.prompt.includes("task.prompt.md")
      );
      const inlineReferenceStep = appendedSteps.find((step) =>
        step.prompt.includes("Read @")
      );
      assert.ok(promptFileStep);
      assert.ok(inlineReferenceStep);
      assert.strictEqual(promptFileStep.prompt, "./sub/task.prompt.md");
      assert.strictEqual(inlineReferenceStep.prompt, "Read @sub/asset.md");
      assert.strictEqual(
        inlineReferenceStep.endCondition?.retryPrompt,
        "./sub/retry.prompt.md"
      );

      const promptResolver = new PromptFileResolver({ workspaceRoot });
      assert.strictEqual(
        await promptResolver.resolvePromptValue(
          promptFileStep.prompt,
          destinationPath
        ),
        "subfolder prompt"
      );
      assert.strictEqual(
        await promptResolver.resolvePromptValue(
          inlineReferenceStep.endCondition!.retryPrompt!,
          destinationPath
        ),
        "subfolder retry"
      );
      const [inlineReference] = parseAtReferences(inlineReferenceStep.prompt);
      assert.strictEqual(inlineReference.path, "sub/asset.md");
      assert.strictEqual(
        await fs.readFile(
          path.join(workspaceRoot, inlineReference.path),
          "utf8"
        ),
        "sub asset"
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("ephemeral append echoes workflow identity and parallel-group topology", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-ephemeral-echo-")
    );
    try {
      const updateCalls: unknown[][] = [];
      const dashboardSink: any = {
        updateStepsExtended: (...args: unknown[]) => {
          updateCalls.push(args);
        },
        updateWorkflowName: () => {},
        updateProgress: () => {},
      };
      const platform = new MockPlatform();
      const instance = new WorkflowInstance(
        platform,
        dashboardSink,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      const steps: PromptStep[] = [
        { prompt: "member-a" },
        { prompt: "member-b" },
      ];
      const parallelGroups = [
        { id: "echo-group", startIndex: 0, endIndex: 1, failFast: false },
      ];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "echo-workflow",
        steps,
        tempWorkspace,
        undefined,
        undefined,
        parallelGroups
      );
      instance.promptQueue.loadPrompts(
        { steps, parallelGroups },
        workingFilePath
      );
      updateCalls.length = 0;

      await instance.executeEphemeralPrompt(
        "queued prompt",
        {},
        ACTION_TYPES.QUEUE
      );

      const ephemeralEcho = updateCalls.find((args) => args[4] === instance.id);
      assert.ok(ephemeralEcho);
      assert.deepStrictEqual(
        ephemeralEcho[5],
        instance.promptQueue.getState().parallelGroups
      );
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("runParallel promotes the running sequential step with failFast disabled", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-ephemeral-parallel-promote-")
    );
    try {
      const updateCalls: unknown[][] = [];
      const dashboardSink = new Proxy(
        {
          updateStepsExtended: (...args: unknown[]) => updateCalls.push(args),
          updateProgress: () => {},
          updateWorkflowName: () => {},
        },
        {
          get: (target, property: string | symbol) =>
            target[property as keyof typeof target] ?? (() => {}),
        }
      );
      const instance = new WorkflowInstance(
        new MockPlatform(),
        dashboardSink as any,
        new MockIntegrationFactory(new MockPlatform()),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      const steps: PromptStep[] = [{ prompt: "anchor" }];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "parallel-promote",
        steps,
        tempWorkspace
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);
      await startQueueExecution(instance);
      instance.promptQueue.getState().steps[0]._runtime = {
        stepId: "anchor-id",
        startedAt: Date.now(),
      };
      const joined: number[] = [];
      (instance as any).workflowExecutor.joinRunningParallelGroup = async (
        stepIndex: number
      ) => {
        joined.push(stepIndex);
        return { accepted: true };
      };

      await instance.executeEphemeralPrompt(
        "parallel member",
        {},
        ACTION_TYPES.RUN_PARALLEL
      );

      const state = instance.promptQueue.getState();
      assert.deepStrictEqual(joined, [1]);
      assert.strictEqual(state.parallelGroups.length, 1);
      assert.strictEqual(state.parallelGroups[0]?.startIndex, 0);
      assert.strictEqual(state.parallelGroups[0]?.endIndex, 1);
      assert.strictEqual(state.parallelGroups[0]?.failFast, false);
      assert.strictEqual(
        updateCalls.some((args) => args[6] === true),
        true
      );

      (instance as any).workflowExecutor.joinRunningParallelGroup = async (
        stepIndex: number
      ) => {
        joined.push(stepIndex);
        return {
          accepted: false,
          diagnostic: "admission closed during join",
        };
      };
      await assert.rejects(
        instance.executeEphemeralPrompt(
          "rejected parallel member",
          {},
          ACTION_TYPES.RUN_PARALLEL
        ),
        /admission closed during join/
      );
      assert.strictEqual(state.steps.length, 2);
      assert.strictEqual(state.parallelGroups[0]?.endIndex, 1);
      assert.deepStrictEqual(
        instance.promptQueue.getActiveParallelGroupRuntime(),
        {
          groupId: state.parallelGroups[0]?.id,
          admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
        }
      );
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("runParallel appends to an accepting live group", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-ephemeral-parallel-append-")
    );
    try {
      const instance = new WorkflowInstance(
        new MockPlatform(),
        undefined,
        new MockIntegrationFactory(new MockPlatform()),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      const steps: PromptStep[] = [
        { prompt: "anchor" },
        { prompt: "existing member" },
      ];
      const parallelGroups = [
        { id: "group-1", startIndex: 0, endIndex: 1, failFast: false },
      ];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "parallel-append",
        steps,
        tempWorkspace,
        undefined,
        undefined,
        parallelGroups
      );
      instance.promptQueue.loadPrompts(
        { steps, parallelGroups },
        workingFilePath
      );
      await startQueueExecution(instance);
      await instance.promptQueue.setActiveParallelGroupAdmission(
        "group-1",
        PARALLEL_GROUP_ADMISSION.ACCEPTING
      );
      instance.promptQueue.getState().steps[0]._runtime = {
        stepId: "anchor-id",
        startedAt: Date.now(),
      };
      const joined: number[] = [];
      (instance as any).workflowExecutor.joinRunningParallelGroup = async (
        stepIndex: number
      ) => {
        joined.push(stepIndex);
        return { accepted: true };
      };

      await instance.executeEphemeralPrompt(
        "parallel member",
        {},
        ACTION_TYPES.RUN_PARALLEL
      );

      const state = instance.promptQueue.getState();
      assert.deepStrictEqual(joined, [2]);
      assert.strictEqual(state.steps.length, 3);
      assert.deepStrictEqual(state.parallelGroups, [
        { id: "group-1", startIndex: 0, endIndex: 2, failFast: false },
      ]);
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("runParallel appends to a live group after its anchor completes", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-ephemeral-parallel-settled-anchor-")
    );
    try {
      const instance = new WorkflowInstance(
        new MockPlatform(),
        undefined,
        new MockIntegrationFactory(new MockPlatform()),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      const steps: PromptStep[] = [
        { prompt: "anchor" },
        { prompt: "running member" },
      ];
      const parallelGroups = [
        { id: "group-1", startIndex: 0, endIndex: 1, failFast: false },
      ];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "parallel-settled-anchor",
        steps,
        tempWorkspace,
        undefined,
        undefined,
        parallelGroups
      );
      instance.promptQueue.loadPrompts(
        { steps, parallelGroups },
        workingFilePath
      );
      await startQueueExecution(instance);
      await instance.promptQueue.setActiveParallelGroupAdmission(
        "group-1",
        PARALLEL_GROUP_ADMISSION.ACCEPTING
      );
      const state = instance.promptQueue.getState();
      state.steps[0]!._runtime = {
        stepId: "anchor-id",
        startedAt: Date.now() - 2,
        completedAt: Date.now() - 1,
      };
      state.steps[1]!._runtime = {
        stepId: "member-id",
        startedAt: Date.now(),
      };
      const joined: number[] = [];
      (instance as any).workflowExecutor.joinRunningParallelGroup = async (
        stepIndex: number
      ) => {
        joined.push(stepIndex);
        return { accepted: true };
      };

      await instance.executeEphemeralPrompt(
        "parallel member",
        {},
        ACTION_TYPES.RUN_PARALLEL
      );

      const updatedState = instance.promptQueue.getState();
      assert.deepStrictEqual(joined, [2]);
      assert.strictEqual(updatedState.steps.length, 3);
      assert.strictEqual(updatedState.parallelGroups[0]?.endIndex, 2);
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  // Regression: an ad-hoc promotion groups a step whose TUI is already live, so
  // that PTY was announced with `parallelGroupId: undefined`. The webview keeps
  // same-harness terminals apart by that field alone, so without the back-fill
  // the joining member's TERMINAL_STARTED evicted the promoted step's terminal.
  test("runParallel adopts the promoted step's live PTY session into the new group", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-ephemeral-parallel-pty-")
    );
    const posted: any[] = [];
    const ptyManager = initPtyProcessManager((msg) => posted.push(msg));
    try {
      const instance = new WorkflowInstance(
        new MockPlatform(),
        undefined,
        new MockIntegrationFactory(new MockPlatform()),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      const runningSession = new PtySession(
        "promoted-session",
        instance.id,
        "anchor",
        0,
        "ai-cli",
        new MockPty(),
        1,
        HARNESS_IDS.CLAUDE_CLI
      );
      // A session for a step outside the new group must be left alone.
      const unrelatedSession = new PtySession(
        "unrelated-session",
        instance.id,
        "later step",
        7,
        "ai-cli",
        new MockPty(),
        8,
        HARNESS_IDS.CLAUDE_CLI
      );
      ptyManager.getSessionsForWorkflow = () => [
        runningSession,
        unrelatedSession,
      ];

      const steps: PromptStep[] = [{ prompt: "anchor" }];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "parallel-promote-pty",
        steps,
        tempWorkspace
      );
      instance.promptQueue.loadPrompts({ steps }, workingFilePath);
      await startQueueExecution(instance);
      instance.promptQueue.getState().steps[0]._runtime = {
        stepId: "anchor-id",
        startedAt: Date.now(),
      };
      (instance as any).workflowExecutor.joinRunningParallelGroup =
        async () => ({ accepted: true });

      posted.length = 0;
      await instance.executeEphemeralPrompt(
        "parallel member",
        {},
        ACTION_TYPES.RUN_PARALLEL
      );

      const groupId = instance.promptQueue.getState().parallelGroups[0]?.id;
      assert.ok(groupId);
      assert.strictEqual(runningSession.parallelGroupId, groupId);
      assert.strictEqual(unrelatedSession.parallelGroupId, undefined);

      const adoption = posted.filter(
        (msg) =>
          msg?.type === MESSAGE_TYPES.TERMINAL_STARTED &&
          msg.sessionId === runningSession.id
      );
      assert.strictEqual(adoption.length, 1);
      assert.strictEqual(adoption[0].parallelGroupId, groupId);
      assert.strictEqual(adoption[0].stepIndex, 0);
      assert.strictEqual(adoption[0].harnessId, HARNESS_IDS.CLAUDE_CLI);
      assert.strictEqual(
        posted.some((msg) => msg?.sessionId === unrelatedSession.id),
        false
      );
    } finally {
      ptyManager.dispose();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("runParallel rejects without mutating an idle queue", async () => {
    const instance = new WorkflowInstance(
      new MockPlatform(),
      undefined,
      new MockIntegrationFactory(new MockPlatform()),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    try {
      instance.promptQueue.loadPrompts({ steps: [{ prompt: "queued" }] });
      await assert.rejects(
        instance.executeEphemeralPrompt(
          "must reject",
          {},
          ACTION_TYPES.RUN_PARALLEL
        ),
        /No step is running/
      );
      assert.strictEqual(instance.promptQueue.getState().steps.length, 1);
      assert.deepStrictEqual(
        instance.promptQueue.getState().parallelGroups,
        []
      );
    } finally {
      instance.dispose();
    }
  });

  test("runParallel rejects final-step, pausing, stopping, and closed admission states", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-ephemeral-parallel-reject-")
    );
    try {
      const instance = new WorkflowInstance(
        new MockPlatform(),
        undefined,
        new MockIntegrationFactory(new MockPlatform()),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      const steps: PromptStep[] = [{ prompt: "anchor" }, { prompt: "member" }];
      const parallelGroups = [
        { id: "group-1", startIndex: 0, endIndex: 1, failFast: false },
      ];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "parallel-reject",
        steps,
        tempWorkspace,
        undefined,
        undefined,
        parallelGroups
      );
      instance.promptQueue.loadPrompts(
        { steps, parallelGroups },
        workingFilePath
      );
      await startQueueExecution(instance);

      await instance.promptQueue.setFinalStepRuntime({
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: 0,
        startedAt: Date.now(),
      });
      await assert.rejects(
        instance.executeEphemeralPrompt(
          "reject final",
          {},
          ACTION_TYPES.RUN_PARALLEL
        ),
        /final step cannot run in parallel/
      );
      assert.strictEqual(instance.promptQueue.getState().steps.length, 2);
      await instance.promptQueue.setFinalStepRuntime(undefined);

      const stateMachine = instance.promptQueue.getRuntimeStateMachine();
      assert.strictEqual(stateMachine.pause(), true);
      await assert.rejects(
        instance.executeEphemeralPrompt(
          "reject pause",
          {},
          ACTION_TYPES.RUN_PARALLEL
        ),
        /pausing/
      );
      assert.strictEqual(stateMachine.cancelPause(), true);

      assert.strictEqual(stateMachine.requestStop(), true);
      await assert.rejects(
        instance.executeEphemeralPrompt(
          "reject stopping",
          {},
          ACTION_TYPES.RUN_PARALLEL
        ),
        /No step is running/
      );
      assert.strictEqual(stateMachine.confirmStopped(), true);
      await assert.rejects(
        instance.executeEphemeralPrompt(
          "reject stopped",
          {},
          ACTION_TYPES.RUN_PARALLEL
        ),
        /No step is running/
      );

      assert.strictEqual(stateMachine.resume(), true);
      await instance.promptQueue.setActiveParallelGroupAdmission(
        "group-1",
        PARALLEL_GROUP_ADMISSION.CLOSING
      );
      instance.promptQueue.getState().steps[0]._runtime = {
        stepId: "anchor-id",
        startedAt: Date.now(),
      };
      await assert.rejects(
        instance.executeEphemeralPrompt(
          "reject closed",
          {},
          ACTION_TYPES.RUN_PARALLEL
        ),
        /no longer accepting members/
      );
      assert.strictEqual(instance.promptQueue.getState().steps.length, 2);
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("syncs currentPromptFile before rerunning a completed ephemeral workflow", async () => {
    const platform = new MockPlatform();

    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "first prompt" }],
    });
    await markQueueCompleted(instance);
    (instance.promptQueue as any).state.results[0].status =
      STEP_STATUS.COMPLETED;

    await loadPromptFileForTest(instance, "ephemeral.prompt.md", {
      steps: [{ prompt: "first prompt" }],
    });

    let promptCountSeenByRun = 0;
    (instance as any).executeLoadedPromptFile = async () => {
      promptCountSeenByRun =
        (instance as any).currentPromptFile?.promptFile.steps?.length ?? 0;
    };

    await instance.executeEphemeralPrompt("follow-up prompt", {}, "run");

    assert.strictEqual(promptCountSeenByRun, 2);
    assert.strictEqual(
      (instance as any).currentPromptFile?.promptFile.steps?.length,
      2
    );
  });

  test("treats completed queue with appended pending prompt as continuation", async () => {
    const platform = new MockPlatform();

    let executionStartedArgs: any[] | undefined;
    const lifecycle: string[] = [];
    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: (...args: any[]) => {
        executionStartedArgs = args;
        lifecycle.push("execution-started");
      },
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "skipped prompt" }, { prompt: "appended prompt" }],
    });
    await instance.promptQueue.skipStep(0);
    await markQueueCompleted(instance);
    (instance.promptQueue as any).state.currentIndex = 1;
    (instance.promptQueue as any).state.results[1].status = STEP_STATUS.PENDING;

    await loadPromptFileForTest(instance, "workflow.prompt.md", {
      steps: [{ prompt: "skipped prompt" }, { prompt: "appended prompt" }],
    });

    let restartCalled = false;
    (instance.promptQueue as any).restart = async () => {
      restartCalled = true;
    };
    (instance as any).prepareExecutionWorktree = async () => {
      lifecycle.push("prepare-worktree");
    };
    (instance as any).startWorkflowExecution = async () => {};

    await (instance as any).executeLoadedPromptFile();

    assert.strictEqual(restartCalled, false);
    assert.strictEqual(typeof executionStartedArgs![0], "string"); // workflowId (UUID)
    assert.deepStrictEqual(executionStartedArgs!.slice(1), [
      "workflow.prompt.md",
      2,
      true,
      1,
      undefined,
      "interactive",
    ]);
    // A continuation is announced before setup too, so the header flips to
    // running (and offers Stop) for the whole worktree setup.
    assert.deepStrictEqual(lifecycle, [
      "execution-started",
      "prepare-worktree",
    ]);
    assert.strictEqual(
      instance.promptQueue.getRuntimeStateMachine().status,
      EXECUTION_STATES.RUNNING,
      "the runtime is RUNNING before setup, not only once a step dispatches"
    );
  });

  test("keeps a completed run completed when deleting its pending step after a skipped step", async () => {
    const instance = createReconcileInstance();
    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "skipped prompt" }, { prompt: "pending prompt" }],
    });
    await instance.promptQueue.skipStep(0);
    await markQueueCompleted(instance);
    (instance.promptQueue as any).state.currentIndex = 2;

    await instance.deletePromptFromQueue([1]);

    assert.strictEqual(
      instance.promptQueue.getRuntimeStateMachine().status,
      EXECUTION_STATES.COMPLETED
    );
  });

  test("keeps a completed run completed when undo restores a skipped step", async () => {
    const instance = createReconcileInstance();
    instance.promptQueue.loadPrompts({ steps: [{ prompt: "skipped prompt" }] });
    await instance.promptQueue.skipStep(0);
    await markQueueCompleted(instance);

    await instance.syncStepsForUndoRedo(
      instance.promptQueue.getState().steps,
      null
    );

    assert.strictEqual(
      instance.promptQueue.getRuntimeStateMachine().status,
      EXECUTION_STATES.COMPLETED
    );
  });

  test("keeps a stopped run stopped when deleting pending work after a cancelled step", async () => {
    const instance = createReconcileInstance();
    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "cancelled prompt" }, { prompt: "pending prompt" }],
    });
    await instance.promptQueue.cancelStep(0);
    (instance.promptQueue as any).state.currentIndex = 1;
    const runtime = instance.promptQueue.getRuntimeStateMachine();
    runtime.restore({
      status: EXECUTION_STATES.STOPPED,
      stopped: true,
      startTime: undefined,
      pausedTime: undefined,
      totalPausedDuration: 0,
      executionEndTime: undefined,
    });

    await instance.deletePromptFromQueue([1]);

    assert.strictEqual(runtime.status, EXECUTION_STATES.STOPPED);
  });

  test("dispatches fresh execution start before preparing its worktree", async () => {
    const platform = new MockPlatform();
    const lifecycle: string[] = [];
    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {
        lifecycle.push("execution-started");
      },
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };
    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({ steps: [{ prompt: "fresh prompt" }] });
    await loadPromptFileForTest(instance, "workflow.prompt.md", {
      steps: [{ prompt: "fresh prompt" }],
    });
    (instance as any).prepareExecutionWorktree = async () => {
      lifecycle.push("prepare-worktree");
    };
    (instance as any).startWorkflowExecution = async () => {};

    await (instance as any).executeLoadedPromptFile();

    assert.deepStrictEqual(lifecycle, [
      "execution-started",
      "prepare-worktree",
    ]);
  });

  // A stop pressed during a long worktree setup must (1) stop the start
  // before the step dispatches, (2) leave that never-run step pending rather
  // than cancelled/skipped, and (3) leave the run continuable — the earlier
  // `status === STOPPED` guard refused every later continuation of it.
  test("stop during worktree setup leaves the step pending and the run continuable", async () => {
    const platform = new MockPlatform();
    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };
    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    instance.promptQueue.loadPrompts({ steps: [{ prompt: "setup prompt" }] });
    await loadPromptFileForTest(instance, "workflow.prompt.md", {
      steps: [{ prompt: "setup prompt" }],
    });

    let stopDuringSetup = true;
    (instance as any).prepareExecutionWorktree = async () => {
      if (stopDuringSetup) {
        await instance.stop();
      }
    };
    let dispatchCount = 0;
    (instance as any).startWorkflowExecution = async () => {
      dispatchCount += 1;
    };

    await (instance as any).executeLoadedPromptFile();

    const runtime = instance.promptQueue.getRuntimeStateMachine();
    assert.strictEqual(dispatchCount, 0);
    assert.strictEqual(runtime.status, EXECUTION_STATES.STOPPED);
    assert.strictEqual(instance.promptQueue.getState().currentIndex, 0);
    assert.strictEqual(
      instance.promptQueue.getState().results[0].status,
      STEP_STATUS.PENDING
    );

    stopDuringSetup = false;
    await (instance as any).executeLoadedPromptFile(undefined, true);

    assert.strictEqual(dispatchCount, 1);
  });

  // finalizeFailedInFlightPrompt advances currentIndex past the step it just
  // failed, so by the time the workflow flips to ERROR the dashboard's
  // currentStep names the *next* step. Nothing else reports this failure — the
  // setup/startup path never reaches the attempt state machine — so without an
  // explicit updateStepStatus the webview paints the error icon one row low.
  test("reports the failed step index when execution start throws mid-run", async () => {
    const platform = new MockPlatform();
    const stepStatusCalls: Array<{ stepIndex: number; state: string }> = [];
    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: (stepIndex: number, status: { state: string }) => {
        stepStatusCalls.push({ stepIndex, state: status.state });
      },
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: () => {},
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    const steps = [
      { prompt: "first" },
      { prompt: "second" },
      { prompt: "third" },
    ];
    instance.promptQueue.loadPrompts({ steps });
    await loadPromptFileForTest(instance, "workflow.prompt.md", { steps });
    // Mid-run: step 0 done, step 1 in flight.
    (instance.promptQueue as any).state.currentIndex = 1;
    (instance.promptQueue as any).state.results[0].status =
      STEP_STATUS.COMPLETED;
    (instance.promptQueue as any).state.results[1].status = STEP_STATUS.RUNNING;

    (instance as any).prepareExecutionWorktree = async () => {};
    (instance as any).startWorkflowExecution = async () => {
      throw new Error("EPERM: operation not permitted, rename '…'");
    };

    await (instance as any).executeLoadedPromptFile(undefined, true);

    assert.deepStrictEqual(stepStatusCalls, [
      { stepIndex: 1, state: STEP_STATUS.FAILED },
    ]);
    // The reported index is the step that failed, not the advanced cursor.
    assert.strictEqual(instance.promptQueue.getState().currentIndex, 2);
    assert.strictEqual(
      instance.promptQueue.getState().results[1].status,
      STEP_STATUS.FAILED
    );
    assert.match(
      instance.promptQueue.getState().results[1].error ?? "",
      /EPERM/
    );
    assert.deepStrictEqual(instance.getSummary().failure, {
      stepLabel: "Step 2",
      kind: "unknown",
      message: instance.promptQueue.getState().results[1].error,
    });
  });

  // Publishing a run deletes the lineage's draft, so once promotion succeeds the
  // run is the only place the user's definition lives. A start that throws after
  // that point — here the timeline init the promotion itself needs — must still
  // finalize the run it published: its staged manifest reads RUNNING, and left
  // that way the lineage shows a permanently executing run that retention never
  // prunes and whose header offers neither Resume nor Run. `historyFilePath` is
  // not yet resolved on this path, which is exactly why the promoted RunRef is
  // tracked separately.
  test("finalizes and reports a run whose start failed after the promotion published it", async () => {
    const platform = new MockPlatform();
    const statusMessages: Array<{ message: string; severity: string }> = [];
    const dashboardSink: any = {
      updateFileSelected: async () => {},
      updateSessionRestored: async () => {},
      updateExecutionStarted: () => {},
      updateProgress: () => {},
      updateExecutionState: () => {},
      updateStepStatus: () => {},
      updateRetryAttempt: () => {},
      updateCliOutput: () => {},
      updateCliStreamingChunk: () => {},
      updateCliStreamingEvents: () => {},
      updateStepsExtended: () => {},
      updatePromptDeleted: () => {},
      updateFinalStep: () => {},
      updateFinalStepStatus: () => {},
      updateFinalStepOutput: () => {},
      updateFinalStepStreamingChunk: () => {},
      updateFinalStepStreamingEvents: () => {},
      updateStatusMessage: (
        _stepIndex: number,
        message: string,
        severity: string
      ) => {
        statusMessages.push({ message, severity });
      },
      notifyPromptsReordered: () => {},
    };

    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "an hour of work" }],
    });
    await loadPromptFileForTest(instance, "workflow.ctrlyoke.json", {
      steps: [{ prompt: "an hour of work" }],
    });
    const workflowKey = "doomed-2026-07-30T14-00-00-000";
    const runRef = "run-2026-07-30T14-00-00-000Z";
    (instance.promptQueue as any).state.workflowKey = workflowKey;
    (instance.promptQueue as any).promoteToNewRun = async () => ({
      workingFilePath: "run/workflow.ctrlyoke.json",
      runRef,
      runId: 1,
      runDir: "run",
      stagingRunDir: "staging",
      stagingWorkingFilePath: "staging/workflow.ctrlyoke.json",
      allocation: {},
    });
    (instance as any).syncCurrentPromptFileFromQueue = () => {};

    const history = (instance as any).outputHistoryManager;
    // The published run exists; only its timeline init fails.
    history.initializeRunAt = async () => ({ filePath: "" });
    history.getHistoryFilePath = (address: {
      workflowKey: string;
      runRef: string;
    }) => `${address.workflowKey}/${address.runRef}/manifest.json`;
    const finalized: Array<{ path: string; state: string }> = [];
    history.finalizeRun = async (filePath: string, state: string) => {
      finalized.push({ path: filePath, state });
    };
    const persistedStatusMessages: Array<{
      filePath: string;
      message: string;
      severity: string;
    }> = [];
    history.appendStatusMessage = async (
      filePath: string,
      _target: unknown,
      statusMessage: { message: string; severity: string }
    ) => {
      persistedStatusMessages.push({
        filePath,
        message: statusMessage.message,
        severity: statusMessage.severity,
      });
    };

    await (instance as any).executeLoadedPromptFile();

    assert.deepStrictEqual(
      finalized,
      [
        {
          path: `${workflowKey}/${runRef}/manifest.json`,
          state: EXECUTION_STATES.ERROR,
        },
      ],
      "the published run must not be left reading RUNNING forever"
    );
    assert.strictEqual(
      statusMessages.filter(
        (entry) => entry.severity === STATUS_MESSAGE_SEVERITY.ERROR
      ).length,
      1,
      "the failure must reach the dashboard, not only the VS Code notification"
    );
    // The live-only push above vanishes on the next workflow switch unless it
    // is also written to history — this is the failure this test guards
    // against (a user navigating away and back must still see why it failed).
    assert.strictEqual(
      persistedStatusMessages.length,
      1,
      "the execution-failure row must survive navigating away and back"
    );
    assert.strictEqual(
      persistedStatusMessages[0].filePath,
      `${workflowKey}/${runRef}/manifest.json`
    );
    assert.strictEqual(
      persistedStatusMessages[0].severity,
      STATUS_MESSAGE_SEVERITY.ERROR
    );
    assert.strictEqual(
      persistedStatusMessages[0].message,
      statusMessages.find(
        (entry) => entry.severity === STATUS_MESSAGE_SEVERITY.ERROR
      )?.message
    );
  });

  test("deduplicates compatibility live pushes while persisting after history starts", () => {
    const statusMessages: Array<{
      stepIndex: number;
      message: string;
      severity: string;
    }> = [];
    const dashboardSink: any = {
      updateStatusMessage: (
        stepIndex: number,
        message: string,
        severity: string
      ) => {
        statusMessages.push({ stepIndex, message, severity });
      },
    };
    const instance = new WorkflowInstance(
      new MockPlatform(),
      dashboardSink,
      new MockIntegrationFactory(new MockPlatform()),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const persistedStatusMessages: Array<{
      filePath: string;
      message: string;
      severity: string;
    }> = [];
    (instance as any).outputHistoryManager.appendStatusMessage = async (
      filePath: string,
      _target: unknown,
      statusMessage: { message: string; severity: string }
    ) => {
      persistedStatusMessages.push({
        filePath,
        message: statusMessage.message,
        severity: statusMessage.severity,
      });
    };
    const diagnostic: CompatibilityDiagnostic = {
      code: "compatibility.test",
      severity: "warning",
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      capability: "images",
      state: {
        fidelity: "unsupported",
        mechanism: "none",
        verification: "unknown",
      },
      consumer: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      message: "Images are not supported.",
    };

    (instance as any).reportCompatibilityDiagnostics([diagnostic], 1234);
    (instance as any).activeHistoryFilePath = "history.json";
    (instance as any).reportCompatibilityDiagnostics([diagnostic], 1234);

    assert.deepStrictEqual(statusMessages, [
      {
        stepIndex: 0,
        message: diagnostic.message,
        severity: diagnostic.severity,
      },
    ]);
    assert.deepStrictEqual(persistedStatusMessages, [
      {
        filePath: "history.json",
        message: diagnostic.message,
        severity: diagnostic.severity,
      },
    ]);
  });

  test("re-reports missing-asset warnings once history starts", () => {
    const statusMessages: Array<{ message: string; severity: string }> = [];
    const persistedStatusMessages: Array<{
      filePath: string;
      message: string;
      severity: string;
    }> = [];
    const dashboardSink: any = {
      updateStatusMessage: (
        _stepIndex: number,
        message: string,
        severity: string
      ) => {
        statusMessages.push({ message, severity });
      },
    };
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const history = (instance as any).outputHistoryManager;
    history.appendStatusMessage = async (
      filePath: string,
      _target: unknown,
      statusMessage: { message: string; severity: string }
    ) => {
      persistedStatusMessages.push({
        filePath,
        message: statusMessage.message,
        severity: statusMessage.severity,
      });
    };
    const loader = (instance as any).promptFileLoader;
    loader.lastMissingAssetDirectories = ["portable.assets"];

    (instance as any).reportMissingAssetWarning(
      loader.getLastMissingAssetDirectories()
    );
    (instance as any).statusMessageReporter.resetDedupeState([
      JSON.stringify(loader.getLastMissingAssetDirectories()),
    ]);
    (instance as any).activeHistoryFilePath = "history.json";
    (instance as any).reportMissingAssetWarning(
      loader.getLastMissingAssetDirectories()
    );

    assert.deepStrictEqual(statusMessages, [
      {
        message:
          "Workflow references missing exported assets: portable.assets. Restore the sibling *.assets/ directory or use Save As to create a portable copy.",
        severity: "warning",
      },
    ]);
    assert.deepStrictEqual(persistedStatusMessages, [
      {
        filePath: "history.json",
        message:
          "Workflow references missing exported assets: portable.assets. Restore the sibling *.assets/ directory or use Save As to create a portable copy.",
        severity: "warning",
      },
    ]);
  });

  test("reports and persists missing-secret warnings", async () => {
    const missingSecretName = `CTRLYOKE_MISSING_${Date.now()}`;
    const statusMessages: Array<{ message: string; severity: string }> = [];
    const persistedStatusMessages: Array<{
      filePath: string;
      message: string;
      severity: string;
    }> = [];
    const dashboardSink: any = {
      updateExecutionStarted: () => {},
      updateExecutionState: () => {},
      updateStepsExtended: () => {},
      updateProgress: () => {},
      updateStatusMessage: (
        _stepIndex: number,
        message: string,
        severity: string
      ) => {
        statusMessages.push({ message, severity });
      },
    };
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "missing secret", secrets: [missingSecretName] }],
    });
    await loadPromptFileForTest(instance, "workflow.ctrlyoke.json", {
      steps: [{ prompt: "missing secret", secrets: [missingSecretName] }],
    });
    (instance as any).activeHistoryFilePath = "history.json";
    (instance as any).outputHistoryManager.appendStatusMessage = async (
      filePath: string,
      _target: unknown,
      statusMessage: { message: string; severity: string }
    ) => {
      persistedStatusMessages.push({
        filePath,
        message: statusMessage.message,
        severity: statusMessage.severity,
      });
    };
    (instance as any).ensureRunnerLock = async () => {};
    (instance as any).prepareExecutionWorktree = async () => {};
    (instance as any).computeTargetRunIndices = async () => new Map();
    (instance as any).startWorkflowExecution = async () => {};

    const originalGetDecision = secretGrantsTrustStore.getDecision;
    secretGrantsTrustStore.getDecision = () => "allow";
    try {
      configService.setCliOverlay({
        execution: {
          contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
        },
      });
      await (instance as any).executeLoadedPromptFile(
        undefined,
        false,
        "history.json",
        true
      );
    } finally {
      secretGrantsTrustStore.getDecision = originalGetDecision;
      configService.setCliOverlay({});
    }

    assert.strictEqual(statusMessages.length, 1);
    assert.strictEqual(statusMessages[0].severity, "warning");
    assert.strictEqual(persistedStatusMessages.length, 1);
    assert.deepStrictEqual(persistedStatusMessages[0], {
      filePath: "history.json",
      message: statusMessages[0].message,
      severity: statusMessages[0].severity,
    });
  });

  test("reports and persists inherited-worktree notices", async () => {
    const statusMessages: Array<{ message: string; severity: string }> = [];
    const persistedStatusMessages: Array<{
      filePath: string;
      message: string;
      severity: string;
    }> = [];
    const dashboardSink: any = {
      updateExecutionStarted: () => {},
      updateExecutionState: () => {},
      updateStepsExtended: () => {},
      updateProgress: () => {},
      updateStatusMessage: (
        _stepIndex: number,
        message: string,
        severity: string
      ) => {
        statusMessages.push({ message, severity });
      },
    };
    const platform = new IneligibleMockPlatform();
    const instance = new WorkflowInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    instance.promptQueue.loadPrompts({ steps: [{ prompt: "worktree" }] });
    await loadPromptFileForTest(instance, "workflow.ctrlyoke.json", {
      steps: [{ prompt: "worktree" }],
    });
    (instance as any).activeHistoryFilePath = "history.json";
    (instance as any).outputHistoryManager.appendStatusMessage = async (
      filePath: string,
      _target: unknown,
      statusMessage: { message: string; severity: string }
    ) => {
      persistedStatusMessages.push({
        filePath,
        message: statusMessage.message,
        severity: statusMessage.severity,
      });
    };
    (instance as any).ensureRunnerLock = async () => {};
    (instance as any).prepareExecutionWorktree = async () => {};
    (instance as any).computeTargetRunIndices = async () => new Map();
    (instance as any).startWorkflowExecution = async () => {};

    try {
      configService.setCliOverlay({
        defaults: {
          worktree: { mode: WORKTREE_MODES.NAMED, branch: "notice-test" },
        },
      });
      await (instance as any).executeLoadedPromptFile(
        undefined,
        false,
        "history.json",
        true
      );
    } finally {
      configService.setCliOverlay({});
    }

    assert.strictEqual(statusMessages.length, 1);
    assert.strictEqual(statusMessages[0].severity, "warning");
    assert.strictEqual(persistedStatusMessages.length, 1);
    assert.deepStrictEqual(persistedStatusMessages[0], {
      filePath: "history.json",
      message: statusMessages[0].message,
      severity: statusMessages[0].severity,
    });
  });

  test("keeps an earlier harness terminal alive when the next prompt switches harnesses", () => {
    class TrackingIntegration extends MockHarnessIntegration {
      closeTerminalCalls = 0;

      constructor(private readonly harness: HarnessId) {
        super(undefined, false);
      }

      override getIntegrationMode(): string {
        return this.harness;
      }

      override closeTerminal(): void {
        this.closeTerminalCalls += 1;
      }
    }

    class TrackingFactory extends IntegrationFactory {
      readonly created: TrackingIntegration[] = [];

      override createForExecution(harness: HarnessId): HarnessIntegration {
        const integration = new TrackingIntegration(harness);
        this.created.push(integration);
        return integration;
      }
    }

    const platform = new MockPlatform();
    const factory = new TrackingFactory(platform);
    const initialIntegration = new TrackingIntegration(HARNESS_IDS.CODEX_CLI);
    const instance = new WorkflowInstance(
      platform,
      undefined,
      factory,
      () => initialIntegration,
      () => {},
      () => {},
      process.cwd()
    );
    const context = new WorkflowStartupPipeline(
      (instance as any).createWorkflowStartupPipelinePort()
    ).buildWorkflowExecutionContext(initialIntegration, "", undefined);

    const claudeIntegration = context.getIntegrationForPrompt(
      { name: "Claude follow-up", prompt: "continue" },
      createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
    ) as TrackingIntegration;

    assert.strictEqual(initialIntegration.closeTerminalCalls, 0);

    context.getIntegrationForPrompt(
      { name: "Copilot follow-up", prompt: "continue" },
      createResolvedProperties({ harness: HARNESS_IDS.COPILOT_CLI })
    );

    assert.strictEqual(claudeIntegration.closeTerminalCalls, 0);
  });

  test("rejects a dashboard editor append at workflow maxSteps", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-editor-step-cap-")
    );
    try {
      const platform = new MockPlatform();
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      const steps: PromptStep[] = [{ prompt: "existing" }];
      const workingFilePath = await instance.promptQueue.createWorkingFile(
        "editor-step-cap",
        steps,
        tempWorkspace
      );
      instance.promptQueue.loadPrompts(
        { steps, maxSteps: "{{cap}}" as unknown as number, vars: { cap: "1" } },
        workingFilePath
      );

      await instance.executeEphemeralPrompt("over cap", {}, ACTION_TYPES.QUEUE);

      assert.strictEqual(instance.promptQueue.getState().steps.length, 1);
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  async function createReferenceInstance(
    tempWorkspace: string,
    feedback: UserFeedback[]
  ): Promise<WorkflowInstance> {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      tempWorkspace
    );
    (instance as any).userFeedbackSink = {
      notify: (message: UserFeedback) => feedback.push(message),
    } satisfies UserFeedbackSink;
    const steps: PromptStep[] = [
      { prompt: "current" },
      { prompt: "target" },
      { prompt: "uses $step:2" },
    ];
    const workingFilePath = await instance.promptQueue.createWorkingFile(
      "shifted-references",
      steps,
      tempWorkspace
    );
    instance.promptQueue.loadPrompts({ steps }, workingFilePath);
    return instance;
  }

  test("warns when a queued-next prompt shifts a step reference, and not when appended at the end", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-editor-shifted-references-")
    );
    try {
      const feedback: UserFeedback[] = [];
      const instance = await createReferenceInstance(tempWorkspace, feedback);

      await instance.executeEphemeralPrompt("at end", {}, ACTION_TYPES.QUEUE);
      assert.deepStrictEqual(
        feedback,
        [],
        "an insert that changes no reference's meaning does not warn"
      );

      await instance.executeEphemeralPrompt(
        "next",
        {},
        ACTION_TYPES.QUEUE_NEXT
      );

      const steps = instance.promptQueue.getState().steps as PromptStep[];
      assert.strictEqual(steps[3].prompt, "uses $step:2");
      assert.deepStrictEqual(feedback, [
        {
          severity: USER_FEEDBACK_SEVERITY.WARNING,
          message:
            "Inserted a step. Step references in Step 4 now point at a different or missing step; check them.",
        },
      ]);
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("warns when a parallel prompt shifts a step reference", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-parallel-shifted-references-")
    );
    try {
      const feedback: UserFeedback[] = [];
      const instance = await createReferenceInstance(tempWorkspace, feedback);
      await startQueueExecution(instance);
      instance.promptQueue.getState().steps[0]._runtime = {
        stepId: "current-id",
        startedAt: Date.now(),
      };
      (instance as any).workflowExecutor.joinRunningParallelGroup =
        async () => ({ accepted: true });

      await instance.executeEphemeralPrompt(
        "parallel member",
        {},
        ACTION_TYPES.RUN_PARALLEL
      );

      const steps = instance.promptQueue.getState().steps as PromptStep[];
      assert.strictEqual(steps[3].prompt, "uses $step:2");
      assert.deepStrictEqual(
        feedback.map((message) => message.message),
        [
          "Inserted a step. Step references in Step 4 now point at a different or missing step; check them.",
        ]
      );
    } finally {
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowInstance secret-grant approval callback", () => {
  test("invokes approval before secret preflight", async () => {
    const secretName = `CTRLYOKE_APPROVAL_${Date.now()}`;
    const previousSecret = process.env[secretName];
    process.env[secretName] = "resolved";
    const originalGetDecision = secretGrantsTrustStore.getDecision;
    let approvalCalled = false;

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd(),
      true,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      async (_workflow, _workspaceRoot) => {
        approvalCalled = true;
        secretGrantsTrustStore.getDecision = () => "allow";
      }
    );
    const workflow = {
      steps: [{ prompt: "use the approved secret", secrets: [secretName] }],
    };
    instance.promptQueue.loadPrompts(workflow);
    await loadPromptFileForTest(
      instance,
      "workflow.ctrlyoke.json",
      workflow as any
    );
    (instance as any).ensureRunnerLock = async () => {};
    (instance as any).prepareExecutionWorktree = async () => {};
    (instance as any).computeTargetRunIndices = async () => new Map();
    (instance as any).startWorkflowExecution = async () => {};

    try {
      configService.setCliOverlay({
        execution: {
          contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
        },
      });
      await (instance as any).executeLoadedPromptFile(
        undefined,
        false,
        "history.json",
        true
      );
    } finally {
      secretGrantsTrustStore.getDecision = originalGetDecision;
      configService.setCliOverlay({});
      if (previousSecret === undefined) {
        delete process.env[secretName];
      } else {
        process.env[secretName] = previousSecret;
      }
    }

    assert.strictEqual(approvalCalled, true);
  });
});

suite("WorkflowInstance retained integration artifacts", () => {
  // The user-facing bug: step 1 resumes, step 2 starts a new session, then the
  // run continues from step 2 switched to resume step 1's session. Step 1's
  // terminal was dropped from retention at the end of the first pass and killed
  // at the start of the next, so the continuation spawned a third terminal.
  test("keeps a superseded conversation's terminal reusable across a continuation", async () => {
    class ReusableSessionIntegration extends SessionHoldingMockHarnessIntegration {
      readonly closedTerminals: string[] = [];

      override canReuseRunningTerminal(): boolean {
        return true;
      }

      override closeTerminal(reason: TerminalEndReason): void {
        this.closedTerminals.push(reason);
      }

      override closeTerminalGracefully(reason: TerminalEndReason): void {
        this.closedTerminals.push(reason);
      }
    }
    class ReusableSessionFactory extends IntegrationFactory {
      override createForExecution(_harness: HarnessId): HarnessIntegration {
        return new ReusableSessionIntegration(undefined, false);
      }
    }

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new ReusableSessionFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const resuming = createResolvedProperties();
    const fresh = createResolvedProperties({ resumeSession: false });
    let stepOne: ReusableSessionIntegration | undefined;
    let stepTwo: ReusableSessionIntegration | undefined;
    let continuation: HarnessIntegration | undefined;

    try {
      (instance as any).workflowExecutor.execute = async (
        _integration: HarnessIntegration,
        context: WorkflowExecutionContext
      ) => {
        stepOne = context.getIntegrationForPrompt(
          { name: "step one", prompt: "one" },
          resuming
        ) as ReusableSessionIntegration;
        stepOne.holdAiSession("ai-session-1", "pty-1");
        stepTwo = context.getIntegrationForPrompt(
          { name: "step two", prompt: "two" },
          fresh
        ) as ReusableSessionIntegration;
        stepTwo.holdAiSession("ai-session-2", "pty-2");
      };
      await (instance as any).startWorkflowExecution(
        undefined,
        "",
        "workflow.ctrlyoke.json"
      );

      (instance as any).workflowExecutor.execute = async (
        _integration: HarnessIntegration,
        context: WorkflowExecutionContext
      ) => {
        continuation = context.getIntegrationForPrompt(
          { name: "step two", prompt: "two" },
          resuming,
          undefined,
          "ai-session-1"
        );
      };
      await (instance as any).startWorkflowExecution(
        undefined,
        "",
        "workflow.ctrlyoke.json"
      );

      assert.strictEqual(
        continuation,
        stepOne,
        "the continuation must reuse the terminal still holding step 1's session"
      );
      assert.deepStrictEqual(stepOne!.closedTerminals, []);
      assert.deepStrictEqual(
        stepTwo!.closedTerminals,
        [],
        "step 2's own conversation is unrelated and must keep its terminal"
      );
    } finally {
      instance.dispose();
    }
  });

  test("keeps required completion hooks until a reusable PTY integration actually exits", async () => {
    class RetainedIntegration extends MockHarnessIntegration {
      cleanupCalls = 0;
      disposeCalls = 0;
      private ptyEndedCallback: (() => void) | undefined;

      override canReuseRunningTerminal(): boolean {
        return true;
      }

      override shouldRetainWorkflowArtifactsForReuse(): boolean {
        return true;
      }

      override async cleanupWorkflowArtifacts(): Promise<void> {
        this.cleanupCalls += 1;
      }

      override onPtySessionEnded(callback: () => void): void {
        this.ptyEndedCallback = callback;
      }

      override dispose(): void {
        this.disposeCalls += 1;
        super.dispose();
      }

      firePtyEnded(): void {
        this.ptyEndedCallback?.();
      }
    }

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const integration = new RetainedIntegration(undefined, false);
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.ANTIGRAVITY_CLI })
      ),
      integration
    );
    (instance as any).workflowExecutor.execute = async () => {};

    await (instance as any).startWorkflowExecution(
      integration,
      "",
      "workflow.ctrlyoke.json"
    );

    assert.strictEqual(
      integration.cleanupCalls,
      0,
      "completion hooks must remain installed while the integration can receive another sent prompt"
    );
    assert.strictEqual(integration.disposeCalls, 0);

    integration.firePtyEnded();
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.strictEqual(
      integration.cleanupCalls,
      1,
      "provider artifacts should be cleaned once the retained PTY exits"
    );
    assert.strictEqual(integration.disposeCalls, 1);
  });

  test("cleans ordinary provider artifacts when execution ends while retaining the reusable PTY", async () => {
    class EagerCleanupIntegration extends MockHarnessIntegration {
      cleanupCalls = 0;
      disposeCalls = 0;
      private ptyEndedCallback: (() => void) | undefined;

      override canReuseRunningTerminal(): boolean {
        return true;
      }

      override async cleanupWorkflowArtifacts(): Promise<void> {
        this.cleanupCalls += 1;
      }

      override onPtySessionEnded(callback: () => void): void {
        this.ptyEndedCallback = callback;
      }

      override dispose(): void {
        this.disposeCalls += 1;
        super.dispose();
      }

      firePtyEnded(): void {
        this.ptyEndedCallback?.();
      }
    }

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const integration = new EagerCleanupIntegration(undefined, false);
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CODEX_CLI })
      ),
      integration
    );
    (instance as any).workflowExecutor.execute = async () => {};

    await (instance as any).startWorkflowExecution(
      integration,
      "",
      "workflow.ctrlyoke.json"
    );

    assert.strictEqual(
      integration.cleanupCalls,
      1,
      "Codex-style artifacts should be removed as soon as execution completes"
    );
    assert.strictEqual(
      integration.disposeCalls,
      0,
      "the reusable PTY integration should remain available for terminal reuse"
    );

    integration.firePtyEnded();
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.strictEqual(
      integration.cleanupCalls,
      1,
      "PTY exit must not repeat eager artifact cleanup"
    );
    assert.strictEqual(integration.disposeCalls, 1);
  });

  test("gracefully closes the terminal before disposing a worktree-run integration", async () => {
    class WorktreeIntegration extends MockHarnessIntegration {
      gracefulCloseCalls = 0;
      disposeCalls = 0;
      private gracefulCloseHappened = false;
      private disposedAfterGracefulClose = false;

      override closeTerminalGracefully(): void {
        this.gracefulCloseCalls += 1;
        this.gracefulCloseHappened = true;
      }

      override dispose(): void {
        this.disposeCalls += 1;
        this.disposedAfterGracefulClose = this.gracefulCloseHappened;
        super.dispose();
      }

      wasGracefullyClosedBeforeDispose(): boolean {
        return this.disposedAfterGracefulClose;
      }
    }

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const integration = new WorktreeIntegration(undefined, false);
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
      ),
      integration
    );
    (instance as any).workflowExecutor.execute = async () => {};
    // Simulate a live worktree run reaching terminal settlement: an active
    // worktree reservation with no pause in effect.
    (instance as any).executionWorkspace.worktree = { mode: "named" };
    (instance as any).activeWorktree = { mode: "named" };

    await (instance as any).startWorkflowExecution(
      integration,
      "",
      "workflow.ctrlyoke.json"
    );

    assert.strictEqual(
      integration.gracefulCloseCalls,
      1,
      "a worktree-rooted PTY must be gracefully closed, not merely detached, " +
        "before its execution lease can be released"
    );
    assert.strictEqual(integration.disposeCalls, 1);
    assert.ok(
      integration.wasGracefullyClosedBeforeDispose(),
      "closeTerminalGracefully must run before dispose so no orphaned " +
        "process survives worktree settlement"
    );
  });

  test("retains the PTY and worktree reservation when a named-worktree run settles with a reusable PTY", async () => {
    class ReusableTerminalIntegration extends MockHarnessIntegration {
      disposeCalls = 0;
      gracefulCloseCalls = 0;
      private ptyEndedCallback: (() => void) | undefined;

      override canReuseRunningTerminal(): boolean {
        return true;
      }

      override closeTerminalGracefully(): void {
        this.gracefulCloseCalls += 1;
      }

      override dispose(): void {
        this.disposeCalls += 1;
        super.dispose();
      }

      override onPtySessionEnded(callback: () => void): void {
        this.ptyEndedCallback = callback;
      }

      firePtyEnded(): void {
        this.ptyEndedCallback?.();
      }
    }

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const integration = new ReusableTerminalIntegration(undefined, false);
    let leaseReleaseCalls = 0;
    let runnerLockReleaseCalls = 0;
    let runtimeTrustReleaseCalls = 0;
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
      ),
      integration
    );
    (instance as any).workflowExecutor.execute = async () => {};
    // Named worktrees never auto-commit, so a run finishing (not pausing)
    // must not tear down a still-injectable PTY the same way managed mode
    // does.
    (instance as any).executionWorkspace.worktree = { mode: "named" };
    (instance as any).activeWorktree = {
      mode: "named",
      runtimeTrust: {
        release: () => {
          runtimeTrustReleaseCalls += 1;
        },
      },
    };
    (instance as any).executionLease = {
      updateHeartbeat: async () => undefined,
      release: async () => {
        leaseReleaseCalls += 1;
      },
    };
    (instance as any).releaseRunnerLock = async () => {
      runnerLockReleaseCalls += 1;
    };

    await (instance as any).startWorkflowExecution(
      integration,
      "",
      "workflow.ctrlyoke.json"
    );

    assert.strictEqual(
      integration.disposeCalls,
      0,
      "an injectable PTY on a named worktree must survive run settlement"
    );
    assert.strictEqual(integration.gracefulCloseCalls, 0);
    assert.strictEqual(
      (instance as any).liveReusableIntegrations.get(
        integrationCacheKey(
          createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
        )
      ),
      integration,
      "the integration must be parked so the next run can reuse its terminal"
    );
    assert.ok(
      (instance as any).activeWorktree,
      "the named worktree reservation must stay live while its PTY is retained"
    );

    integration.firePtyEnded();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.strictEqual(integration.disposeCalls, 1);
    assert.strictEqual(runtimeTrustReleaseCalls, 1);
    assert.strictEqual(leaseReleaseCalls, 1);
    assert.strictEqual(runnerLockReleaseCalls, 1);
    assert.strictEqual((instance as any).activeWorktree, undefined);
    assert.strictEqual((instance as any).executionLease, undefined);
    assert.strictEqual((instance as any).heartbeatInterval, undefined);
  });

  test("does not let a non-reusable integration strand a named-worktree lease", async () => {
    class DisposableIntegration extends MockHarnessIntegration {
      disposeCalls = 0;

      override dispose(): void {
        this.disposeCalls += 1;
        super.dispose();
      }
    }

    class ReusableTerminalIntegration extends MockHarnessIntegration {
      private ptyEndedCallback: (() => void) | undefined;

      override canReuseRunningTerminal(): boolean {
        return true;
      }

      override onPtySessionEnded(callback: () => void): void {
        this.ptyEndedCallback = callback;
      }

      firePtyEnded(): void {
        this.ptyEndedCallback?.();
      }
    }

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const injectable = new ReusableTerminalIntegration(undefined, false);
    const ordinary = new DisposableIntegration(undefined, false);
    let leaseReleaseCalls = 0;
    let runnerLockReleaseCalls = 0;
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
      ),
      injectable
    );
    (instance as any).executionIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.CODEX_CLI })
      ),
      ordinary
    );
    (instance as any).workflowExecutor.execute = async () => {};
    (instance as any).executionWorkspace.worktree = { mode: "named" };
    (instance as any).activeWorktree = {
      mode: "named",
      runtimeTrust: { release: () => {} },
    };
    (instance as any).executionLease = {
      updateHeartbeat: async () => undefined,
      release: async () => {
        leaseReleaseCalls += 1;
      },
    };
    (instance as any).releaseRunnerLock = async () => {
      runnerLockReleaseCalls += 1;
    };

    await (instance as any).startWorkflowExecution(
      injectable,
      "",
      "workflow.ctrlyoke.json"
    );

    assert.strictEqual(
      ordinary.disposeCalls,
      1,
      "a non-reusable integration must be disposed at worktree settlement"
    );
    assert.strictEqual(
      (instance as any).liveReusableIntegrations.size,
      1,
      "only the reusable PTY may remain parked"
    );

    injectable.firePtyEnded();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.strictEqual(leaseReleaseCalls, 1);
    assert.strictEqual(runnerLockReleaseCalls, 1);
    assert.strictEqual((instance as any).activeWorktree, undefined);
    assert.strictEqual((instance as any).executionLease, undefined);
  });

  test("closes retained terminals when a different run starts", async () => {
    class RetainedTerminalIntegration extends MockHarnessIntegration {
      closeCalls = 0;
      gracefulCloseCalls = 0;
      disposeCalls = 0;

      override closeTerminal(): void {
        this.closeCalls += 1;
      }

      override closeTerminalGracefully(): void {
        this.gracefulCloseCalls += 1;
      }

      override dispose(): void {
        this.disposeCalls += 1;
      }
    }

    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      process.cwd()
    );
    const disposedPrevious = new RetainedTerminalIntegration(undefined, false);
    const livePrevious = new RetainedTerminalIntegration(undefined, false);
    (instance as any).lastRunIntegrations = [disposedPrevious];
    (instance as any).liveReusableIntegrations.set(
      integrationCacheKey(
        createResolvedProperties({ harness: HARNESS_IDS.OPENCODE_CLI })
      ),
      livePrevious
    );

    await instance.closeRetainedTerminalsForFreshRun();

    assert.strictEqual(disposedPrevious.closeCalls, 1);
    assert.strictEqual(livePrevious.gracefulCloseCalls, 1);
    assert.strictEqual(livePrevious.disposeCalls, 1);
    assert.strictEqual((instance as any).lastRunIntegrations.length, 0);
    assert.strictEqual((instance as any).liveReusableIntegrations.size, 0);
  });

  suite("user-requested exit of retained terminals", () => {
    class RetainedTerminalIntegration extends MockHarnessIntegration {
      gracefulCloseReasons: TerminalEndReason[] = [];

      override canReuseRunningTerminal(): boolean {
        return true;
      }

      override closeTerminalGracefully(reason: TerminalEndReason): void {
        this.gracefulCloseReasons.push(reason);
      }
    }

    function createNamedWorktreeHolder() {
      const platform = new MockPlatform();
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        process.cwd()
      );
      const retained = new RetainedTerminalIntegration(undefined, false);
      const released = { lease: 0, runnerLock: 0 };
      (instance as any).liveReusableIntegrations.set(
        integrationCacheKey(
          createResolvedProperties({ harness: HARNESS_IDS.CLAUDE_CLI })
        ),
        retained
      );
      (instance as any).activeWorktree = {
        mode: "named",
        runtimeTrust: { release: () => {} },
      };
      (instance as any).executionLease = {
        updateHeartbeat: async () => undefined,
        release: async () => {
          released.lease += 1;
        },
      };
      (instance as any).releaseRunnerLock = async () => {
        released.runnerLock += 1;
      };
      return { instance, retained, released };
    }

    test("a finished run holding a named worktree only through its terminal reports it, and exiting releases the lease", async () => {
      const { instance, retained, released } = createNamedWorktreeHolder();

      assert.strictEqual(instance.isHoldingWorktreeForRetainedTerminal(), true);
      assert.strictEqual(await instance.exitRetainedTerminals(), true);

      assert.deepStrictEqual(retained.gracefulCloseReasons, [
        TERMINAL_END_REASONS.CLOSED,
      ]);
      assert.strictEqual(released.lease, 1);
      assert.strictEqual(released.runnerLock, 1);
      assert.strictEqual((instance as any).activeWorktree, undefined);
      assert.strictEqual(
        instance.isHoldingWorktreeForRetainedTerminal(),
        false
      );
    });

    test("refuses while execution owns the run, leaving terminal and lease alone", async () => {
      const { instance, retained, released } = createNamedWorktreeHolder();
      (instance as any).workflowRuntime.startExecution();

      assert.strictEqual(
        instance.isHoldingWorktreeForRetainedTerminal(),
        false,
        "an executing run holds the worktree for itself, not for a terminal"
      );
      assert.strictEqual(await instance.exitRetainedTerminals(), false);
      assert.deepStrictEqual(retained.gracefulCloseReasons, []);
      assert.strictEqual(released.lease, 0);
      assert.strictEqual((instance as any).liveReusableIntegrations.size, 1);
    });
  });
});

suite("WorkflowInstance execution-lease conflict messaging", () => {
  test("names the worktree and the owning workflow instead of raw lease internals", async () => {
    const stateRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lease-conflict-")
    );
    try {
      const owningLineage = await new WorkflowLineageRepository().createLineage(
        stateRoot,
        "release-notes",
        "Draft release notes"
      );

      const platform = new MockPlatform();
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        process.cwd()
      );
      (instance as any).worktreeResolution = {
        origin: "authored",
        config: { mode: "named", branch: "small-feature" },
      };

      const conflictError = new ExecutionLeaseConflictError(
        {
          lease: {
            ownerToken: "owner-token",
            mode: "exclusive-worktree",
            pid: 4242,
            runner: "vscode",
            instanceId: "owner-instance",
            stateRoot,
            executionRoot: path.join(stateRoot, "worktree"),
            workflowKey: owningLineage.workflowKey,
            runRef: "run-2026-08-16T12-00-00-000Z" as any,
            startedAt: Date.now() - 90_000,
            lastHeartbeat: Date.now(),
          },
          ageMs: 90_000,
          retryAction: "retry",
        },
        async () => {
          throw new Error("retry not exercised in this test");
        }
      );

      const message = await (instance as any).describeLeaseConflict(
        conflictError
      );

      assert.ok(
        message.includes("Draft release notes"),
        `expected the owning workflow's display name in: ${message}`
      );
      assert.ok(
        message.includes("small-feature"),
        `expected the named worktree branch in: ${message}`
      );
      assert.ok(
        !message.includes(owningLineage.workflowKey),
        "the friendly name should replace the raw workflowKey, not sit alongside it"
      );
    } finally {
      await fs.rm(stateRoot, { recursive: true, force: true });
    }
  });

  test("falls back to the workflow key when the owning lineage's descriptor can't be read", async () => {
    const stateRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lease-conflict-fallback-")
    );
    try {
      const platform = new MockPlatform();
      const instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        process.cwd()
      );
      (instance as any).worktreeResolution = { origin: "default" };

      const conflictError = new ExecutionLeaseConflictError(
        {
          lease: {
            ownerToken: "owner-token",
            mode: "exclusive-worktree",
            pid: 4242,
            runner: "cli",
            instanceId: "owner-instance",
            stateRoot,
            executionRoot: path.join(stateRoot, "worktree"),
            workflowKey: "missing-lineage-key" as any,
            runRef: "run-2026-08-16T12-00-00-000Z" as any,
            startedAt: Date.now() - 5_000,
            lastHeartbeat: Date.now(),
          },
          ageMs: 5_000,
          retryAction: "retry",
        },
        async () => {
          throw new Error("retry not exercised in this test");
        }
      );

      const message = await (instance as any).describeLeaseConflict(
        conflictError
      );

      assert.ok(
        message.includes("missing-lineage-key"),
        `expected the raw workflow key as a fallback in: ${message}`
      );
    } finally {
      await fs.rm(stateRoot, { recursive: true, force: true });
    }
  });
});

suite("WorkflowInstance executeSeededRun", () => {
  test("executes an already-seeded run without re-promoting or restarting, and initializes its own timeline", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-seeded-run-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      const platform = new MockPlatform();
      let executionStartedArgs: any[] | undefined;
      const dashboardSink: any = {
        updateFileSelected: async () => {},
        updateSessionRestored: async () => {},
        updateExecutionStarted: (...args: any[]) => {
          executionStartedArgs = args;
        },
        updateProgress: () => {},
        updateExecutionState: () => {},
        updateWorkflowName: () => {},
        updateStepStatus: () => {},
        updateRetryAttempt: () => {},
        updateCliOutput: () => {},
        updateCliStreamingChunk: () => {},
        updateCliStreamingEvents: () => {},
        updateStepsExtended: () => {},
        updatePromptDeleted: () => {},
        updateFinalStep: () => {},
        updateFinalStepStatus: () => {},
        updateFinalStepOutput: () => {},
        updateFinalStepStreamingChunk: () => {},
        updateFinalStepStreamingEvents: () => {},
        updateStatusMessage: () => {},
        notifyPromptsReordered: () => {},
      };
      instance = new WorkflowInstance(
        platform,
        dashboardSink,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );

      // Build a source lineage + first run the same way a normal fresh execution
      // start would (draft -> promoteToNewRun), independent of executeSeededRun.
      // createWorkingFile only writes the draft to disk and sets workflowKey;
      // it does not hydrate in-memory queue steps (that's loadPrompts, which
      // replaces the whole queue state — including workflowKey/runRef — so it
      // isn't usable here). Set steps directly instead.
      await instance.promptQueue.createWorkingFile(
        "source-workflow",
        [{ prompt: "source step" }],
        tempWorkspace
      );
      (instance.promptQueue as any).state.steps = [{ prompt: "source step" }];
      const sourcePromotion = await instance.promptQueue.promoteToNewRun(
        tempWorkspace,
        Date.now()
      );
      assert.ok(sourcePromotion, "expected the source run to promote");
      const workflowKey = instance.promptQueue.getState().workflowKey!;

      const seeded = await WorkingFileManager.seedNewRun(
        tempWorkspace,
        workflowKey,
        sourcePromotion!.runRef
      );

      let promoteToNewRunCalls = 0;
      const originalPromoteToNewRun = instance.promptQueue.promoteToNewRun.bind(
        instance.promptQueue
      );
      (instance.promptQueue as any).promoteToNewRun = async (
        ...args: unknown[]
      ) => {
        promoteToNewRunCalls += 1;
        return (originalPromoteToNewRun as any)(...args);
      };

      let restartCalled = false;
      const originalRestart = instance.promptQueue.restart.bind(
        instance.promptQueue
      );
      (instance.promptQueue as any).restart = async (...args: unknown[]) => {
        restartCalled = true;
        return (originalRestart as any)(...args);
      };

      let executionHistoryFilePath: string | undefined;
      let preparedAtTimelineInitialization = false;
      const outputHistoryManager = instance.getOutputHistoryManager();
      const initializeRunAt =
        outputHistoryManager.initializeRunAt.bind(outputHistoryManager);
      (outputHistoryManager as any).initializeRunAt = async (
        ...args: unknown[]
      ) => {
        preparedAtTimelineInitialization = prepared;
        return initializeRunAt(...(args as Parameters<typeof initializeRunAt>));
      };
      (instance as any).startWorkflowExecution = async (
        _integration: unknown,
        historyFilePath: string
      ) => {
        executionHistoryFilePath = historyFilePath;
      };
      let prepared = false;
      await instance.executeSeededRun(
        seeded,
        workflowKey,
        undefined,
        async () => {
          prepared = true;
        }
      );

      assert.strictEqual(
        promoteToNewRunCalls,
        0,
        "executeSeededRun must not promote a second new run — the seeded run is already promoted"
      );
      assert.strictEqual(
        restartCalled,
        false,
        "executeSeededRun must not restart() the already-fresh seeded run"
      );
      assert.strictEqual(prepared, true);
      assert.strictEqual(preparedAtTimelineInitialization, true);
      assert.deepStrictEqual(
        executionStartedArgs?.slice(1, 3),
        ["workflow.ctrlyoke.json", 1],
        "a seeded run must be announced as a fresh start, not a continuation"
      );
      assert.strictEqual(
        executionStartedArgs?.[3],
        undefined,
        "fresh execution must not carry the continuation flag"
      );
      assert.strictEqual(instance.promptQueue.getState().runRef, seeded.runRef);
      assert.strictEqual(
        (instance.promptQueue.getState().steps[0] as PromptStep).prompt,
        "source step"
      );

      await assert.doesNotReject(
        () => fs.access(path.join(seeded.runDir, "manifest.json")),
        "seeded run should have its own manifest.json"
      );
      await assert.doesNotReject(
        () => fs.access(path.join(seeded.runDir, "events.jsonl")),
        "seeded run should have its own events.jsonl"
      );
      const seededWorkingFile = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf-8")
      );
      const seededManifest = JSON.parse(
        await fs.readFile(path.join(seeded.runDir, "manifest.json"), "utf-8")
      );
      assert.strictEqual(
        seededManifest.startedAt,
        seededWorkingFile.startedAt,
        "the seeded working file and manifest must share one run start timestamp"
      );
      assert.strictEqual(
        executionHistoryFilePath,
        path.join(seeded.runDir, "manifest.json"),
        "execution must write to the seeded run's manifest, not re-resolve the latest run"
      );

      const lineageDir = WorkflowPaths.lineageDir(tempWorkspace, workflowKey);
      const entries = await fs.readdir(lineageDir, { withFileTypes: true });
      const runDirs = entries.filter(
        (entry) => entry.isDirectory() && entry.name.startsWith("run-")
      );
      assert.strictEqual(
        runDirs.length,
        2,
        `expected exactly the source run + the seeded run, found: ${runDirs.map((e) => e.name).join(", ")}`
      );
    } finally {
      // initializeRunAt triggers a fire-and-forget search-index refresh; without
      // waiting for it, deleting the workspace can race it (ENOTEMPTY on .search-index).
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowInstance run-metadata bookkeeping", () => {
  test("worktree setup output is filed under the step the run starts with", async () => {
    const instance = createSummaryTestInstance();
    const firstTarget = () => (instance as any).getFirstExecutionTarget();

    // An empty queue starts with the final step, so setup output must not
    // land on queue step 0, which the final step may append later.
    instance.promptQueue.loadPrompts({
      steps: [],
      finalStep: { prompt: "final" },
    });
    assert.deepStrictEqual(firstTarget(), {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 0,
    });
    await instance.promptQueue.setFinalStepRuntime({
      phase: FINAL_STEP_PHASES.QUEUE,
      loopCount: 2,
    });
    assert.deepStrictEqual(firstTarget(), {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 2,
    });

    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "one" }, { prompt: "two" }],
      finalStep: { prompt: "final" },
    });
    assert.deepStrictEqual(firstTarget(), {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    });
    await instance.promptQueue.setStartPosition(1);
    assert.deepStrictEqual(firstTarget(), {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 1,
    });
  });

  test("getNextWorktreeSetupAttemptIndex scans the timeline for the phase's max attempt index", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-worktree-attempt-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      const platform = new MockPlatform();
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );

      const historyInit = await initTestRun(
        instance.outputHistoryManager,
        tempWorkspace,
        "wf-worktree-attempt"
      );

      assert.strictEqual(
        await (instance as any).getNextWorktreeSetupAttemptIndex(
          historyInit.filePath
        ),
        0,
        "an empty timeline has no prior worktree setup attempts"
      );

      const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
      await instance.outputHistoryManager.saveExecutionOutput(
        historyInit.filePath,
        target,
        [
          {
            prompt: "setup",
            response: "ok",
            elapsed: 1,
            isStreaming: false,
            timestampMs: 100,
            attemptIndex: 0,
          } as any,
        ],
        undefined,
        EXECUTION_PHASES.WORKTREE_SETUP
      );
      await instance.outputHistoryManager.saveExecutionOutput(
        historyInit.filePath,
        target,
        [
          {
            prompt: "setup retry",
            response: "ok",
            elapsed: 1,
            isStreaming: false,
            timestampMs: 200,
            attemptIndex: 1,
          } as any,
        ],
        undefined,
        EXECUTION_PHASES.WORKTREE_SETUP
      );
      // A later attempt outside WORKTREE_SETUP must not affect the phase-scoped count.
      await instance.outputHistoryManager.saveExecutionOutput(
        historyInit.filePath,
        target,
        [
          {
            prompt: "regular step",
            response: "ok",
            elapsed: 1,
            isStreaming: false,
            timestampMs: 300,
            attemptIndex: 5,
          } as any,
        ]
      );

      assert.strictEqual(
        await (instance as any).getNextWorktreeSetupAttemptIndex(
          historyInit.filePath
        ),
        2
      );
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("computeTargetRunIndices resolves each rerun target's next run index from the timeline", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-rerun-index-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      const platform = new MockPlatform();
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );

      const historyInit = await initTestRun(
        instance.outputHistoryManager,
        tempWorkspace,
        "wf-rerun-index"
      );

      const target0 = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
      const target1 = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 } as const;
      await instance.outputHistoryManager.saveExecutionOutput(
        historyInit.filePath,
        target0,
        [
          {
            prompt: "p0",
            response: "r0",
            elapsed: 1,
            isStreaming: false,
            timestampMs: 1,
            attemptIndex: 0,
            runIndex: 0,
          } as any,
        ]
      );
      await instance.outputHistoryManager.saveExecutionOutput(
        historyInit.filePath,
        target0,
        [
          {
            prompt: "p0 rerun",
            response: "r0b",
            elapsed: 1,
            isStreaming: false,
            timestampMs: 2,
            attemptIndex: 0,
            runIndex: 1,
          } as any,
        ]
      );
      await instance.outputHistoryManager.saveExecutionOutput(
        historyInit.filePath,
        target1,
        [
          {
            prompt: "p1",
            response: "r1",
            elapsed: 1,
            isStreaming: false,
            timestampMs: 3,
            attemptIndex: 0,
            runIndex: 0,
          } as any,
        ]
      );

      // currentIndex 0 with two pending steps makes both queue:0 and queue:1
      // rerun targets, and no final step has run yet.
      instance.promptQueue.loadPrompts({
        steps: [{ prompt: "p0" }, { prompt: "p1" }],
      });

      const nextRunIndices = await (instance as any).computeTargetRunIndices(
        historyInit.filePath,
        true
      );

      assert.strictEqual(nextRunIndices.get("queue:0"), 2);
      assert.strictEqual(nextRunIndices.get("queue:1"), 1);
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("computeTargetRunIndices returns an empty map when the run is not a continuation", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-rerun-index-noncontinuation-")
    );
    let instance: WorkflowInstance | undefined;

    try {
      const platform = new MockPlatform();
      instance = new WorkflowInstance(
        platform,
        undefined,
        new MockIntegrationFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );

      const historyInit = await initTestRun(
        instance.outputHistoryManager,
        tempWorkspace,
        "wf-rerun-index-noncontinuation"
      );
      instance.promptQueue.loadPrompts({
        steps: [{ prompt: "p0" }],
      });

      const nextRunIndices = await (instance as any).computeTargetRunIndices(
        historyInit.filePath,
        false
      );

      assert.strictEqual(nextRunIndices.size, 0);
    } finally {
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowInstance pending rewind at execution start", () => {
  test("beginning execution drops an in-memory pending rewind", () => {
    const instance = createSummaryTestInstance();
    instance.promptQueue.loadPrompts({
      steps: [{ prompt: "prefix" }, { prompt: "suffix" }],
    } as any);
    instance.promptQueue.applyPendingRewind(1, 1, 2, false);
    assert.ok(instance.getQueueState().pendingRewind);

    const lifecycle = (instance as any).createWorkflowStartupLifecyclePort();
    try {
      lifecycle.beginExecution("");
      // Every runtime write serializes this state, so a running instance can
      // no longer write the continuation banner back into its run file.
      assert.strictEqual(instance.getQueueState().pendingRewind, undefined);
    } finally {
      (instance as any).releaseActiveRunRedactor?.();
    }
  });
});

suite("WorkflowInstance per-target awaiting input", () => {
  class AwaitingInputTestInstance extends WorkflowInstance {
    public override handleHookArtifact = super.handleHookArtifact;
    public override requestHeadlessApproval = super.requestHeadlessApproval;
  }

  test("records concurrent hook and approval waits per lane and resolves final-step targets", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-awaiting-input-targets-")
    );
    const platform = new MockPlatform();
    const publishedApprovals: Array<{ approvalId: string; stepIndex: number }> =
      [];
    const dashboardSink: IDashboardSink = new PostMessageDashboardSink(
      (message) => {
        if (
          message &&
          typeof message === "object" &&
          (message as { type?: string }).type ===
            MESSAGE_TYPES.HEADLESS_APPROVAL_REQUEST_CHANGED &&
          (message as { isPending?: boolean }).isPending
        ) {
          const approval = message as { approvalId: string; stepIndex: number };
          publishedApprovals.push({
            approvalId: approval.approvalId,
            stepIndex: approval.stepIndex,
          });
        }
      }
    );

    const instance = new AwaitingInputTestInstance(
      platform,
      dashboardSink,
      new MockIntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      tempWorkspace
    );

    const controller = new AbortController();
    try {
      const historyInit = await initTestRun(
        instance.outputHistoryManager,
        tempWorkspace,
        "wf-awaiting-per-target"
      );
      (instance as any).activeHistoryFilePath = historyInit.filePath;
      instance.promptQueue.loadPrompts({
        steps: [{ prompt: "lane A" }, { prompt: "lane B" }],
        finalStep: { prompt: "review" },
      });

      const recorded: Array<{
        target: unknown;
        awaiting: boolean;
      }> = [];
      const originalAppend =
        instance.outputHistoryManager.appendAwaitingInputChange.bind(
          instance.outputHistoryManager
        );
      instance.outputHistoryManager.appendAwaitingInputChange = async (
        historyFilePath,
        target,
        awaiting
      ) => {
        recorded.push({ target, awaiting });
        await originalAppend(historyFilePath, target, awaiting);
      };

      const makeArtifact = (
        promptIndex: number,
        hookEvent:
          | typeof DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT
          | typeof HOOK_EVENT_NAMES.POST_TOOL_USE,
        timestamp: number
      ) => ({
        runId: "run-1",
        timestamp,
        workflowId: instance.id,
        workflowName: "test",
        promptIndex,
        promptName: `step-${promptIndex}`,
        hookEvent,
        nativeHookEvent: hookEvent,
        harnessId: HARNESS_IDS.CLAUDE_CLI,
        rawHookData: {},
      });

      // Lane A (step 0) waits on a hook.
      instance.handleHookArtifact(
        makeArtifact(0, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT, 100)
      );
      assert.strictEqual(instance.isAwaitingInput, true);

      // Lane B (step 1) requests headless approval concurrently.
      const approvalB = instance.requestHeadlessApproval(
        {
          policy: HEADLESS_APPROVAL_POLICIES.ASK,
          workflowId: instance.id,
          controlSessionId: "ctrl-b",
          stepIndex: 1,
          harnessId: HARNESS_IDS.CLAUDE_CLI,
          requestId: "req-b",
          toolName: "Bash",
          inputSummary: "ls",
          timeoutMs: 10_000,
        },
        controller.signal
      );

      // Resolving lane B writes "stopped" for lane B only; lane A remains waiting.
      assert.strictEqual(publishedApprovals.length, 1);
      assert.strictEqual(
        instance.respondToHeadlessApproval(
          "ctrl-b",
          publishedApprovals[0].approvalId,
          APPROVAL_DECISIONS.ALLOW_ONCE
        ),
        true
      );
      await approvalB;
      assert.strictEqual(instance.isAwaitingInput, true);

      // A busy hook on lane B cannot clear lane A's wait; lane A clears on its own hook.
      instance.handleHookArtifact(
        makeArtifact(1, HOOK_EVENT_NAMES.POST_TOOL_USE, 200)
      );
      assert.strictEqual(instance.isAwaitingInput, true);
      instance.handleHookArtifact(
        makeArtifact(0, HOOK_EVENT_NAMES.POST_TOOL_USE, 200)
      );
      assert.strictEqual(instance.isAwaitingInput, false);

      // Verify attemptTargetForPromptIndex resolves queue steps, approval stepIndex,
      // and final-step passes (including when queue steps grow during the final step).
      assert.deepStrictEqual((instance as any).attemptTargetForPromptIndex(0), {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 0,
      });
      assert.deepStrictEqual((instance as any).attemptTargetForPromptIndex(1), {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 1,
      });
      // Final-step pass (loopCount 2, active phase): both hook promptIndex (even if
      // queue steps were appended so promptIndex < steps.length) and approval
      // stepIndex resolve to finalStep:2.
      instance.promptQueue.setFinalStepRuntime({
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: 2,
        status: STEP_STATUS.RUNNING,
      });
      assert.deepStrictEqual((instance as any).attemptTargetForPromptIndex(1), {
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: 2,
      });
      assert.deepStrictEqual((instance as any).attemptTargetForPromptIndex(2), {
        kind: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: 2,
      });
      instance.handleHookArtifact(
        makeArtifact(2, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT, 300)
      );
      const finalApproval = instance.requestHeadlessApproval(
        {
          policy: HEADLESS_APPROVAL_POLICIES.ASK,
          workflowId: instance.id,
          controlSessionId: "ctrl-final",
          stepIndex: 2,
          harnessId: HARNESS_IDS.CLAUDE_CLI,
          requestId: "req-final",
          toolName: "Bash",
          inputSummary: "git status",
          timeoutMs: 10_000,
        },
        controller.signal
      );
      // Clearing the hook while the approval is still pending keeps final:2 waiting.
      instance.handleHookArtifact(
        makeArtifact(2, HOOK_EVENT_NAMES.POST_TOOL_USE, 400)
      );
      assert.strictEqual(instance.isAwaitingInput, true);
      assert.strictEqual(
        instance.respondToHeadlessApproval(
          "ctrl-final",
          publishedApprovals[1].approvalId,
          APPROVAL_DECISIONS.ALLOW_ONCE
        ),
        true
      );
      await finalApproval;
      assert.strictEqual(instance.isAwaitingInput, false);

      assert.deepStrictEqual(recorded, [
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          awaiting: true,
        },
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          awaiting: true,
        },
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          awaiting: false,
        },
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          awaiting: false,
        },
        {
          target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 2 },
          awaiting: true,
        },
        {
          target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 2 },
          awaiting: false,
        },
      ]);

      // A failed sequential attempt must stop waiting even while the run continues.
      instance.promptQueue.setFinalStepRuntime({
        phase: FINAL_STEP_PHASES.QUEUE,
        loopCount: 2,
        status: STEP_STATUS.COMPLETED,
      });
      instance.handleHookArtifact(
        makeArtifact(0, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT, 500)
      );
      // A parallel sibling is independently waiting when lane 0 settles.
      instance.handleHookArtifact(
        makeArtifact(1, DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT, 500)
      );
      (instance as any).onAttemptTransition({
        command: WORKFLOW_ATTEMPT_COMMANDS.FAIL,
        current: {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          attemptIndex: 0,
        },
      });
      assert.strictEqual(instance.isAwaitingInput, true);
      (instance as any).onAttemptTransition({
        command: WORKFLOW_ATTEMPT_COMMANDS.COMPLETE,
        current: {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          attemptIndex: 0,
        },
      });
      assert.strictEqual(instance.isAwaitingInput, false);
      assert.deepStrictEqual(recorded.slice(-4), [
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          awaiting: true,
        },
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          awaiting: true,
        },
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          awaiting: false,
        },
        {
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          awaiting: false,
        },
      ]);
      assert.strictEqual(
        (instance as any).attemptTargetForPromptIndex(2),
        undefined
      );

      // Verify persisted timeline events kept the exact additive shape.
      await instance.outputHistoryManager.flushPendingWrites(
        historyInit.filePath
      );
      const events = await new TimelineRecorder().readEvents(
        historyInit.filePath
      );
      const awaitingEvents = events.filter(
        (event) =>
          event.eventType === TIMELINE_EVENT_TYPES.AWAITING_INPUT_CHANGED
      );
      assert.deepStrictEqual(
        awaitingEvents.map((event) => ({
          target: event.target,
          awaiting: event.payload.awaiting,
        })),
        recorded
      );
    } finally {
      controller.abort();
      instance.dispose();
      await instance.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  test("a real sequential step that waits for input and then fails stops waiting and records the stop", async () => {
    const tempWorkspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "cy-awaiting-input-fail-")
    );
    const platform = new MockPlatform();
    let instance: AwaitingInputTestInstance | undefined;
    try {
      const authored = path.join(tempWorkspace, "waits.ctrlyoke.json");
      await fs.writeFile(
        authored,
        JSON.stringify({
          steps: [
            {
              prompt: "ask, then fail",
              errorBehavior: { onError: "continue" },
            },
            { prompt: "next step" },
          ],
        }),
        "utf8"
      );
      // A harness per call, as concurrent instances would need.
      class AwaitingThenFailingHarness extends MockHarnessIntegration {
        override async sendPrompt(): Promise<boolean> {
          sendCount++;
          if (sendCount > 1) {
            // The run went on to the next step: the failed one no longer waits.
            awaitingAtNextStep = instance!.isAwaitingInput;
            this.promptReadyEmitter.fire({ fullPrompt: "next step" });
            this.responseCompleteEmitter.fire(undefined);
            return true;
          }
          instance!.handleHookArtifact({
            runId: "run-1",
            timestamp: 100,
            workflowId: instance!.id,
            workflowName: "test",
            promptIndex: 0,
            promptName: "step-0",
            hookEvent: DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT,
            nativeHookEvent: DERIVED_NOTIFICATION_EVENTS.AWAITING_INPUT,
            harnessId: HARNESS_IDS.CLAUDE_CLI,
            rawHookData: {},
          });
          awaitingWhileRunning = instance!.isAwaitingInput;
          return false;
        }
        override wasLastFailureHarnessError(): boolean {
          return true;
        }
      }
      let awaitingWhileRunning = false;
      let awaitingAtNextStep: boolean | undefined;
      let sendCount = 0;
      class FailingFactory extends MockIntegrationFactory {
        override createForExecution(): HarnessIntegration {
          return new AwaitingThenFailingHarness(undefined, false);
        }
      }
      instance = new AwaitingInputTestInstance(
        platform,
        undefined,
        new FailingFactory(platform),
        () => new MockHarnessIntegration(undefined, false),
        () => {},
        () => {},
        tempWorkspace
      );
      assert.strictEqual(await instance.loadPromptFile(authored), true);
      await instance.executeLoadedPromptFile().catch(() => undefined);

      assert.strictEqual(
        awaitingWhileRunning,
        true,
        "the step reported awaiting input while it ran"
      );
      assert.strictEqual(
        awaitingAtNextStep,
        false,
        "the failed step stopped waiting before the run went on"
      );
      assert.strictEqual(instance.isAwaitingInput, false);
      const historyFilePath = (instance as any).activeHistoryFilePath as string;
      assert.ok(historyFilePath, "the run recorded a timeline");
      await instance.outputHistoryManager.flushPendingWrites(historyFilePath);
      const events = await new TimelineRecorder().readEvents(historyFilePath);
      assert.deepStrictEqual(
        events
          .filter(
            (event) =>
              event.eventType === TIMELINE_EVENT_TYPES.AWAITING_INPUT_CHANGED
          )
          .map((event) => ({
            target: event.target,
            awaiting: event.payload.awaiting,
          })),
        [
          {
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            awaiting: true,
          },
          {
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            awaiting: false,
          },
        ]
      );
    } finally {
      instance?.dispose();
      await instance?.outputHistoryManager.flushPendingIndexRefresh();
      await fs.rm(tempWorkspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowInstance while the process is replaced", () => {
  teardown(() => allowNewWork());

  test("refuses every way of starting a run", async () => {
    const instance = createSummaryTestInstance();
    const address = { workflowKey: "wf" as never, runRef: "run" as never };
    refuseNewWork();

    for (const start of [
      () => instance.executeLoadedPromptFile(),
      () => instance.resume(),
      () =>
        instance.executeContinuationAtRun(address.workflowKey, "r" as never, 1),
      () => instance.executeSeededRun({} as never, address.workflowKey),
    ]) {
      await assert.rejects(start, ProcessReplacingError);
    }
  });
});
