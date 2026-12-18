import { resolveExecutionProperties } from "../../types/ExecutionPropertyResolver";
import { SettingsPropertyResolver } from "../../utils/SettingsPropertyResolver";
import { updateChildFinalStep } from "../helpers/queueStepMutation";
import { ChildSnapshotRecorder } from "../../core/orchestration/ChildSnapshotRecorder";
import { ContextExpander } from "../../utils/ContextExpander";
import { isChildRunAddress } from "../../types/SubWorkflowTypes";
import * as assert from "assert";
import { shadowedWorkflowFixtureFs as fs } from "../helpers/fileChildShadow";
import { promises as fsPromises } from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { suite, test } from "mocha";
import {
  PAUSED_STOP_IGNORES_CONTINUE_MESSAGE,
  WorkflowInstance,
} from "../../core/WorkflowInstance";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import type {
  ChildRunAddress,
  RunAddress,
  SubWorkflowInstanceOptions,
} from "../../types/SubWorkflowTypes";
import { buildSubWorkflowReferenceStep } from "../../core/SubWorkflowReferenceStep";
import {
  STOPPED_WAITING_FOR_SETTLEMENT_MESSAGE,
  MANAGED_WORKTREE_DIRECTORY_MISSING_MESSAGE,
  buildManagedAutoCommitMessage,
} from "../../core/orchestration/WorktreeManager";
import {
  HeldResponseHarnessIntegration,
  MockHarnessIntegration,
  MockIntegrationFactory,
  MOCK_HARNESS_SHARED_FIELDS,
  MockPlatform,
  perInstanceHarnesses,
} from "../helpers/mockHarness";
import {
  makeTempDir,
  removeTempDir as removeTempDirNow,
} from "../helpers/tempWorkspace";
import {
  assertNoChildRunCopies,
  readRunFileOfQueuePath,
  assertNoDerivedCopy,
  orphanRootWrapper,
  runAddressFilePath,
} from "../helpers/childRunTree";
import { PromptQueue } from "../../core/PromptQueue";
import { wrapperBodyOf } from "../../core/InlineProjection";
import {
  builtDefinitionHashOf,
  ChildRunStore,
  rebuildChildChain,
} from "../../core/orchestration/ChildRunStore";
import { inlineAddressOf } from "../../core/orchestration/InlineChildRunResolver";
import {
  createInlineTestOrchestrator,
  inlineMutation,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";
import {
  RunOutputResolver,
  type ResolvedRunAttempt,
} from "../../core/orchestration/RunOutputResolver";
import { captureLog } from "../helpers/logCapture";
import { MERGE_INTO_SHARED_ROOT_GUIDANCE } from "../../core/ParallelGroupPreflight";
import {
  CONDITION_ACTIONS,
  EXECUTION_STATES,
  HARNESS_IDS,
  QUEUE_POSITION,
  STEP_TYPES,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
  WORKTREE_MERGE_OUTCOMES,
  FINAL_STEP_PHASES,
  INLINE_CHILD_RUN_NOTICES,
  INLINE_FRAME_MODES,
  PROMPT_TERMINAL_STATUS,
  RUN_OUTPUT_RESOLVER_EVENT_KINDS,
  STEP_CLAIM_OUTCOMES,
  STEP_STATUS,
  SUB_WORKFLOW_CANCELLATION_SOURCES,
  TERMINAL_END_REASONS,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_ATTEMPT_COMMANDS,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type TerminalEndReason,
} from "../../types/DashboardConstants";
import {
  TIMELINE_EVENT_TYPES,
  type WorkflowRunManifest,
} from "../../types/WorkflowTimelineTypes";
import {
  WorkingFileManager,
  transformUndoRedo,
} from "../../core/WorkingFileManager";
import {
  isSubWorkflowStep,
  type AuthoredInlineWorkflowDefinition,
  type SubWorkflowOutput,
  type SubWorkflowRuntimeMetadata,
  type SubWorkflowStep,
  type WorkingFile,
  type WorkingFileWorktreeRuntime,
  type PromptFile,
  type WorkflowStep,
  type WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import { childRunAddressOf } from "../../utils/ChildRunIdentity";
import { formatChildRunSegment } from "../../utils/ChildRunAddress";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  RunContinuationService,
  getReorderableStepIndices,
} from "../../core/orchestration/RunContinuationService";
import {
  ChildRunDirectActionError,
  directContinuationOf,
  PARENT_RUN_RUNNING_MESSAGE,
  SUB_WORKFLOW_RUNNING_MESSAGE,
} from "../../core/orchestration/ChildRunDirectAction";
import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import {
  isTreeExecuting,
  RunTreeLockHosts,
} from "../../core/orchestration/RunTreeLockHost";
import { GlobalWorkflowStatusService } from "../../core/orchestration/GlobalWorkflowStatusService";
import { readWorkflowLock } from "../../utils/WorkflowLockInspector";
import { readRunLaunchContext } from "../../core/orchestration/RunLaunchContextReader";
import {
  gitCommonDir,
  setGitTimeoutOverridesForTests,
} from "../../utils/GitUtils";
import { withWorktreeMutationLock } from "../../utils/WorktreeUtils";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { configService } from "../../config/CtrlYokeConfigService";
import { HarnessAdapterUtils } from "../../core/harness/shared/HarnessAdapterUtils";
import { ExternalRootsTrustStore } from "../../config/ExternalRootsTrustStore";
import { PromptFileResolver } from "../../core/PromptFileResolver";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { buildPriorContextXmlFromItems } from "../../core/HarnessIntegration";
import { parseInlinePriorContextRefs } from "../../utils/FileReferenceParser";
import { inlinePriorContextRefToSelection } from "../../utils/PriorContextMerge";
import {
  PARENT_OUTPUT_PARENTLESS_MESSAGE,
  PARENT_OUTPUT_UNAVAILABLE_MESSAGE,
  RUN_CONTINUATION_ACTIONS,
} from "../../types/DashboardConstants";
import {
  adoptsCommittedDefinition,
  WorkflowInstanceRegistry,
} from "../../core/orchestration/WorkflowInstanceRegistry";
import { writeRunFileAtomic } from "../../core/orchestration/RunFileWriter";
import { TestWorkflowInstanceRegistryHost } from "../helpers/workflowInstanceRegistryHost";
import { CtrlYokeMCPServer } from "../../mcp-server";
import {
  MCP_APPEND_STEP_TOOL_NAME,
  MCP_EDIT_STEP_TOOL_NAME,
  MCP_REMOVE_STEP_TOOL_NAME,
  MCP_REORDER_STEPS_TOOL_NAME,
} from "../../utils/McpToolDefinitions";
import { ensureMcpStorageInitialized } from "../helpers/mcpStorage";
import type {
  UserFeedback,
  UserFeedbackSink,
} from "../../core/UserFeedbackSink";
import type { WorkflowArtifactCleanupResult } from "../../core/HarnessIntegration";
import { ExecutionRootLeaseManager } from "../../core/orchestration/ExecutionRootLeaseManager";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { RUNNER_IDS, STEP_KEY_FORMAT } from "../../types/DashboardConstants";
import {
  agentLaneParts,
  materializeMcpWorktreePreset,
  wrapPromptStepAsLane,
} from "../../utils/McpWorktreePresetResolver";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";

/**
 * A script step that does nothing and passes. Not `true`: script steps run in
 * the platform shell, and cmd.exe has no such command, so it exits 1 there.
 */
const NOOP_SCRIPT = "exit 0";

function restoreEnvironmentValues(
  values: Readonly<Record<string, string | undefined>>
): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

/**
 * A `WorkflowInstance` that can run a hook the moment a start or resume has
 * marked its pre-dispatch startup, before its caller goes on: the one point
 * where a resume has marked a startup but done none of its setup.
 */
class StartupHookedWorkflowInstance extends WorkflowInstance {
  /** Awaited once, right after the next startup is marked. */
  afterStartupMarked?: () => Promise<void>;

  protected override async beginPreDispatchStartup(
    stopRequestBaseline?: number
  ) {
    const startup = await super.beginPreDispatchStartup(stopRequestBaseline);
    const hook = this.afterStartupMarked;
    this.afterStartupMarked = undefined;
    await hook?.();
    return startup;
  }
}

/** Records the operational feedback an instance raises. */
class RecordingFeedbackSink implements UserFeedbackSink {
  readonly notices: UserFeedback[] = [];

  notify(message: UserFeedback): void {
    this.notices.push(message);
  }
}

/**
 * A harness whose best-effort artifact cleanup removes nothing and whose
 * strict cleanup reports a provider file left behind, as a hook or MCP
 * config file the harness wrote into the worktree would be.
 */
class ArtifactLeavingIntegration extends MockHarnessIntegration {
  static readonly LEFT_ARTIFACT = "provider-hooks.json";
  bestEffortCleanups = 0;
  readonly strictCleanupRoots: string[] = [];
  readonly closedTerminals: TerminalEndReason[] = [];

  override async cleanupWorkflowArtifacts(): Promise<void> {
    this.bestEffortCleanups++;
  }

  override async cleanupWorkflowArtifactsStrict(
    _workingFilePath: string | undefined,
    workspaceRoot: string
  ): Promise<WorkflowArtifactCleanupResult> {
    this.strictCleanupRoots.push(workspaceRoot);
    return {
      cleaned: false,
      failures: [
        `Provider artifact remains after cleanup: ${path.join(workspaceRoot, ArtifactLeavingIntegration.LEFT_ARTIFACT)}`,
      ],
    };
  }

  override closeTerminal(reason: TerminalEndReason): void {
    this.closedTerminals.push(reason);
  }
}

/**
 * An `ArtifactLeavingIntegration` whose best-effort cleanup can be held, so
 * a test can act while a settlement is still cleaning up after it.
 */
class GatedCleanupIntegration extends ArtifactLeavingIntegration {
  // Not private: `perInstanceHarnesses` forwards them to the shared object.
  gate: Promise<void> | undefined;
  openGate: (() => void) | undefined;
  /** Best-effort cleanups that waited on the gate. */
  heldCleanups = 0;

  /** Hold every best-effort cleanup from now on until `releaseCleanups`. */
  holdCleanups(): void {
    this.gate ??= new Promise<void>((resolve) => {
      this.openGate = resolve;
    });
  }

  releaseCleanups(): void {
    this.openGate?.();
    this.gate = undefined;
    this.openGate = undefined;
  }

  override async cleanupWorkflowArtifacts(): Promise<void> {
    await super.cleanupWorkflowArtifacts();
    const gate = this.gate;
    if (gate) {
      this.heldCleanups++;
      await gate;
    }
  }
}

/** A harness whose next `dispose()` throws once armed, as a failing PTY teardown would. */
class DisposeThrowingIntegration extends MockHarnessIntegration {
  static readonly FAILURE = "the terminal could not be torn down";
  throwOnNextDispose = false;
  disposeFailures = 0;

  override dispose(): void {
    if (this.throwOnNextDispose) {
      this.throwOnNextDispose = false;
      this.disposeFailures++;
      throw new Error(DisposeThrowingIntegration.FAILURE);
    }
    super.dispose();
  }
}

/**
 * A harness that keeps a reusable terminal, so a pause in a worktree retains
 * it for Continue, and whose restore at the next start throws once armed.
 */
class RestoreFailingIntegration extends MockHarnessIntegration {
  static readonly FAILURE = "the retained terminal could not be restored";
  failNextRestore = false;
  restoreFailures = 0;

  override canReuseRunningTerminal(): boolean {
    return true;
  }

  override resetForNewRun(): void {
    if (this.failNextRestore) {
      this.failNextRestore = false;
      this.restoreFailures++;
      throw new Error(RestoreFailingIntegration.FAILURE);
    }
    super.resetForNewRun();
  }
}

/**
 * A per-instance factory for `shared`: every instance builds its own harness
 * (a parent and its child runs must not share one, because each disposes its
 * harness and `dispose()` removes every listener) while the test keeps
 * configuring and reading `shared` as if it were the only one.
 */
function perInstance<T extends MockHarnessIntegration>(
  shared: T,
  build: () => T,
  extraFields: ReadonlyArray<keyof T & string> = []
): () => T {
  return perInstanceHarnesses(shared, build, [
    ...MOCK_HARNESS_SHARED_FIELDS,
    ...extraFields,
  ]);
}

suite("Sub-workflow host end to end", () => {
  /**
   * Directories a scenario removes, kept until its teardown so every joined
   * child under them is checked for a derived copy it must not have
   * written first (`assertNoChildRunCopies`, design §11 17b).
   */
  const scenarioDirs: string[] = [];
  function removeTempDir(dir: string): void {
    scenarioDirs.push(dir);
  }
  /**
   * Why the current scenario may leave a joined child that fails the no-copy
   * check: it writes a child's files itself, or tampers with one.
   */
  let shadowCheckExemption: string | undefined;
  /**
   * Why the current scenario launches no joined (inline) child. Without it the
   * teardown requires the check to have found one, so a scenario whose paths
   * stop reaching its children cannot pass by checking nothing.
   */
  let noJoinedChildrenReason: string | undefined;
  function expectNoJoinedChildren(reason: string): void {
    noJoinedChildrenReason = reason;
  }
  teardown(async function () {
    const dirs = scenarioDirs.splice(0);
    const exempt = shadowCheckExemption;
    const none = noJoinedChildrenReason;
    shadowCheckExemption = undefined;
    noJoinedChildrenReason = undefined;
    try {
      if (this.currentTest?.state === "passed" && !exempt) {
        let checked = 0;
        for (const dir of dirs)
          checked += (await assertNoChildRunCopies(dir)).checked;
        if (!none)
          assert.ok(
            checked > 0,
            `no joined child was checked in "${this.currentTest?.title}"; if it launches none, call expectNoJoinedChildren(reason)`
          );
      }
    } finally {
      for (const dir of dirs) removeTempDirNow(dir);
    }
  });

  /**
   * Per child: whether anything subscribed to its queue state while it was
   * PAUSED since its latest execution cycle started. The launcher does
   * exactly that when a cycle ends with the run paused (it waits for the run
   * to settle), so it marks the moment the launcher chose to keep waiting.
   */
  const pausedRunWaiters = new WeakMap<WorkflowInstance, boolean>();

  function trackPausedRunWaits(child: WorkflowInstance): void {
    let cycleStarted = false;
    child.onDidStartExecutionCycle(() => {
      cycleStarted = true;
      pausedRunWaiters.set(child, false);
    });
    const subscribe = child.promptQueue.onDidChangeState;
    Object.defineProperty(child.promptQueue, "onDidChangeState", {
      configurable: true,
      value: (...args: Parameters<typeof subscribe>) => {
        if (
          cycleStarted &&
          child.promptQueue.getState().status === EXECUTION_STATES.PAUSED
        ) {
          pausedRunWaiters.set(child, true);
        }
        return subscribe(...args);
      },
    });
  }

  function buildInstance(
    workspace: string,
    platform: MockPlatform,
    integrationFactory: MockIntegrationFactory,
    detector: MockHarnessIntegration,
    launcher: SubWorkflowLauncher,
    childOptions?: Pick<SubWorkflowInstanceOptions, "ancestorPaths">,
    userFeedbackSink?: UserFeedbackSink,
    runTreeLockHosts?: RunTreeLockHosts
  ): StartupHookedWorkflowInstance {
    return new StartupHookedWorkflowInstance(
      platform,
      undefined,
      integrationFactory,
      () => detector,
      () => {},
      () => {},
      workspace,
      false,
      false,
      undefined,
      userFeedbackSink,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      { subWorkflowHost: launcher, runTreeLockHosts, ...childOptions }
    );
  }

  async function waitForFile(filePath: string): Promise<void> {
    // A budget for a hang, not a speed check: under a full Windows `npm test`
    // a script step's shell and `node` can take well over 5 s to start (each
    // `CreateProcess` stalls the loaded host), which failed healthy cases.
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        await fs.access(filePath);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    assert.fail("Timed out waiting for " + filePath);
  }

  const STOP_FALLBACK_WARNING = "Stop timeout: cancellation did not settle";

  /**
   * Run `action` (a stop or a resume that must settle on its own) and fail if
   * any instance fell back to stop()'s 10 s timer. Elapsed time alone would
   * still pass a fallback stop, so the guard reads the warning it logs.
   */
  async function withoutStopFallback(action: () => Promise<void>) {
    const log = captureLog();
    try {
      await action();
    } finally {
      log.restore();
    }
    const fallbacks = log.lines.filter((line) =>
      line.message.includes(STOP_FALLBACK_WARNING)
    );
    assert.deepStrictEqual(fallbacks, [], "stop settled without the fallback");
  }

  function makeInstanceFactory(
    workspace: string,
    executionIntegration?:
      MockHarnessIntegration | (() => MockHarnessIntegration),
    /** Awaited inside `host.launch`, before the child loads its definition. */
    beforeChildLoad?: () => Promise<void>,
    /** Called with each child instance the launcher creates. */
    onChildCreated?: (child: WorkflowInstance) => void,
    /** Where every instance built here raises its user feedback. */
    userFeedbackSink?: UserFeedbackSink
  ) {
    const platform = new MockPlatform(workspace);
    const integrationFactory = new MockIntegrationFactory(
      platform,
      executionIntegration
    );
    const detector = new MockHarnessIntegration(undefined, false);
    const instances: WorkflowInstance[] = [];
    /** The `concurrent` flag of every child the launcher asked for, in order. */
    const concurrentLaunches: boolean[] = [];
    /** The `delegationChain` of every child the launcher asked for, in order. */
    const launchChains: (readonly string[])[] = [];
    /** Child instances in launch order, keyed by depth (1 = child, 2 = grandchild). */
    const childrenAtDepth = new Map<number, WorkflowInstance[]>();
    /** This test process's run tree locks, shared like a host's. */
    const runTreeLockHosts = new RunTreeLockHosts();
    let launcher: SubWorkflowLauncher;
    const createInstance = (
      childOptions?: Pick<SubWorkflowInstanceOptions, "ancestorPaths">
    ) =>
      buildInstance(
        workspace,
        platform,
        integrationFactory,
        detector,
        launcher,
        childOptions,
        userFeedbackSink,
        runTreeLockHosts
      );
    launcher = new SubWorkflowLauncher(({ ancestorPaths, concurrent }) => {
      concurrentLaunches.push(concurrent);
      const child = createInstance({ ancestorPaths });
      trackPausedRunWaits(child);
      instances.push(child);
      // The chain a child receives is the launch request's, through the
      // load options its instance adopts.
      const load = child.loadPromptFile.bind(child);
      child.loadPromptFile = async (...args) => {
        launchChains.push(args[2]?.delegationChain ?? []);
        await beforeChildLoad?.();
        return load(...args);
      };
      const loadInline = child.loadFromMemoryOrThrow.bind(child);
      child.loadFromMemoryOrThrow = async (...args) => {
        launchChains.push(args[2]?.delegationChain ?? []);
        await beforeChildLoad?.();
        return loadInline(...args);
      };
      onChildCreated?.(child);
      // ancestorPaths lists the root and every workflow above the child.
      const depth = ancestorPaths.length - 1;
      childrenAtDepth.set(depth, [
        ...(childrenAtDepth.get(depth) ?? []),
        child,
      ]);
      return child;
    });
    const childAt = (depth: number, launch = 0): WorkflowInstance => {
      const child = childrenAtDepth.get(depth)?.[launch];
      assert.ok(child, `no child launched at depth ${depth}`);
      return child;
    };
    return {
      createInstance,
      instances,
      childAt,
      concurrentLaunches,
      launchChains,
      detector,
      runTreeLockHosts,
    };
  }

  test("stops a plain script promptly without waiting for the detector fallback", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-script-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const marker = path.join(workspace, "started");
      const workflow = path.join(workspace, "plain.ctrlyoke.json");
      const script =
        "node -e \"require('fs').writeFileSync('" +
        marker.replace(/\\/g, "\\\\") +
        "','started');setTimeout(()=>{},60000)\"";
      await fs.writeFile(
        workflow,
        JSON.stringify({ steps: [{ type: "script", script }] })
      );
      const instance = createInstance();
      instances.push(instance);
      assert.strictEqual(await instance.loadPromptFile(workflow), true);
      const execution = instance.executeLoadedPromptFile();
      await waitForFile(marker);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await withoutStopFallback(async () => {
        await instance.stop();
        await execution;
      });
      assert.strictEqual(instance.promptQueue.getState().status, "stopped");
    } finally {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });

  test("stopping a parent stops its live child script", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-stop-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      const marker = path.join(workspace, "child-started");
      const childPath = path.join(workspace, "child.ctrlyoke.json");
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      const script =
        "node -e \"require('fs').writeFileSync('" +
        marker.replace(/\\/g, "\\\\") +
        "','yes');setTimeout(()=>{},60000)\"";
      await fs.writeFile(
        childPath,
        JSON.stringify({ steps: [{ type: "script", script }] })
      );
      await fs.writeFile(
        parentPath,
        JSON.stringify({
          steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
        })
      );
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(marker);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(childAt(1).promptQueue.getState().status, "stopped");
      assert.strictEqual(
        parent.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );
    } finally {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });

  /** A child script that records each start and waits for `sentinel`. */
  function sentinelScript(markerName: string, sentinelName: string): string {
    return (
      "node -e \"const fs=require('fs');fs.appendFileSync('" +
      markerName +
      "','ran\\n');const t=setInterval(()=>{if(fs.existsSync('" +
      sentinelName +
      "')){clearInterval(t);process.exit(0)}},50)\""
    );
  }

  async function writeJson(filePath: string, value: unknown): Promise<void> {
    await fs.writeFile(filePath, JSON.stringify(value));
  }

  async function waitFor(
    description: string,
    predicate: () => boolean,
    timeoutMs = 10000,
    /** Describes the observed state, so a timeout under load says why. */
    observe?: () => string
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail(
      "Timed out waiting for " +
        description +
        (observe ? " (observed: " + observe() + ")" : "")
    );
  }

  function countStoppedTransitions(instance: WorkflowInstance): () => number {
    let count = 0;
    let previous = instance.promptQueue.getState().status;
    instance.promptQueue.onDidChangeState((state) => {
      if (
        state.status === EXECUTION_STATES.STOPPED &&
        previous !== EXECUTION_STATES.STOPPED
      ) {
        count++;
      }
      previous = state.status;
    });
    return () => count;
  }

  /**
   * Record every attempt cancellation from now on: the dashboard draws the
   * cancelled target's step as CANCELLED, whatever its queue result says.
   */
  function recordAttemptCancellations(
    instance: WorkflowInstance
  ): () => string[] {
    const cancelled: string[] = [];
    instance.promptQueue
      .getRuntimeStateMachine()
      .onDidAttemptTransition((transition) => {
        if (transition.command === WORKFLOW_ATTEMPT_COMMANDS.CANCEL) {
          cancelled.push(JSON.stringify(transition.current.target));
        }
      });
    return () => cancelled;
  }

  async function readExecutionState(
    instance: WorkflowInstance
  ): Promise<string | undefined> {
    const address = instance.getRunAddress();
    assert.ok(address, "the instance has a run");
    const manifest = await new TimelineRecorder().readManifest(
      instance.outputHistoryManager.getHistoryFilePath(address)
    );
    return manifest.executionState;
  }

  /**
   * The child run a parent's step (or a finalStep pass, 1-based) recorded:
   * attempt `childRun.attempt` (or `childRunsByPass[pass]`) under the parent
   * run's own directory.
   */
  function recordedChildAddress(
    parent: WorkflowInstance,
    stepIndex: number | "final",
    pass = 1
  ): ChildRunAddress {
    const step =
      stepIndex === "final"
        ? parent.promptQueue.getWorkflowFile().finalStep
        : parent.promptQueue.getState().steps[stepIndex];
    const parentAddress = parent.getRunAddress();
    assert.ok(parentAddress, "the parent has a run");
    const address = childRunAddressOf(
      step?._runtime as SubWorkflowRuntimeMetadata | undefined,
      parentAddress,
      stepIndex === "final" ? pass : undefined
    );
    assert.ok(address?.child, `step ${stepIndex} recorded its child run`);
    return address as ChildRunAddress;
  }

  function addressKey(address: RunAddress): string {
    return JSON.stringify({
      workflowKey: address.workflowKey,
      runRef: address.runRef,
      child: address.child ?? [],
    });
  }

  /** The child run a step recorded, or undefined before it launched one. */
  function childRecordOf(step: WorkflowStep | undefined) {
    return step && isSubWorkflowStep(step)
      ? step._runtime?.childRun
      : undefined;
  }

  /** An instance's run as a key comparable with `childRunKeyOf`. */
  function runKeyOf(instance: WorkflowInstance): string | undefined {
    const address = instance.getRunAddress();
    return address ? addressKey(address) : undefined;
  }

  /** The newest live instance whose run is `address`. */
  function instanceAt(
    instances: readonly WorkflowInstance[],
    address: RunAddress | undefined
  ): WorkflowInstance | undefined {
    if (!address) return undefined;
    return [...instances].reverse().find((instance) => {
      const own = instance.getRunAddress();
      return own !== undefined && WorkflowPaths.isSameRunAddress(own, address);
    });
  }

  async function disposeAll(
    instances: readonly WorkflowInstance[],
    workspace: string
  ): Promise<void> {
    for (const instance of instances) {
      await instance.outputHistoryManager.flushPendingIndexRefresh();
      instance.dispose();
    }
    removeTempDir(workspace);
  }

  test("stopping the child directly stops the parent through its outcome", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-child-stop-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: sentinelScript("marker", "never") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = childAt(1);

      await withoutStopFallback(async () => {
        await child.stop();
        await execution;
      });

      assert.strictEqual(child.promptQueue.getState().status, "stopped");
      const parentState = parent.promptQueue.getState();
      assert.strictEqual(parentState.status, "stopped");
      assert.strictEqual(parentStops(), 1, "parent confirmed STOPPED once");
      assert.strictEqual(parentState.results[0].status, STEP_STATUS.CANCELLED);
      assert.strictEqual(await readExecutionState(parent), "stopped");
      const events = await new TimelineRecorder().readEvents(
        parent.outputHistoryManager.getHistoryFilePath(
          parentState.workflowKey!,
          parentState.runRef!
        )
      );
      assert.deepStrictEqual(
        events.flatMap((event) =>
          event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
            ? [event.payload.outcome]
            : []
        ),
        [
          {
            status: PROMPT_TERMINAL_STATUS.CANCELLED,
            cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
          },
        ]
      );
      // The settlement names its parent step by stepId, which survives a
      // reorder where the recorded stepIndex does not.
      const parentStepId = parentState.steps[0]._runtime?.stepId;
      assert.ok(parentStepId);
      assert.deepStrictEqual(
        events.flatMap((event) =>
          event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
            ? [event.stepId]
            : []
        ),
        [parentStepId]
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("stopping the root of a three-level chain stops every run", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-chain-stop-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "grandchild.ctrlyoke.json"), {
        steps: [{ type: "script", script: sentinelScript("marker", "never") }],
      });
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "workflow", workflow: "grandchild.ctrlyoke.json" }],
      });
      const rootPath = path.join(workspace, "root.ctrlyoke.json");
      await writeJson(rootPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const root = createInstance();
      instances.push(root);
      const stopCounts = new Map<WorkflowInstance, () => number>([
        [root, countStoppedTransitions(root)],
      ]);
      assert.strictEqual(await root.loadPromptFile(rootPath), true);
      const execution = root.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = childAt(1);
      const grandchild = childAt(2);
      stopCounts.set(child, countStoppedTransitions(child));
      stopCounts.set(grandchild, countStoppedTransitions(grandchild));

      await withoutStopFallback(async () => {
        await root.stop();
        await execution;
      });

      for (const [label, instance] of [
        ["root", root],
        ["child", child],
        ["grandchild", grandchild],
      ] as const) {
        assert.strictEqual(
          instance.promptQueue.getState().status,
          "stopped",
          label
        );
        assert.strictEqual(
          instance.promptQueue.getState().results[0].status,
          STEP_STATUS.CANCELLED,
          label
        );
        assert.strictEqual(
          await readExecutionState(instance),
          "stopped",
          label
        );
        assert.strictEqual(stopCounts.get(instance)!(), 1, label);
      }
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  async function countLines(filePath: string): Promise<number> {
    return (await fs.readFile(filePath, "utf8")).split("\n").filter(Boolean)
      .length;
  }

  /** Child workflow: a script held open by `sentinel`, then a second script. */
  async function writePausableChild(workspace: string): Promise<void> {
    await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
      steps: [
        { type: "script", script: sentinelScript("marker", "sentinel") },
        {
          type: "script",
          script: "node -e \"require('fs').appendFileSync('after','ran\\n')\"",
        },
      ],
    });
  }

  /**
   * Wait until the child has paused and its execution cycle has ended — the
   * point at which a launcher that settles on the first cycle would fail the
   * parent step — and the launcher has reacted by waiting on the paused
   * run instead of settling (see `trackPausedRunWaits`).
   */
  async function waitForChildPausedCycle(
    child: WorkflowInstance
  ): Promise<void> {
    await waitFor(
      "the child to pause",
      () => child.promptQueue.getState().status === "paused"
    );
    await child.whenExecutionSettled();
    await waitFor(
      "the launcher to wait on the paused child run",
      () => pausedRunWaiters.get(child) === true
    );
  }

  function assertStepUnsettled(parent: WorkflowInstance): void {
    const result = parent.promptQueue.getState().results[0];
    assert.ok(
      result.status !== STEP_STATUS.FAILED &&
        result.status !== STEP_STATUS.COMPLETED &&
        result.status !== STEP_STATUS.CANCELLED,
      JSON.stringify(result)
    );
  }

  test("pausing the parent pauses its child, and resuming the parent finishes both once", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-pause-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      await writePausableChild(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = childAt(1);

      await parent.pause();
      assert.strictEqual(parent.promptQueue.getState().status, "pausing");
      assert.strictEqual(child.promptQueue.getState().status, "pausing");

      // The child pauses at its own step boundary once its script ends; the
      // parent keeps waiting on the child run, so it stays PAUSING.
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await waitForChildPausedCycle(child);
      assert.strictEqual(parent.promptQueue.getState().status, "pausing");
      assertStepUnsettled(parent);

      await withoutStopFallback(async () => {
        await parent.resume();
        await execution;
      });

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(child.promptQueue.getState().status, "completed");
      assert.strictEqual(instances.length, 2, "no second child instance");
      assert.strictEqual(await countLines(path.join(workspace, "marker")), 1);
      assert.strictEqual(await countLines(path.join(workspace, "after")), 1);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("pausing the child directly leaves the parent running until the child resumes", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-child-pause-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      await writePausableChild(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = childAt(1);

      await child.pause();
      assert.strictEqual(child.promptQueue.getState().status, "pausing");
      assert.strictEqual(parent.promptQueue.getState().status, "running");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await waitForChildPausedCycle(child);
      assert.strictEqual(parent.promptQueue.getState().status, "running");
      assertStepUnsettled(parent);

      await withoutStopFallback(async () => {
        await child.resume();
        await execution;
      });

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(child.promptQueue.getState().status, "completed");
      assert.strictEqual(instances.length, 2, "no second child instance");
      assert.strictEqual(await countLines(path.join(workspace, "marker")), 1);
      assert.strictEqual(await countLines(path.join(workspace, "after")), 1);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  /** A one-step child script that logs each start and each finish to `marker`. */
  function startFinishScript(sentinelName: string): string {
    return (
      "node -e \"const fs=require('fs');fs.appendFileSync('marker','start\\n');const t=setInterval(()=>{if(fs.existsSync('" +
      sentinelName +
      "')){clearInterval(t);fs.appendFileSync('marker','done\\n');process.exit(0)}},50)\""
    );
  }

  async function readWorkingFileExecutionState(
    instance: WorkflowInstance
  ): Promise<string | undefined> {
    const workingFilePath = instance.promptQueue.getState().workingFilePath;
    assert.ok(workingFilePath);
    // A joined child's file is its `run.json`, whose runtime is `runtime`.
    const file = JSON.parse(await fs.readFile(workingFilePath, "utf8")) as {
      _runtime?: { executionState?: string };
      runtime?: { executionState?: string };
    };
    return (file._runtime ?? file.runtime)?.executionState;
  }

  test("resuming a pausing parent whose child is paused commits RUNNING while the child still runs", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-resume-paused-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [
          { type: "script", script: sentinelScript("marker", "sentinel") },
          { type: "script", script: sentinelScript("marker2", "sentinel2") },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = childAt(1);
      await parent.pause();
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await waitForChildPausedCycle(child);

      let resumed = false;
      const resume = parent.resume().then(() => {
        resumed = true;
      });
      await waitForFile(path.join(workspace, "marker2"));
      // The child's second script is held open by sentinel2, so a resume
      // that awaited the child's run could not have returned by now.
      await waitFor("the parent's resume to return", () => resumed);
      assert.strictEqual(child.promptQueue.getState().status, "running");
      assert.strictEqual(parent.promptQueue.getState().status, "running");
      assert.strictEqual(
        await readWorkingFileExecutionState(parent),
        "running"
      );

      await fs.writeFile(path.join(workspace, "sentinel2"), "go");
      await withoutStopFallback(async () => {
        await resume;
        await execution;
      });
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(child.promptQueue.getState().status, "completed");
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  /** A gate the child's load waits on, and a signal that the load reached it. */
  function makeLoadGate() {
    let reached!: () => void;
    let release!: () => void;
    const reachedPromise = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      beforeChildLoad: async () => {
        reached();
        await released;
      },
      reached: reachedPromise,
      release,
    };
  }

  test("stopping a parent while its child is still launching stops the child", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-launch-stop-");
    const gate = makeLoadGate();
    const { createInstance, instances, childAt } = makeInstanceFactory(
      workspace,
      undefined,
      gate.beforeChildLoad
    );
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: sentinelScript("marker", "never") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await gate.reached;

      await withoutStopFallback(async () => {
        await parent.stop();
        assert.notStrictEqual(
          parent.promptQueue.getState().status,
          "stopped",
          "the parent confirms STOPPED only through the child's outcome"
        );
        gate.release();
        await execution;
      });

      const child = childAt(1);
      assert.strictEqual(child.promptQueue.getState().status, "stopped");
      const parentState = parent.promptQueue.getState();
      assert.strictEqual(parentState.status, "stopped");
      assert.strictEqual(parentStops(), 1, "parent confirmed STOPPED once");
      assert.strictEqual(parentState.results[0].status, STEP_STATUS.CANCELLED);
    } finally {
      gate.release();
      await disposeAll(instances, workspace);
    }
  });

  test("pausing a parent while its child is still launching pauses the child", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-launch-pause-");
    const gate = makeLoadGate();
    const { createInstance, instances, childAt } = makeInstanceFactory(
      workspace,
      undefined,
      gate.beforeChildLoad
    );
    try {
      await writePausableChild(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await gate.reached;
      await parent.pause();
      gate.release();

      // The pause reached the child before it dispatched anything, so its
      // next step boundary is the one before its first step.
      const child = childAt(1);
      await waitForChildPausedCycle(child);
      assert.strictEqual(parent.promptQueue.getState().status, "pausing");
      assertStepUnsettled(parent);
      await assert.rejects(fs.access(path.join(workspace, "marker")));

      await fs.writeFile(path.join(workspace, "sentinel"), "go");

      await withoutStopFallback(async () => {
        await parent.resume();
        await execution;
      });
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(await countLines(path.join(workspace, "marker")), 1);
      assert.strictEqual(await countLines(path.join(workspace, "after")), 1);
    } finally {
      gate.release();
      await disposeAll(instances, workspace);
    }
  });

  /**
   * Holds a child continued by D6 inside `executeContinuationAtAddress` once its
   * run identity is bound (so the launcher has returned its handle), before
   * its execution cycle starts. Pass `install` as `onChildCreated`.
   */
  function makeContinuationGate() {
    const gate = makeLoadGate();
    const install = (child: WorkflowInstance) => {
      const continueAtAddress = child.executeContinuationAtAddress.bind(child);
      child.executeContinuationAtAddress = async (...args) => {
        const history = child.outputHistoryManager;
        const commit = history.commitDefinitionRevision.bind(history);
        history.commitDefinitionRevision = async (...commitArgs) => {
          history.commitDefinitionRevision = commit;
          await gate.beforeChildLoad();
          return commit(...commitArgs);
        };
        return continueAtAddress(...args);
      };
    };
    return { reached: gate.reached, release: gate.release, install };
  }

  /** Run `parent` until its one-step child is stopped mid-step by the parent. */
  async function stopParentMidChild(
    workspace: string,
    parent: WorkflowInstance,
    /** Workflow-level fields for both files. */
    workflowFields: Record<string, unknown> = {}
  ): Promise<void> {
    await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
      ...workflowFields,
      steps: [{ type: "script", script: startFinishScript("sentinel") }],
    });
    const parentPath = path.join(workspace, "parent.ctrlyoke.json");
    await writeJson(parentPath, {
      ...workflowFields,
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });
    assert.strictEqual(await parent.loadPromptFile(parentPath), true);
    const execution = parent.executeLoadedPromptFile();
    const marker = path.join(workspace, "marker");
    await waitForFile(marker);
    const deadline = Date.now() + 10000;
    while ((await fs.readFile(marker, "utf8")) !== "start\n") {
      assert.ok(
        Date.now() < deadline,
        "Timed out waiting for child start marker"
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await withoutStopFallback(async () => {
      await parent.stop();
      await execution;
    });
    assert.strictEqual(parent.promptQueue.getState().status, "stopped");
  }

  function continueParent(parent: WorkflowInstance): Promise<void> {
    const state = parent.promptQueue.getState();
    return parent.executeContinuationAtRun(
      state.workflowKey!,
      state.runRef!,
      state.definitionRevision
    );
  }

  test("stopping a parent while its reattached child is still continuing stops the child before it runs", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-continue-stop-");
    const gate = makeContinuationGate();
    const { createInstance, instances, childAt } = makeInstanceFactory(
      workspace,
      undefined,
      undefined,
      gate.install
    );
    try {
      const parent = createInstance();
      instances.push(parent);
      await stopParentMidChild(workspace, parent);
      const marker = path.join(workspace, "marker");

      const parentStops = countStoppedTransitions(parent);
      const continuation = continueParent(parent);
      await gate.reached;
      await withoutStopFallback(async () => {
        await parent.stop();
        gate.release();
        await continuation;
      });

      const parentState = parent.promptQueue.getState();
      assert.strictEqual(parentState.status, "stopped");
      assert.strictEqual(parentStops(), 1, "parent confirmed STOPPED once");
      assert.strictEqual(parentState.results[0].status, STEP_STATUS.CANCELLED);
      const continued = childAt(1, 1);
      assert.strictEqual(continued.promptQueue.getState().status, "stopped");
      // The stop reached the child before it dispatched, so the step its
      // first stop interrupted is still rewound for the next continue.
      assert.strictEqual(
        continued.promptQueue.getState().results[0].status,
        STEP_STATUS.PENDING
      );
      assert.strictEqual(await fs.readFile(marker, "utf8"), "start\n");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await continueParent(parent);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(
        await fs.readFile(marker, "utf8"),
        "start\nstart\ndone\n"
      );
    } finally {
      gate.release();
      await disposeAll(instances, workspace);
    }
  });

  test("pausing a parent while its reattached child is still continuing pauses the child before it runs", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-continue-pause-");
    const gate = makeContinuationGate();
    const { createInstance, instances, childAt } = makeInstanceFactory(
      workspace,
      undefined,
      undefined,
      gate.install
    );
    try {
      const parent = createInstance();
      instances.push(parent);
      await stopParentMidChild(workspace, parent);
      const marker = path.join(workspace, "marker");

      const continuation = continueParent(parent);
      await gate.reached;
      await parent.pause();
      gate.release();

      const continued = childAt(1, 1);
      await waitForChildPausedCycle(continued);
      // D3: the parent waits on its paused child, so it stays PAUSING.
      assert.strictEqual(parent.promptQueue.getState().status, "pausing");
      assertStepUnsettled(parent);
      assert.strictEqual(await fs.readFile(marker, "utf8"), "start\n");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await withoutStopFallback(async () => {
        await parent.resume();
        await continuation;
      });
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(continued.promptQueue.getState().status, "completed");
      assert.strictEqual(
        await fs.readFile(marker, "utf8"),
        "start\nstart\ndone\n"
      );
    } finally {
      gate.release();
      await disposeAll(instances, workspace);
    }
  });

  test("a paused child disposed by a host shutdown stops its parent and continues once when reattached", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-dispose-paused-");
    const gate = makeContinuationGate();
    const { createInstance, instances, childAt } = makeInstanceFactory(
      workspace,
      undefined,
      undefined,
      gate.install
    );
    try {
      await writePausableChild(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = childAt(1);
      await parent.pause();
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await waitForChildPausedCycle(child);

      // The real dispose(): the step settles CANCELLED (never FAILED), the
      // parent stops, and the paused child run stays continuable.
      child.dispose();
      await withoutStopFallback(async () => {
        await execution;
      });
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(
        parent.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );
      assert.strictEqual(await readExecutionState(child), "paused");

      // A child published under its parent's run takes no runner lock of its
      // own (it relies on the root's), so nothing is left to reclaim.
      assert.strictEqual(child.promptQueue.getState().workflowKey, undefined);

      const continuation = continueParent(parent);
      await gate.reached;
      const continued = childAt(1, 1);
      assert.strictEqual(continued.promptQueue.getState().status, "paused");
      await parent.pause();
      await parent.resume();
      // Neither the held pause nor its cancellation resumed the child: the
      // continuation's own resume is the only one.
      assert.strictEqual(continued.promptQueue.getState().status, "paused");
      gate.release();
      await withoutStopFallback(async () => {
        await continuation;
      });

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(continued.promptQueue.getState().status, "completed");
      assert.strictEqual(await countLines(path.join(workspace, "marker")), 1);
      assert.strictEqual(await countLines(path.join(workspace, "after")), 1);
    } finally {
      gate.release();
      await disposeAll(instances, workspace);
    }
  });

  test("a running child disposed by a host shutdown settles its parent step CANCELLED", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-dispose-running-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    let child: WorkflowInstance | undefined;
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: startFinishScript("sentinel") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            onFail: "continue",
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      child = childAt(1);

      child.dispose();
      await withoutStopFallback(async () => {
        await execution;
      });
      // CANCELLED stops the parent even under onFail: continue (D9).
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(parentStops(), 1);
      assert.strictEqual(
        parent.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );
    } finally {
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await child?.whenExecutionSettled();
      await disposeAll(instances, workspace);
    }
  });

  test("stopping a parent while its workflow step resolves the child skips the launch", async () => {
    expectNoJoinedChildren("the stop lands before the child launches");
    const workspace = makeTempDir("ctrlyoke-subworkflow-resolve-stop-");
    const gate = makeLoadGate();
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const resolver = PromptFileResolver.prototype;
    const resolvePath = resolver.resolvePath;
    resolver.resolvePath = async function (
      this: PromptFileResolver,
      ...args: Parameters<PromptFileResolver["resolvePath"]>
    ) {
      // Only the workflow step's own resolution, not the parent's load-time
      // reference checks of the same path.
      if (new Error().stack?.includes("prepareSubWorkflowLaunch")) {
        await gate.beforeChildLoad();
      }
      return resolvePath.apply(this, args);
    };
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: sentinelScript("marker", "never") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await gate.reached;
      await withoutStopFallback(async () => {
        await parent.stop();
        gate.release();
        await execution;
      });

      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(parentStops(), 1);
      assert.strictEqual(
        parent.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );
      assert.strictEqual(instances.length, 1, "no child was launched");
    } finally {
      resolver.resolvePath = resolvePath;
      gate.release();
      await disposeAll(instances, workspace);
    }
  });

  test("stopping a parent while its child's launch fails settles the step CANCELLED", async () => {
    expectNoJoinedChildren("its child fails to load before publication");
    const workspace = makeTempDir("ctrlyoke-subworkflow-launch-throw-stop-");
    const gate = makeLoadGate();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      undefined,
      async () => {
        await gate.beforeChildLoad();
        throw new Error("child failed to load");
      }
    );
    try {
      // The child file is read and recorded before the launch; its load
      // fails once the gate opens.
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: sentinelScript("marker", "never") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            onFail: "continue",
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await gate.reached;
      await withoutStopFallback(async () => {
        await parent.stop();
        gate.release();
        await execution;
      });

      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(parentStops(), 1);
      assert.strictEqual(
        parent.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );
    } finally {
      gate.release();
      await disposeAll(instances, workspace);
    }
  });

  /** A registry-built instance can host a PTY; these scripts run headless. */
  const HEADLESS = { executionMode: "headless" } as const;

  /**
   * A registry wired like the VS Code host's: every child the launcher
   * creates is a registry instance that no client views, so the registry's
   * own lifecycle (retire on a terminal state, dispose when unviewed) applies
   * to it. The parent is viewed by the panel, as a workflow a user continues.
   */
  function makeRegistry(
    workspace: string,
    executionIntegration?:
      MockHarnessIntegration | (() => MockHarnessIntegration)
  ) {
    const host = new TestWorkflowInstanceRegistryHost(
      workspace,
      executionIntegration
    );
    const registry = new WorkflowInstanceRegistry(host);
    const parent = registry.registerNewInstance(host.panelClientId);
    const residents = () => [
      ...registry.getInstances().values(),
      ...registry.getRetiredInstances().values(),
    ];
    /** Dispose every instance, retired first, as the host's dispose does. */
    const disposeHost = () => {
      for (const instance of [
        ...registry.getRetiredInstances().values(),
        ...registry.getInstances().values(),
      ]) {
        instance.dispose();
      }
      registry.dispose();
    };
    return { registry, host, parent, residents, disposeHost };
  }

  async function disposeRegistry(
    residents: () => WorkflowInstance[],
    extra: readonly WorkflowInstance[],
    workspace: string
  ): Promise<void> {
    await disposeAll([...new Set([...residents(), ...extra])], workspace);
  }

  /** Every instance the registry has built, including disposed ones. */
  function trackBuiltInstances(registry: WorkflowInstanceRegistry) {
    const built: WorkflowInstance[] = [];
    const build = registry.buildWorkflowInstanceForHost.bind(registry);
    registry.buildWorkflowInstanceForHost = (...args) => {
      const instance = build(...args);
      built.push(instance);
      return instance;
    };
    return built;
  }

  /**
   * Every instance the registry builds from now on refuses its in-memory load,
   * the way every child launch loads. A parent loads from a file, so it is
   * unaffected.
   */
  function refuseChildLoads(registry: WorkflowInstanceRegistry): void {
    const build = registry.buildWorkflowInstanceForHost.bind(registry);
    registry.buildWorkflowInstanceForHost = (...args) => {
      const instance = build(...args);
      instance.loadFromMemoryOrThrow = async () => {
        throw new Error("child load refused");
      };
      return instance;
    };
  }

  test("through the registry, continuing a parent reattaches its unviewed STOPPED child and completes", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-registry-stopped-");
    const { registry, parent, residents } = makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    try {
      await stopParentMidChild(workspace, parent, HEADLESS);
      const marker = path.join(workspace, "marker");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await withoutStopFallback(() => continueParent(parent));

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(
        await fs.readFile(marker, "utf8"),
        "start\nstart\ndone\n"
      );
      const continued = built[built.length - 1];
      assert.notStrictEqual(continued, parent);
      assert.strictEqual(continued.promptQueue.getState().status, "completed");
      // Released by its launcher, the finished child retires as usual.
      assert.strictEqual(registry.getInstances().has(continued.id), false);
    } finally {
      await disposeRegistry(residents, built, workspace);
    }
  });

  test("through the registry, continuing a parent reattaches its unviewed ERROR child and completes", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-registry-error-");
    const { registry, parent, residents } = makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').appendFileSync('marker','ran\\n');process.exit(require('fs').existsSync('sentinel')?0:1)\"",
          },
          {
            type: "script",
            script:
              "node -e \"require('fs').appendFileSync('after','ran\\n')\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(parent.promptQueue.getState().status, "error");
      const failed = built[built.length - 1];
      assert.strictEqual(failed.promptQueue.getState().status, "error");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await withoutStopFallback(() => continueParent(parent));

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const continued = built[built.length - 1];
      assert.notStrictEqual(continued, failed);
      assert.strictEqual(continued.promptQueue.getState().status, "completed");
      assert.deepStrictEqual(continued.getRunAddress(), failed.getRunAddress());
      assert.strictEqual(await countLines(path.join(workspace, "marker")), 2);
      assert.strictEqual(await countLines(path.join(workspace, "after")), 1);
    } finally {
      await disposeRegistry(residents, built, workspace);
    }
  });

  /** Every lineage directory under the workspace's `.runs` root. */
  async function lineageKeys(workspace: string): Promise<string[]> {
    const entries = await fs.readdir(WorkflowPaths.runsRoot(workspace), {
      withFileTypes: true,
    });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  }

  /** The manifest of the child run `parent`'s workflow step at `step` launched. */
  async function childManifestOf(
    parent: WorkflowInstance,
    stepIndex: number | "final",
    pass = 1
  ): Promise<WorkflowRunManifest> {
    return new TimelineRecorder().readManifest(
      parent.outputHistoryManager.getHistoryFilePath(
        recordedChildAddress(parent, stepIndex, pass)
      )
    );
  }

  test("a file child records the parent's launch scope on its manifest and keeps it when continued", async () => {
    const workspace = makeTempDir("ctrlyoke-launch-context-queue-");
    const { registry, parent, residents } = makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    try {
      const childPath = path.join(workspace, "child.ctrlyoke.json");
      await writeJson(childPath, {
        ...HEADLESS,
        steps: [
          {
            type: "script",
            script:
              "node -e \"process.exit(require('fs').existsSync('sentinel')?0:1)\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "workflow", workflow: "child.ctrlyoke.json" },
        ],
      });
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(parent.promptQueue.getState().status, "error");

      const launched = await childManifestOf(parent, 2);
      const realChildPath = await fs.realpath(childPath);
      const context = launched.launchContext;
      assert.ok(context, "the child's first manifest write records it");
      assert.strictEqual(
        await fs.realpath(context.sourceDefinitionPath!),
        realChildPath
      );
      assert.strictEqual(
        await fs.realpath(context.trustIdentityPath!),
        realChildPath
      );
      assert.strictEqual(
        await fs.realpath(
          context.ancestorPaths![context.ancestorPaths!.length - 1]
        ),
        realChildPath
      );
      const parentState = parent.promptQueue.getState();
      const parentManifest = await new TimelineRecorder().readManifest(
        parent.outputHistoryManager.getHistoryFilePath(
          parentState.workflowKey!,
          parentState.runRef!
        )
      );
      const scope = context.parentScope;
      assert.ok(scope);
      // The two scripts before the workflow step; no final-step pass ran.
      assert.strictEqual(scope.queueBoundary, 2);
      assert.strictEqual(scope.finalStepPassesVisible, 0);
      assert.ok(scope.timelineCutoff >= 1);
      assert.ok(scope.timelineCutoff <= parentManifest.nextSequence - 1);
      assert.strictEqual(
        scope.definitionRevision,
        parentState.definitionRevision
      );

      // A child published under its parent's run has no lineage of its own.
      const childAddress = recordedChildAddress(parent, 2);
      assert.deepStrictEqual(await lineageKeys(workspace), [
        parent.promptQueue.getState().workflowKey,
      ]);

      // Continue the parent after it moved on: the same child run is
      // continued, and its manifest keeps the value its launch recorded.
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await withoutStopFallback(() => continueParent(parent));
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const reattached = built.filter((instance) => {
        const own = instance.getRunAddress();
        return (
          own !== undefined && WorkflowPaths.isSameRunAddress(own, childAddress)
        );
      });
      assert.ok(reattached.length > 0, "the child was reattached");
      for (const instance of reattached) {
        assert.strictEqual(
          await fs.realpath(instance.getSourceDefinitionPath()!),
          realChildPath
        );
      }
      const continued = await childManifestOf(parent, 2);
      assert.strictEqual(continued.runId, launched.runId);
      assert.strictEqual(continued.executionState, "completed");
      assert.deepStrictEqual(continued.launchContext, launched.launchContext);
    } finally {
      await disposeRegistry(residents, built, workspace);
    }
  });

  test("a final-step child sees the whole queue and no final-step pass", async () => {
    const workspace = makeTempDir("ctrlyoke-launch-context-final-");
    const { registry, parent, residents } = makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ type: "script", script: 'node -e "process.exit(0)"' }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "script", script: 'node -e "process.exit(0)"' },
        ],
        finalStep: { type: "workflow", workflow: "child.ctrlyoke.json" },
      });
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const manifest = await childManifestOf(parent, "final");
      assert.strictEqual(manifest.launchContext?.parentScope?.queueBoundary, 3);
      assert.strictEqual(
        manifest.launchContext?.parentScope?.finalStepPassesVisible,
        0
      );
    } finally {
      await disposeRegistry(residents, built, workspace);
    }
  });

  /**
   * Harnesses that prepare a prompt the way the real one does for inline
   * prior-context references: the references go through the context the
   * executor hands every prompt (`resolvePriorContextItems`) and the resolved
   * XML is sent ahead of the prompt text. A resolver failure fails the step.
   *
   * Every instance gets its own `MockHarnessIntegration` from `create`, as it
   * does in production. Handing one recorder to concurrent instances is a
   * race: each instance disposes its integration when its run ends, and
   * `dispose()` removes every listener, so a lane still preparing its prompt
   * fired `onResponseComplete` into an emitter nobody listened to and waited
   * forever (the "parallel lane hang" flake). Only the sent-prompt list and the
   * prepare hook are shared, so the tests read one record of what was sent.
   */
  class ParentReadingHarnesses {
    readonly sentPrompts: string[] = [];
    /** Replaceable; each created harness calls the current value. */
    prepareSentPrompt: NonNullable<
      MockHarnessIntegration["prepareSentPrompt"]
    > = async (prompt, workflowContext) => {
      const selections = parseInlinePriorContextRefs(prompt.prompt).map(
        (match) => inlinePriorContextRefToSelection(match.ref)
      );
      if (selections.length === 0) return prompt.prompt;
      const items = await workflowContext!.resolvePriorContextItems!(
        selections,
        workflowContext!.allPrompts,
        workflowContext!.groupStartBoundary ?? workflowContext!.promptIndex
      );
      return `${buildPriorContextXmlFromItems(items)}\n${prompt.prompt}`;
    };
    /** Called once per harness disposal, with the harness's creation number. */
    onDisposed?: (created: number) => void;
    private createdCount = 0;

    readonly create = (): MockHarnessIntegration => {
      const created = ++this.createdCount;
      const notify = (): void => this.onDisposed?.(created);
      class PerInstanceHarness extends MockHarnessIntegration {
        override dispose(): void {
          super.dispose();
          notify();
        }
      }
      const harness = new PerInstanceHarness(undefined, false);
      harness.sentPrompts = this.sentPrompts;
      harness.prepareSentPrompt = (prompt, workflowContext) =>
        this.prepareSentPrompt(prompt, workflowContext);
      return harness;
    };
  }

  function parentReadingHarness(): ParentReadingHarnesses {
    return new ParentReadingHarnesses();
  }

  /** The prompts sent for steps that read the parent, matched by their text. */
  function sentFor(
    recorder: { sentPrompts: string[] },
    marker: string
  ): string {
    const sent = recorder.sentPrompts.filter((prompt) =>
      prompt.includes(marker)
    );
    assert.strictEqual(sent.length, 1, JSON.stringify(recorder.sentPrompts));
    return sent[0];
  }

  test("file and inline queue children read the parent's output before the launching step", async () => {
    const workspace = makeTempDir("ctrlyoke-parent-read-queue-");
    const recorder = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      recorder.create
    );
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "FILE-CHILD $parent:previous and $parent:step:1" }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { prompt: "alpha-plan" },
          { prompt: "beta-design" },
          { type: "workflow", workflow: "child.ctrlyoke.json" },
          {
            type: "workflow",
            workflow: { prompt: "INLINE-CHILD $parent:step:summary:1-2" },
          },
          { prompt: "delta-after" },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );

      const fileChild = sentFor(recorder, "FILE-CHILD");
      assert.match(fileChild, /parent="true"/);
      // `previous` is the step just before the workflow step; step 1 is named.
      assert.ok(fileChild.includes("ok:beta-design"), fileChild);
      assert.ok(fileChild.includes("ok:alpha-plan"), fileChild);
      assert.ok(!fileChild.includes("delta-after"), fileChild);

      const inlineChild = sentFor(recorder, "INLINE-CHILD");
      // Steps 1-2 only: the file child's output (step 3) is not requested.
      assert.ok(inlineChild.includes("alpha-plan"), inlineChild);
      assert.ok(inlineChild.includes("beta-design"), inlineChild);
      assert.ok(!inlineChild.includes("FILE-CHILD"), inlineChild);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("an end-condition retry in a joined child resumes its own attempt's session", async () => {
    const workspace = makeTempDir("ctrlyoke-child-retry-session-");
    // One record across the per-instance harnesses (see ParentReadingHarnesses).
    const sentPrompts: string[] = [];
    const recordedSessionIds: string[] = [];
    const { createInstance, instances } = makeInstanceFactory(workspace, () => {
      const harness = new MockHarnessIntegration(undefined, false);
      harness.sentPrompts = sentPrompts;
      harness.recordedSessionIds = recordedSessionIds;
      return harness;
    });
    try {
      // Fails the first evaluation, passes every later one.
      await fs.writeFile(
        path.join(workspace, "gate.js"),
        "const fs = require('fs'); const p = require('path').join(__dirname, 'gate-ran'); if (fs.existsSync(p)) process.exit(0); fs.writeFileSync(p, ''); process.exit(1);"
      );
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                {
                  prompt: "LANE-TASK",
                  resumeSession: false,
                  endCondition: {
                    script: "gate.js",
                    onFail: CONDITION_ACTIONS.RETRY,
                    maxRetries: 1,
                    retryPrompt: "LANE-RETRY",
                  },
                },
              ],
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );

      // The retry carries only the retry prompt: it continues the session
      // that already has the task instead of starting a fresh one.
      assert.deepStrictEqual(sentPrompts, ["LANE-TASK", "LANE-RETRY"]);
      assert.strictEqual(recordedSessionIds.length, 2);
      assert.strictEqual(recordedSessionIds[1], recordedSessionIds[0]);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a parallel member reads only the steps before its group", async () => {
    const workspace = makeTempDir("ctrlyoke-parent-read-group-");
    const recorder = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      recorder.create
    );
    try {
      await writeJson(path.join(workspace, "all.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "READS-ALL $parent:all" }],
      });
      await writeJson(path.join(workspace, "sibling.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "READS-SIBLING $parent:step:2" }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { prompt: "alpha-plan" },
          {
            parallel: [
              { type: "workflow", workflow: "all.ctrlyoke.json" },
              { type: "workflow", workflow: "sibling.ctrlyoke.json" },
              { prompt: "sibling-gamma" },
            ],
            failFast: false,
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      const reads = sentFor(recorder, "READS-ALL");
      assert.ok(reads.includes("ok:alpha-plan"), reads);
      assert.ok(!reads.includes("sibling-gamma"), reads);
      // Step 2 is the member itself: an index error, and its prompt never sent.
      assert.ok(
        !recorder.sentPrompts.some((prompt) =>
          prompt.includes("READS-SIBLING")
        ),
        JSON.stringify(recorder.sentPrompts)
      );
      const failed = launchedChild(instances, parent, 2);
      assert.match(
        JSON.stringify(failed.promptQueue.getState().results),
        /Parent step 2 is not visible to this workflow: only parent steps 1-1/
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a parallel lane still preparing its prompt completes after a sibling lane fails and disposes its integration", async () => {
    // Deterministic form of the "parallel lane hang" flake. Lane SLOW is held
    // in prompt preparation, already waiting for its response. Lane FAILING
    // then fails in its own preparation (an unreadable parent step, so it
    // fires no response of its own) and its instance disposes its integration.
    // With one recorder shared by every instance, that disposal removed SLOW's
    // response listener and SLOW then waited forever.
    const workspace = makeTempDir("ctrlyoke-parent-read-dispose-");
    const harnesses = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      harnesses.create
    );
    try {
      let releaseSlow!: () => void;
      const slowGate = new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });
      let slowEntered!: () => void;
      const slowIsPreparing = new Promise<void>((resolve) => {
        slowEntered = resolve;
      });
      let failingPrepared = false;
      const resolving = harnesses.prepareSentPrompt;
      harnesses.prepareSentPrompt = async (prompt, workflowContext) => {
        if (prompt.prompt.startsWith("SLOW-LANE")) {
          slowEntered();
          await slowGate;
        } else if (prompt.prompt.startsWith("FAILING-LANE")) {
          // Fails only once SLOW is held, so SLOW is already listening.
          await slowIsPreparing;
          try {
            return await resolving(prompt, workflowContext);
          } finally {
            failingPrepared = true;
          }
        }
        return resolving(prompt, workflowContext);
      };
      harnesses.onDisposed = () => {
        // The first disposal after FAILING-LANE failed is that lane's own
        // teardown; the slow lane's harness cannot be disposed while it waits.
        if (failingPrepared) releaseSlow();
      };
      await writeJson(path.join(workspace, "slow.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "SLOW-LANE $parent:previous" }],
      });
      await writeJson(path.join(workspace, "failing.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "FAILING-LANE $parent:step:9" }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { prompt: "alpha-plan" },
          {
            parallel: [
              { type: "workflow", workflow: "slow.ctrlyoke.json" },
              { type: "workflow", workflow: "failing.ctrlyoke.json" },
            ],
            failFast: false,
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      const slowChild = launchedChild(instances, parent, 1);
      assert.strictEqual(
        slowChild.promptQueue.getState().results[0]?.status,
        "completed",
        JSON.stringify(slowChild.promptQueue.getState().results)
      );
      const slow = sentFor(harnesses, "SLOW-LANE");
      assert.ok(slow.includes("ok:alpha-plan"), slow);
      assert.ok(
        !harnesses.sentPrompts.some((sent) => sent.includes("FAILING-LANE")),
        JSON.stringify(harnesses.sentPrompts)
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("parallel workflow lanes record one shared parent scope and read the step before their group", async () => {
    const workspace = makeTempDir("ctrlyoke-parent-scope-group-");
    const recorder = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      recorder.create
    );
    try {
      await writeJson(path.join(workspace, "lane-a.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "LANE-A $parent:previous" }],
      });
      await writeJson(path.join(workspace, "lane-b.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "LANE-B $parent:previous" }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { prompt: "alpha-plan" },
          { prompt: "beta-design" },
          {
            parallel: [
              { type: "workflow", workflow: "lane-a.ctrlyoke.json" },
              { type: "workflow", workflow: "lane-b.ctrlyoke.json" },
            ],
            failFast: false,
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );

      const steps = parent.promptQueue.getState().steps;
      const laneA = await childManifestOf(parent, 2);
      const laneB = await childManifestOf(parent, 3);
      assert.strictEqual(steps.length, 4);
      const scopeA = laneA.launchContext?.parentScope;
      const scopeB = laneB.launchContext?.parentScope;
      assert.ok(scopeA && scopeB, "both lanes record a parent scope");
      // The group starts at step index 2, so both lanes see the two steps
      // before it, at one cutoff and one revision.
      assert.strictEqual(scopeA.queueBoundary, 2);
      assert.deepStrictEqual(scopeB, scopeA);

      for (const lane of ["LANE-A", "LANE-B"]) {
        const sent = sentFor(recorder, lane);
        assert.match(sent, /parent="true"/);
        assert.ok(sent.includes("ok:beta-design"), sent);
        assert.ok(!sent.includes("ok:alpha-plan"), sent);
      }
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a stopped child continued after the parent grew still sees its launch-time view", async () => {
    const workspace = makeTempDir("ctrlyoke-parent-read-continue-");
    const recorder = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      recorder.create
    );
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [
          { type: "script", script: startFinishScript("sentinel") },
          { prompt: "LATE-READ $parent:step:1 $parent:allFinalStep" },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { prompt: "alpha-plan" },
          { type: "workflow", workflow: "child.ctrlyoke.json" },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");

      // The parent's step 1 gains a newer attempt while the child is stopped.
      const state = parent.promptQueue.getState();
      const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
      const identity = { target, runIndex: 0, attemptIndex: 1 } as const;
      const parentManifest = parent.outputHistoryManager.getHistoryFilePath(
        state.workflowKey!,
        state.runRef!
      );
      await new TimelineRecorder().appendEvents(parentManifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: Date.now(),
          ...identity,
          definitionRevision: state.definitionRevision,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: "alpha-plan",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: Date.now(),
          ...identity,
          definitionRevision: state.definitionRevision,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text: "GROWN-LATER" } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
          timestampMs: Date.now(),
          ...identity,
          definitionRevision: state.definitionRevision,
          payload: { terminalState: "completed" },
        },
      ]);

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await withoutStopFallback(() => continueParent(parent));
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const read = sentFor(recorder, "LATE-READ");
      assert.ok(read.includes("ok:alpha-plan"), read);
      assert.ok(!read.includes("GROWN-LATER"), read);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a final-step child in pass 2 sees the queue as extended and never its own pass", async () => {
    const environment = {
      CTRLYOKE_WORKING_FILE: process.env.CTRLYOKE_WORKING_FILE,
      CTRLYOKE_EXECUTION_ROOT: process.env.CTRLYOKE_EXECUTION_ROOT,
    };
    const workspace = makeTempDir("ctrlyoke-parent-read-final-");
    const recorder = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      recorder.create
    );
    let parent: WorkflowInstance | undefined;
    let appendError: unknown;
    let appended = false;
    const resolvingSend = recorder.prepareSentPrompt;
    // Pass 1's child queues one more step through MCP, which makes the final
    // step run again as pass 2.
    recorder.prepareSentPrompt = async (prompt, workflowContext) => {
      const sent = await resolvingSend(prompt, workflowContext);
      if (prompt.prompt.startsWith("FINAL-READ") && !appended) {
        appended = true;
        try {
          const queue = parent!.promptQueue;
          process.env.CTRLYOKE_WORKING_FILE = queue.getState().workingFilePath;
          process.env.CTRLYOKE_EXECUTION_ROOT = workspace;
          await new CtrlYokeMCPServer({ workspaceRoot: workspace }).invokeTool(
            MCP_APPEND_STEP_TOOL_NAME,
            { position: "end", steps: [{ prompt: "more-work" }] }
          );
          await queue.mergeStepsFromDisk();
        } catch (error) {
          appendError = error;
        }
      }
      return sent;
    };
    try {
      await ensureMcpStorageInitialized(workspace);
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "FINAL-READ $parent:all $parent:allFinalStep" }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [{ prompt: "alpha-plan" }],
        finalStep: { type: "workflow", workflow: "child.ctrlyoke.json" },
      });
      parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      assert.ifError(appendError);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const reads = recorder.sentPrompts.filter((prompt) =>
        prompt.includes("FINAL-READ")
      );
      assert.strictEqual(reads.length, 2, JSON.stringify(recorder.sentPrompts));
      const finalPasses = (sent: string) =>
        sent.match(/<step [^>]*type="finalStep"/g)?.length ?? 0;
      // Pass 1 launched after step 1 only; no final-step pass existed.
      assert.strictEqual(finalPasses(reads[0]), 0, reads[0]);
      assert.ok(reads[0].includes("ok:alpha-plan"), reads[0]);
      assert.ok(!reads[0].includes("more-work"), reads[0]);
      // Pass 2 launched after the appended step too, and sees pass 1 but
      // never the pass it is itself part of. (Pass 1's workflow-step settle
      // event is stamped with the revision the append produced; the revision
      // is committed before it, so the resolver finds the step definition.)
      assert.ok(reads[1].includes("ok:alpha-plan"), reads[1]);
      assert.ok(reads[1].includes("ok:more-work"), reads[1]);
      // Exactly pass 1: its child's output, not pass 2's own.
      assert.strictEqual(finalPasses(reads[1]), 1, reads[1]);
      assert.ok(
        reads[1].includes("ok:<priorContext>"),
        `pass 1's child output reaches pass 2: ${reads[1]}`
      );
      const pass2 = await childManifestOf(parent, "final", 2);
      // Pass 2 recorded its own child beside pass 1's.
      assert.notDeepStrictEqual(
        recordedChildAddress(parent, "final", 1),
        recordedChildAddress(parent, "final", 2)
      );
      assert.deepStrictEqual(
        [
          pass2.launchContext?.parentScope?.queueBoundary,
          pass2.launchContext?.parentScope?.finalStepPassesVisible,
        ],
        [2, 1]
      );
    } finally {
      restoreEnvironmentValues(environment);
      await disposeAll(instances, workspace);
    }
  });

  test("a root run that reads $parent: fails because it was not started by a parent", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-parent-read-root-");
    const recorder = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      recorder.create
    );
    try {
      const rootPath = path.join(workspace, "root.ctrlyoke.json");
      await writeJson(rootPath, {
        ...HEADLESS,
        steps: [{ prompt: "ROOT-READ $parent:previous" }],
      });
      const root = createInstance();
      instances.push(root);
      assert.strictEqual(await root.loadPromptFile(rootPath), true);
      await root.executeLoadedPromptFile();
      const state = root.promptQueue.getState();
      assert.notStrictEqual(state.status, "completed");
      assert.ok(
        JSON.stringify(state.results).includes(
          PARENT_OUTPUT_PARENTLESS_MESSAGE
        ),
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(recorder.sentPrompts, []);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a child with no recorded launch scope cannot read its parent", async () => {
    const workspace = makeTempDir("ctrlyoke-parent-read-unscoped-");
    const recorder = parentReadingHarness();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      recorder.create,
      undefined,
      (child) => {
        const load = child.loadFromMemoryOrThrow.bind(child);
        child.loadFromMemoryOrThrow = (definition, name, options) => {
          assert.ok(options?.launchContext);
          const { parentScope: _scope, ...launchContext } =
            options.launchContext;
          return load(definition, name, { ...options, launchContext });
        };
      }
    );
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ prompt: "UNSCOPED $parent:previous" }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          { prompt: "alpha-plan" },
          { type: "workflow", workflow: "child.ctrlyoke.json" },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      // Strip only this child's scope before publication, so its manifest
      // and anchor agree and every other reader keeps the real timeline.
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      const child = launchedChild(instances, parent, 1);
      assert.ok(
        JSON.stringify(child.promptQueue.getState().results).includes(
          PARENT_OUTPUT_UNAVAILABLE_MESSAGE
        ),
        JSON.stringify(child.promptQueue.getState().results)
      );
      assert.ok(
        !recorder.sentPrompts.some((prompt) => prompt.includes("UNSCOPED"))
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("disposing the host while a child runs stops the child's execution and settles the parent step CANCELLED once", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-registry-dispose-");
    const { registry, parent, residents, disposeHost } =
      makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    try {
      const next = path.join(workspace, "next-step");
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [
          {
            type: "script",
            script: startFinishScript("sentinel"),
            // A step torn down by the dispose must not be what ends the run.
            errorBehavior: { onError: "continue" },
            onFail: "continue",
          },
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('next-step','ran')\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            onFail: "continue",
          },
        ],
      });
      const parentStops = countStoppedTransitions(parent);
      const settlements: unknown[] = [];
      const record = parent.outputHistoryManager.recordSubWorkflowSettled.bind(
        parent.outputHistoryManager
      );
      parent.outputHistoryManager.recordSubWorkflowSettled = async (
        ...args
      ) => {
        settlements.push(args[4].outcome);
        return record(...args);
      };
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = built[built.length - 1];
      assert.notStrictEqual(child, parent);

      await withoutStopFallback(async () => {
        disposeHost();
        await execution;
      });

      // `done` settled only once the child's execution had ended, so the
      // sentinel can no longer let its first step finish into the next one.
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await child.whenExecutionSettled();
      assert.strictEqual(child.promptQueue.getState().status, "stopped");
      await assert.rejects(fs.access(next), "the child's next step never ran");
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(parentStops(), 1);
      assert.strictEqual(
        parent.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );
      assert.deepStrictEqual(settlements, [
        {
          status: PROMPT_TERMINAL_STATUS.CANCELLED,
          cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
        },
      ]);
    } finally {
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await disposeRegistry(residents, built, workspace);
    }
  });

  /** Settle within `ms` or fail: a hang must fail the test, not time it out. */
  async function settlesWithin(
    description: string,
    promise: Promise<unknown>,
    ms = 10000
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), ms);
    });
    try {
      const result = await Promise.race([
        promise.then(() => "settled" as const),
        timedOut,
      ]);
      assert.strictEqual(result, "settled", `${description} never settled`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Record each `subWorkflowSettled` outcome `parent` records, in order. */
  function recordSettlements(parent: WorkflowInstance): unknown[] {
    const settlements: unknown[] = [];
    const record = parent.outputHistoryManager.recordSubWorkflowSettled.bind(
      parent.outputHistoryManager
    );
    parent.outputHistoryManager.recordSubWorkflowSettled = async (...args) => {
      settlements.push(args[4].outcome);
      return record(...args);
    };
    return settlements;
  }

  test("disposing the host while a child waits on an AI response settles the parent step CANCELLED and releases the child", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-registry-dispose-ai-");
    const harness = new HeldResponseHarnessIntegration(undefined, false);
    const { registry, parent, residents, disposeHost } = makeRegistry(
      workspace,
      perInstance(
        harness,
        () => new HeldResponseHarnessIntegration(undefined, false)
      )
    );
    const built = trackBuiltInstances(registry);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [
          { prompt: "a turn that never ends" },
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('next-step','ran')\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            onFail: "continue",
          },
        ],
      });
      const settlements = recordSettlements(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitFor("the child to wait on its AI response", () => {
        const child = built[built.length - 1];
        return (
          child !== parent &&
          harness.sentPrompts.length === 1 &&
          child.workflowExecutor.isAwaitingResponse()
        );
      });
      const child = built[built.length - 1];

      await withoutStopFallback(async () => {
        disposeHost();
        await settlesWithin("the parent's execution", execution);
      });

      assert.strictEqual(child.promptQueue.getState().status, "stopped");
      await assert.rejects(
        fs.access(path.join(workspace, "next-step")),
        "the child's next step never ran"
      );
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(
        parent.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );
      assert.deepStrictEqual(settlements, [
        {
          status: PROMPT_TERMINAL_STATUS.CANCELLED,
          cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
        },
      ]);
      // Released by its launcher, the child now follows the registry's
      // lifecycle: a retire removes it, where an owned child is kept.
      registry.retireWorkflow(child.id);
      assert.strictEqual(registry.getInstances().has(child.id), false);
    } finally {
      await disposeRegistry(residents, built, workspace);
    }
  });

  test("a child released unstarted after a failed launch is disposed when no client views it", async () => {
    expectNoJoinedChildren("its child fails to load before publication");
    const workspace = makeTempDir(
      "ctrlyoke-subworkflow-registry-release-idle-"
    );
    const { registry, parent, residents } = makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    try {
      // Valid for the parent's resolution and its snapshot, refused by the
      // child instance's own load.
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [{ type: "script", script: "node -e 0" }],
      });
      refuseChildLoads(registry);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            onFail: "continue",
          },
        ],
      });
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      const child = built[built.length - 1];
      assert.notStrictEqual(child, parent, "the launcher created a child");
      assert.strictEqual(child.promptQueue.getState().status, "idle");
      assert.strictEqual(child.isDisposed, true);
      assert.strictEqual(registry.getInstances().has(child.id), false);
      assert.strictEqual(registry.getRetiredInstances().has(child.id), false);
    } finally {
      await disposeRegistry(residents, built, workspace);
    }
  });

  test("a paused child released after a failed resume is retired when unviewed, and its pause stays continuable", async () => {
    const workspace = makeTempDir(
      "ctrlyoke-subworkflow-registry-release-paused-"
    );
    const { registry, parent, residents } = makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [
          { type: "script", script: sentinelScript("marker", "sentinel") },
          {
            type: "script",
            script:
              "node -e \"require('fs').appendFileSync('after','ran\\n')\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            onFail: "continue",
          },
        ],
      });
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const child = built[built.length - 1];
      assert.notStrictEqual(child, parent, "the launcher created a child");

      // Pause the parent: the child pauses at its step boundary, and the
      // parent waits PAUSING on it.
      await parent.pause();
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await waitFor(
        "the child to pause",
        () => child.promptQueue.getState().status === EXECUTION_STATES.PAUSED
      );
      await child.whenExecutionSettled();
      const childAddress = child.getRunAddress();
      assert.ok(childAddress?.child, "the child runs under its parent's run");

      // Cancelling the parent's pause resumes the child; that resume fails,
      // so the launcher releases the child still PAUSED.
      child.resume = async () => {
        throw new Error("resume failed");
      };
      await parent.resume();
      await settlesWithin("the parent's execution", execution);

      assert.strictEqual(child.isDisposed, true, "the released child retired");
      assert.strictEqual(registry.getInstances().has(child.id), false);
      assert.strictEqual(registry.getRetiredInstances().has(child.id), false);
      assert.strictEqual(
        await readWorkingFileExecutionState(child),
        EXECUTION_STATES.PAUSED,
        "retiring disposed only the instance: the pause is still on disk"
      );
      await assert.rejects(fs.access(path.join(workspace, "after")));

      // A child run is continued only through its parent: a fresh instance's
      // direct continue is refused and leaves the pause on disk.
      const fresh = registry.buildWorkflowInstanceForHost();
      const childFile = await readRunFileOfQueuePath(
        workspace,
        child.promptQueue.getState().workingFilePath!
      );
      await assert.rejects(
        fresh.executeContinuationAtAddress(
          childAddress,
          childFile.definitionRevision
        ),
        ChildRunDirectActionError
      );
      assert.strictEqual(
        await readWorkingFileExecutionState(child),
        EXECUTION_STATES.PAUSED
      );
      assert.strictEqual(await countLines(path.join(workspace, "marker")), 1);
      await assert.rejects(fs.access(path.join(workspace, "after")));
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeRegistry(residents, built, workspace);
    }
  });

  /**
   * Stop `parent` mid-child, then continue it until its reattached child is
   * still loading (restored STOPPED) and launcher-owned; `check` runs there.
   */
  async function checkOwnedChildWhileContinuing(
    workspace: string,
    check: (options: {
      registry: WorkflowInstanceRegistry;
      host: TestWorkflowInstanceRegistryHost;
      continued: WorkflowInstance;
    }) => Promise<void>
  ): Promise<void> {
    const { registry, host, parent, residents } = makeRegistry(workspace);
    const built = trackBuiltInstances(registry);
    const gate = makeContinuationGate();
    try {
      await stopParentMidChild(workspace, parent, HEADLESS);
      const build = registry.buildWorkflowInstanceForHost.bind(registry);
      registry.buildWorkflowInstanceForHost = (...args) => {
        const instance = build(...args);
        gate.install(instance);
        return instance;
      };
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      const continuation = continueParent(parent);
      await gate.reached;
      const continued = built[built.length - 1];
      assert.notStrictEqual(continued, parent);
      assert.strictEqual(continued.promptQueue.getState().status, "stopped");

      await check({ registry, host, continued });

      assert.strictEqual(continued.isDisposed, false);
      assert.strictEqual(registry.getInstances().has(continued.id), true);
      gate.release();
      await withoutStopFallback(() => continuation);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(continued.promptQueue.getState().status, "completed");
    } finally {
      gate.release();
      await disposeRegistry(residents, built, workspace);
    }
  }

  test("closing the only viewer of a launcher-owned child does not dispose it", async () => {
    await checkOwnedChildWhileContinuing(
      makeTempDir("ctrlyoke-subworkflow-registry-owned-unregister-"),
      async ({ registry, continued }) => {
        registry.registerClient("tab");
        registry.setViewedWorkflowId("tab", continued.id);
        registry.unregisterClient("tab");
      }
    );
  });

  test("creating a workflow from a panel viewing a launcher-owned child does not dispose it", async () => {
    await checkOwnedChildWhileContinuing(
      makeTempDir("ctrlyoke-subworkflow-registry-owned-create-"),
      async ({ registry, host, continued }) => {
        registry.setViewedWorkflowId(host.panelClientId, continued.id);
        const created = await registry.createWorkflow();
        assert.ok(created);
        assert.notStrictEqual(created, continued);
      }
    );
  });

  test("a child continued by its parent re-runs the step its stop interrupted", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-rerun-cancelled-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: startFinishScript("sentinel") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      const marker = path.join(workspace, "marker");
      await waitForFile(marker);
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      const stoppedChild = childAt(1);
      assert.strictEqual(
        stoppedChild.promptQueue.getState().results[0].status,
        STEP_STATUS.CANCELLED
      );

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      const state = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        state.definitionRevision
      );

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const continued = childAt(1, 1);
      assert.deepStrictEqual(
        continued.getRunAddress(),
        stoppedChild.getRunAddress()
      );
      assert.strictEqual(continued.promptQueue.getState().status, "completed");
      assert.strictEqual(
        continued.promptQueue.getState().results[0].status,
        STEP_STATUS.COMPLETED
      );
      // Failed once under a full `npm test` (2026-12-10) with "start\ndone\n"
      // and never reproduced: the message keeps what the next failure needs
      // to tell "the continuation never re-ran the script" from "the stopped
      // script outlived its kill".
      assert.strictEqual(
        await fs.readFile(marker, "utf8"),
        "start\nstart\ndone\n",
        JSON.stringify({
          stopped: stoppedChild.promptQueue.getState().results,
          continued: continued.promptQueue.getState().results,
        })
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("continuing a parent whose stopped step's workflow path was edited launches the new file as a new child run and leaves the old one stopped", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-edited-path-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      // The first file's child waits for a sentinel that never appears, so
      // continuing it would hang rather than finish.
      await writeJson(path.join(workspace, "first.ctrlyoke.json"), {
        steps: [{ type: "script", script: startFinishScript("sentinel") }],
      });
      await writeJson(path.join(workspace, "second.ctrlyoke.json"), {
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').appendFileSync('second-marker','ran\\n')\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "first.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      const stoppedChild = childAt(1);
      const firstChild = stoppedChild.getRunAddress()!;
      assert.strictEqual(stoppedChild.promptQueue.getState().status, "stopped");
      assert.deepStrictEqual(recordedChildAddress(parent, 0), firstChild);
      assert.strictEqual(firstChild.child?.[0]?.attempt, 1);

      // The run-addressed edit keeps the step's recorded `_runtime`, so only
      // the executor's file comparison can stop a reattach to the first child.
      const state = parent.promptQueue.getState();
      const edited = await WorkingFileManager.updateStepAtRun(
        workspace,
        state.workflowKey!,
        state.runRef!,
        0,
        { updates: { type: "workflow", workflow: "second.ctrlyoke.json" } },
        state.definitionRevision
      );
      const onDisk = edited.workingFile.steps?.[0];
      assert.ok(onDisk && isSubWorkflowStep(onDisk));
      assert.strictEqual(onDisk.workflow, "second.ctrlyoke.json");
      assert.strictEqual(
        onDisk._runtime?.childRun?.attempt,
        1,
        "the edit kept the recorded child run, so the test reaches the rule"
      );

      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        edited.definitionRevision
      );

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const secondChild = childAt(1, 1);
      assert.notStrictEqual(secondChild, stoppedChild);
      // The new file is a new attempt beside the first, under the same step.
      const second = secondChild.getRunAddress()!;
      assert.deepStrictEqual(second.child, [
        { segment: firstChild.child![0].segment, attempt: 2 },
      ]);
      assert.strictEqual(
        secondChild.promptQueue.getState().status,
        "completed"
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "second-marker"), "utf8"),
        "ran\n"
      );
      // The first child was neither continued nor re-run.
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "marker"), "utf8"),
        "start\n"
      );
      assert.strictEqual(instances.length, 3, "no third child instance");
      const completedStep = parent.promptQueue.getState().steps[0];
      assert.ok(isSubWorkflowStep(completedStep));
      assert.strictEqual(completedStep._runtime?.childRun?.attempt, 2);
      assert.strictEqual(
        path.basename(completedStep._runtime?.resolvedWorkflowPath ?? ""),
        "second.ctrlyoke.json"
      );
      const firstManifest = await new TimelineRecorder().readManifest(
        parent.outputHistoryManager.getHistoryFilePath(firstChild)
      );
      assert.strictEqual(firstManifest.executionState, "stopped");
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a finalStep pass stopped mid-child reattaches to that pass's child when continued", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-final-continue-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: startFinishScript("sentinel") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').appendFileSync('queue','ran\\n')\"",
          },
        ],
        finalStep: { type: "workflow", workflow: "child.ctrlyoke.json" },
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      const marker = path.join(workspace, "marker");
      await waitForFile(marker);
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      const stoppedChild = childAt(1);
      const stoppedAddress = stoppedChild.getRunAddress()!;
      assert.deepStrictEqual(stoppedAddress.child, [
        { segment: "final-1", attempt: 1 },
      ]);
      assert.strictEqual(stoppedChild.promptQueue.getState().status, "stopped");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      const state = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        state.definitionRevision
      );

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      // The queue step is not re-run, and the pass reconnects to its own
      // child (D8: reattach only within one pass) instead of launching anew.
      assert.strictEqual(await countLines(path.join(workspace, "queue")), 1);
      const continued = childAt(1, 1);
      assert.deepStrictEqual(continued.getRunAddress(), stoppedAddress);
      assert.strictEqual(continued.promptQueue.getState().status, "completed");
      assert.strictEqual(instances.length, 3, "no third child instance");
      assert.deepStrictEqual(
        recordedChildAddress(parent, "final", 1),
        stoppedAddress
      );
      assert.strictEqual(
        await fs.readFile(marker, "utf8"),
        "start\nstart\ndone\n"
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("continuing a parent stopped mid-child reattaches to the recorded child run", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-resume-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const marker = path.join(workspace, "marker.txt");
      const waiting = path.join(workspace, "child-waiting");
      const sentinel = path.join(workspace, "sentinel");
      const childPath = path.join(workspace, "child.ctrlyoke.json");
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await fs.writeFile(
        childPath,
        JSON.stringify({
          steps: [
            {
              type: "script",
              script:
                "node -e \"require('fs').appendFileSync('marker.txt','ran\\n')\"",
            },
            {
              type: "script",
              script:
                "node -e \"const fs=require('fs');fs.writeFileSync('child-waiting','y');const t=setInterval(()=>{if(fs.existsSync('sentinel')){clearInterval(t);process.exit(0)}},50)\"",
            },
          ],
        })
      );
      await fs.writeFile(
        parentPath,
        JSON.stringify({
          steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
        })
      );
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(waiting);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await parent.stop();
      await execution;

      const child = instances[instances.length - 1];
      assert.notStrictEqual(child, parent);
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(child.promptQueue.getState().status, "stopped");
      const childAddress = recordedChildAddress(parent, 0);
      assert.deepStrictEqual(child.getRunAddress(), childAddress);
      const parentState = parent.promptQueue.getState();
      // The child is attempt 1 under the parent run's `children/<segment>/`.
      const segmentDir = path.dirname(
        WorkflowPaths.runAddressDir(workspace, childAddress)
      );
      const listAttempts = async () =>
        (await fs.readdir(segmentDir)).filter((entry) => /^\d+$/.test(entry));
      const lineagesBefore = await lineageKeys(workspace);
      assert.deepStrictEqual(lineagesBefore, [parentState.workflowKey]);
      assert.deepStrictEqual(await listAttempts(), ["1"]);

      await fs.writeFile(sentinel, "go");
      await parent.executeContinuationAtRun(
        parentState.workflowKey!,
        parentState.runRef!,
        parentState.definitionRevision
      );

      const resumedState = parent.promptQueue.getState();
      assert.strictEqual(
        resumedState.status,
        "completed",
        JSON.stringify(resumedState.results)
      );
      // D6 continued the same attempt: no attempt 2, no new lineage.
      assert.deepStrictEqual(recordedChildAddress(parent, 0), childAddress);
      assert.deepStrictEqual(await listAttempts(), ["1"]);
      assert.deepStrictEqual(await lineageKeys(workspace), lineagesBefore);
      assert.strictEqual(await fs.readFile(marker, "utf8"), "ran\n");
      const continuedChild = instances[instances.length - 1];
      assert.notStrictEqual(continuedChild, child);
      assert.strictEqual(
        continuedChild.promptQueue.getState().status,
        "completed"
      );
      assert.deepStrictEqual(continuedChild.getRunAddress(), childAddress);
      // A child continued by D6 re-runs the step its stop interrupted; the
      // sentinel lets that second run finish.
      assert.strictEqual(
        continuedChild.promptQueue.getState().results[1]?.status,
        STEP_STATUS.COMPLETED
      );
      const childManifest = await new TimelineRecorder().readManifest(
        parent.outputHistoryManager.getHistoryFilePath(childAddress)
      );
      assert.strictEqual(childManifest.executionState, "completed");

      // An explicit re-run seeds a new parent run with clean step runtime, so
      // its workflow step launches a fresh child instead of reattaching.
      const seeded = await WorkingFileManager.seedNewRun(
        workspace,
        parentState.workflowKey!,
        parentState.runRef!,
        {},
        undefined,
        undefined,
        EXECUTION_STATES.RUNNING
      );
      await parent.executeSeededRun(seeded, parentState.workflowKey!);
      const rerunState = parent.promptQueue.getState();
      assert.strictEqual(rerunState.runRef, seeded.runRef);
      assert.strictEqual(
        rerunState.status,
        "completed",
        JSON.stringify(rerunState.results)
      );
      // The new parent run publishes its own child under its own directory.
      const rerunChild = recordedChildAddress(parent, 0);
      assert.deepStrictEqual(
        { workflowKey: rerunChild.workflowKey, runRef: rerunChild.runRef },
        { workflowKey: parentState.workflowKey, runRef: seeded.runRef }
      );
      assert.strictEqual(rerunChild.child[0].attempt, 1);
      const rerunChildManifest = await new TimelineRecorder().readManifest(
        parent.outputHistoryManager.getHistoryFilePath(rerunChild)
      );
      assert.strictEqual(rerunChildManifest.executionState, "completed");
      assert.strictEqual(await fs.readFile(marker, "utf8"), "ran\nran\n");
    } finally {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });

  test("a launch after the newest attempt directory was deleted gets a new attempt number and records its settlement", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-attempt-reuse-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const waiting = path.join(workspace, "child-waiting");
      const sentinel = path.join(workspace, "sentinel");
      const childPath = path.join(workspace, "child.ctrlyoke.json");
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(childPath, {
        steps: [
          {
            type: "script",
            script:
              "node -e \"const fs=require('fs');fs.writeFileSync('child-waiting','y');const t=setInterval(()=>{if(fs.existsSync('sentinel')){clearInterval(t);process.exit(0)}},50)\"",
          },
        ],
      });
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(waiting);
      await parent.stop();
      await execution;

      const firstAddress = recordedChildAddress(parent, 0);
      assert.strictEqual(firstAddress.child[0].attempt, 1);
      const segment = firstAddress.child[0].segment;
      const segmentDir = path.dirname(
        WorkflowPaths.runAddressDir(workspace, firstAddress)
      );
      const listAttempts = async () =>
        (await fs.readdir(segmentDir)).filter((entry) => /^\d+$/.test(entry));
      assert.deepStrictEqual(await listAttempts(), ["1"]);

      // The newest attempt's directory is gone, but the parent step's record
      // still names it: its number must not be handed out again.
      await fs.rm(WorkflowPaths.runAddressDir(workspace, firstAddress), {
        recursive: true,
        force: true,
      });
      await fs.writeFile(sentinel, "go");
      const parentState = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        parentState.workflowKey!,
        parentState.runRef!,
        parentState.definitionRevision
      );

      const resumedState = parent.promptQueue.getState();
      assert.strictEqual(
        resumedState.status,
        "completed",
        JSON.stringify(resumedState.results)
      );
      const secondAddress = recordedChildAddress(parent, 0);
      assert.deepStrictEqual(secondAddress.child, [{ segment, attempt: 2 }]);
      assert.deepStrictEqual(await listAttempts(), ["2"]);
      assert.strictEqual(
        await parent.outputHistoryManager.hasSubWorkflowSettlement(
          parent.outputHistoryManager.getHistoryFilePath(
            parent.getRunAddress()!
          ),
          { segment, attempt: 2 }
        ),
        true
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("two steps whose ids share a child segment fail the workflow step and publish nothing", async () => {
    expectNoJoinedChildren(
      "the segment collision fails the step before launch"
    );
    const workspace = makeTempDir("ctrlyoke-subworkflow-segment-collision-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: sentinelScript("marker", "never") }],
      });
      // Both ids are UUIDs sharing their first 12 hex digits, which is all a
      // segment keeps.
      const firstId = "11111111-1111-4111-8111-111111111111";
      const secondId = "11111111-1111-4111-8111-222222222222";
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            _runtime: { stepId: firstId },
          },
          {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
            _runtime: { stepId: secondId },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const ids = parent.promptQueue
        .getState()
        .steps.map((step) => step._runtime?.stepId);
      assert.deepStrictEqual(ids, [firstId, secondId]);
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(state.results[0].status, STEP_STATUS.FAILED);
      const message = state.results[0].error ?? "";
      // The collision error's message names both step ids.
      assert.ok(
        message.includes(firstId) && message.includes(secondId),
        message
      );
      assert.notStrictEqual(state.status, "completed");
      assert.strictEqual(instances.length, 1, "no child was launched");

      const childrenDir = WorkflowPaths.childRunsDir(
        WorkflowPaths.runAddressDir(workspace, parent.getRunAddress()!)
      );
      const published = await fs.readdir(childrenDir).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      });
      assert.deepStrictEqual(published, [], "nothing under children/");
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("continuing a parent stopped mid-child reattaches a worktree-isolated child to the same attempt and worktree", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-subworkflow-worktree-resume-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        name: "iso-child",
        worktree: { mode: "managed", keep: true },
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('child-marker.txt',process.cwd())\"",
          },
          {
            type: "script",
            script:
              "node -e \"const fs=require('fs');fs.writeFileSync('child-waiting','y');const t=setInterval(()=>{if(fs.existsSync('sentinel')){clearInterval(t);process.exit(0)}},50)\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      commitAll(workspace, "add workflows");

      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      // The child's cwd is its own worktree, so the marker is not in the
      // main checkout.
      const childMarker = await waitForChildWorktreeFile(
        workspace,
        "child-waiting"
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      await parent.stop();
      await execution;

      const childAddress = recordedChildAddress(parent, 0);
      const identity = WorkflowPaths.runExecutionIdentity(childAddress);
      const commonDirectory = path.join(workspace, ".git");
      const recordsDir = path.join(
        commonDirectory,
        "ctrlyoke",
        "managed-worktrees"
      );
      const readRecords = async () =>
        Promise.all(
          (await fs.readdir(recordsDir)).map(
            async (name) =>
              JSON.parse(
                await fs.readFile(path.join(recordsDir, name), "utf8")
              ) as {
                runRef: string;
                workflowKey: string;
                branchName: string;
                worktreePath: string;
                childPath?: unknown;
              }
          )
        );
      const before = await readRecords();
      assert.strictEqual(before.length, 1, JSON.stringify(before));
      assert.strictEqual(before[0].workflowKey, identity.workflowKey);
      assert.strictEqual(before[0].runRef, identity.runRef);
      assert.deepStrictEqual(before[0].childPath, childAddress.child);
      assert.notStrictEqual(before[0].runRef, childAddress.runRef);
      assert.ok(
        before[0].branchName.startsWith("ctrlyoke/iso-child/"),
        before[0].branchName
      );
      assert.ok(
        before[0].branchName.endsWith(identity.runRef),
        before[0].branchName
      );
      // The child ran in its own worktree, not the main checkout.
      assert.strictEqual(
        await fs.realpath(await fs.readFile(childMarker, "utf8")),
        await fs.realpath(before[0].worktreePath)
      );

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      // The child's worktree is its cwd; the sentinel lives in the main
      // checkout, so mirror it where the child polls.
      await fs.writeFile(path.join(before[0].worktreePath, "sentinel"), "go");
      const parentState = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        parentState.workflowKey!,
        parentState.runRef!,
        parentState.definitionRevision
      );

      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      // Same attempt, same single record, same worktree.
      assert.deepStrictEqual(recordedChildAddress(parent, 0), childAddress);
      const after = await readRecords();
      assert.strictEqual(after.length, 1, JSON.stringify(after));
      assert.strictEqual(after[0].worktreePath, before[0].worktreePath);
      assert.strictEqual(after[0].branchName, before[0].branchName);
      assert.deepStrictEqual(after[0].childPath, childAddress.child);
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  /** Waits for a file inside the single managed child worktree; returns its marker path. */
  async function waitForChildWorktreeFile(
    workspace: string,
    fileName: string
  ): Promise<string> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const worktrees = execFileSync(
        "git",
        ["-C", workspace, "worktree", "list", "--porcelain"],
        { encoding: "utf8" }
      )
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length))
        .filter((entry) => path.resolve(entry) !== path.resolve(workspace));
      for (const entry of worktrees) {
        const candidate = path.join(entry, fileName);
        const exists = await fs.stat(candidate).then(
          () => true,
          () => false
        );
        if (exists) return path.join(entry, "child-marker.txt");
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for ${fileName} in a child worktree`);
  }

  test("inherits a managed parent's worktree when worktree is absent and honors false", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-inherit-");
    const instances: WorkflowInstance[] = [];
    try {
      execFileSync("git", ["init", workspace], { stdio: "ignore" });
      execFileSync("git", ["-C", workspace, "config", "user.name", "Tests"]);
      execFileSync("git", [
        "-C",
        workspace,
        "config",
        "user.email",
        "tests@example.com",
      ]);
      await fs.writeFile(path.join(workspace, "tracked.txt"), "base\n");
      execFileSync("git", ["-C", workspace, "add", "."]);
      execFileSync("git", ["-C", workspace, "commit", "-m", "initial"]);

      const platform = new MockPlatform(workspace);
      const integrationFactory = new MockIntegrationFactory(platform);
      const detector = new MockHarnessIntegration(undefined, false);
      let launcher: SubWorkflowLauncher;
      const createInstance = (
        childOptions?: Pick<SubWorkflowInstanceOptions, "ancestorPaths">
      ) =>
        buildInstance(
          workspace,
          platform,
          integrationFactory,
          detector,
          launcher,
          childOptions
        );
      launcher = new SubWorkflowLauncher(({ ancestorPaths }) => {
        const instance = createInstance({ ancestorPaths });
        instances.push(instance);
        return instance;
      });
      const childPath = path.join(workspace, "child.ctrlyoke.json");
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await fs.writeFile(
        childPath,
        JSON.stringify({
          steps: [
            {
              type: "script",
              script:
                "node -e \"require('fs').writeFileSync('inherited-marker.txt','yes')\"",
            },
          ],
        })
      );
      await fs.writeFile(
        parentPath,
        JSON.stringify({
          worktree: { mode: "managed", keep: true },
          steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
        })
      );
      execFileSync("git", [
        "-C",
        workspace,
        "add",
        "child.ctrlyoke.json",
        "parent.ctrlyoke.json",
      ]);
      execFileSync("git", ["-C", workspace, "commit", "-m", "add workflows"]);
      const parent = createInstance();
      instances.push(parent);
      await parent.loadPromptFile(parentPath);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const worktreePaths = execFileSync(
        "git",
        ["-C", workspace, "worktree", "list", "--porcelain"],
        { encoding: "utf8" }
      )
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice(9));
      // Git prints forward slashes on Windows; compare resolved paths.
      const worktree = worktreePaths.find(
        (candidate) => path.resolve(candidate) !== path.resolve(workspace)
      );
      assert.ok(worktree, "managed parent should create a linked worktree");
      assert.ok(await fs.stat(path.join(worktree, "inherited-marker.txt")));
      await assert.rejects(
        fs.access(path.join(workspace, "inherited-marker.txt"))
      );

      await fs.writeFile(
        childPath,
        JSON.stringify({
          worktree: false,
          steps: [
            {
              type: "script",
              script:
                "node -e \"require('fs').writeFileSync('main-marker.txt','yes')\"",
            },
          ],
        })
      );
      execFileSync("git", ["-C", workspace, "add", "child.ctrlyoke.json"]);
      execFileSync("git", [
        "-C",
        workspace,
        "commit",
        "-m",
        "disable child worktree",
      ]);
      const secondParent = createInstance();
      instances.push(secondParent);
      await secondParent.loadPromptFile(parentPath);
      await secondParent.executeLoadedPromptFile();
      assert.ok(await fs.stat(path.join(workspace, "main-marker.txt")));
      assert.strictEqual(
        secondParent.promptQueue.getState().status,
        "completed"
      );
    } finally {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });

  /**
   * `a` runs in a managed worktree and runs `b`, which runs `a` again. The
   * root's ancestor entry is its authored file in the main checkout, while
   * each child path resolves inside the execution checkout, so the cycle
   * only shows once both are compared in one frame.
   */
  async function cycleThroughManagedParent(
    prefix: string,
    childWorktree: Record<string, unknown> | undefined
  ): Promise<void> {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir(prefix);
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "a.ctrlyoke.json"), {
        name: "a",
        worktree: { mode: "managed", keep: true },
        steps: [{ type: "workflow", workflow: "b.ctrlyoke.json" }],
      });
      await writeJson(path.join(workspace, "b.ctrlyoke.json"), {
        name: "b",
        ...(childWorktree ? { worktree: childWorktree } : {}),
        steps: [{ type: "workflow", workflow: "a.ctrlyoke.json" }],
      });
      commitAll(workspace, "add cyclic workflows");
      const root = createInstance();
      instances.push(root);
      assert.strictEqual(
        await root.loadPromptFile(path.join(workspace, "a.ctrlyoke.json")),
        true
      );
      await root.executeLoadedPromptFile();

      const failures = instances.flatMap((instance) =>
        instance.promptQueue
          .getState()
          .steps.map((step) => step._runtime?.failureMessage ?? "")
      );
      assert.ok(
        failures.some((message) =>
          message.includes(
            "Sub-workflow cycle detected: a.ctrlyoke.json → b.ctrlyoke.json → a.ctrlyoke.json"
          )
        ),
        failures.join("\n")
      );
      assert.strictEqual(root.promptQueue.getState().status, "error");
      // The root and `b` only: the cycle is refused before a third level.
      assert.strictEqual(
        instances.length,
        2,
        "no workflow launched a third level"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  }

  test("a cycle through a managed worktree parent and an inheriting child is refused before a third level launches", async function () {
    this.timeout(120_000);
    await cycleThroughManagedParent("ctrlyoke-cycle-inherit-", undefined);
  });

  test("a cycle through a managed worktree parent and a child with its own worktree is refused before a third level launches", async function () {
    this.timeout(120_000);
    await cycleThroughManagedParent("ctrlyoke-cycle-own-worktree-", {
      mode: "managed",
      keep: true,
    });
  });

  test("runs child scripts, links child runs, and fails through a child failure or cycle", async () => {
    const workspace = makeTempDir("ctrlyoke-subworkflow-");
    const instances: WorkflowInstance[] = [];
    try {
      const platform = new MockPlatform(workspace);
      const integrationFactory = new MockIntegrationFactory(platform);
      const detector = new MockHarnessIntegration(undefined, false);
      let launcher: SubWorkflowLauncher;
      const createInstance = (
        childOptions?: Pick<SubWorkflowInstanceOptions, "ancestorPaths">
      ) =>
        buildInstance(
          workspace,
          platform,
          integrationFactory,
          detector,
          launcher,
          childOptions
        );
      launcher = new SubWorkflowLauncher(({ ancestorPaths }) => {
        const child: WorkflowInstance = createInstance({ ancestorPaths });
        instances.push(child);
        return child;
      });

      const root = path.join(workspace, "root.ctrlyoke.json");
      const child = path.join(workspace, "child.ctrlyoke.json");
      const grandchild = path.join(workspace, "grandchild.ctrlyoke.json");
      const writeWorkflow = (filePath: string, steps: unknown[]) =>
        fs.writeFile(
          filePath,
          JSON.stringify({ name: path.basename(filePath), steps })
        );
      await writeWorkflow(child, [
        { type: "script", script: 'node -e "process.exit(0)"' },
      ]);
      await writeWorkflow(root, [
        { type: "workflow", workflow: "child.ctrlyoke.json" },
      ]);
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(root), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(parent.promptQueue.getState().status, "completed");
      const childStep = parent.promptQueue.getState().steps[0];
      assert.ok(isSubWorkflowStep(childStep));
      const childRuntime = childStep._runtime;
      assert.strictEqual(childRuntime?.childRun?.attempt, 1);
      // The child's path under the parent run is its link to the step.
      const childAddress = recordedChildAddress(parent, 0);
      assert.deepStrictEqual(WorkflowPaths.parentLinkOf(childAddress), {
        workflowKey: parent.promptQueue.getState().workflowKey,
        runRef: parent.getExecutionRunRef(),
        phase: FINAL_STEP_PHASES.QUEUE,
        stepId: formatChildRunSegment(childRuntime!.stepId!),
      });
      const childManifest = await new TimelineRecorder().readManifest(
        instances[0].outputHistoryManager.getHistoryFilePath(childAddress)
      );
      assert.strictEqual(childManifest.executionState, "completed");

      await writeWorkflow(child, [
        { type: "script", script: 'node -e "process.exit(0)"' },
      ]);
      await fs.writeFile(
        root,
        JSON.stringify({
          steps: [{ type: "script", script: 'node -e "process.exit(0)"' }],
          finalStep: {
            type: "workflow",
            workflow: "child.ctrlyoke.json",
          },
        })
      );
      const finalStepParent = createInstance();
      instances.push(finalStepParent);
      assert.strictEqual(await finalStepParent.loadPromptFile(root), true);
      await finalStepParent.executeLoadedPromptFile();
      assert.strictEqual(
        finalStepParent.promptQueue.getState().status,
        "completed",
        JSON.stringify(finalStepParent.promptQueue.getState().results)
      );
      const finalChild = recordedChildAddress(finalStepParent, "final", 1);
      assert.deepStrictEqual(WorkflowPaths.parentLinkOf(finalChild), {
        workflowKey: finalStepParent.promptQueue.getState().workflowKey,
        runRef: finalStepParent.getExecutionRunRef(),
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopIndex: 0,
      });
      const finalChildManifest = await new TimelineRecorder().readManifest(
        instances[instances.length - 1].outputHistoryManager.getHistoryFilePath(
          finalChild
        )
      );
      assert.strictEqual(finalChildManifest.executionState, "completed");
      await writeWorkflow(root, [
        { type: "workflow", workflow: "child.ctrlyoke.json" },
      ]);

      await writeWorkflow(child, [
        { type: "script", script: 'node -e "process.exit(1)"' },
      ]);
      const failingParent = createInstance();
      instances.push(failingParent);
      await failingParent.loadPromptFile(root);
      await failingParent.executeLoadedPromptFile();
      assert.strictEqual(failingParent.promptQueue.getState().status, "error");
      assert.strictEqual(
        failingParent.promptQueue.getState().results[0].status,
        STEP_STATUS.FAILED
      );

      await writeWorkflow(root, [
        { type: "workflow", workflow: "child.ctrlyoke.json" },
      ]);
      await writeWorkflow(child, [
        { type: "workflow", workflow: "grandchild.ctrlyoke.json" },
      ]);
      await writeWorkflow(grandchild, [
        { type: "workflow", workflow: "root.ctrlyoke.json" },
      ]);
      const cyclicParent = createInstance();
      instances.push(cyclicParent);
      await cyclicParent.loadPromptFile(root);
      await cyclicParent.executeLoadedPromptFile();
      const errorMessages = instances.flatMap((instance) =>
        instance.promptQueue
          .getState()
          .steps.map((step) => step._runtime?.failureMessage ?? "")
      );
      assert.ok(
        errorMessages.some((message) =>
          message.includes(
            "Sub-workflow cycle detected: root.ctrlyoke.json → child.ctrlyoke.json → grandchild.ctrlyoke.json → root.ctrlyoke.json"
          )
        ),
        errorMessages.join("\n")
      );
    } finally {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });

  test("a workflow file queued as a sub-workflow while the run is RUNNING runs as a child at the next boundary", async () => {
    const workspace = makeTempDir("ctrlyoke-queue-subworkflow-");
    const { createInstance, instances, childAt } =
      makeInstanceFactory(workspace);
    try {
      const childMarker = path.join(workspace, "child-ran");
      const childPath = path.join(workspace, "flows", "child.ctrlyoke.json");
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await fs.mkdir(path.dirname(childPath), { recursive: true });
      await writeJson(childPath, {
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('" +
              childMarker.replace(/\\/g, "\\\\") +
              "','yes')\"",
          },
        ],
      });
      await writeJson(parentPath, {
        steps: [{ type: "script", script: sentinelScript("first-ran", "go") }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "first-ran"));
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.RUNNING
      );

      await parent.appendFromFile(
        childPath,
        QUEUE_POSITION.END,
        buildSubWorkflowReferenceStep(childPath, workspace)
      );

      const queued = parent.promptQueue.getState().steps;
      assert.strictEqual(queued.length, 2);
      assert.ok(isSubWorkflowStep(queued[1]));
      assert.strictEqual(queued[1].type, STEP_TYPES.WORKFLOW);
      assert.strictEqual(queued[1].workflow, "flows/child.ctrlyoke.json");
      assert.strictEqual(
        instances.length,
        1,
        "no child starts before the running step finishes"
      );

      await fs.writeFile(path.join(workspace, "go"), "");
      await execution;

      const state = parent.promptQueue.getState();
      assert.strictEqual(state.status, EXECUTION_STATES.COMPLETED);
      assert.strictEqual(state.results[1].status, STEP_STATUS.COMPLETED);
      assert.strictEqual(
        childAt(1).promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(await fs.readFile(childMarker, "utf8"), "yes");
      assert.deepStrictEqual(
        childAt(1).getRunAddress(),
        recordedChildAddress(parent, 1),
        "the workflow step records its child run"
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("runs and records a self-contained inline script child", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-subworkflow-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Inline parent",
        vars: { value: "from-parent" },
        steps: [
          {
            type: "workflow",
            workflow: {
              type: "script",
              script:
                "node -e \"require('fs').writeFileSync('inline-result.txt','{{value}}')\"",
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(parent.promptQueue.getState().status, "completed");
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "inline-result.txt"), "utf8"),
        "from-parent"
      );
      const state = parent.promptQueue.getState();
      const events = await new TimelineRecorder().readEvents(
        parent.outputHistoryManager.getHistoryFilePath(
          state.workflowKey!,
          state.runRef!
        )
      );
      assert.ok(
        events.some(
          (event) =>
            event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
        )
      );
      assert.deepStrictEqual(
        instances[1]!.promptQueue.getWorkflowFile().steps?.length,
        1
      );
      assert.strictEqual(
        instances[1]!.promptQueue.getWorkflowFile().vars?.value,
        "from-parent"
      );
    } finally {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });

  test("a child launched after the settings changed resolves with the run's settings snapshot", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-snapshot-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const modelsOf = (model: string) =>
      Object.fromEntries(
        Object.values(HARNESS_IDS).map((harness) => [harness, model] as const)
      );
    configService.setCliOverlay({
      defaults: { models: modelsOf("model-at-run-start") },
    });
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Snapshot parent",
        steps: [
          {
            type: "workflow",
            workflow: { type: "script", script: 'node -e ""' },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      // The settings change after the root run file captured its snapshot.
      configService.setCliOverlay({
        defaults: { models: modelsOf("model-changed-later") },
      });
      await parent.executeLoadedPromptFile();
      assert.strictEqual(parent.promptQueue.getState().status, "completed");
      const child = instances[1]!.promptQueue.getWorkflowFile();
      assert.strictEqual(child.model, "model-at-run-start");
      const joined = await ChildRunStore.readJoined(
        workspace,
        recordedChildAddress(parent, 0)
      );
      assert.strictEqual(joined.trusted, true);
      assert.strictEqual(joined.workingFile.model, "model-at-run-start");
      // The root's model was backfilled from settings, so the child takes
      // it from the snapshot too, never as the root's own (Q11).
      assert.strictEqual(
        joined.launch?.definitionInputs?.settingsDefaults.model,
        "model-at-run-start"
      );
      assert.strictEqual(
        "model" in (joined.launch?.definitionInputs?.inherited ?? {}),
        false
      );
    } finally {
      configService.setCliOverlay({});
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });

  test("runs a final-only inline child", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-final-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [],
              finalStep: {
                type: "script",
                script:
                  "node -e \"require('fs').writeFileSync('final-result.txt','done')\"",
              },
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "final-result.txt"), "utf8"),
        "done"
      );
      assert.strictEqual(
        launchedChild(instances, parent).promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("runs a multi-step inline child with a parallel group and a nested final-only grandchild", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-tree-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const write = (file: string, text: string) => ({
      type: "script",
      script: `node -e "require('fs').writeFileSync('${file}','${text}')"`,
    });
    const grandchild = {
      steps: [],
      finalStep: write("grandchild.txt", "g"),
    };
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                write("first.txt", "1"),
                {
                  parallel: [
                    write("lane-a.txt", "a"),
                    write("lane-b.txt", "b"),
                  ],
                },
                { type: "workflow", workflow: grandchild },
              ],
              finalStep: write("final.txt", "f"),
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      for (const [file, text] of [
        ["first.txt", "1"],
        ["lane-a.txt", "a"],
        ["lane-b.txt", "b"],
        ["grandchild.txt", "g"],
        ["final.txt", "f"],
      ]) {
        assert.strictEqual(
          await fs.readFile(path.join(workspace, file), "utf8"),
          text,
          file
        );
      }
      const child = launchedChild(instances, parent);
      assert.strictEqual(
        child.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      // The grandchild is the child's flat step 3 (the group holds two).
      const spawned = launchedChild(instances, child, 3);
      assert.strictEqual(
        spawned.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      // The child's run file keeps the nested definition as authored.
      const runFile = await readRunFileOfQueuePath(
        workspace,
        child.promptQueue.getState().workingFilePath!
      );
      assert.deepStrictEqual(
        (runFile.steps![3] as { workflow?: unknown }).workflow,
        grandchild
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  /** The step IDs a run's queue holds, in flat step order. */
  function stepIdsOf(instance: WorkflowInstance): Array<string | undefined> {
    return instance.promptQueue
      .getState()
      .steps.map((step) => step._runtime?.stepId);
  }

  test("the same inline definition launched twice gives its child steps the same positional IDs", async () => {
    const workspace = makeTempDir("ctrlyoke-positional-ids-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const write = (file: string) => ({
      type: "script",
      script: `node -e "require('fs').writeFileSync('${file}','x')"`,
    });
    const definition = {
      steps: [
        write("a.txt"),
        { parallel: [write("b.txt"), write("c.txt")] },
        write("d.txt"),
      ],
    };
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "workflow", workflow: definition },
          { type: "workflow", workflow: definition },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      const expected = ["p1", "p2.1", "p2.2", "p3"];
      const first = launchedChild(instances, parent, 0);
      const second = launchedChild(instances, parent, 1);
      assert.notDeepStrictEqual(first.getRunAddress(), second.getRunAddress());
      assert.deepStrictEqual(stepIdsOf(first), expected);
      assert.deepStrictEqual(stepIdsOf(second), expected);
      // The run file on disk carries them, not just the live queue.
      const runFile = await readRunFileOfQueuePath(
        workspace,
        first.promptQueue.getState().workingFilePath!
      );
      assert.deepStrictEqual(
        runFile.steps!.map((step) => step._runtime?.stepId),
        expected
      );
      // The parent's own steps keep minted, non-positional IDs.
      for (const id of stepIdsOf(parent)) {
        assert.ok(id && !/^p\d/.test(id), String(id));
      }
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a file child and a two-level inline child get positional IDs at each level", async () => {
    const workspace = makeTempDir("ctrlyoke-positional-ids-levels-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const write = (file: string) => ({
      type: "script",
      script: `node -e "require('fs').writeFileSync('${file}','x')"`,
    });
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        ...HEADLESS,
        steps: [write("f1.txt"), write("f2.txt")],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "workflow", workflow: "child.ctrlyoke.json" },
          {
            type: "workflow",
            workflow: {
              steps: [
                write("i1.txt"),
                {
                  type: "workflow",
                  workflow: { steps: [write("g1.txt"), write("g2.txt")] },
                },
              ],
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(stepIdsOf(launchedChild(instances, parent, 0)), [
        "p1",
        "p2",
      ]);
      const inline = launchedChild(instances, parent, 1);
      assert.deepStrictEqual(stepIdsOf(inline), ["p1", "p2"]);
      assert.deepStrictEqual(stepIdsOf(launchedChild(instances, inline, 1)), [
        "p1",
        "p2",
      ]);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a final-only inline child gets no queue step IDs and runs", async () => {
    const workspace = makeTempDir("ctrlyoke-positional-ids-final-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [],
              finalStep: {
                type: "script",
                script: "node -e \"require('fs').writeFileSync('f.txt','1')\"",
              },
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      const child = launchedChild(instances, parent);
      assert.deepStrictEqual(stepIdsOf(child), []);
      assert.strictEqual(
        child.promptQueue.getWorkflowFile().finalStep?._runtime?.stepId,
        undefined
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a launched child is never re-run in place, and its run keeps its positional IDs", async () => {
    const workspace = makeTempDir("ctrlyoke-positional-ids-rerun-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const write = (file: string) => ({
      type: "script",
      script: `node -e "require('fs').writeFileSync('${file}','x')"`,
    });
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: { steps: [write("r1.txt"), write("r2.txt")] },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      const child = launchedChild(instances, parent);
      const address = child.getRunAddress();
      // A child has no lineage of its own to re-run: only its parent step
      // starts it again, as a new attempt.
      await assert.rejects(
        child.executeLoadedPromptFile(),
        ChildRunDirectActionError
      );
      assert.deepStrictEqual(child.getRunAddress(), address);
      assert.strictEqual(
        child.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.deepStrictEqual(stepIdsOf(child), ["p1", "p2"]);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("an appended step in a launched child keeps a random ID after positional steps", async () => {
    const workspace = makeTempDir("ctrlyoke-positional-ids-append-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: { steps: [{ prompt: "first" }, { prompt: "second" }] },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      const child = launchedChild(instances, parent);

      await child.promptQueue.appendSteps([{ prompt: "appended" }], "test");

      const ids = stepIdsOf(child);
      assert.deepStrictEqual(ids.slice(0, 2), ["p1", "p2"]);
      assert.ok(ids[2]);
      assert.notStrictEqual(ids[2], "p3");
      assert.ok(!ids[2]!.startsWith("p"));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  // ── A joined child's definition transaction (design §6, 15c) ──

  function touchScript(file: string): string {
    return `node -e "require('fs').writeFileSync('${file}','x')"`;
  }

  /** Nudge the live root and child on every commit, as the registry does. */
  function nudgeOnCommit(instances: readonly WorkflowInstance[]): {
    dispose(): void;
  } {
    return ChildDefinitionTransaction.onDidCommit((committed) =>
      Promise.all(
        instances
          .filter((instance) => {
            const own = instance.getRunAddress();
            return (
              own !== undefined && adoptsCommittedDefinition(own, committed)
            );
          })
          .map((instance) => instance.adoptDiskDefinition())
      )
    );
  }

  async function readRunFileAt(
    workspace: string,
    address: RunAddress
  ): Promise<WorkingFile> {
    return ChildRunStore.readRunFile(workspace, address);
  }

  /** The flat steps of an inline wrapper's body, as stored in the run file. */
  function wrapperBodyItems(
    step: WorkflowStep | undefined
  ): Array<Record<string, any>> {
    assert.ok(step && isSubWorkflowStep(step), "an inline workflow step");
    const body =
      typeof step.workflow === "string"
        ? step.resolvedWorkflow?.definition
        : step.workflow;
    assert.ok(body, "a recorded workflow body");
    return ((body as { steps?: unknown[] }).steps ?? []) as Array<
      Record<string, any>
    >;
  }

  function scriptsOf(steps: readonly unknown[] | undefined): unknown[] {
    return (steps ?? []).map((step) => (step as { script?: string }).script);
  }

  /** Start a parent whose step 0 is an inline child holding at `sentinel`. */
  async function startHeldInlineChild(
    workspace: string,
    createInstance: () => WorkflowInstance,
    instances: WorkflowInstance[],
    parentDefinition: Record<string, unknown>,
    stepIndex: number | "final" = 0
  ): Promise<{
    parent: WorkflowInstance;
    execution: Promise<void>;
    address: ChildRunAddress;
    child: WorkflowInstance;
  }> {
    const parentPath = path.join(workspace, "parent.ctrlyoke.json");
    await writeJson(parentPath, parentDefinition);
    const parent = createInstance();
    instances.push(parent);
    assert.strictEqual(await parent.loadPromptFile(parentPath), true);
    const execution = parent.executeLoadedPromptFile();
    await waitForFile(path.join(workspace, "marker"));
    const address = recordedChildAddress(parent, stepIndex);
    const child = instances.find((instance) => {
      const own = instance.getRunAddress();
      return (
        instance !== parent &&
        own !== undefined &&
        WorkflowPaths.isSameRunAddress(own, address)
      );
    });
    assert.ok(child, "the held child instance");
    return { parent, execution, address, child };
  }

  for (const state of ["running", "paused", "stopped"] as const) {
    test(`direct joined child mutations and final-step edits while ${state}`, async () => {
      const workspace = makeTempDir("ctrlyoke-child-mutations-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      const nudges = nudgeOnCommit(instances);
      try {
        const { parent, child, address, execution } =
          await startHeldInlineChild(workspace, createInstance, instances, {
            steps: [
              {
                type: "workflow",
                workflow: {
                  steps: [
                    { type: "script", script: startFinishScript("sentinel") },
                    { type: "script", script: touchScript("a.txt") },
                    { type: "script", script: touchScript("b.txt") },
                    { type: "script", script: touchScript("c.txt") },
                  ],
                  finalStep: {
                    type: "script",
                    script: touchScript("old-final.txt"),
                  },
                },
              },
            ],
          });
        if (state === "paused") {
          await child.pause();
          await fs.writeFile(path.join(workspace, "sentinel"), "go");
          await waitForChildPausedCycle(child);
        } else if (state === "stopped") {
          await parent.stop();
          await execution;
        }
        let revision = (await ChildRunStore.readRunFile(workspace, address))
          .definitionRevision!;
        const edited = await RunContinuationService.editStepAtRun(
          workspace,
          address,
          1,
          { updates: { type: "script", script: touchScript("edited.txt") } },
          revision,
          undefined,
          state === "running"
        );
        const removed = await RunContinuationService.removeStepsAtRun(
          workspace,
          address,
          [2],
          edited.definitionRevision,
          undefined,
          state === "running"
        );
        const reordered = await RunContinuationService.reorderStepsAtRun(
          workspace,
          address,
          [2, 1],
          removed.definitionRevision,
          undefined,
          undefined,
          state === "running"
        );
        const updated = await updateChildFinalStep(
          workspace,
          address,
          { type: "script", script: touchScript("new-final.txt") },
          undefined,
          reordered.definitionRevision
        );
        const appended = await RunContinuationService.appendStepsToRun(
          workspace,
          address,
          [{ type: "script", script: touchScript("appended.txt") }],
          updated.definitionRevision,
          100,
          undefined,
          state === "running"
        );
        assert.strictEqual(appended.definitionRevision, revision + 5);
        assert.strictEqual(updated.definitionRevision, revision + 4);
        assert.deepStrictEqual(scriptsOf(updated.workingFile.steps).slice(1), [
          touchScript("c.txt"),
          touchScript("edited.txt"),
        ]);
        const root = await readRunFileAt(workspace, rootOf(address));
        const wrapper = root.steps![0] as { workflow: unknown };
        assert.strictEqual(
          (wrapper.workflow as { finalStep: { script: string } }).finalStep
            .script,
          touchScript("new-final.txt")
        );
        await fs.writeFile(path.join(workspace, "sentinel"), "go");
        if (state === "paused") await child.resume();
        if (state === "stopped") {
          await parent.adoptDiskDefinition();
          await parent.executeContinuationAtRun(
            address.workflowKey,
            address.runRef,
            appended.definitionRevision
          );
        }
        await execution;
        await fs.access(path.join(workspace, "new-final.txt"));
        await assert.rejects(fs.access(path.join(workspace, "old-final.txt")));
        await assert.rejects(
          updateChildFinalStep(
            workspace,
            address,
            { type: "script", script: touchScript("too-late.txt") },
            undefined,
            (await ChildRunStore.readRunFile(workspace, address))
              .definitionRevision!
          ),
          /final step.*(started|run)/
        );
      } finally {
        nudges.dispose();
        await fs
          .writeFile(path.join(workspace, "sentinel"), "go")
          .catch(() => {});
        await disposeAll(instances, workspace);
      }
    });
  }

  test("a joined child's own MCP append and edit commit to its root's wrapper and the live child runs them", async () => {
    const environment = {
      CTRLYOKE_WORKING_FILE: process.env.CTRLYOKE_WORKING_FILE,
      CTRLYOKE_EXECUTION_ROOT: process.env.CTRLYOKE_EXECUTION_ROOT,
    };
    const workspace = makeTempDir("ctrlyoke-child-transaction-mcp-");
    const integration = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        integration,
        () => new MockHarnessIntegration(undefined, false)
      )
    );
    const nudges = nudgeOnCommit(instances);
    let parent: WorkflowInstance | undefined;
    let mcpError: unknown;
    const sent: string[] = [];
    integration.onSend = async (prompt) => {
      sent.push(prompt.prompt);
      if (prompt.prompt === "child-first") {
        try {
          // The child's own agent, attached to the child's run file.
          const address = recordedChildAddress(parent!, 0);
          process.env.CTRLYOKE_WORKING_FILE = WorkflowPaths.childRunStatePath(
            workspace,
            address
          );
          process.env.CTRLYOKE_EXECUTION_ROOT = workspace;
          const server = new CtrlYokeMCPServer({ workspaceRoot: workspace });
          await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps: [{ prompt: "child-appended" }],
          });
          await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
            index: 1,
            updates: { prompt: "child-second-edited" },
          });
        } catch (error) {
          mcpError = error;
        }
      }
      return { responseText: "ok:" + prompt.prompt };
    };
    try {
      await ensureMcpStorageInitialized(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ prompt: "child-first" }, { prompt: "child-second" }],
            },
          },
          { prompt: "root-after" },
        ],
      });
      parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      assert.ifError(mcpError);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(sent, [
        "child-first",
        "child-second-edited",
        "child-appended",
        "root-after",
      ]);
      // Committed in the root's wrapper, and kept through the root's own
      // runtime flushes while it ran.
      const root = await readRunFileAt(workspace, parentRootOf(parent));
      const body = wrapperBodyItems(root.steps?.[0]);
      assert.deepStrictEqual(
        body.map((step) => step.prompt),
        ["child-first", "child-second-edited", "child-appended"]
      );
      const ids = body.map((step) => step._runtime?.stepId);
      assert.deepStrictEqual(ids.slice(0, 2), ["p1", "p2"]);
      assert.ok(ids[2] && !ids.slice(0, 2).includes(ids[2]), String(ids[2]));
      assert.strictEqual(
        (root.steps?.[1] as { prompt?: string }).prompt,
        "root-after"
      );
      const copy = await readRunFileAt(
        workspace,
        recordedChildAddress(parent, 0)
      );
      assert.deepStrictEqual(
        copy.steps?.map((step) => step._runtime?.stepId),
        ids
      );
    } finally {
      nudges.dispose();
      restoreEnvironmentValues(environment);
      await disposeAll(instances, workspace);
    }
  });

  test("a parent's MCP descendant append, edit, remove and reorder commit to its root's wrapper and the live child runs them", async () => {
    const environment = {
      CTRLYOKE_WORKING_FILE: process.env.CTRLYOKE_WORKING_FILE,
      CTRLYOKE_EXECUTION_ROOT: process.env.CTRLYOKE_EXECUTION_ROOT,
    };
    const workspace = makeTempDir("ctrlyoke-child-transaction-mcp-");
    const integration = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        integration,
        () => new MockHarnessIntegration(undefined, false)
      )
    );
    const nudges = nudgeOnCommit(instances);
    let parent: WorkflowInstance | undefined;
    let mcpError: unknown;
    const sent: string[] = [];
    integration.onSend = async (prompt) => {
      sent.push(prompt.prompt);
      if (prompt.prompt === "child-first") {
        try {
          // The child's own agent, attached to the child's run file.
          const address = recordedChildAddress(parent!, 0);
          process.env.CTRLYOKE_WORKING_FILE = runAddressFilePath(
            workspace,
            rootOf(address)
          );
          process.env.CTRLYOKE_EXECUTION_ROOT = workspace;
          const server = new CtrlYokeMCPServer({ workspaceRoot: workspace });
          const run = {
            workflowKey: address.workflowKey,
            runRef: address.runRef,
            child: address.child
              .map((entry) => `${entry.segment}#${entry.attempt}`)
              .join("/"),
          };
          await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            run,
            position: "end",
            steps: [{ prompt: "child-appended" }, { prompt: "discard" }],
          });
          await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
            run,
            index: 1,
            updates: { prompt: "child-second-edited" },
          });
          await server.invokeTool(MCP_REMOVE_STEP_TOOL_NAME, { run, index: 3 });
          await server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
            run,
            indices: [1, 2],
          });
          await assert.rejects(
            server.invokeTool(MCP_REMOVE_STEP_TOOL_NAME, {
              run: { ...run, workflowKey: "another-lineage" },
              index: 1,
            }),
            /must be this workflow or a descendant/
          );
        } catch (error) {
          mcpError = error;
        }
      }
      return { responseText: "ok:" + prompt.prompt };
    };
    try {
      await ensureMcpStorageInitialized(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ prompt: "child-first" }, { prompt: "child-second" }],
            },
          },
          { prompt: "root-after" },
        ],
      });
      parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      assert.ifError(mcpError);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(sent, [
        "child-first",
        "child-second-edited",
        "child-appended",
        "root-after",
      ]);
      // Committed in the root's wrapper, and kept through the root's own
      // runtime flushes while it ran.
      const root = await readRunFileAt(workspace, parentRootOf(parent));
      const body = wrapperBodyItems(root.steps?.[0]);
      assert.deepStrictEqual(
        body.map((step) => step.prompt),
        ["child-first", "child-second-edited", "child-appended"]
      );
      const ids = body.map((step) => step._runtime?.stepId);
      assert.deepStrictEqual(ids.slice(0, 2), ["p1", "p2"]);
      assert.ok(ids[2] && !ids.slice(0, 2).includes(ids[2]), String(ids[2]));
      assert.strictEqual(
        (root.steps?.[1] as { prompt?: string }).prompt,
        "root-after"
      );
      const copy = await readRunFileAt(
        workspace,
        recordedChildAddress(parent, 0)
      );
      assert.deepStrictEqual(
        copy.steps?.map((step) => step._runtime?.stepId),
        ids
      );
    } finally {
      nudges.dispose();
      restoreEnvironmentValues(environment);
      await disposeAll(instances, workspace);
    }
  });

  test("a running joined child's append and edit land in the root's wrapper while both run, and a sibling step is untouched", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-running-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const nudges = nudgeOnCommit(instances);
    try {
      const { parent, execution, address, child } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("second.txt") },
                ],
              },
            },
            { type: "script", script: touchScript("sibling.txt") },
          ],
        }
      );
      const rootAddress = rootOf(address);
      const siblingBefore = (await readRunFileAt(workspace, rootAddress))
        .steps?.[1];
      const before = await readRunFileAt(workspace, address);
      const own = address;

      // A concurrent runtime flush of the live child, and a top-level append
      // to the running root, contend for the same locks.
      const [appended] = await Promise.all([
        RunContinuationService.appendStepsToRun(
          workspace,
          own,
          [{ type: "script", script: touchScript("appended.txt") }],
          before.definitionRevision ?? 1,
          100,
          undefined,
          true
        ),
        child.promptQueue.updateWorkingFile(),
        child.promptQueue.updateWorkingFile(),
      ]);
      const edited = await RunContinuationService.editStepAtRun(
        workspace,
        address,
        1,
        { updates: { script: touchScript("edited.txt") } },
        appended.definitionRevision,
        undefined,
        true
      );
      assert.strictEqual(
        edited.definitionRevision,
        appended.definitionRevision + 1
      );

      const root = await readRunFileAt(workspace, rootAddress);
      assert.deepStrictEqual(scriptsOf(wrapperBodyItems(root.steps?.[0])), [
        startFinishScript("sentinel"),
        touchScript("edited.txt"),
        touchScript("appended.txt"),
      ]);
      assert.deepStrictEqual(root.steps?.[1], siblingBefore);
      // The live child adopted both, keeping its running step's runtime.
      const live = child.promptQueue.getState();
      assert.deepStrictEqual(scriptsOf(live.steps), [
        startFinishScript("sentinel"),
        touchScript("edited.txt"),
        touchScript("appended.txt"),
      ]);
      assert.ok(live.steps[0]._runtime?.startedAt);
      assert.strictEqual(live.steps[0]._runtime?.stepId, "p1");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      for (const file of ["edited.txt", "appended.txt", "sibling.txt"])
        await fs.access(path.join(workspace, file));
      await assert.rejects(fs.access(path.join(workspace, "second.txt")));
      assert.deepStrictEqual(
        scriptsOf(
          wrapperBodyItems(
            (await readRunFileAt(workspace, rootAddress)).steps?.[0]
          )
        ),
        [
          startFinishScript("sentinel"),
          touchScript("edited.txt"),
          touchScript("appended.txt"),
        ],
        "the root's runtime flushes kept the committed body"
      );
    } finally {
      nudges.dispose();
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a top-level append to the running root and a child transaction contend without deadlock and both land", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-contend-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                ],
              },
            },
          ],
        }
      );
      const rootAddress = rootOf(address);
      const rootRevision =
        (await readRunFileAt(workspace, rootAddress)).definitionRevision ?? 1;
      const childRevision =
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1;
      assert.strictEqual(
        childRevision,
        rootRevision,
        "the child's derived copy carries the joined (root) revision"
      );
      const [childAppend, rootAppend] = await Promise.allSettled([
        RunContinuationService.appendStepsToRun(
          workspace,
          address,
          [{ type: "script", script: touchScript("child-tail.txt") }],
          childRevision,
          100,
          undefined,
          true
        ),
        RunContinuationService.appendStepsToRun(
          workspace,
          rootAddress,
          [{ type: "script", script: touchScript("root-tail.txt") }],
          rootRevision,
          100,
          undefined,
          true
        ),
      ]);
      // From 15d the child's revision is its root's, so two writers holding
      // the same base contend for one revision: exactly one lands, and the
      // other is refused as a revision conflict, never merged wrongly.
      assert.strictEqual(
        [childAppend, rootAppend].filter(
          (result) => result.status === "fulfilled"
        ).length,
        1,
        JSON.stringify([childAppend, rootAppend])
      );
      for (const result of [childAppend, rootAppend])
        if (result.status === "rejected")
          assert.match(String(result.reason), /revision/i);
      const root = await readRunFileAt(workspace, rootAddress);
      assert.deepStrictEqual(
        scriptsOf(wrapperBodyItems(root.steps?.[0])),
        childAppend.status === "fulfilled"
          ? [startFinishScript("sentinel"), touchScript("child-tail.txt")]
          : [startFinishScript("sentinel")]
      );
      assert.strictEqual(
        root.steps?.length,
        rootAppend.status === "fulfilled" ? 2 : 1
      );

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a running joined child refuses a change to its executed step, a stale revision and a newer run.json, writing nothing", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-refuse-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("second.txt") },
                ],
              },
            },
          ],
        }
      );
      const rootAddress = rootOf(address);
      const revision =
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1;
      const rootBefore = await runFileAndManifestBytes(workspace, rootAddress);
      const childBefore = await childFileBytes(workspace, address);

      await assert.rejects(
        RunContinuationService.editStepAtRun(
          workspace,
          address,
          0,
          { updates: { script: touchScript("rewritten.txt") } },
          revision,
          undefined,
          true
        ),
        /already (started|run)/
      );
      await assert.rejects(
        RunContinuationService.appendStepsToRun(
          workspace,
          address,
          [{ type: "script", script: touchScript("stale.txt") }],
          revision + 5,
          100,
          undefined,
          true
        ),
        /revision/i
      );
      assert.deepStrictEqual(
        await runFileAndManifestBytes(workspace, rootAddress),
        rootBefore
      );
      assert.deepStrictEqual(
        await childFileBytes(workspace, address),
        childBefore
      );

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );

      // A run.json written by a newer ctrlyoke is read-only.
      const statePath = WorkflowPaths.childRunStatePath(workspace, address);
      const stateBytes = await fs.readFile(statePath, "utf8");
      await fs.writeFile(
        statePath,
        JSON.stringify({ ...JSON.parse(stateBytes), schemaVersion: 999 })
      );
      const settled = await runFileAndManifestBytes(workspace, rootAddress);
      const childSettled = await childFileBytes(workspace, address);
      try {
        await assert.rejects(
          RunContinuationService.appendStepsToRun(
            workspace,
            address,
            [{ type: "script", script: touchScript("newer.txt") }],
            (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
            100,
            undefined,
            true
          ),
          /newer/i
        );
        assert.deepStrictEqual(
          await runFileAndManifestBytes(workspace, rootAddress),
          settled
        );
        assert.deepStrictEqual(
          await childFileBytes(workspace, address),
          childSettled
        );
      } finally {
        await fs.writeFile(statePath, stateBytes);
      }
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a file parallelWithCurrent promotion records its snapshot and completes beside a running step", async () => {
    const workspace = makeTempDir("ctrlyoke-file-promotion-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "lane.ctrlyoke.json"), {
        steps: [{ type: "script", script: touchScript("lane.txt") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "script", script: startFinishScript("sentinel") }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const address = parentRootOf(parent);
      const joined =
        await RunContinuationService.appendStepsToActiveParallelGroup(
          workspace,
          address,
          [{ type: STEP_TYPES.WORKFLOW, workflow: "lane.ctrlyoke.json" }],
          (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
          100,
          undefined,
          QUEUE_POSITION.PARALLEL_WITH_CURRENT,
          6,
          workspace
        );
      assert.strictEqual(joined.joinedParallelGroup.promoted, true);
      await parent.promptQueue.mergeStepsFromDisk();
      await waitFor(
        "the promoted file member to settle",
        () =>
          parent.promptQueue.getState().steps[1]?._runtime?.completedAt !==
          undefined
      );
      const lane = parent.promptQueue.getState().steps[1];
      assert.strictEqual(lane._runtime?.failureMessage, undefined);
      assert.ok(childRecordOf(lane), "the file member launched");
      const root = await readRunFileAt(workspace, address);
      const wrapper = root.steps?.[1];
      assert.ok(wrapper?.type === STEP_TYPES.WORKFLOW);
      assert.strictEqual(
        wrapper.resolvedWorkflow?.sourcePath,
        path.join(workspace, "lane.ctrlyoke.json")
      );
      await fs.access(path.join(workspace, "lane.txt"));
      // A further disk append joins the already running group, rather than
      // promoting it. It takes the same immediate snapshot path.
      await RunContinuationService.appendStepsToActiveParallelGroup(
        workspace,
        address,
        [{ type: STEP_TYPES.WORKFLOW, workflow: "lane.ctrlyoke.json" }],
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
        100,
        undefined,
        QUEUE_POSITION.PARALLEL_WITH_CURRENT,
        6,
        workspace
      );
      await parent.promptQueue.mergeStepsFromDisk();
      await waitFor(
        "the late file joiner to settle",
        () =>
          parent.promptQueue.getState().steps[2]?._runtime?.completedAt !==
          undefined
      );
      const late = parent.promptQueue.getState().steps[2];
      assert.strictEqual(late._runtime?.failureMessage, undefined);
      assert.ok(childRecordOf(late));
      const lateWrapper = (await readRunFileAt(workspace, address)).steps?.[2];
      assert.ok(lateWrapper?.type === STEP_TYPES.WORKFLOW);
      assert.strictEqual(
        lateWrapper.resolvedWorkflow?.sourcePath,
        path.join(workspace, "lane.ctrlyoke.json")
      );
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a wrapper changed between group preflight and record fails alone while its file sibling launches", async () => {
    const workspace = makeTempDir("ctrlyoke-batch-wrapper-race-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const record = ChildSnapshotRecorder.record;
    let edited = false;
    try {
      for (const name of ["first", "second", "replacement"]) {
        await writeJson(path.join(workspace, `${name}.ctrlyoke.json`), {
          steps: [{ type: "script", script: touchScript(`${name}.txt`) }],
        });
      }
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              { type: STEP_TYPES.WORKFLOW, workflow: "first.ctrlyoke.json" },
              {
                type: STEP_TYPES.WORKFLOW,
                workflow: "second.ctrlyoke.json",
                onFail: "continue",
              },
            ],
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      ChildSnapshotRecorder.record = async (
        stateRoot,
        address,
        entries,
        options
      ) => {
        if (stateRoot === workspace && entries.length === 2 && !edited) {
          edited = true;
          await RunContinuationService.editStepAtRun(
            workspace,
            address,
            1,
            { updates: { workflow: "replacement.ctrlyoke.json" } },
            (await readRunFileAt(workspace, address)).definitionRevision!,
            undefined,
            true,
            workspace
          );
          await parent.promptQueue.mergeStepsFromDisk();
        }
        return record.call(
          ChildSnapshotRecorder,
          stateRoot,
          address,
          entries,
          options
        );
      };
      await parent.executeLoadedPromptFile();
      assert.strictEqual(edited, true);
      const state = parent.promptQueue.getState();
      assert.ok(childRecordOf(state.steps[0]));
      assert.strictEqual(state.steps[0]._runtime?.failureMessage, undefined);
      assert.strictEqual(childRecordOf(state.steps[1]), undefined);
      assert.match(
        state.steps[1]._runtime?.failureMessage ?? "",
        /changed since/
      );
      assert.strictEqual(state.status, EXECUTION_STATES.COMPLETED);
      await fs.access(path.join(workspace, "first.txt"));
      await assert.rejects(fs.access(path.join(workspace, "replacement.txt")), {
        code: "ENOENT",
      });
      const root = await readRunFileAt(workspace, parentRootOf(parent));
      const first = root.steps?.[0];
      const second = root.steps?.[1];
      assert.ok(first?.type === STEP_TYPES.WORKFLOW && first.resolvedWorkflow);
      assert.ok(second?.type === STEP_TYPES.WORKFLOW);
      assert.strictEqual(second.resolvedWorkflow, undefined);
    } finally {
      ChildSnapshotRecorder.record = record;
      await disposeAll(instances, workspace);
    }
  });

  test("parallelWithCurrent in a running joined child promotes its running step and keeps its id, runtime and results", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-promote-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const nudges = nudgeOnCommit(instances);
    try {
      const { parent, execution, address, child } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("after.txt") },
                ],
              },
            },
          ],
        }
      );
      const before = await readRunFileAt(workspace, address);
      const runningBefore = before.steps?.[0]?._runtime;
      assert.ok(runningBefore?.startedAt, "step 1 of the child is running");

      const joined =
        await RunContinuationService.appendStepsToActiveParallelGroup(
          workspace,
          address,
          [{ type: "script", script: touchScript("lane.txt") }],
          before.definitionRevision ?? 1,
          100
        );
      assert.strictEqual(joined.joinedParallelGroup.promoted, true);
      const groupId = joined.joinedParallelGroup.id;

      const copy = await readRunFileAt(workspace, address);
      assert.strictEqual(copy.steps?.[0]?._runtime?.stepId, "p1");
      assert.strictEqual(
        copy.steps?.[0]?._runtime?.startedAt,
        runningBefore.startedAt
      );
      assert.strictEqual(copy._runtime?.activeParallelGroup?.groupId, groupId);
      assert.deepStrictEqual(
        copy.parallelGroups?.map((group) => [
          group.id,
          group.startIndex,
          group.endIndex,
        ]),
        [[groupId, 0, 1]]
      );
      // The root's wrapper holds the group under the same id.
      const root = await readRunFileAt(workspace, rootOf(address));
      const [group, after] = wrapperBodyItems(root.steps?.[0]);
      assert.strictEqual(group._runtime?.groupId, groupId);
      assert.deepStrictEqual(scriptsOf(group.parallel), [
        startFinishScript("sentinel"),
        touchScript("lane.txt"),
      ]);
      assert.strictEqual(after.script, touchScript("after.txt"));
      // run.json mirrors the promotion's runtime.
      const state = JSON.parse(
        await fs.readFile(
          WorkflowPaths.childRunStatePath(workspace, address),
          "utf8"
        )
      );
      assert.strictEqual(state.runtime?.activeParallelGroup?.groupId, groupId);
      // The live child kept its running step and its results.
      const live = child.promptQueue.getState();
      assert.strictEqual(live.steps[0]._runtime?.stepId, "p1");
      assert.strictEqual(
        live.steps[0]._runtime?.startedAt,
        runningBefore.startedAt
      );
      assert.ok(live.steps[0]._runtime?.startedAt);

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      for (const file of ["lane.txt", "after.txt"])
        await fs.access(path.join(workspace, file));
    } finally {
      nudges.dispose();
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  for (const fileChild of [false, true]) {
    test(`a final-step ${fileChild ? "file" : "inline"} child's own append runs again in pass 2`, async () => {
      const workspace = makeTempDir("ctrlyoke-child-transaction-final-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      const nudges = nudgeOnCommit(instances);
      const appendTail = `node -e "require('fs').appendFileSync('final-tail.txt','x')"`;
      try {
        const body = {
          steps: [{ type: "script", script: startFinishScript("sentinel") }],
        };
        await writeJson(
          path.join(workspace, "final-child.ctrlyoke.json"),
          body
        );
        const { parent, execution, address } = await startHeldInlineChild(
          workspace,
          createInstance,
          instances,
          {
            steps: [{ type: "script", script: touchScript("queue.txt") }],
            finalStep: {
              type: "workflow",
              workflow: fileChild ? "final-child.ctrlyoke.json" : body,
            },
          },
          "final"
        );
        await RunContinuationService.appendStepsToRun(
          workspace,
          address,
          [{ type: "script", script: appendTail }],
          (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
          100,
          undefined,
          true
        );
        await updateChildFinalStep(
          workspace,
          address,
          {
            type: "script",
            script: `node -e "require('fs').appendFileSync('edited-final.txt','x')"`,
          },
          undefined,
          (await ChildRunStore.readRunFile(workspace, address))
            .definitionRevision!
        );
        const expected = [startFinishScript("sentinel"), appendTail];
        const committed = await readRunFileAt(workspace, rootOf(address));
        assert.deepStrictEqual(
          scriptsOf(wrapperBodyItems(committed.finalStep)),
          expected
        );
        // Queue work appended to the root during pass 1 makes the final step
        // run a second pass, launched from the root's committed wrapper.
        await RunContinuationService.appendStepsToRun(
          workspace,
          rootOf(address),
          [{ type: "script", script: touchScript("queue-extra.txt") }],
          committed.definitionRevision ?? 1,
          100,
          undefined,
          true
        );

        if (fileChild)
          await writeJson(path.join(workspace, "final-child.ctrlyoke.json"), {
            steps: [
              { type: "script", script: touchScript("changed-source.txt") },
            ],
          });
        await fs.writeFile(path.join(workspace, "sentinel"), "go");
        await execution;
        assert.strictEqual(
          parent.promptQueue.getState().status,
          EXECUTION_STATES.COMPLETED,
          JSON.stringify(parent.promptQueue.getState().results)
        );
        await fs.access(path.join(workspace, "queue-extra.txt"));
        await assert.rejects(
          fs.access(path.join(workspace, "changed-source.txt")),
          { code: "ENOENT" }
        );
        assert.strictEqual(
          await fs.readFile(path.join(workspace, "edited-final.txt"), "utf8"),
          "xx",
          "the edited child final step applies to the next parent pass"
        );
        assert.strictEqual(
          parent.promptQueue.getFinalStepRuntime()?.loopCount,
          1,
          "the final step ran a second pass"
        );
        // Pass 1 ran the appended step in the live child and pass 2 ran it
        // again from the committed wrapper (Q5, §7.4).
        assert.strictEqual(
          await fs.readFile(path.join(workspace, "final-tail.txt"), "utf8"),
          "xx"
        );
        assert.strictEqual(
          (await fs.readFile(path.join(workspace, "marker"), "utf8"))
            .split("\n")
            .filter((line) => line === "start").length,
          2
        );
        assert.deepStrictEqual(
          scriptsOf(
            wrapperBodyItems(
              (await readRunFileAt(workspace, rootOf(address))).finalStep
            )
          ),
          expected
        );
        assert.deepStrictEqual(
          scriptsOf(
            wrapperBodyItems(parent.promptQueue.getWorkflowFile().finalStep)
          ),
          expected
        );
      } finally {
        nudges.dispose();
        await fs
          .writeFile(path.join(workspace, "sentinel"), "go")
          .catch(() => {});
        await disposeAll(instances, workspace);
      }
    });
  }

  test("a stopped joined child's append commits with its parent idle and runs when the parent continues", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-idle-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                ],
              },
            },
          ],
        }
      );
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      const rootAddress = rootOf(address);
      const rootRevision =
        (await readRunFileAt(workspace, rootAddress)).definitionRevision ?? 1;

      await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [{ type: "script", script: touchScript("idle-tail.txt") }],
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
        100
      );
      const root = await readRunFileAt(workspace, rootAddress);
      assert.strictEqual(root.definitionRevision, rootRevision + 1);
      assert.deepStrictEqual(scriptsOf(wrapperBodyItems(root.steps?.[0])), [
        startFinishScript("sentinel"),
        touchScript("idle-tail.txt"),
      ]);

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      // The parent adopts the committed definition before it continues.
      await parent.adoptDiskDefinition();
      const state = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        state.definitionRevision
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      // The same attempt was reattached and ran the committed step.
      assert.deepStrictEqual(recordedChildAddress(parent, 0), address);
      await fs.access(path.join(workspace, "idle-tail.txt"));
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  /** The bytes of a joined child's derived copy and its `run.json`. */
  async function childFileBytes(
    workspace: string,
    address: ChildRunAddress
  ): Promise<string[]> {
    return Promise.all([
      fs.readFile(WorkflowPaths.childRunStatePath(workspace, address), "utf8"),
    ]);
  }

  /** The definition revisions a run's timeline has committed, in order. */
  async function committedTimelineRevisions(
    workspace: string,
    address: RunAddress
  ): Promise<number[]> {
    const events = await new TimelineRecorder().readEvents(
      WorkflowPaths.runAddressEventsPath(workspace, address)
    );
    return events.flatMap((event) =>
      event.eventType === TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
        ? [event.payload.definitionRevision]
        : []
    );
  }

  /** A joined child's `run.json`. */
  async function readChildRunState(
    workspace: string,
    address: ChildRunAddress
  ): Promise<{ timelineRevision?: number; definitionHash?: string }> {
    return JSON.parse(
      await fs.readFile(
        WorkflowPaths.childRunStatePath(workspace, address),
        "utf8"
      )
    );
  }

  test("a running joined child's own remove and reorder land in the root's wrapper and the live child", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-topology-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const nudges = nudgeOnCommit(instances);
    try {
      const { parent, execution, address, child } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("a.txt") },
                  { type: "script", script: touchScript("b.txt") },
                  { type: "script", script: touchScript("c.txt") },
                ],
              },
            },
            { type: "script", script: touchScript("sibling.txt") },
          ],
        }
      );
      const rootAddress = rootOf(address);
      const siblingBefore = (await readRunFileAt(workspace, rootAddress))
        .steps?.[1];
      const timelineBefore = await committedTimelineRevisions(
        workspace,
        address
      );

      const removed = await RunContinuationService.removeStepsAtRun(
        workspace,
        address,
        [1],
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
        undefined,
        true
      );
      const reordered = await RunContinuationService.reorderStepsAtRun(
        workspace,
        address,
        [2, 1],
        removed.definitionRevision,
        undefined,
        undefined,
        true
      );
      assert.strictEqual(
        reordered.definitionRevision,
        removed.definitionRevision + 1
      );
      const expected = [
        startFinishScript("sentinel"),
        touchScript("c.txt"),
        touchScript("b.txt"),
      ];
      const root = await readRunFileAt(workspace, rootAddress);
      assert.strictEqual(root.definitionRevision, reordered.definitionRevision);
      assert.deepStrictEqual(
        scriptsOf(wrapperBodyItems(root.steps?.[0])),
        expected
      );
      assert.deepStrictEqual(root.steps?.[1], siblingBefore);
      const copy = await readRunFileAt(workspace, address);
      assert.deepStrictEqual(scriptsOf(copy.steps), expected);
      assert.strictEqual(copy.definitionRevision, root.definitionRevision);
      // Exactly one child timeline revision per change: the steady state
      // never looks like a lagging child to the transaction.
      const timeline = await committedTimelineRevisions(workspace, address);
      assert.strictEqual(timeline.length, timelineBefore.length + 2);
      assert.strictEqual(
        (await readChildRunState(workspace, address)).timelineRevision,
        timeline.at(-1)
      );
      const live = child.promptQueue.getState();
      assert.deepStrictEqual(scriptsOf(live.steps), expected);
      assert.strictEqual(live.steps[0]._runtime?.stepId, "p1");
      assert.ok(live.steps[0]._runtime?.startedAt);

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      for (const file of ["b.txt", "c.txt", "sibling.txt"])
        await fs.access(path.join(workspace, file));
      await assert.rejects(fs.access(path.join(workspace, "a.txt")));
      assert.deepStrictEqual(
        scriptsOf(
          wrapperBodyItems(
            (await readRunFileAt(workspace, rootAddress)).steps?.[0]
          )
        ),
        expected,
        "the root's runtime flushes kept the committed body"
      );
    } finally {
      nudges.dispose();
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a stopped joined child's remove and reorder commit with its parent idle and run when the parent continues", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-topology-idle-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("a.txt") },
                  { type: "script", script: touchScript("b.txt") },
                  { type: "script", script: touchScript("c.txt") },
                ],
              },
            },
          ],
        }
      );
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      const rootAddress = rootOf(address);
      const rootRevision =
        (await readRunFileAt(workspace, rootAddress)).definitionRevision ?? 1;

      const removed = await RunContinuationService.removeStepsAtRun(
        workspace,
        address,
        [2],
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1
      );
      assert.strictEqual(removed.definitionRevision, rootRevision + 1);
      const copy = await readRunFileAt(workspace, address);
      const order = getReorderableStepIndices(copy).reverse();
      assert.deepStrictEqual(order, [2, 1]);
      await RunContinuationService.reorderStepsAtRun(
        workspace,
        address,
        order,
        removed.definitionRevision
      );
      const expected = [
        startFinishScript("sentinel"),
        touchScript("c.txt"),
        touchScript("a.txt"),
      ];
      const root = await readRunFileAt(workspace, rootAddress);
      assert.strictEqual(root.definitionRevision, rootRevision + 2);
      assert.deepStrictEqual(
        scriptsOf(wrapperBodyItems(root.steps?.[0])),
        expected
      );
      assert.deepStrictEqual(
        scriptsOf((await readRunFileAt(workspace, address)).steps),
        expected
      );

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await parent.adoptDiskDefinition();
      const state = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        state.definitionRevision
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(recordedChildAddress(parent, 0), address);
      for (const file of ["a.txt", "c.txt"])
        await fs.access(path.join(workspace, file));
      await assert.rejects(fs.access(path.join(workspace, "b.txt")));
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a joined child's own MCP remove_step and reorder_steps commit to its root's wrapper and the live child runs them", async () => {
    const environment = {
      CTRLYOKE_WORKING_FILE: process.env.CTRLYOKE_WORKING_FILE,
      CTRLYOKE_EXECUTION_ROOT: process.env.CTRLYOKE_EXECUTION_ROOT,
    };
    const workspace = makeTempDir("ctrlyoke-child-transaction-mcp-topology-");
    const integration = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        integration,
        () => new MockHarnessIntegration(undefined, false)
      )
    );
    const nudges = nudgeOnCommit(instances);
    let parent: WorkflowInstance | undefined;
    let mcpError: unknown;
    const sent: string[] = [];
    integration.onSend = async (prompt) => {
      sent.push(prompt.prompt);
      if (prompt.prompt === "child-first") {
        try {
          const address = recordedChildAddress(parent!, 0);
          process.env.CTRLYOKE_WORKING_FILE = WorkflowPaths.childRunStatePath(
            workspace,
            address
          );
          process.env.CTRLYOKE_EXECUTION_ROOT = workspace;
          const server = new CtrlYokeMCPServer({ workspaceRoot: workspace });
          await server.invokeTool(MCP_REMOVE_STEP_TOOL_NAME, { index: 1 });
          await server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
            indices: [2, 1],
          });
        } catch (error) {
          mcpError = error;
        }
      }
      return { responseText: "ok:" + prompt.prompt };
    };
    try {
      await ensureMcpStorageInitialized(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                { prompt: "child-first" },
                { prompt: "child-second" },
                { prompt: "child-third" },
                { prompt: "child-fourth" },
              ],
            },
          },
          { prompt: "root-after" },
        ],
      });
      parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      assert.ifError(mcpError);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(sent, [
        "child-first",
        "child-fourth",
        "child-third",
        "root-after",
      ]);
      const root = await readRunFileAt(workspace, parentRootOf(parent));
      const body = wrapperBodyItems(root.steps?.[0]);
      assert.deepStrictEqual(
        body.map((step) => step.prompt),
        ["child-first", "child-fourth", "child-third"]
      );
      assert.deepStrictEqual(
        body.map((step) => step._runtime?.stepId),
        ["p1", "p4", "p3"]
      );
      const copy = await readRunFileAt(
        workspace,
        recordedChildAddress(parent, 0)
      );
      assert.deepStrictEqual(
        copy.steps?.map((step) => step._runtime?.stepId),
        ["p1", "p4", "p3"]
      );
    } finally {
      nudges.dispose();
      restoreEnvironmentValues(environment);
      await disposeAll(instances, workspace);
    }
  });

  test("a running joined child refuses a reorder that moves a running group's member or splits a pending group, as a top-level run does, writing nothing", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-group-reorder-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const nudges = nudgeOnCommit(instances);
    try {
      const { parent, execution, address, child } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  {
                    parallel: [
                      { type: "script", script: startFinishScript("sentinel") },
                      { type: "script", script: touchScript("lane.txt") },
                    ],
                  },
                  {
                    parallel: [
                      { type: "script", script: touchScript("p1.txt") },
                      { type: "script", script: touchScript("p2.txt") },
                    ],
                  },
                  { type: "script", script: touchScript("tail.txt") },
                ],
              },
            },
          ],
        }
      );
      const rootAddress = rootOf(address);
      // Let the quick lane settle in both of the child's files (the derived
      // copy and `run.json` are written separately), so no runtime flush
      // races the byte checks.
      const laneSettledInState = async (stepId: string | undefined) => {
        if (!stepId) return false;
        const state = JSON.parse(
          await fs.readFile(
            WorkflowPaths.childRunStatePath(workspace, address),
            "utf8"
          )
        ) as { stepRuntime?: Record<string, { terminalStatus?: string }> };
        return Boolean(state.stepRuntime?.[stepId]?.terminalStatus);
      };
      const deadline = Date.now() + 10000;
      let copy = await readRunFileAt(workspace, address);
      while (
        !copy.steps?.[1]?._runtime?.terminalStatus ||
        !(await laneSettledInState(copy.steps[1]._runtime.stepId))
      ) {
        assert.ok(Date.now() < deadline, "the quick lane settled");
        await new Promise((resolve) => setTimeout(resolve, 20));
        copy = await readRunFileAt(workspace, address);
      }
      const revision = copy.definitionRevision ?? 1;
      const [running, pending] = copy.parallelGroups ?? [];
      assert.deepStrictEqual(
        [running?.startIndex, running?.endIndex],
        [0, 1],
        JSON.stringify(copy.parallelGroups)
      );
      assert.deepStrictEqual([pending?.startIndex, pending?.endIndex], [2, 3]);
      const rootBefore = await runFileAndManifestBytes(workspace, rootAddress);
      const childBefore = await childFileBytes(workspace, address);
      const reorder = (order: number[]) =>
        RunContinuationService.reorderStepsAtRun(
          workspace,
          address,
          order,
          revision,
          undefined,
          undefined,
          true
        );

      // The running group's started member cannot move.
      await assert.rejects(reorder([2, 1, 3, 4]), /started/i);
      await assert.rejects(reorder([4, 0, 1, 2, 3]), /started/i);
      // An order-only reorder that splits the pending group is refused with
      // the top-level message.
      await assert.rejects(
        reorder([2, 4, 3]),
        new RegExp(`parallel group ${pending!.id} .*indices 2, 3`, "i")
      );
      assert.deepStrictEqual(
        await runFileAndManifestBytes(workspace, rootAddress),
        rootBefore
      );
      assert.deepStrictEqual(
        await childFileBytes(workspace, address),
        childBefore
      );

      // A whole-group move around the running group lands.
      await reorder([4, 2, 3]);
      const expected = [
        touchScript("tail.txt"),
        touchScript("p1.txt"),
        touchScript("p2.txt"),
      ];
      const body = wrapperBodyItems(
        (await readRunFileAt(workspace, rootAddress)).steps?.[0]
      );
      assert.strictEqual(body[1]?.script, expected[0]);
      assert.deepStrictEqual(scriptsOf(body[2]?.parallel), expected.slice(1));
      assert.strictEqual(body[0]?._runtime?.groupId, running!.id);
      assert.strictEqual(body[2]?._runtime?.groupId, pending!.id);
      assert.deepStrictEqual(
        scriptsOf(child.promptQueue.getState().steps).slice(2),
        expected
      );

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      for (const file of ["lane.txt", "p1.txt", "p2.txt", "tail.txt"])
        await fs.access(path.join(workspace, file));
    } finally {
      nudges.dispose();
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a child transaction whose run.json write fails after the root commit is recovered by the next change and by the child's next load", async () => {
    const workspace = makeTempDir("ctrlyoke-child-transaction-recover-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const originalWrite = ChildRunStore.writeState;
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("a.txt") },
                  { type: "script", script: touchScript("b.txt") },
                  { type: "script", script: touchScript("c.txt") },
                  { type: "script", script: touchScript("d.txt") },
                ],
              },
            },
          ],
        }
      );
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      const rootAddress = rootOf(address);
      const own = address;
      const statePath = path.resolve(
        WorkflowPaths.childRunStatePath(workspace, address)
      );
      let failCopyWrite = false;
      ChildRunStore.writeState = async (stateRoot, target, state, options) => {
        if (
          failCopyWrite &&
          path.resolve(WorkflowPaths.childRunStatePath(stateRoot, target)) ===
            statePath
        ) {
          failCopyWrite = false;
          throw new Error("injected copy write failure");
        }
        return originalWrite.call(
          ChildRunStore,
          stateRoot,
          target,
          state,
          options
        );
      };
      const revisionOf = async () =>
        (
          await RunContinuationService.validateContinuationTarget(
            workspace,
            own,
            undefined,
            RUN_CONTINUATION_ACTIONS.EDIT,
            true
          )
        ).definitionRevision;
      const rootBody = async () =>
        scriptsOf(
          wrapperBodyItems(
            (await readRunFileAt(workspace, rootAddress)).steps?.[0]
          )
        );

      // 1. The root commits; the child's own files are left behind.
      const childBefore = await childFileBytes(workspace, address);
      const timelineBefore = await committedTimelineRevisions(
        workspace,
        address
      );
      failCopyWrite = true;
      await assert.rejects(
        RunContinuationService.removeStepsAtRun(
          workspace,
          own,
          [1],
          await revisionOf()
        ),
        /committed to the parent run.*injected copy write failure/s
      );
      assert.strictEqual(failCopyWrite, false, "the copy write was attempted");
      const removedA = [
        startFinishScript("sentinel"),
        touchScript("b.txt"),
        touchScript("c.txt"),
        touchScript("d.txt"),
      ];
      assert.deepStrictEqual(await rootBody(), removedA);
      assert.deepStrictEqual(
        await childFileBytes(workspace, address),
        childBefore
      );

      // 2. The next change reads the root's revision, brings the copy,
      // run.json and timeline up to date, and commits on top.
      const rootRevision = (await readRunFileAt(workspace, rootAddress))
        .definitionRevision;
      assert.strictEqual(await revisionOf(), rootRevision);
      const reordered = await RunContinuationService.reorderStepsAtRun(
        workspace,
        own,
        [3, 1, 2],
        rootRevision ?? 1
      );
      const reorderedBody = [
        startFinishScript("sentinel"),
        touchScript("d.txt"),
        touchScript("b.txt"),
        touchScript("c.txt"),
      ];
      assert.deepStrictEqual(await rootBody(), reorderedBody);
      const copy = await readRunFileAt(workspace, address);
      assert.deepStrictEqual(scriptsOf(copy.steps), reorderedBody);
      assert.strictEqual(copy.definitionRevision, reordered.definitionRevision);
      const timeline = await committedTimelineRevisions(workspace, address);
      assert.strictEqual(
        timeline.length,
        timelineBefore.length + 2,
        "the missed revision and the new one"
      );
      assert.strictEqual(
        (await readChildRunState(workspace, address)).timelineRevision,
        timeline.at(-1)
      );

      // 3. Another failed copy write; the child's next load runs the
      // committed definition.
      failCopyWrite = true;
      await assert.rejects(
        RunContinuationService.removeStepsAtRun(
          workspace,
          own,
          [2],
          await revisionOf()
        ),
        /injected copy write failure/
      );
      assert.strictEqual(failCopyWrite, false);
      ChildRunStore.writeState = originalWrite;

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await parent.adoptDiskDefinition();
      const state = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        state.definitionRevision
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(recordedChildAddress(parent, 0), address);
      for (const file of ["c.txt", "d.txt"])
        await fs.access(path.join(workspace, file));
      for (const file of ["a.txt", "b.txt"])
        await assert.rejects(fs.access(path.join(workspace, file)));
      assert.deepStrictEqual(
        scriptsOf((await readRunFileAt(workspace, address)).steps),
        [
          startFinishScript("sentinel"),
          touchScript("d.txt"),
          touchScript("c.txt"),
        ]
      );
    } finally {
      ChildRunStore.writeState = originalWrite;
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  // ── Child runs are published under their parent run (design note §2) ──

  /** The entries of the `children/<segment>/` directory `address` sits in. */
  async function attemptsBeside(
    workspace: string,
    address: ChildRunAddress
  ): Promise<string[]> {
    return (
      await fs.readdir(
        path.dirname(WorkflowPaths.runAddressDir(workspace, address))
      )
    ).sort();
  }

  async function rerunParent(parent: WorkflowInstance): Promise<void> {
    await parent.executeLoadedPromptFile();
    assert.strictEqual(
      parent.promptQueue.getState().status,
      EXECUTION_STATES.COMPLETED,
      JSON.stringify(parent.promptQueue.getState().results)
    );
  }

  /** The parent's own run, as the root its children are published under. */
  function parentRootOf(parent: WorkflowInstance): {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  } {
    const address = parent.getRunAddress();
    assert.ok(address && !address.child, "the parent is a root run");
    return { workflowKey: address.workflowKey, runRef: address.runRef };
  }

  /** The root part of a child address. */
  function rootOf(address: ChildRunAddress): {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  } {
    return { workflowKey: address.workflowKey, runRef: address.runRef };
  }

  /** Run a parent whose step 0 is an inline child to completion; return the child's address. */
  async function runInlineChildToCompletion(
    workspace: string,
    createInstance: () => WorkflowInstance,
    instances: WorkflowInstance[],
    childSteps: readonly unknown[] = [
      { type: "script", script: touchScript("child-done.txt") },
    ]
  ): Promise<{ parent: WorkflowInstance; address: ChildRunAddress }> {
    const parentPath = path.join(workspace, "parent.ctrlyoke.json");
    await writeJson(parentPath, {
      steps: [{ type: "workflow", workflow: { steps: childSteps } }],
    });
    const parent = createInstance();
    instances.push(parent);
    assert.strictEqual(await parent.loadPromptFile(parentPath), true);
    await parent.executeLoadedPromptFile();
    assert.strictEqual(
      parent.promptQueue.getState().status,
      EXECUTION_STATES.COMPLETED
    );
    return { parent, address: recordedChildAddress(parent, 0) };
  }

  for (const fileChild of [false, true]) {
    test(`edits and restores a started ${fileChild ? "file" : "inline"} child's settings in its wrapper`, async () => {
      const workspace = makeTempDir("ctrlyoke-child-settings-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      try {
        const originalBody = {
          steps: [{ type: "script", script: touchScript("child-done.txt") }],
          mcpServers: [],
        };
        const childFile = "child.ctrlyoke.json";
        if (fileChild)
          await writeJson(path.join(workspace, childFile), originalBody);
        const parentPath = path.join(workspace, "parent.ctrlyoke.json");
        await writeJson(parentPath, {
          steps: [
            {
              type: "workflow",
              workflow: fileChild ? childFile : originalBody,
            },
          ],
        });
        const parent = createInstance();
        instances.push(parent);
        assert.strictEqual(await parent.loadPromptFile(parentPath), true);
        await parent.executeLoadedPromptFile();
        assert.strictEqual(
          parent.promptQueue.getState().status,
          EXECUTION_STATES.COMPLETED
        );
        const address = recordedChildAddress(parent, 0);
        const readBody = async () =>
          wrapperBodyOf(
            (await readRunFileAt(workspace, rootOf(address))).steps![0]
          )!.body;
        const bodyBefore = await readBody();
        const queue = new PromptQueue();
        queue.setWorkingFileWorkspaceRoot(workspace);
        const workingFilePath = WorkflowPaths.runStatePath(workspace, address);
        const initial = await ChildRunStore.readJoined(workspace, address);
        const before = initial.workingFile;
        queue.loadPrompts(before, workingFilePath);
        assert.ok(before._runtime?.settingsDefaultedKeys?.includes("harness"));
        assert.ok(before.steps![0]._runtime?.startedAt);
        const patch = {
          harness:
            before.harness === HARNESS_IDS.CODEX_CLI
              ? HARNESS_IDS.CLAUDE_CLI
              : HARNESS_IDS.CODEX_CLI,
          model: "edited-model",
          toolPermissions: { deniedTools: ["Example"] },
          mcpServers: ["ctrlyoke"],
        };
        queue.expectDefinitionRevision(before.definitionRevision);
        const edit = await queue.updateWorkingFileProperties(patch);
        assert.deepStrictEqual(edit?.appliedKeys, Object.keys(patch));
        const authored = (await readBody()) as Record<string, unknown>;
        const rebuilt = await ChildRunStore.readJoined(workspace, address);
        assert.strictEqual(rebuilt.trusted, true);
        for (const key of Object.keys(patch) as Array<keyof typeof patch>) {
          assert.deepStrictEqual(authored[key], patch[key]);
          if (key !== "toolPermissions")
            assert.deepStrictEqual(rebuilt.workingFile[key], patch[key]);
        }
        assert.deepStrictEqual(rebuilt.workingFile.toolPermissions, {
          ...before.toolPermissions,
          ...patch.toolPermissions,
        });
        assert.deepStrictEqual(rebuilt.workingFile.steps, before.steps);
        const revision = before.definitionRevision! + 1;
        assert.strictEqual(rebuilt.workingFile.definitionRevision, revision);
        // The first edit can also record a repair if the child's last
        // runtime flush left its own definition hash lagging the root.
        assert.ok(rebuilt.timelineRevision! > initial.timelineRevision!);
        const manifestPath = WorkflowPaths.runAddressManifestPath(
          workspace,
          address
        );
        const recorder = new TimelineRecorder();
        const manifest = await recorder.readManifest(manifestPath);
        assert.strictEqual(
          manifest.definitionRevision,
          rebuilt.timelineRevision
        );
        const snapshots = (await recorder.readEvents(manifestPath)).filter(
          (event) =>
            event.eventType ===
            TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
        );
        assert.strictEqual(
          snapshots.at(-1)?.payload.definitionRevision,
          rebuilt.timelineRevision
        );
        assert.strictEqual(edit?.workingFile.model, patch.model);
        queue.expectDefinitionRevision(before.definitionRevision);
        await assert.rejects(
          queue.updateWorkingFileProperties({ model: "stale" }),
          /definition revision conflict/i
        );
        for (const [key, value] of Object.entries({
          name: "other name",
          worktree: false,
          trustedExternalRoots: ["../external"],
        })) {
          await assert.rejects(
            queue.updateWorkingFileProperties({ [key]: value }),
            new RegExp(key)
          );
        }
        assert.deepStrictEqual(await readBody(), authored);
        const restore = edit?.previousProperties;
        assert.ok(restore);
        await queue.updateWorkingFileProperties({ model: undefined });
        assert.deepStrictEqual(
          await readBody(),
          authored,
          "omitting allowDeletes keeps the body"
        );
        queue.expectDefinitionRevision(revision);
        await queue.updateWorkingFileProperties(restore, {
          allowDeletes: true,
        });
        assert.deepStrictEqual(await readBody(), bodyBefore);
        const undone = (await ChildRunStore.readJoined(workspace, address))
          .workingFile;
        assert.strictEqual(undone.harness, before.harness);
        assert.strictEqual(undone.model, before.model);
        assert.deepStrictEqual(undone.toolPermissions, before.toolPermissions);
        assert.deepStrictEqual(undone.mcpServers, before.mcpServers);
      } finally {
        await disposeAll(instances, workspace);
      }
    });
  }

  // ── Live adoption of settings edits (editable sub-workflow settings §4.5) ──

  /** A level holding at `sentinel` with one more step pending after it. */
  function heldLevel(own: Record<string, unknown> = {}) {
    return {
      ...own,
      steps: [
        { type: "script", script: startFinishScript("sentinel") },
        { type: "script", script: NOOP_SCRIPT },
      ],
    };
  }

  /** `heldLevel` at `depth` (1 = child, 2 = grandchild) under the root's step 0. */
  function heldTree(
    depth: 1 | 2,
    leafOwn: Record<string, unknown> = {},
    root: Record<string, unknown> = {}
  ): Record<string, unknown> {
    const leaf = heldLevel(leafOwn);
    const body =
      depth === 1 ? leaf : { steps: [{ type: "workflow", workflow: leaf }] };
    return { ...root, steps: [{ type: "workflow", workflow: body }] };
  }

  /** The live instance whose run is `depth` levels below the root. */
  function liveAtDepth(
    instances: readonly WorkflowInstance[],
    depth: number
  ): WorkflowInstance {
    const found = instances.find(
      (instance) => (instance.getRunAddress()?.child?.length ?? 0) === depth
    );
    assert.ok(found, `no live run at depth ${depth}`);
    return found;
  }

  /** What the instance's next pending prompt step would dispatch with. */
  function pendingDispatch(instance: WorkflowInstance) {
    return SettingsPropertyResolver.resolve(
      { prompt: "next" },
      instance.promptQueue.getWorkflowFile()
    );
  }

  async function releaseAndFinish(
    workspace: string,
    parent: WorkflowInstance,
    execution: Promise<void>
  ): Promise<void> {
    await fs.writeFile(path.join(workspace, "sentinel"), "go");
    await execution;
    assert.strictEqual(
      parent.promptQueue.getState().status,
      EXECUTION_STATES.COMPLETED,
      JSON.stringify(parent.promptQueue.getState().results)
    );
  }

  for (const depth of [1, 2] as const) {
    for (const own of [false, true]) {
      const level = depth === 1 ? "child" : "grandchild";
      test(`enabling an MCP server on a running root reaches its ${level}'s pending step${own ? " unless it sets its own" : ""}`, async () => {
        const workspace = makeTempDir("ctrlyoke-live-root-settings-");
        const { createInstance, instances } = makeInstanceFactory(workspace);
        const nudges = nudgeOnCommit(instances);
        try {
          const { parent, execution } = await startHeldInlineChild(
            workspace,
            createInstance,
            instances,
            heldTree(depth, own ? { mcpServers: ["own-server"] } : {})
          );
          const target = liveAtDepth(instances, depth);
          const adopted: string[][] = [];
          target.promptQueue.onDidMergeDiskRootProperties((keys) =>
            adopted.push([...keys])
          );

          const edit = await parent.updateWorkingFileProperties({
            mcpServers: ["playwright"],
          });
          assert.deepStrictEqual(edit?.appliedKeys, ["mcpServers"]);

          const expected = own ? ["own-server"] : ["playwright"];
          assert.deepStrictEqual(
            target.promptQueue.getWorkflowFile().mcpServers,
            expected
          );
          assert.deepStrictEqual(pendingDispatch(target).mcpServers, expected);
          const address = target.getRunAddress() as ChildRunAddress;
          assert.deepStrictEqual(
            (await ChildRunStore.readJoined(workspace, address)).workingFile
              .mcpServers,
            expected,
            "the queue holds what the resolver builds"
          );
          assert.deepStrictEqual(
            adopted,
            own ? [] : [["mcpServers"]],
            "one adopted edit, announced once"
          );
          await releaseAndFinish(workspace, parent, execution);
        } finally {
          nudges.dispose();
          await fs
            .writeFile(path.join(workspace, "sentinel"), "go")
            .catch(() => {});
          await disposeAll(instances, workspace);
        }
      });
    }
  }

  test("an ancestor's harness switch moves an inheriting child's defaulted model, and an explicit child model is kept", async () => {
    for (const explicit of [false, true]) {
      const workspace = makeTempDir("ctrlyoke-live-root-harness-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      const nudges = nudgeOnCommit(instances);
      try {
        const { parent, execution } = await startHeldInlineChild(
          workspace,
          createInstance,
          instances,
          heldTree(2, explicit ? { model: "explicit-model" } : {}, {
            harness: HARNESS_IDS.CLAUDE_CLI,
          })
        );
        const grandchild = liveAtDepth(instances, 2);
        assert.strictEqual(
          grandchild.promptQueue.getWorkflowFile().harness,
          HARNESS_IDS.CLAUDE_CLI
        );

        await parent.updateWorkingFileProperties({
          harness: HARNESS_IDS.CODEX_CLI,
        });

        const live = grandchild.promptQueue.getWorkflowFile();
        assert.strictEqual(live.harness, HARNESS_IDS.CODEX_CLI);
        assert.strictEqual(
          liveAtDepth(instances, 1).promptQueue.getWorkflowFile().harness,
          HARNESS_IDS.CODEX_CLI
        );
        const expectedModel = explicit
          ? "explicit-model"
          : ConfigurationUtils.getModelForHarness(HARNESS_IDS.CODEX_CLI);
        assert.strictEqual(live.model, expectedModel);
        assert.strictEqual(pendingDispatch(grandchild).model, expectedModel);
        assert.strictEqual(
          pendingDispatch(grandchild).harness,
          HARNESS_IDS.CODEX_CLI
        );
        await releaseAndFinish(workspace, parent, execution);
      } finally {
        nudges.dispose();
        await fs
          .writeFile(path.join(workspace, "sentinel"), "go")
          .catch(() => {});
        await disposeAll(instances, workspace);
      }
    }
  });

  test("a running child's own settings edit notifies, reaches its live queue and its running grandchild", async () => {
    const workspace = makeTempDir("ctrlyoke-live-child-settings-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const nudges = nudgeOnCommit(instances);
    const committed: RunAddress[] = [];
    const listener = ChildDefinitionTransaction.onDidCommit(({ address }) => {
      committed.push(address);
    });
    try {
      const { parent, execution } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        heldTree(2)
      );
      const child = liveAtDepth(instances, 1);
      const grandchild = liveAtDepth(instances, 2);
      const childAddress = child.getRunAddress()!;

      await child.updateWorkingFileProperties({ mcpServers: ["edited"] });

      assert.strictEqual(committed.length, 1);
      assert.ok(WorkflowPaths.isSameRunAddress(committed[0], childAddress));
      assert.deepStrictEqual(child.promptQueue.getWorkflowFile().mcpServers, [
        "edited",
      ]);
      assert.deepStrictEqual(pendingDispatch(grandchild).mcpServers, [
        "edited",
      ]);
      assert.notDeepStrictEqual(
        parent.promptQueue.getWorkflowFile().mcpServers,
        ["edited"],
        "the root's own settings are untouched"
      );
      await releaseAndFinish(workspace, parent, execution);
    } finally {
      listener.dispose();
      nudges.dispose();
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a root settings edit written by another process reaches the running root and child through their watchers, once", async () => {
    const workspace = makeTempDir("ctrlyoke-live-external-settings-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        heldTree(1)
      );
      const child = liveAtDepth(instances, 1);
      const adopted = new Map<WorkflowInstance, number>([
        [parent, 0],
        [child, 0],
      ]);
      for (const instance of adopted.keys())
        instance.promptQueue.onDidMergeDiskRootProperties(() =>
          adopted.set(instance, adopted.get(instance)! + 1)
        );

      // Another process's anchored write of the root run file.
      const rootPath = WorkflowPaths.runStatePath(workspace, rootOf(address));
      const rootFile = await readRunFileAt(workspace, rootOf(address));
      // An explicit write unmarks the key's settings default, as every
      // ctrlyoke property writer does, or children would not inherit it.
      await writeRunFileAtomic(rootPath, {
        ...rootFile,
        mcpServers: ["external"],
        definitionRevision: (rootFile.definitionRevision ?? 1) + 1,
        _runtime: {
          ...rootFile._runtime!,
          settingsDefaultedKeys: (
            rootFile._runtime?.settingsDefaultedKeys ?? []
          ).filter((key) => key !== "mcpServers"),
        },
      });
      // The watcher path (the root's own file, the child's companion).
      for (let round = 0; round < 2; round++) {
        await parent.adoptDiskDefinition();
        await child.adoptDiskDefinition();
      }

      for (const instance of [parent, child]) {
        assert.deepStrictEqual(
          instance.promptQueue.getWorkflowFile().mcpServers,
          ["external"],
          instance === parent ? "root" : "child"
        );
        assert.deepStrictEqual(pendingDispatch(instance).mcpServers, [
          "external",
        ]);
        assert.strictEqual(adopted.get(instance), 1);
      }
      await releaseAndFinish(workspace, parent, execution);
      assert.deepStrictEqual(
        (await readRunFileAt(workspace, rootOf(address))).mcpServers,
        ["external"],
        "the root's later writes keep the adopted edit"
      );
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("an ancestor's harness switch moves an inheriting child's defaulted additionalArgs, and explicit ones are kept", async () => {
    const argsOf = (value: string) =>
      Object.fromEntries(
        Object.values(HARNESS_IDS).map(
          (harness) => [harness, `${value}-${harness}`] as const
        )
      );
    for (const explicit of [false, true]) {
      const workspace = makeTempDir("ctrlyoke-live-root-args-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      const nudges = nudgeOnCommit(instances);
      configService.setCliOverlay({
        defaults: { additionalArgs: argsOf("--args") },
      });
      try {
        const { parent, execution } = await startHeldInlineChild(
          workspace,
          createInstance,
          instances,
          heldTree(2, explicit ? { additionalArgs: "--explicit" } : {}, {
            harness: HARNESS_IDS.CLAUDE_CLI,
          })
        );
        const grandchild = liveAtDepth(instances, 2);
        assert.strictEqual(
          pendingDispatch(grandchild).additionalArgs,
          explicit ? "--explicit" : `--args-${HARNESS_IDS.CLAUDE_CLI}`
        );

        await parent.updateWorkingFileProperties({
          harness: HARNESS_IDS.CODEX_CLI,
        });

        const expected = explicit
          ? "--explicit"
          : `--args-${HARNESS_IDS.CODEX_CLI}`;
        assert.strictEqual(
          grandchild.promptQueue.getWorkflowFile().additionalArgs,
          expected
        );
        assert.strictEqual(
          pendingDispatch(grandchild).additionalArgs,
          expected
        );
        await releaseAndFinish(workspace, parent, execution);
      } finally {
        configService.setCliOverlay({});
        nudges.dispose();
        await fs
          .writeFile(path.join(workspace, "sentinel"), "go")
          .catch(() => {});
        await disposeAll(instances, workspace);
      }
    }
  });

  test("a child settings edit written by another process reaches the child's live queue and its running grandchild", async () => {
    const workspace = makeTempDir("ctrlyoke-live-external-child-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        heldTree(2)
      );
      const child = liveAtDepth(instances, 1);
      const grandchild = liveAtDepth(instances, 2);
      const adopted = new Map<WorkflowInstance, number>([
        [child, 0],
        [grandchild, 0],
      ]);
      for (const instance of adopted.keys())
        instance.promptQueue.onDidMergeDiskRootProperties(() =>
          adopted.set(instance, adopted.get(instance)! + 1)
        );

      // Another process's anchored write of the child's wrapper body.
      const rootPath = WorkflowPaths.runStatePath(workspace, rootOf(address));
      const rootFile = await readRunFileAt(workspace, rootOf(address));
      const wrapper = rootFile.steps![0] as SubWorkflowStep & {
        workflow: Record<string, unknown>;
      };
      await writeRunFileAtomic(rootPath, {
        ...rootFile,
        steps: [
          {
            ...wrapper,
            workflow: {
              ...(wrapper.workflow as Record<string, unknown>),
              model: "external",
            },
          } as SubWorkflowStep,
        ],
        definitionRevision: (rootFile.definitionRevision ?? 1) + 1,
      });
      for (let round = 0; round < 2; round++) {
        await child.adoptDiskDefinition();
        await grandchild.adoptDiskDefinition();
      }

      for (const instance of [child, grandchild]) {
        assert.strictEqual(
          instance.promptQueue.getWorkflowFile().model,
          "external",
          instance === child ? "child" : "grandchild"
        );
        assert.strictEqual(pendingDispatch(instance).model, "external");
        assert.strictEqual(adopted.get(instance), 1);
      }
      assert.notStrictEqual(
        parent.promptQueue.getWorkflowFile().model,
        "external",
        "the root's own settings are untouched"
      );
      await releaseAndFinish(workspace, parent, execution);
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a working file created after the global settings changed captures the new settings in its snapshot", async () => {
    expectNoJoinedChildren("it only loads working files");
    const workspace = makeTempDir("ctrlyoke-snapshot-new-draft-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const modelsOf = (model: string) =>
      Object.fromEntries(
        Object.values(HARNESS_IDS).map((harness) => [harness, model] as const)
      );
    const snapshotModelOf = async (instance: WorkflowInstance) => {
      const workingFilePath = instance.promptQueue.getState().workingFilePath;
      assert.ok(workingFilePath, "the loaded workflow has a working file");
      const stored = JSON.parse(
        await fs.readFile(workingFilePath, "utf8")
      ) as WorkingFile;
      const snapshot = stored._runtime?.settingsSnapshot;
      assert.ok(snapshot, "the working file holds a settings snapshot");
      return snapshot.modelByHarness[HARNESS_IDS.CLAUDE_CLI];
    };
    const loadedSnapshotModel = async (name: string) => {
      const file = path.join(workspace, `${name}.ctrlyoke.json`);
      await writeJson(file, {
        name,
        steps: [{ type: "script", script: NOOP_SCRIPT }],
      });
      const instance = createInstance();
      instances.push(instance);
      assert.strictEqual(await instance.loadPromptFile(file), true);
      return snapshotModelOf(instance);
    };
    try {
      configService.setCliOverlay({
        defaults: { models: modelsOf("model-a") },
      });
      assert.strictEqual(await loadedSnapshotModel("first"), "model-a");
      configService.setCliOverlay({
        defaults: { models: modelsOf("model-b") },
      });
      assert.strictEqual(await loadedSnapshotModel("second"), "model-b");
      assert.strictEqual(
        await snapshotModelOf(instances[0]),
        "model-a",
        "the first working file keeps the settings it started with"
      );
    } finally {
      configService.setCliOverlay({});
      await disposeAll(instances, workspace);
    }
  });

  /** The child's body: an executed prompt, a held script, a pending prompt. */
  function settingsChildBody(own: Record<string, unknown> = {}) {
    return {
      ...own,
      ...HEADLESS,
      steps: [
        { prompt: "executed first" },
        { type: "script", script: startFinishScript("sentinel") },
        { prompt: "pending later" },
      ],
    };
  }

  /** A parent whose step 0 is `settingsChildBody` as a file or inline child. */
  async function startSettingsChild(
    workspace: string,
    createInstance: () => WorkflowInstance,
    instances: WorkflowInstance[],
    fileChild: boolean,
    own: Record<string, unknown> = {}
  ) {
    const body = settingsChildBody(own);
    if (fileChild)
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), body);
    return startHeldInlineChild(workspace, createInstance, instances, {
      ...HEADLESS,
      steps: [
        {
          type: "workflow",
          workflow: fileChild ? "child.ctrlyoke.json" : body,
        },
      ],
    });
  }

  async function childRevision(
    workspace: string,
    address: ChildRunAddress
  ): Promise<number> {
    const joined = await ChildRunStore.readJoined(workspace, address);
    return joined.workingFile.definitionRevision!;
  }

  for (const fileChild of [false, true]) {
    test(`editing a started ${fileChild ? "file" : "inline"} child's harness, model, tools and MCP servers reaches its pending step, not its executed one`, async () => {
      const workspace = makeTempDir("ctrlyoke-child-edit-dispatch-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      const nudges = nudgeOnCommit(instances);
      try {
        const { parent, execution, address, child } = await startSettingsChild(
          workspace,
          createInstance,
          instances,
          fileChild
        );
        const executed = () => {
          const runtime = child.promptQueue.getWorkflowFile().steps![0]
            ._runtime as
            | { completedAt?: number; harness?: string; model?: string }
            | undefined;
          return {
            completedAt: runtime?.completedAt,
            harness: runtime?.harness,
            model: runtime?.model,
          };
        };
        const executedBefore = executed();
        assert.ok(executedBefore.completedAt, "the first step already ran");
        const before = pendingDispatch(child);
        const harness =
          before.harness === HARNESS_IDS.CODEX_CLI
            ? HARNESS_IDS.CLAUDE_CLI
            : HARNESS_IDS.CODEX_CLI;
        const patch = {
          harness,
          model: "edited-child-model",
          toolPermissions: { deniedTools: ["EditedTool"] },
          mcpServers: ["edited-server"],
        };

        const edit = await WorkingFileManager.updateChildPropertiesAtRun(
          workspace,
          address,
          patch,
          await childRevision(workspace, address)
        );
        assert.deepStrictEqual(edit.result.appliedKeys, Object.keys(patch));

        const after = pendingDispatch(child);
        assert.strictEqual(after.harness, harness);
        assert.strictEqual(after.model, "edited-child-model");
        assert.deepStrictEqual(after.mcpServers, ["edited-server"]);
        assert.ok(
          after.toolPermissions?.deniedTools?.includes("EditedTool"),
          JSON.stringify(after.toolPermissions)
        );
        assert.deepStrictEqual(
          executed(),
          executedBefore,
          "the executed step keeps what it ran with"
        );
        await releaseAndFinish(workspace, parent, execution);
      } finally {
        nudges.dispose();
        await fs
          .writeFile(path.join(workspace, "sentinel"), "go")
          .catch(() => {});
        await disposeAll(instances, workspace);
      }
    });
  }

  test("an explicit edit over a defaulted child model survives a continue and a reload from disk", async () => {
    const workspace = makeTempDir("ctrlyoke-child-edit-survives-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const nudges = nudgeOnCommit(instances);
    try {
      const { parent, execution, address, child } = await startSettingsChild(
        workspace,
        createInstance,
        instances,
        false
      );
      assert.ok(
        (
          child.promptQueue.getWorkflowFile() as WorkingFile
        )._runtime?.settingsDefaultedKeys?.includes("model"),
        "the model starts as a settings default"
      );
      await WorkingFileManager.updateChildPropertiesAtRun(
        workspace,
        address,
        { model: "explicit-child-model" },
        await childRevision(workspace, address)
      );
      assert.strictEqual(pendingDispatch(child).model, "explicit-child-model");

      // A fresh read of the root file rebuilds the child from its wrapper.
      const reloaded = (await ChildRunStore.readJoined(workspace, address))
        .workingFile;
      assert.strictEqual(reloaded.model, "explicit-child-model");
      assert.strictEqual(
        reloaded._runtime?.settingsDefaultedKeys?.includes("model"),
        false
      );

      // Stop mid-child, then continue the parent: the continued child is a
      // new instance built from the root file again.
      await parent.stop();
      await execution;
      const parentState = parent.promptQueue.getState();
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await parent.executeContinuationAtRun(
        parentState.workflowKey!,
        parentState.runRef!,
        parentState.definitionRevision
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const continued = instances[instances.length - 1];
      assert.notStrictEqual(continued, child);
      assert.strictEqual(
        continued.promptQueue.getWorkflowFile().model,
        "explicit-child-model"
      );
      const afterRun = (await ChildRunStore.readJoined(workspace, address))
        .workingFile;
      assert.strictEqual(afterRun.model, "explicit-child-model");
      assert.strictEqual(
        afterRun._runtime?.settingsDefaultedKeys?.includes("model"),
        false
      );
      assert.strictEqual(
        (
          wrapperBodyOf(
            (await readRunFileAt(workspace, rootOf(address))).steps![0]
          )!.body as { model?: string }
        ).model,
        "explicit-child-model"
      );
    } finally {
      nudges.dispose();
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("an unreadable launch level refuses a direct continuation's mutation with its cause and retries a transient read", async () => {
    const workspace = makeTempDir("ctrlyoke-unreadable-level-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const original = TimelineRecorder.prototype.readManifest;
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const manifestPath = WorkflowPaths.runAddressManifestPath(
        workspace,
        address
      );
      const statePath = WorkflowPaths.childRunStatePath(workspace, address);
      const before = await fs.readFile(statePath, "utf8");
      // Settling the child now reads it through the store, which caches the
      // manifest verdict by stamp; a new stamp makes the read below real.
      const later = new Date(Date.now() + 5_000);
      await fs.utimes(manifestPath, later, later);
      let fail = true;
      TimelineRecorder.prototype.readManifest = async function (filePath) {
        if (filePath === manifestPath && fail)
          throw new Error("transient manifest read");
        return original.call(this, filePath);
      };
      await assert.rejects(
        RunContinuationService.appendStepsToRun(
          workspace,
          directContinuationOf(address),
          [{ type: "script", script: NOOP_SCRIPT }],
          1,
          100,
          undefined,
          true
        ),
        /manifest.*unreadable/i
      );
      assert.strictEqual(await fs.readFile(statePath, "utf8"), before);
      fail = false;
      assert.strictEqual(
        (await ChildRunStore.readJoined(workspace, address)).trusted,
        true,
        "a failed read must not poison the unchanged manifest stamp"
      );
      assert.strictEqual(
        (await ChildRunStore.readJoined(workspace, address)).trusted,
        true
      );
    } finally {
      TimelineRecorder.prototype.readManifest = original;
      await disposeAll(instances, workspace);
    }
  });

  test("a joined child with no derived copy claims and runs its follow-up, and keeps it once orphaned", async () => {
    const workspace = makeTempDir("ctrlyoke-no-copy-follow-up-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const copyPath = runAddressFilePath(workspace, address);
      const appended = await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [{ type: "script", script: touchScript("follow-up-done.txt") }],
        (await ChildRunStore.readJoined(workspace, address)).rootRevision,
        100
      );

      const direct = createInstance();
      instances.push(direct);
      await direct.continueChildRunDirectly(
        address,
        appended.definitionRevision
      );
      assert.strictEqual(
        direct.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(direct.promptQueue.getState().results)
      );
      await fs.access(path.join(workspace, "follow-up-done.txt"));
      const ran = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(ran.workingFile.steps?.length, 2);
      const followUpRuntime = ran.workingFile.steps?.[1]._runtime;
      assert.strictEqual(
        followUpRuntime?.terminalStatus,
        PROMPT_TERMINAL_STATUS.COMPLETED
      );

      // Replacing the wrapper orphans the child; it reads its latest
      // id-bearing snapshot, so the follow-up keeps its runtime.
      await orphanRootWrapper(
        runAddressFilePath(workspace, rootOf(address)),
        0
      );
      const orphaned = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(orphaned.orphaned, true);
      assert.strictEqual(orphaned.trusted, false);
      assert.deepStrictEqual(
        scriptsOf(orphaned.workingFile.steps),
        scriptsOf(ran.workingFile.steps)
      );
      assert.strictEqual(
        orphaned.workingFile.steps?.[1]._runtime?.completedAt,
        followUpRuntime?.completedAt
      );
      await assertNoDerivedCopy(path.dirname(copyPath));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a joined child never holds a workflow.ctrlyoke.json: not after launch, a step, an append, an edit, a reorder, a remove, an undo, a stop or a direct continue", async () => {
    const workspace = makeTempDir("ctrlyoke-child-no-copy-lifecycle-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances,
        [
          { type: "script", script: touchScript("first.txt") },
          { type: "script", script: touchScript("second.txt") },
        ]
      );
      const dir = WorkflowPaths.runAddressDir(workspace, address);
      const state = WorkflowPaths.childRunStatePath(workspace, address);
      const revisionOf = async () =>
        (await ChildRunStore.readJoined(workspace, address)).rootRevision;
      const stepsOf = async () =>
        scriptsOf(
          (await ChildRunStore.readJoined(workspace, address)).workingFile.steps
        );
      // After the launch and its two steps.
      await assertNoDerivedCopy(dir);
      await fs.access(state);

      // An append, an edit and a reorder of the pending steps.
      const own = address;
      await RunContinuationService.appendStepsToRun(
        workspace,
        own,
        [
          { type: "script", script: touchScript("third.txt") },
          { type: "script", script: touchScript("fourth.txt") },
        ],
        await revisionOf(),
        100
      );
      await assertNoDerivedCopy(dir);
      await RunContinuationService.editStepAtRun(
        workspace,
        own,
        2,
        { updates: { script: touchScript("edited.txt") } },
        await revisionOf()
      );
      await assertNoDerivedCopy(dir);
      await RunContinuationService.reorderStepsAtRun(
        workspace,
        own,
        [3, 2],
        await revisionOf()
      );
      await assertNoDerivedCopy(dir);
      assert.deepStrictEqual((await stepsOf()).slice(2), [
        touchScript("fourth.txt"),
        touchScript("edited.txt"),
      ]);

      // A remove, then an undo of it (a locked undo transform restoring the
      // removed step).
      const beforeRemove = (await ChildRunStore.readJoined(workspace, address))
        .workingFile.steps!;
      await RunContinuationService.removeStepsAtRun(
        workspace,
        own,
        [3],
        await revisionOf()
      );
      await assertNoDerivedCopy(dir);
      assert.strictEqual((await stepsOf()).length, 3);
      await ChildDefinitionTransaction.mutate(
        workspace,
        address,
        await revisionOf(),
        (current, ids) =>
          transformUndoRedo(current, beforeRemove, undefined, ids),
        { action: RUN_CONTINUATION_ACTIONS.EDIT }
      );
      await assertNoDerivedCopy(dir);
      assert.strictEqual((await stepsOf()).length, 4);

      // A direct continue runs the pending steps, writing only run.json.
      const direct = createInstance();
      instances.push(direct);
      await direct.continueChildRunDirectly(address, await revisionOf());
      assert.strictEqual(
        direct.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(direct.promptQueue.getState().results)
      );
      await assertNoDerivedCopy(dir);
      await fs.access(path.join(workspace, "edited.txt"));
      await fs.access(path.join(workspace, "fourth.txt"));
      assert.strictEqual(
        (await ChildRunStore.readJoined(workspace, address)).workingFile
          ._runtime?.executionState,
        EXECUTION_STATES.COMPLETED
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a stopped joined child holds no workflow.ctrlyoke.json, and neither does a file child or an inline child below it", async () => {
    const workspace = makeTempDir("ctrlyoke-child-copy-layouts-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      // A joined child stopped mid-run.
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                ],
              },
            },
          ],
        }
      );
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      await assertNoDerivedCopy(
        WorkflowPaths.runAddressDir(workspace, address)
      );
      await fs.access(WorkflowPaths.childRunStatePath(workspace, address));
    } finally {
      await disposeAll(instances, workspace);
    }

    // A file child is joined too, and so is an inline child below it.
    const fileWorkspace = makeTempDir("ctrlyoke-child-copy-file-layout-");
    const files = makeInstanceFactory(fileWorkspace);
    try {
      await writeJson(path.join(fileWorkspace, "child.ctrlyoke.json"), {
        steps: [
          {
            type: "workflow",
            workflow: { steps: [{ type: "script", script: NOOP_SCRIPT }] },
          },
        ],
      });
      const parentPath = path.join(fileWorkspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = files.createInstance();
      files.instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      const fileChild = recordedChildAddress(parent, 0);
      const below = recordedChildAddress(
        launchedChild(files.instances, parent),
        0
      );
      for (const address of [fileChild, below]) {
        await assertNoDerivedCopy(
          WorkflowPaths.runAddressDir(fileWorkspace, address)
        );
        await fs.access(
          WorkflowPaths.childRunStatePath(fileWorkspace, address)
        );
        assert.strictEqual(
          (await ChildRunStore.readJoined(fileWorkspace, address)).trusted,
          true
        );
      }
    } finally {
      await disposeAll(files.instances, fileWorkspace);
    }
  });

  test("fresh child restore paths read the join before inspecting the derived copy", async () => {
    shadowCheckExemption = "the test deliberately replaces the derived copy";
    const workspace = makeTempDir("ctrlyoke-fresh-join-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const copyPath = runAddressFilePath(workspace, address);
      const root = await readRunFileAt(workspace, rootOf(address));
      await RunContinuationService.appendStepsToRun(
        workspace,
        rootOf(address),
        [{ type: "script", script: NOOP_SCRIPT }],
        root.definitionRevision ?? 1,
        100,
        undefined,
        true
      );
      const joined = await ChildRunStore.readJoined(workspace, address);
      assert.notStrictEqual(joined.rootRevision, joined.timelineRevision);
      await fs.writeFile(
        copyPath,
        JSON.stringify({
          steps: [{ type: "script", script: "wrong copy" }],
          definitionRevision: 99,
        })
      );
      for (const auto of [false, true]) {
        const fresh = createInstance();
        instances.push(fresh);
        Object.defineProperty(fresh, "workspaceFolderPath", {
          value: undefined,
        });
        const read = fresh.promptQueue.readWorkingFile.bind(fresh.promptQueue);
        fresh.promptQueue.readWorkingFile = async (filePath) => {
          const file = await read(filePath);
          assert.deepStrictEqual(
            scriptsOf(file.steps),
            scriptsOf(joined.workingFile.steps),
            "every read, including the first inspection, must use the join"
          );
          return file;
        };
        if (auto) await fresh.autoLoadFromWorkingFile(copyPath);
        else await fresh.restoreWorkflowFromWorkingFile(copyPath);
        assert.deepStrictEqual(
          scriptsOf(fresh.promptQueue.getState().steps),
          scriptsOf(joined.workingFile.steps)
        );
        assert.strictEqual(
          fresh.promptQueue.getTimelineRevision(),
          joined.timelineRevision
        );
        assert.strictEqual(
          scriptsOf((await fresh.readWorkingFile(copyPath)).steps)[0],
          scriptsOf(joined.workingFile.steps)[0]
        );
      }
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("the production commit listener nudges only active residents in the committed state root", async () => {
    const workspace = makeTempDir("ctrlyoke-commit-nudge-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const registry = new WorkflowInstanceRegistry(
      new TestWorkflowInstanceRegistryHost()
    );
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const adopted: string[] = [];
      for (const [id, status, root, retired] of [
        ["active", EXECUTION_STATES.RUNNING, workspace, false],
        ["pausing", EXECUTION_STATES.PAUSING, workspace, true],
        ["paused", EXECUTION_STATES.PAUSED, workspace, false],
        ["cancelling", EXECUTION_STATES.CANCELLING, workspace, false],
        ["idle", EXECUTION_STATES.IDLE, workspace, false],
        ["retired", EXECUTION_STATES.COMPLETED, workspace, true],
        ["other-root", EXECUTION_STATES.RUNNING, workspace + "-other", false],
      ] as const) {
        const instance = createInstance();
        instances.push(instance);
        const base = instance.getQueueState();
        instance.getQueueState = () => ({ ...base, status });
        instance.getRunAddress = () => address;
        instance.getStateRoot = () => root;
        instance.adoptDiskDefinition = async () => {
          adopted.push(id);
        };
        (retired
          ? registry.getRetiredInstances()
          : registry.getInstances()
        ).set(instance.id, instance);
      }
      const revision = (await ChildRunStore.readJoined(workspace, address))
        .rootRevision;
      await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [{ type: "script", script: NOOP_SCRIPT }],
        revision,
        100,
        undefined,
        true
      );
      assert.deepStrictEqual(adopted.sort(), [
        "active",
        "cancelling",
        "paused",
        "pausing",
      ]);
    } finally {
      registry.dispose();
      await disposeAll(instances, workspace);
    }
  });

  test("the engine reads a joined child from its root's wrapper and run.json, and writes no derived copy", async () => {
    const workspace = makeTempDir("ctrlyoke-child-engine-join-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("second.txt") },
                ],
              },
            },
          ],
        }
      );
      const copyPath = runAddressFilePath(workspace, address);
      // A joined child has no copy at all (17b): a queue loads it from the
      // join, addressed by either of its paths.
      await assertNoDerivedCopy(path.dirname(copyPath));
      const queue = new PromptQueue();
      queue.setWorkingFileWorkspaceRoot(workspace);
      const loaded = await queue.readWorkingFile(copyPath);
      const joined = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(joined.trusted, true, joined.reason ?? "");
      // The engine's copy of the join holds no `name`: the manifest names a child.
      const { name: _name, ...expected } = joined.workingFile;
      void _name;
      assert.deepStrictEqual(loaded, expected);
      assert.deepStrictEqual(scriptsOf(loaded.steps), [
        startFinishScript("sentinel"),
        touchScript("second.txt"),
      ]);
      assert.strictEqual(
        loaded.definitionRevision,
        (await readRunFileAt(workspace, rootOf(address))).definitionRevision,
        "the join carries the root's revision"
      );
      assert.ok(loaded.steps?.[0]._runtime?.startedAt, "run.json's runtime");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      // The engine's writes went to `run.json`: still no copy, and the join
      // reads the run it left.
      await assertNoDerivedCopy(path.dirname(copyPath));
      const settled = await ChildRunStore.readJoined(workspace, address);
      assert.deepStrictEqual(
        scriptsOf(settled.workingFile.steps),
        scriptsOf(loaded.steps)
      );
      assert.ok(settled.workingFile.steps?.[1]._runtime?.completedAt);
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a root edit to an unrelated step commits no child snapshot, and the child's attempts resolve their definition", async () => {
    const workspace = makeTempDir("ctrlyoke-child-engine-timeline-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const nudges = nudgeOnCommit(instances);
    try {
      const { parent, execution, address } = await startHeldInlineChild(
        workspace,
        createInstance,
        instances,
        {
          steps: [
            {
              type: "workflow",
              workflow: {
                steps: [
                  { type: "script", script: startFinishScript("sentinel") },
                  { type: "script", script: touchScript("second.txt") },
                ],
              },
            },
            { type: "script", script: touchScript("sibling.txt") },
          ],
        }
      );
      const rootAddress = rootOf(address);
      const before = (await readRunFileAt(workspace, rootAddress))
        .definitionRevision;
      await RunContinuationService.appendStepsToRun(
        workspace,
        rootAddress,
        [{ type: "script", script: touchScript("root-tail.txt") }],
        before ?? 1,
        100,
        undefined,
        true
      );
      const rootRevision = (await readRunFileAt(workspace, rootAddress))
        .definitionRevision;
      assert.ok((rootRevision ?? 1) > (before ?? 1), "the root moved on");

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );

      const manifestPath = WorkflowPaths.runAddressManifestPath(
        workspace,
        address
      );
      const events = await new TimelineRecorder().readEvents(manifestPath);
      assert.strictEqual(
        events.filter(
          (event) =>
            event.eventType ===
            TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED
        ).length,
        0,
        "the child's definition did not change, so it commits no snapshot"
      );
      const state = await ChildRunStore.readState(workspace, address);
      assert.strictEqual(state.timelineRevision, 1);
      assert.strictEqual(
        (await readRunFileAt(workspace, address)).definitionRevision,
        (await readRunFileAt(workspace, rootAddress)).definitionRevision,
        "the derived copy carries the root's revision"
      );

      // Every attempt, including the one after the root edit, resolves its
      // step from the manifest's initial definition (revision 1).
      const started: ResolvedRunAttempt[] = [];
      for await (const event of new RunOutputResolver().stream(manifestPath)) {
        if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_STARTED)
          started.push(event.attempt);
      }
      assert.ok(started.length >= 2, `attempts: ${started.length}`);
      for (const attempt of started) {
        assert.strictEqual(attempt.definition?.definitionRevision, 1);
        assert.ok(attempt.definition?.step, "the attempt's step resolved");
      }
    } finally {
      nudges.dispose();
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a launch record that is unhashed or edited leaves the child untrusted, and the engine will not load it", async () => {
    shadowCheckExemption = "the test tampers with the launch record";
    const workspace = makeTempDir("ctrlyoke-child-engine-untrusted-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const copyPath = runAddressFilePath(workspace, address);
      assert.strictEqual(
        (await ChildRunStore.readJoined(workspace, address)).trusted,
        true
      );

      // 1. An anchor with no launch hash is not believed (design §3.4).
      const anchorPath =
        WorkflowPaths.childDefinitionAnchorLayout(copyPath)!.anchorPath;
      const anchor = JSON.parse(await fs.readFile(anchorPath, "utf8"));
      assert.ok(anchor.launchContextHash, "the publish anchored the record");
      const { launchContextHash: _hash, ...unhashed } = anchor;
      void _hash;
      await fs.writeFile(anchorPath, JSON.stringify(unhashed));
      const unhashedRun = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(unhashedRun.trusted, false);
      assert.match(unhashedRun.reason ?? "", /launch record/);
      const queue = new PromptQueue();
      queue.setWorkingFileWorkspaceRoot(workspace);
      await assert.rejects(
        queue.readWorkingFile(copyPath),
        /Cannot load child run/
      );

      // 2. A record edited after it was hashed does not match its anchor.
      await fs.writeFile(anchorPath, JSON.stringify(anchor));
      assert.strictEqual(
        (await ChildRunStore.readJoined(workspace, address)).trusted,
        true
      );
      const manifestPath = WorkflowPaths.runAddressManifestPath(
        workspace,
        address
      );
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      manifest.launchContext.definitionInputs.displayName = "forged";
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      const forged = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(forged.trusted, false);
      await assert.rejects(
        queue.readWorkingFile(copyPath),
        /Cannot load child run/
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a joined launch refuses a root wrapper changed outside ctrlyoke before publication", async () => {
    shadowCheckExemption =
      "the test tampers with the root wrapper before publication";
    const workspace = makeTempDir("ctrlyoke-child-launch-untrusted-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const promote = WorkingFileManager.prototype.promoteChildRun;
    let refusal: unknown;
    WorkingFileManager.prototype.promoteChildRun = async function (...args) {
      const rootPath = WorkflowPaths.runFilePath(
        workspace,
        args[1].parent.workflowKey,
        args[1].parent.runRef
      );
      const root = JSON.parse(await fs.readFile(rootPath, "utf8"));
      root.steps[0].workflow.steps[0].script = touchScript("untrusted.txt");
      await fs.writeFile(rootPath, JSON.stringify(root));
      try {
        return await promote.apply(this, args);
      } catch (error) {
        refusal = error;
        throw error;
      }
    };
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ type: "script", script: touchScript("original.txt") }],
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.ok(
        refusal instanceof Error,
        "publication refused the untrusted root"
      );
      assert.match(refusal.message, /changed outside ctrlyoke/);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.ERROR
      );
      await assert.rejects(fs.access(path.join(workspace, "untrusted.txt")));
    } finally {
      WorkingFileManager.prototype.promoteChildRun = promote;
      await disposeAll(instances, workspace);
    }
  });

  test("a nested launch adopts a follow-up committed while its queue holds the old wrapper", async () => {
    const workspace = makeTempDir("ctrlyoke-child-launch-root-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const claim = PromptQueue.prototype.claimStepById;
    const promote = WorkingFileManager.prototype.promoteChildRun;
    let committed = false;
    let staleLaunch = false;
    PromptQueue.prototype.claimStepById = async function (...args) {
      const address = this.getState().childRun;
      if (!address || committed) return claim.apply(this, args);
      const stale = structuredClone(
        this.getState().steps[0] as SubWorkflowStep
      );
      const before = await ChildRunStore.readRunFile(workspace, address);
      await ChildDefinitionTransaction.mutate(
        workspace,
        address,
        before.definitionRevision!,
        (file) => {
          const wrapper = file.steps![0] as SubWorkflowStep;
          const body = wrapper.workflow as { steps: WorkflowStep[] };
          const appended: WorkflowStep = {
            type: "script",
            script: touchScript("appended-at-launch.txt"),
          };
          return {
            workingFile: {
              ...file,
              steps: [
                {
                  ...wrapper,
                  workflow: { ...body, steps: [...body.steps, appended] },
                },
              ],
            },
            result: undefined,
          };
        },
        { action: RUN_CONTINUATION_ACTIONS.EDIT }
      );
      committed = true;
      const result = await claim.apply(this, args);
      // Hold the dispatching queue at its pre-commit view, modelling an
      // executor whose next flush has not adopted the transaction yet.
      (this.getState().steps[0] as SubWorkflowStep).workflow = stale.workflow;
      if (result.status === STEP_CLAIM_OUTCOMES.CLAIMED)
        (result.step as SubWorkflowStep).workflow = stale.workflow;
      return result;
    };
    WorkingFileManager.prototype.promoteChildRun = async function (...args) {
      if (args[1].parent.child) {
        staleLaunch = args[4]?.steps?.length === 1;
        assert.ok(staleLaunch, "dispatch still holds the old child definition");
      }
      const result = await promote.apply(this, args);
      if (args[1].parent.child) {
        const manifest = await new TimelineRecorder().readManifest(
          WorkflowPaths.runAddressManifestPath(workspace, result.address)
        );
        assert.strictEqual(
          manifest.initialDefinition?.steps.length,
          2,
          "the published launch includes the committed follow-up before any execution flush"
        );
      }
      return result;
    };
    try {
      await runInlineChildToCompletion(workspace, createInstance, instances, [
        {
          type: "workflow",
          workflow: {
            steps: [{ type: "script", script: touchScript("original.txt") }],
          },
        },
      ]);
      assert.ok(committed && staleLaunch);
      await fs.access(path.join(workspace, "appended-at-launch.txt"));
    } finally {
      PromptQueue.prototype.claimStepById = claim;
      WorkingFileManager.prototype.promoteChildRun = promote;
      await disposeAll(instances, workspace);
    }
  });

  test("a joined child launches its built definition with no staged draft", async () => {
    const workspace = makeTempDir("ctrlyoke-child-launch-memory-");
    const launched: PromptFile[] = [];
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      undefined,
      undefined,
      (child) => {
        const load = child.promptQueue.loadPrompts.bind(child.promptQueue);
        child.promptQueue.loadPrompts = (promptFile, workingFilePath) => {
          launched.push(structuredClone(promptFile));
          load(promptFile, workingFilePath);
        };
      }
    );
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances,
        [
          { type: "script", script: touchScript("first.txt") },
          { type: "script", script: touchScript("second.txt") },
        ]
      );

      // The attempt: run.json and the manifest with its launch record, and no
      // derived `workflow.ctrlyoke.json` (17b).
      const entries = await fs.readdir(
        WorkflowPaths.runAddressDir(workspace, address)
      );
      for (const name of [
        WorkflowPaths.CHILD_RUN_STATE_FILE_NAME,
        "manifest.json",
      ])
        assert.ok(entries.includes(name), `${name} in ${entries.join(", ")}`);
      assert.ok(
        !entries.includes(WorkflowPaths.WORKING_FILE_NAME),
        `no derived copy in ${entries.join(", ")}`
      );
      const manifest = await new TimelineRecorder().readManifest(
        WorkflowPaths.runAddressManifestPath(workspace, address)
      );
      const launch = manifest.launchContext;
      const inputs = launch?.definitionInputs;
      assert.ok(launch && inputs, "the manifest records the launch inputs");
      const anchor = JSON.parse(
        await fs.readFile(
          WorkflowPaths.childDefinitionAnchorLayout(
            runAddressFilePath(workspace, address)
          )!.anchorPath,
          "utf8"
        )
      );
      assert.ok(anchor.launchContextHash, "the publish hashed the record");
      const joined = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(joined.trusted, true);

      // What the child's queue loaded is what the builder makes from the
      // root run file's wrapper, and what the record names.
      const levels = rebuildChildChain(
        await readRunFileAt(workspace, rootOf(address)),
        address,
        [launch]
      );
      assert.ok(levels, "the child rebuilds from its root");
      assert.ok(launched.length >= 1, "the child's queue loaded a definition");
      assert.strictEqual(
        builtDefinitionHashOf(launched[0]),
        inputs.builtDefinitionHash
      );
      assert.strictEqual(
        builtDefinitionHashOf(levels[0].definition),
        inputs.builtDefinitionHash
      );

      // The launch snapshot keeps the step ids `run.json` keys runtime by.
      const state = await ChildRunStore.readState(workspace, address);
      assert.deepStrictEqual(
        manifest.initialDefinition?.steps.map((step) => step._runtime?.stepId),
        Object.keys(state.stepRuntime)
      );
      assert.strictEqual(Object.keys(state.stepRuntime).length, 2);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a joined launch publishes past a collision on its staging rename", async () => {
    const workspace = makeTempDir("ctrlyoke-child-launch-collision-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const rename = fsPromises.rename;
    let occupied: string | undefined;
    // Another writer takes attempt 1 between the publish's check and its
    // rename, so the rename itself collides.
    fsPromises.rename = async (source, destination) => {
      if (
        !occupied &&
        path.basename(String(source)).startsWith(".staging-") &&
        path.basename(String(destination)) === "1"
      ) {
        occupied = String(destination);
        await fs.mkdir(occupied, { recursive: true });
        await fs.writeFile(path.join(occupied, "occupied"), "x");
      }
      return rename(source, destination);
    };
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      assert.ok(occupied, "the first publish collided");
      assert.strictEqual(address.child[0].attempt, 2);
      const joined = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(joined.trusted, true);
      assert.strictEqual(
        joined.workingFile._runtime?.executionState,
        EXECUTION_STATES.COMPLETED
      );
      assert.ok(
        (await ChildRunStore.readState(workspace, address)).stepRuntime,
        "the retried publish carried run.json"
      );
    } finally {
      fsPromises.rename = rename;
      if (occupied) await fs.rm(occupied, { recursive: true, force: true });
      await disposeAll(instances, workspace);
    }
  });

  test("a joined child whose wrapper left its parent is orphaned: read-only, with a notice", async () => {
    const workspace = makeTempDir("ctrlyoke-child-engine-orphan-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const childScript = touchScript("child-done.txt");
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances,
        [{ type: "script", script: childScript }]
      );
      const rootPath = runAddressFilePath(workspace, rootOf(address));
      const root = await WorkingFileManager.readWorkingFileFromDisk(rootPath);
      const wrapper = root.steps![0];
      // A stopped parent may switch a started wrapper from inline to a file,
      // which orphans its attempt (plan, "Round 15 deviations").
      await WorkingFileManager.writeWorkingFileAtomic(rootPath, {
        ...root,
        steps: [
          {
            type: "workflow",
            workflow: "other.ctrlyoke.json",
            _runtime: wrapper._runtime,
          },
          ...root.steps!.slice(1),
        ] as WorkingFile["steps"],
      });
      // A joined child has no copy; the orphan must not need one.
      await assertNoDerivedCopy(
        WorkflowPaths.runAddressDir(workspace, address)
      );
      const copyPath = WorkflowPaths.childRunStatePath(workspace, address);

      const orphaned = await ChildRunStore.readJoined(workspace, address);
      assert.strictEqual(orphaned.orphaned, true);
      assert.strictEqual(orphaned.trusted, false);
      assert.strictEqual(
        orphaned.notice,
        INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING
      );
      // Its launch snapshot, joined with its run.json runtime.
      const assertComplete = (file: WorkingFile) => {
        assert.strictEqual(file.steps?.length, 1);
        const step = file.steps![0] as WorkflowStep & { script?: string };
        assert.strictEqual(step.script, childScript);
        assert.ok(step._runtime?.completedAt, "the step keeps its runtime");
        assert.strictEqual(
          file._runtime?.executionState,
          EXECUTION_STATES.COMPLETED
        );
      };
      assertComplete(orphaned.workingFile);
      assertComplete(
        (await ChildRunStore.readRunFile(workspace, address)) as WorkingFile
      );

      // The dashboard's run view: the file step's run-mode frame shows it.
      const orchestrator = createInlineTestOrchestrator(
        workspace,
        "orphan-host"
      );
      const runAddress = {
        workflowKey: address.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: address.runRef,
      } as const;
      const messages = viewClientsAs(orchestrator, [
        ["browser:orphan", runAddress],
      ]);
      await orchestrator.openInlineProjection(
        "browser:orphan",
        runAddress,
        wrapper._runtime!.stepId!
      );
      const loaded = messages
        .get("browser:orphan")!
        .filter((message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED);
      assert.ok(loaded.length > 0, "the child's run view loaded");
      assertComplete(loaded.at(-1).workingFile);

      // A refresh must retain the orphan's joined snapshot rather than
      // dropping the frame or presenting it as a file copy without a snapshot.
      (orchestrator as any).refreshInlineProjections(rootOf(address));
      await orchestrator.whenInlineProjectionsIdle();
      assert.strictEqual(
        orchestrator.hasInlineProjectionFrames("browser:orphan"),
        true
      );
      const refreshed = messages
        .get("browser:orphan")!
        .filter(
          (message) => message.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW
        )
        .at(-1);
      assert.strictEqual(refreshed.frames.length, 1);
      assert.strictEqual(refreshed.frames[0].fileChild, undefined);
      assert.ok(refreshed.readOnly);

      // Read-only: no load for execution, no direct continue, no mutation.
      const queue = new PromptQueue();
      queue.setWorkingFileWorkspaceRoot(workspace);
      await assert.rejects(
        queue.readWorkingFile(copyPath),
        /wrapper is missing/
      );
      const direct = createInstance();
      instances.push(direct);
      await assert.rejects(
        direct.continueChildRunDirectly(address, orphaned.rootRevision),
        /wrapper is missing/
      );
      await assert.rejects(
        RunContinuationService.appendStepsToRun(
          workspace,
          directContinuationOf(address),
          [{ type: "script", script: NOOP_SCRIPT }],
          orphaned.rootRevision,
          100,
          undefined,
          true
        ),
        /wrapper is missing/
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("each parent run publishes its file and inline children under its own run, with no child lineage", async () => {
    const workspace = makeTempDir("ctrlyoke-child-run-publish-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const childPath = path.join(workspace, "child.ctrlyoke.json");
      await writeJson(childPath, {
        name: "Child v1",
        steps: [
          { type: "script", script: "node -e \"process.stdout.write('f')\"" },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "workflow", workflow: "child.ctrlyoke.json" },
          {
            type: "workflow",
            name: "Inline child",
            workflow: {
              type: "script",
              script: "node -e \"process.stdout.write('i')\"",
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await rerunParent(parent);
      const firstRoot = parentRootOf(parent);
      const first = [
        recordedChildAddress(parent, 0),
        recordedChildAddress(parent, 1),
      ];

      // The child's definition changes between the parent's runs.
      await writeJson(childPath, {
        name: "Child v2",
        steps: [
          { type: "script", script: "node -e \"process.stdout.write('g')\"" },
        ],
      });
      await rerunParent(parent);
      const secondRoot = parentRootOf(parent);
      const second = [
        recordedChildAddress(parent, 0),
        recordedChildAddress(parent, 1),
      ];
      assert.notStrictEqual(secondRoot.runRef, firstRoot.runRef);

      for (const [root, runs] of [
        [firstRoot, first],
        [secondRoot, second],
      ] as const) {
        // Each child is attempt 1 of its own step's segment, under the run
        // that launched it, and the two steps never share a segment.
        assert.notStrictEqual(
          runs[0].child[0].segment,
          runs[1].child[0].segment
        );
        for (const run of runs) {
          assert.deepStrictEqual(rootOf(run), root);
          assert.strictEqual(run.child.length, 1);
          assert.strictEqual(run.child[0].attempt, 1);
          // Publishing renamed the staging directory onto the attempt and
          // left neither it nor the allocation lock behind.
          assert.deepStrictEqual(await attemptsBeside(workspace, run), ["1"]);
          const manifest = await new TimelineRecorder().readManifest(
            WorkflowPaths.runAddressManifestPath(workspace, run)
          );
          assert.strictEqual(manifest.executionState, "completed");
          const runFile = await ChildRunStore.readRunFile(workspace, run);
          assert.strictEqual(runFile._runtime?.executionState, "completed");
        }
        const childrenDir = path.dirname(
          path.dirname(WorkflowPaths.runAddressDir(workspace, runs[0]))
        );
        assert.deepStrictEqual(
          (await fs.readdir(childrenDir)).sort(),
          runs.map((run) => run.child[0].segment).sort()
        );
      }
      // No `.runs/<key>` directory, descriptor, draft or runner lock for
      // any child: the parent's lineage is the only one.
      assert.deepStrictEqual(await lineageKeys(workspace), [
        firstRoot.workflowKey,
      ]);
      assert.strictEqual(
        "childLineages" in
          (await new WorkflowLineageRepository().readDescriptor(
            workspace,
            firstRoot.workflowKey
          )),
        false
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  for (const direction of [
    { from: "file", to: "inline" },
    { from: "inline", to: "file" },
  ] as const) {
    test(`a stopped ${direction.from} child keeps its own source as attempt 1 after its step switches to ${direction.to} and relaunches as attempt 2`, async () => {
      const workspace = makeTempDir("ctrlyoke-child-switch-identity-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      try {
        // The first child waits for a sentinel that never appears, so the
        // parent is stopped mid-child and its step can be edited.
        const waiting = {
          type: "script",
          script: startFinishScript("sentinel"),
        };
        const quick = {
          type: "script",
          script:
            "node -e \"require('fs').appendFileSync('second-marker','ran\\n')\"",
        };
        await writeJson(path.join(workspace, "waiting.ctrlyoke.json"), {
          steps: [waiting],
        });
        await writeJson(path.join(workspace, "quick.ctrlyoke.json"), {
          steps: [quick],
        });
        const reference = (
          kind: "file" | "inline",
          child: typeof waiting
        ): {
          type: "workflow";
          name?: string;
          workflow: string | AuthoredInlineWorkflowDefinition;
        } =>
          kind === "file"
            ? {
                type: "workflow",
                workflow:
                  child === waiting
                    ? "waiting.ctrlyoke.json"
                    : "quick.ctrlyoke.json",
              }
            : {
                type: "workflow",
                name: "Inline",
                workflow: child as AuthoredInlineWorkflowDefinition,
              };
        const parentPath = path.join(workspace, "parent.ctrlyoke.json");
        await writeJson(parentPath, {
          steps: [reference(direction.from, waiting)],
        });
        const parent = createInstance();
        instances.push(parent);
        assert.strictEqual(await parent.loadPromptFile(parentPath), true);
        const execution = parent.executeLoadedPromptFile();
        await waitForFile(path.join(workspace, "marker"));
        await withoutStopFallback(async () => {
          await parent.stop();
          await execution;
        });
        const state = parent.promptQueue.getState();
        assert.strictEqual(state.status, "stopped");
        const oldRun = recordedChildAddress(parent, 0);
        const stepId = state.steps[0]!._runtime?.stepId;
        assert.ok(stepId);

        const edited = await WorkingFileManager.updateStepAtRun(
          workspace,
          state.workflowKey!,
          state.runRef!,
          0,
          { updates: reference(direction.to, quick) },
          state.definitionRevision
        );
        await parent.executeContinuationAtRun(
          state.workflowKey!,
          state.runRef!,
          edited.definitionRevision
        );
        assert.strictEqual(
          parent.promptQueue.getState().status,
          "completed",
          JSON.stringify(parent.promptQueue.getState().results)
        );
        const newRun = recordedChildAddress(parent, 0);
        // One step, one segment: the switch publishes attempt 2 beside
        // attempt 1 under the same parent run.
        assert.deepStrictEqual(rootOf(newRun), rootOf(oldRun));
        assert.deepStrictEqual(oldRun.child, [
          { segment: formatChildRunSegment(stepId), attempt: 1 },
        ]);
        assert.deepStrictEqual(newRun.child, [
          { segment: formatChildRunSegment(stepId), attempt: 2 },
        ]);
        assert.deepStrictEqual(await attemptsBeside(workspace, newRun), [
          "1",
          "2",
        ]);

        // Source identity: a file child names its own file; an inline child
        // names its parent's file, where its references and trust come from.
        const realParent = await fs.realpath(parentPath);
        const fileSource = async (name: string) =>
          fs.realpath(path.join(workspace, name));
        const sources = {
          file: {
            old: await fileSource("waiting.ctrlyoke.json"),
            new: await fileSource("quick.ctrlyoke.json"),
          },
          inline: { old: realParent, new: realParent },
        };
        const expectedOld =
          direction.from === "file" ? sources.file.old : sources.inline.old;
        const expectedNew =
          direction.to === "file" ? sources.file.new : sources.inline.new;
        const expectedLink = {
          workflowKey: state.workflowKey,
          runRef: state.runRef,
          phase: FINAL_STEP_PHASES.QUEUE,
          stepId: formatChildRunSegment(stepId),
        };
        for (const [label, run, expected] of [
          ["old", oldRun, expectedOld],
          ["new", newRun, expectedNew],
        ] as const) {
          const manifest = await new TimelineRecorder().readManifest(
            WorkflowPaths.runAddressManifestPath(workspace, run)
          );
          const context = await readRunLaunchContext(workspace, run);
          assert.ok(context, `the ${label} run keeps its launch context`);
          assert.deepStrictEqual(context, manifest.launchContext);
          assert.strictEqual(
            await fs.realpath(context.sourceDefinitionPath!),
            expected,
            `${label} source`
          );
          assert.strictEqual(
            await fs.realpath(context.trustIdentityPath!),
            expected,
            `${label} trust identity`
          );
          // Parent identity: the path names the parent run and step that
          // launched it, and the later launch rewrites neither attempt.
          assert.deepStrictEqual(
            WorkflowPaths.parentLinkOf(run),
            expectedLink,
            label
          );
        }
        // The old attempt stayed stopped; it was neither continued nor rewritten.
        const oldManifest = await new TimelineRecorder().readManifest(
          WorkflowPaths.runAddressManifestPath(workspace, oldRun)
        );
        assert.strictEqual(oldManifest.executionState, "stopped");
        assert.deepStrictEqual(await lineageKeys(workspace), [
          state.workflowKey,
        ]);
      } finally {
        await disposeAll(instances, workspace);
      }
    });
  }

  test("each finalStep pass publishes its own final-<pass> child, and pass 2 keeps pass 1's record", async () => {
    const environment = {
      CTRLYOKE_WORKING_FILE: process.env.CTRLYOKE_WORKING_FILE,
      CTRLYOKE_EXECUTION_ROOT: process.env.CTRLYOKE_EXECUTION_ROOT,
    };
    const workspace = makeTempDir("ctrlyoke-child-run-final-");
    const harness = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(harness, () => new MockHarnessIntegration(undefined, false))
    );
    let parent: WorkflowInstance | undefined;
    let appended = false;
    let appendError: unknown;
    // Pass 1's child queues one more parent step, which runs a pass 2.
    harness.prepareSentPrompt = async (prompt) => {
      if (prompt.prompt.startsWith("FINAL-CHILD") && !appended) {
        appended = true;
        try {
          const queue = parent!.promptQueue;
          process.env.CTRLYOKE_WORKING_FILE = queue.getState().workingFilePath;
          process.env.CTRLYOKE_EXECUTION_ROOT = workspace;
          await new CtrlYokeMCPServer({ workspaceRoot: workspace }).invokeTool(
            MCP_APPEND_STEP_TOOL_NAME,
            { position: "end", steps: [{ prompt: "more-work" }] }
          );
          await queue.mergeStepsFromDisk();
        } catch (error) {
          appendError = error;
        }
      }
      return prompt.prompt;
    };
    try {
      await ensureMcpStorageInitialized(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [{ prompt: "plan" }],
        finalStep: {
          type: "workflow",
          workflow: { ...HEADLESS, prompt: "FINAL-CHILD" },
        },
      });
      parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await rerunParent(parent);
      assert.ifError(appendError);
      assert.ok(appended, "pass 1 appended a step");
      const root = parentRootOf(parent);
      const pass1 = recordedChildAddress(parent, "final", 1);
      const pass2 = recordedChildAddress(parent, "final", 2);
      // Pass 2's launch merged its record beside pass 1's.
      assert.deepStrictEqual(
        Object.keys(
          (
            parent.promptQueue.getWorkflowFile().finalStep?._runtime as
              SubWorkflowRuntimeMetadata | undefined
          )?.childRunsByPass ?? {}
        ),
        ["1", "2"]
      );
      for (const [pass, run] of [
        [1, pass1],
        [2, pass2],
      ] as const) {
        assert.deepStrictEqual(rootOf(run), root);
        assert.deepStrictEqual(run.child, [
          {
            segment: formatChildRunSegment(STEP_KEY_FORMAT.FINAL_STEP, pass),
            attempt: 1,
          },
        ]);
        const manifest = await new TimelineRecorder().readManifest(
          WorkflowPaths.runAddressManifestPath(workspace, run)
        );
        assert.strictEqual(manifest.executionState, "completed");
      }

      await rerunParent(parent);
      const rerun = recordedChildAddress(parent, "final", 1);
      assert.notStrictEqual(rerun.runRef, root.runRef);
      assert.strictEqual(rerun.child[0].attempt, 1);
      // Every final-step child, every pass, every parent run: no lineage.
      assert.deepStrictEqual(await lineageKeys(workspace), [root.workflowKey]);
    } finally {
      restoreEnvironmentValues(environment);
      await disposeAll(instances, workspace);
    }
  });

  test("parallel members each publish their own segment under the parent run", async () => {
    const workspace = makeTempDir("ctrlyoke-child-run-parallel-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const lane = (text: string) => ({
      type: "workflow",
      workflow: {
        type: "script",
        script: `node -e "process.stdout.write('${text}')"`,
      },
    });
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ parallel: [lane("a"), lane("b")] }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await rerunParent(parent);
      const root = parentRootOf(parent);
      const members = [
        recordedChildAddress(parent, 0),
        recordedChildAddress(parent, 1),
      ];
      const stepIds = parent.promptQueue
        .getState()
        .steps.map((step) => step._runtime?.stepId);
      members.forEach((member, index) => {
        assert.deepStrictEqual(rootOf(member), root);
        assert.deepStrictEqual(member.child, [
          { segment: formatChildRunSegment(stepIds[index]!), attempt: 1 },
        ]);
      });
      assert.notStrictEqual(
        members[0].child[0].segment,
        members[1].child[0].segment
      );
      for (const member of members) {
        assert.ok(instanceAt(instances, member), "the member ran as a child");
        assert.deepStrictEqual(await attemptsBeside(workspace, member), ["1"]);
      }
      await rerunParent(parent);
      const rerun = [
        recordedChildAddress(parent, 0),
        recordedChildAddress(parent, 1),
      ];
      for (const member of rerun) {
        assert.notStrictEqual(member.runRef, root.runRef);
        assert.strictEqual(member.child[0].attempt, 1);
      }
      assert.deepStrictEqual(await lineageKeys(workspace), [root.workflowKey]);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a two-level inline chain publishes the grandchild under the child's attempt", async () => {
    const workspace = makeTempDir("ctrlyoke-child-run-chain-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const write = (text: string) => ({
      type: "script",
      script: `node -e "process.stdout.write('${text}')"`,
    });
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                write("c1"),
                {
                  type: "workflow",
                  workflow: { steps: [write("g1"), write("g2")] },
                },
              ],
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await rerunParent(parent);
      const child1 = launchedChild(instances, parent);
      const childAddress = recordedChildAddress(parent, 0);
      const grandchild1 = recordedChildAddress(child1, 1);
      // The grandchild is addressed by the child's path plus its own entry,
      // under the child's positional step ID.
      assert.deepStrictEqual(grandchild1.child, [
        ...childAddress.child,
        { segment: formatChildRunSegment("p2"), attempt: 1 },
      ]);
      assert.ok(
        WorkflowPaths.runAddressDir(workspace, grandchild1).startsWith(
          WorkflowPaths.runAddressDir(workspace, childAddress) + path.sep
        )
      );
      const grandchildManifest = await new TimelineRecorder().readManifest(
        WorkflowPaths.runAddressManifestPath(workspace, grandchild1)
      );
      assert.strictEqual(grandchildManifest.executionState, "completed");

      await rerunParent(parent);
      const child2 = launchedChild(instances, parent);
      assert.notStrictEqual(child2, child1);
      const grandchild2 = recordedChildAddress(child2, 1);
      assert.notStrictEqual(grandchild2.runRef, grandchild1.runRef);
      assert.deepStrictEqual(
        grandchild2.child.map((entry) => entry.attempt),
        [1, 1]
      );
      assert.deepStrictEqual(await lineageKeys(workspace), [
        parentRootOf(parent).workflowKey,
      ]);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a rewind relaunches a file snapshot with its follow-up, while Re-run reads the edited file", async () => {
    const workspace = makeTempDir("ctrlyoke-child-run-rewind-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').appendFileSync('child-ran','x\\n')\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "workflow", workflow: "child.ctrlyoke.json" },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await rerunParent(parent);
      const first = recordedChildAddress(parent, 1);
      assert.strictEqual(first.child[0].attempt, 1);

      await RunContinuationService.appendStepsToRun(
        workspace,
        first,
        [{ type: "script", script: touchScript("follow-up.txt") }],
        (await readRunFileAt(workspace, first)).definitionRevision!,
        100
      );
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [{ type: "script", script: touchScript("edited-source.txt") }],
      });

      // Rewind the parent to its workflow step: the step's `_runtime`
      // (and with it the child record) is cleared, so the step runs again
      // as a new attempt rather than settling from attempt 1.
      const state = await readRunFileAt(workspace, parentRootOf(parent));
      const rootAddress = parentRootOf(parent);
      const rewind = await WorkingFileManager.beginPendingRewind(
        workspace,
        rootAddress.workflowKey,
        rootAddress.runRef,
        1,
        state.definitionRevision,
        (
          await new WorkflowLineageRepository().readDescriptor(
            workspace,
            rootAddress.workflowKey
          )
        ).revision
      );
      const rewound = rewind.workingFile.steps?.[1];
      assert.ok(rewound && isSubWorkflowStep(rewound));
      assert.strictEqual(rewound._runtime?.childRun, undefined);
      await WorkingFileManager.commitPendingRewind(
        workspace,
        rootAddress.workflowKey,
        rootAddress.runRef,
        rewind.definitionRevision,
        rewind.descriptorRevision
      );
      await withoutStopFallback(() =>
        parent.executeContinuationAtRun(
          rootAddress.workflowKey,
          rootAddress.runRef,
          rewind.definitionRevision
        )
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const second = recordedChildAddress(parent, 1);
      assert.deepStrictEqual(rootOf(second), rootOf(first));
      assert.deepStrictEqual(second.child, [
        { segment: first.child[0].segment, attempt: 2 },
      ]);
      assert.deepStrictEqual(await attemptsBeside(workspace, second), [
        "1",
        "2",
      ]);
      assert.strictEqual(
        await countLines(path.join(workspace, "child-ran")),
        2
      );
      await fs.access(path.join(workspace, "follow-up.txt"));
      await assert.rejects(
        fs.access(path.join(workspace, "edited-source.txt")),
        { code: "ENOENT" }
      );
      await fs.unlink(path.join(workspace, "follow-up.txt"));
      // Use the same seeding path as CLI Re-run; executeLoadedPromptFile alone
      // runs the current in-memory definition rather than seeding from a run.
      const seeded = await WorkingFileManager.seedNewRun(
        workspace,
        rootAddress.workflowKey,
        rootAddress.runRef,
        {},
        new WorkflowLineageRepository()
      );
      await parent.executeSeededRun(seeded, rootAddress.workflowKey);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      await fs.access(path.join(workspace, "edited-source.txt"));
      await assert.rejects(fs.access(path.join(workspace, "follow-up.txt")), {
        code: "ENOENT",
      });
      assert.strictEqual(
        await countLines(path.join(workspace, "child-ran")),
        2
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("an inline child with no steps and no finalStep is refused with the no-steps message", async () => {
    expectNoJoinedChildren("the empty inline child is refused before launch");
    const workspace = makeTempDir("ctrlyoke-inline-empty-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const emptyPath = path.join(workspace, "empty.ctrlyoke.json");
      await writeJson(emptyPath, {
        steps: [{ type: "workflow", workflow: { steps: [] } }],
      });
      const loader = createInstance();
      instances.push(loader);
      assert.strictEqual(await loader.loadPromptFile(emptyPath), false);
      assert.ok(
        loader.promptFileParser
          .validateWorkflowSteps(
            [{ type: "workflow", workflow: { steps: [] } }],
            {}
          )
          .errors.some((message) => message.includes("No steps found")),
        "file validation reports the no-steps message"
      );

      // A definition saved into a run (a name-only first edit stores
      // `steps: []`) is refused when the run is reloaded to continue, and
      // accepted when the run is only opened.
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "script", script: 'node -e "process.exit(1)"' }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      const state = parent.promptQueue.getState();
      const edited = await WorkingFileManager.updateStepAtRun(
        workspace,
        state.workflowKey!,
        state.runRef!,
        0,
        { updates: { type: "workflow", workflow: { steps: [] } } },
        state.definitionRevision
      );
      // Opening or restoring that run to look at it accepts the draft...
      const viewer = createInstance();
      instances.push(viewer);
      await viewer.loadWorkingFile(
        WorkflowPaths.runFilePath(workspace, state.workflowKey!, state.runRef!)
      );
      // ...but loading it to run it still refuses.
      await assert.rejects(
        parent.executeContinuationAtRun(
          state.workflowKey!,
          state.runRef!,
          edited.definitionRevision
        ),
        /No steps found/
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a file reference nested in an inline child that names an ancestor file is refused", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-cycle-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ type: "workflow", workflow: "parent.ctrlyoke.json" }],
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      const failures = instances.flatMap((instance) =>
        instance.promptQueue
          .getState()
          .steps.map((step) => step._runtime?.failureMessage ?? "")
      );
      assert.ok(
        failures.some((message) =>
          message.includes("Sub-workflow cycle detected")
        ),
        failures.join("\n")
      );
      assert.strictEqual(parent.promptQueue.getState().status, "error");
      assert.strictEqual(
        instances.length,
        2,
        "no workflow launched a third level"
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("an inline child omitting worktree shares its managed parent's checkout, an explicit false does not", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-inline-placement-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const probe = (file: string) => ({
      type: "script",
      script: `node -e "require('fs').writeFileSync('${file}',process.cwd())"`,
    });
    try {
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        worktree: { mode: "managed", keep: true },
        steps: [
          {
            type: "workflow",
            workflow: { steps: [probe("inherited-cwd.txt")] },
          },
          {
            type: "workflow",
            workflow: { worktree: false, steps: [probe("main-cwd.txt")] },
          },
        ],
      });
      commitAll(workspace, "add parent");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const worktree = execFileSync(
        "git",
        ["-C", workspace, "worktree", "list", "--porcelain"],
        { encoding: "utf8" }
      )
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length))
        .find(
          (candidate) => path.resolve(candidate) !== path.resolve(workspace)
        );
      assert.ok(worktree, "the managed parent created a linked worktree");
      assert.strictEqual(
        await fs.realpath(
          await fs.readFile(path.join(worktree, "inherited-cwd.txt"), "utf8")
        ),
        await fs.realpath(worktree)
      );
      await assert.rejects(
        fs.access(path.join(workspace, "inherited-cwd.txt"))
      );
      assert.strictEqual(
        await fs.realpath(
          await fs.readFile(path.join(workspace, "main-cwd.txt"), "utf8")
        ),
        await fs.realpath(workspace)
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("reattaches an inline child run without a source file", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-reattach-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      const waiting = path.join(workspace, "inline-waiting");
      const sentinel = path.join(workspace, "inline-sentinel");
      const script =
        "node -e \"const fs=require('fs');fs.writeFileSync('inline-waiting','y');const t=setInterval(()=>{if(fs.existsSync('inline-sentinel')){clearInterval(t);process.exit(0)}},50)\"";
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: { type: "script", script } }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(waiting);
      const child = instances[instances.length - 1]!;
      const identity = child.getRunAddress();
      assert.ok(identity?.child, "the inline child runs under its parent");
      await parent.stop();
      await execution;
      await fs.writeFile(sentinel, "go");
      await parent.executeContinuationAtRun(
        parent.promptQueue.getState().workflowKey!,
        parent.promptQueue.getState().runRef!,
        parent.promptQueue.getState().definitionRevision
      );
      assert.strictEqual(parent.promptQueue.getState().status, "completed");
      const reattached = instances[instances.length - 1]!;
      assert.notStrictEqual(reattached, child);
      assert.deepStrictEqual(reattached.getRunAddress(), identity);
      // D6 continued attempt 1; it published no attempt 2.
      assert.deepStrictEqual(await attemptsBeside(workspace, identity), ["1"]);
    } finally {
      for (const instance of instances) {
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      removeTempDir(workspace);
    }
  });
  /** A one-commit git repository, so a managed worktree can branch from it. */
  function initGitRepository(workspace: string): void {
    execFileSync("git", ["init", workspace], { stdio: "ignore" });
    execFileSync("git", ["-C", workspace, "config", "user.name", "Tests"]);
    execFileSync("git", [
      "-C",
      workspace,
      "config",
      "user.email",
      "tests@example.com",
    ]);
  }

  function commitAll(workspace: string, message: string): void {
    execFileSync("git", ["-C", workspace, "add", "."]);
    execFileSync("git", ["-C", workspace, "commit", "-m", message], {
      stdio: "ignore",
    });
  }

  /** The child launched by `parent`'s step, identified by its runtime link. */
  function launchedChild(
    instances: readonly WorkflowInstance[],
    parent: WorkflowInstance,
    stepIndex = 0
  ): WorkflowInstance {
    const step = parent.promptQueue.getState().steps[stepIndex];
    assert.ok(isSubWorkflowStep(step));
    const address = recordedChildAddress(parent, stepIndex);
    const child = instances.find((instance) => {
      const own = instance.getRunAddress();
      return (
        instance !== parent &&
        own !== undefined &&
        WorkflowPaths.isSameRunAddress(own, address)
      );
    });
    assert.ok(child, "the step's child instance");
    return child;
  }

  test("an inline child without worktree runs in its managed parent's worktree", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-inline-inherit-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        worktree: { mode: "managed", keep: true },
        steps: [
          {
            type: "workflow",
            workflow: {
              type: "script",
              script:
                "node -e \"require('fs').writeFileSync('inline-cwd.txt',process.cwd())\"",
            },
          },
        ],
      });
      commitAll(workspace, "add parent");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const worktree = execFileSync(
        "git",
        ["-C", workspace, "worktree", "list", "--porcelain"],
        { encoding: "utf8" }
      )
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length))
        .find(
          (candidate) =>
            path.resolve(candidate) !== path.resolve(workspace) &&
            candidate !== workspace
        );
      assert.ok(worktree, "the managed parent created a linked worktree");
      const ranIn = await fs.readFile(
        path.join(worktree, "inline-cwd.txt"),
        "utf8"
      );
      assert.strictEqual(await fs.realpath(ranIn), await fs.realpath(worktree));
      await assert.rejects(fs.access(path.join(workspace, "inline-cwd.txt")));
      assert.strictEqual(
        launchedChild(instances, parent).promptQueue.getState().status,
        "completed"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
    }
  });

  /** A script step that writes its cwd to `file`, relative to that cwd. */
  function cwdProbe(file: string) {
    return {
      type: "script",
      script: `node -e "require('fs').writeFileSync('${file}',process.cwd())"`,
    };
  }

  /** The worktree a run's file records (disk-authoritative), if any. */
  async function recordedWorktree(
    workspace: string,
    instance: WorkflowInstance
  ): Promise<WorkingFileWorktreeRuntime | undefined> {
    const address = instance.getRunAddress();
    assert.ok(address, "the instance has a run");
    return (await readRunFileAt(workspace, address))._runtime?.worktree;
  }

  test("worktree preset references resolve at run start and child launch: the root and an inline child from the parent's catalog", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-worktree-preset-ref-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      // The probes' output must not dirty the parent's worktree, which a
      // child worktree launch refuses.
      await fs.writeFile(path.join(workspace, ".gitignore"), "*.txt\n");
      const inlineBody = {
        worktree: { use: "side" },
        // The child's own catalog is for its own agents' lanes; it never
        // resolves the child's root reference.
        worktreePresets: {
          side: { mode: "named", branch: "child-own-{{suffix}}" },
        },
        steps: [cwdProbe("child-cwd.txt"), cwdProbe("child-again.txt")],
      };
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        vars: { suffix: "x1" },
        worktreePresets: {
          lane: { mode: "named", branch: "lane-{{suffix}}" },
          side: { mode: "named", branch: "side-{{suffix}}" },
        },
        worktree: { use: "lane" },
        steps: [
          cwdProbe("root-cwd.txt"),
          { type: "workflow", workflow: inlineBody },
        ],
      });
      commitAll(workspace, "add parent");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );

      // The root ran in its preset's named worktree, branch substituted.
      const rootRuntime = await recordedWorktree(workspace, parent);
      assert.strictEqual(rootRuntime?.branchName, "lane-x1");
      assert.ok(rootRuntime.executionCheckoutRoot);
      assert.strictEqual(
        await fs.realpath(
          await fs.readFile(
            path.join(rootRuntime.executionCheckoutRoot, "root-cwd.txt"),
            "utf8"
          )
        ),
        await fs.realpath(rootRuntime.executionCheckoutRoot)
      );
      await assert.rejects(fs.access(path.join(workspace, "root-cwd.txt")));

      // The inline child took the parent's `side`, not its own.
      const child = launchedChild(instances, parent, 1);
      assert.strictEqual(
        (await recordedWorktree(workspace, child))?.branchName,
        "side-x1"
      );
      const branches = execFileSync(
        "git",
        ["-C", workspace, "branch", "--list", "--format=%(refname:short)"],
        { encoding: "utf8" }
      );
      assert.ok(!branches.includes("child-own"), branches);

      // The run file keeps both references as authored.
      const runFile = await readRunFileOfQueuePath(
        workspace,
        parent.promptQueue.getState().workingFilePath!
      );
      assert.deepStrictEqual(runFile.worktree, { use: "lane" });
      assert.deepStrictEqual(
        (runFile.steps![1] as { workflow: { worktree?: unknown } }).workflow
          .worktree,
        { use: "side" }
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a file child's worktree reference resolves against its own file's catalog", async function () {
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-worktree-preset-file-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        worktreePresets: { mine: { mode: "named", branch: "file-lane" } },
        worktree: { use: "mine" },
        steps: [cwdProbe("file-child-cwd.txt")],
      });
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        worktreePresets: { mine: { mode: "named", branch: "parent-lane" } },
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.strictEqual(
        (await recordedWorktree(workspace, launchedChild(instances, parent)))
          ?.branchName,
        "file-lane"
      );
      assert.strictEqual(await recordedWorktree(workspace, parent), undefined);
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a root worktree reference its own catalog lacks fails the run before any step", async () => {
    expectNoJoinedChildren("the run fails before any step");
    const workspace = makeTempDir("ctrlyoke-worktree-preset-dangling-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        worktree: { use: "missing" },
        steps: [cwdProbe("never.txt")],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      const state = parent.promptQueue.getState();
      assert.strictEqual(state.status, EXECUTION_STATES.ERROR);
      assert.strictEqual(state.results[0].status, STEP_STATUS.FAILED);
      assert.match(
        state.results[0].error ?? "",
        /worktree: Preset 'missing' isn't defined in this workflow\./
      );
      // Never silently the plain checkout: the step did not run anywhere.
      await assert.rejects(fs.access(path.join(workspace, "never.txt")));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a child worktree reference that resolves nowhere fails its step at launch: inline against the parent, file against itself", async () => {
    expectNoJoinedChildren("both children fail before they launch");
    const workspace = makeTempDir("ctrlyoke-worktree-preset-child-dangling-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        worktree: { use: "missing" },
        steps: [cwdProbe("file-never.txt")],
      });
      const failedLaunch = async (
        name: string,
        step: Record<string, unknown>
      ): Promise<string | undefined> => {
        const parentPath = path.join(workspace, `${name}.ctrlyoke.json`);
        await writeJson(parentPath, { steps: [step] });
        const parent = createInstance();
        instances.push(parent);
        assert.strictEqual(await parent.loadPromptFile(parentPath), true);
        await parent.executeLoadedPromptFile();
        const [result] = parent.promptQueue.getState().results;
        assert.strictEqual(result.status, STEP_STATUS.FAILED);
        return result.error;
      };
      assert.strictEqual(
        await failedLaunch("inline-parent", {
          type: "workflow",
          workflow: {
            worktree: { use: "lane" },
            // Its own catalog does not resolve its root reference.
            worktreePresets: { lane: { mode: "managed" } },
            steps: [cwdProbe("inline-never.txt"), cwdProbe("again.txt")],
          },
        }),
        "Sub-workflow could not start: worktree: Preset 'lane' isn't defined in this workflow."
      );
      assert.strictEqual(
        await failedLaunch("file-parent", {
          type: "workflow",
          workflow: "child.ctrlyoke.json",
        }),
        "Sub-workflow could not start: worktree: Preset 'missing' isn't defined in this workflow."
      );
      assert.strictEqual(instances.length, 2, "no child was launched");
      await assert.rejects(fs.access(path.join(workspace, "inline-never.txt")));
      await assert.rejects(fs.access(path.join(workspace, "file-never.txt")));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a file child uses top-level script lookup while @ references and nested workflows resolve beside sourcePath", async () => {
    const workspace = makeTempDir("ctrlyoke-file-paths-");
    const external = makeTempDir("ctrlyoke-file-trusted-");
    const recorder = new MockHarnessIntegration(undefined, false);
    const seen: string[] = [];
    recorder.prepareSentPrompt = async (prompt, context) => {
      assert.ok(context?.sourceDefinitionPath);
      seen.push(context.sourceDefinitionPath);
      return new ContextExpander({
        workspaceRoot: workspace,
        sourceDefinitionDir: path.dirname(context.sourceDefinitionPath),
        allowWorkflowRelativeReferences: true,
      }).expandContext(prompt.prompt);
    };
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(recorder, () => new MockHarnessIntegration(undefined, false))
    );
    try {
      const flows = path.join(workspace, "flows");
      await fs.mkdir(flows);
      const childPath = path.join(flows, "child.ctrlyoke.json");
      await fs.writeFile(path.join(flows, "notes.txt"), "FROM-CHILD-DIRECTORY");
      await fs.writeFile(path.join(workspace, "notes.txt"), "WRONG-DIRECTORY");
      await fs.writeFile(
        path.join(flows, "child.js"),
        "require('fs').writeFileSync('wrong-script.txt','source')"
      );
      await fs.writeFile(
        path.join(workspace, "child.js"),
        "require('fs').appendFileSync('relative-script.txt','x')"
      );
      await writeJson(path.join(flows, "nested.ctrlyoke.json"), {
        steps: [{ type: "script", script: touchScript("nested.txt") }],
      });
      await writeJson(childPath, {
        trustedExternalRoots: [external],
        steps: [
          { type: "script", script: "./child.js" },
          { prompt: "Read @./notes.txt" },
          { type: "workflow", workflow: "./nested.ctrlyoke.json" },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "flows/child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await rerunParent(parent);
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "relative-script.txt"), "utf8"),
        "x"
      );
      await assert.rejects(
        fs.access(path.join(workspace, "wrong-script.txt")),
        { code: "ENOENT" }
      );
      const standalone = createInstance();
      instances.push(standalone);
      assert.strictEqual(await standalone.loadPromptFile(childPath), true);
      await rerunParent(standalone);
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "relative-script.txt"), "utf8"),
        "xx"
      );
      await assert.rejects(
        fs.access(path.join(workspace, "wrong-script.txt")),
        { code: "ENOENT" }
      );
      await fs.access(path.join(workspace, "nested.txt"));
      assert.deepStrictEqual(seen, [childPath, childPath]);
      assert.ok(recorder.sentPrompts[0].includes("FROM-CHILD-DIRECTORY"));
      assert.ok(!recorder.sentPrompts[0].includes("WRONG-DIRECTORY"));
      const child = launchedChild(instances, parent);
      assert.strictEqual(child.getWorkflowTrustSourcePath(), childPath);
      assert.deepStrictEqual(
        child.promptQueue.getWorkflowFile().trustedExternalRoots,
        [external]
      );
      assert.strictEqual(
        parent.promptQueue.getWorkflowFile().trustedExternalRoots,
        undefined
      );
      const context = HarnessAdapterUtils.getWorkflowExternalRootsContext(
        workspace,
        {
          sourceDefinitionPath: child.getWorkflowTrustSourcePath(),
          stateRoot: workspace,
          workflowFile: child.promptQueue.getWorkflowFile(),
        }
      );
      assert.ok(context);
      const identity = ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
        workspace,
        childPath
      );
      const roots = ConfigurationUtils.getEffectiveApprovedExternalFileRoots(
        context.workspaceIdentity,
        { identity: context.identity, declaredRoots: context.declaredRoots },
        {
          getApprovedRoots: (key, values) =>
            key === identity ? [...values] : [],
          getPendingRoots: () => [],
        }
      );
      assert.deepStrictEqual(roots, [external]);
    } finally {
      removeTempDir(external);
      await disposeAll(instances, workspace);
    }
  });

  test("an inline child resolves references and trust from its parent's file", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-definition-");
    const recorder = new MockHarnessIntegration(undefined, false);
    const seenDefinitionPaths: (string | undefined)[] = [];
    recorder.prepareSentPrompt = (prompt, workflowContext) => {
      seenDefinitionPaths.push(workflowContext?.sourceDefinitionPath);
      return prompt.prompt;
    };
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(recorder, () => new MockHarnessIntegration(undefined, false))
    );
    try {
      const flows = path.join(workspace, "flows");
      const external = makeTempDir("ctrlyoke-inline-external-");
      await fs.mkdir(flows, { recursive: true });
      await fs.writeFile(path.join(flows, "notes.prompt.md"), "FROM-FLOWS");
      // A workspace-root decoy: resolving without the parent's file finds it.
      await fs.writeFile(path.join(workspace, "notes.prompt.md"), "WRONG");
      const parentPath = path.join(flows, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        trustedExternalRoots: [external],
        steps: [
          { type: "workflow", workflow: { prompt: "./notes.prompt.md" } },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(recorder.sentPrompts, ["FROM-FLOWS"]);
      assert.deepStrictEqual(seenDefinitionPaths, [parentPath]);

      const child = launchedChild(instances, parent);
      assert.strictEqual(child.getWorkflowTrustSourcePath(), parentPath);
      // Approvals recorded for the parent's file alone reach the child.
      const parentIdentity =
        ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
          workspace,
          parentPath
        );
      const trustStore = {
        getApprovedRoots: (identity: string, roots: readonly string[]) =>
          identity === parentIdentity ? [...roots] : [],
        getPendingRoots: () => [],
      };
      const effectiveRoots = (instance: WorkflowInstance) => {
        const context = HarnessAdapterUtils.getWorkflowExternalRootsContext(
          workspace,
          {
            sourceDefinitionPath: instance.getWorkflowTrustSourcePath(),
            stateRoot: workspace,
            workflowFile: instance.promptQueue.getWorkflowFile(),
          }
        );
        assert.ok(context);
        return ConfigurationUtils.getEffectiveApprovedExternalFileRoots(
          context.workspaceIdentity,
          { identity: context.identity, declaredRoots: context.declaredRoots },
          trustStore
        );
      };
      assert.deepStrictEqual(effectiveRoots(parent), [external]);
      assert.deepStrictEqual(effectiveRoots(child), effectiveRoots(parent));
      removeTempDir(external);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a template parent's inline child shares its trust identity but gets no reference base", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-template-");
    const external = makeTempDir("ctrlyoke-inline-template-external-");
    const recorder = new MockHarnessIntegration(undefined, false);
    const seen: Array<{
      sourceDefinitionPath?: string;
      workflowTrustSourcePath?: string;
    }> = [];
    recorder.prepareSentPrompt = (prompt, workflowContext) => {
      seen.push({
        sourceDefinitionPath: workflowContext?.sourceDefinitionPath,
        workflowTrustSourcePath: workflowContext?.workflowTrustSourcePath,
      });
      return prompt.prompt;
    };
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(recorder, () => new MockHarnessIntegration(undefined, false))
    );
    try {
      const parent = createInstance();
      instances.push(parent);
      await parent.loadFromTemplate(
        {
          trustedExternalRoots: [external],
          steps: [{ type: "workflow", workflow: { prompt: "hello" } }],
        },
        "Review loop"
      );
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      const child = launchedChild(instances, parent);
      const parentIdentityPath = parent.getWorkflowTrustSourcePath();
      assert.ok(parentIdentityPath);
      assert.strictEqual(
        child.getWorkflowTrustSourcePath(),
        parentIdentityPath
      );
      // The harness sees the parent's identity for trust, and no file to
      // resolve `./` references against: the template has none.
      assert.deepStrictEqual(seen, [
        {
          sourceDefinitionPath: undefined,
          workflowTrustSourcePath: parentIdentityPath,
        },
      ]);

      const parentIdentity =
        ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
          workspace,
          parentIdentityPath
        );
      const trustStore = {
        getApprovedRoots: (identity: string, roots: readonly string[]) =>
          identity === parentIdentity ? [...roots] : [],
        getPendingRoots: () => [],
      };
      const effectiveRoots = (instance: WorkflowInstance) => {
        const context = HarnessAdapterUtils.getWorkflowExternalRootsContext(
          workspace,
          {
            workflowTrustSourcePath: instance.getWorkflowTrustSourcePath(),
            stateRoot: workspace,
            workflowFile: instance.promptQueue.getWorkflowFile(),
          }
        );
        assert.ok(context);
        return ConfigurationUtils.getEffectiveApprovedExternalFileRoots(
          context.workspaceIdentity,
          { identity: context.identity, declaredRoots: context.declaredRoots },
          trustStore
        );
      };
      assert.deepStrictEqual(effectiveRoots(parent), [external]);
      assert.deepStrictEqual(effectiveRoots(child), [external]);

      // `./x` in the child fails exactly as it does in a template step.
      const runTemplate = async (step: object): Promise<WorkflowInstance> => {
        const instance = createInstance();
        instances.push(instance);
        await instance.loadFromTemplate(
          { steps: [step as never] },
          "Review loop"
        );
        await instance.executeLoadedPromptFile();
        assert.strictEqual(instance.promptQueue.getState().status, "error");
        return instance;
      };
      const direct = await runTemplate({ prompt: "./notes.prompt.md" });
      const inlineParent = await runTemplate({
        type: "workflow",
        workflow: { prompt: "./notes.prompt.md" },
      });
      const inlineChild = launchedChild(instances, inlineParent);
      assert.strictEqual(inlineChild.promptQueue.getState().status, "error");
      const directError = direct.promptQueue.getState().results[0].error;
      assert.ok(directError);
      assert.strictEqual(
        inlineChild.promptQueue.getState().results[0].error,
        directError
      );
      assert.strictEqual(seen.length, 1, "neither ./x prompt was sent");
    } finally {
      removeTempDir(external);
      await disposeAll(instances, workspace);
    }
  });

  test("a continued inline child stays in its managed parent's worktree and later inline steps resolve from the parent's folder", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-inline-continue-worktree-");
    // Outside the repository, so probing never dirties either checkout.
    const probe = makeTempDir("ctrlyoke-inline-continue-probe-");
    const recorder = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(recorder, () => new MockHarnessIntegration(undefined, false))
    );
    try {
      initGitRepository(workspace);
      const flows = path.join(workspace, "flows");
      await fs.mkdir(flows, { recursive: true });
      await fs.writeFile(path.join(flows, "notes.prompt.md"), "FROM-FLOWS");
      // A root decoy: losing the parent's folder as the base finds it.
      await fs.writeFile(path.join(workspace, "notes.prompt.md"), "WRONG");
      const probeDir = probe.replace(/\\/g, "\\\\");
      const waitScript =
        "node -e \"const fs=require('fs');fs.appendFileSync('" +
        probeDir +
        "/cwd',process.cwd()+'\\n');const t=setInterval(()=>{if(fs.existsSync('" +
        probeDir +
        "/sentinel')){clearInterval(t);process.exit(0)}},50)\"";
      const parentPath = path.join(flows, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        worktree: { mode: "managed", keep: true },
        steps: [
          {
            type: "workflow",
            workflow: { type: "script", script: waitScript },
          },
          { type: "workflow", workflow: { prompt: "./notes.prompt.md" } },
        ],
      });
      commitAll(workspace, "add parent");

      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(probe, "cwd"));
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      const stoppedChild = launchedChild(instances, parent);
      const childRun = runKeyOf(stoppedChild);

      await fs.writeFile(path.join(probe, "sentinel"), "go");
      const state = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        state.definitionRevision
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );

      // The step still names the stopped child's run, and a second instance
      // continued that run rather than launching a new lineage.
      assert.strictEqual(runKeyOf(launchedChild(instances, parent)), childRun);
      const continued = instances.filter(
        (instance) =>
          instance !== stoppedChild && runKeyOf(instance) === childRun
      );
      assert.strictEqual(
        continued.length,
        1,
        "the stopped child is reattached"
      );
      assert.strictEqual(
        continued[0].promptQueue.getState().status,
        "completed"
      );

      const worktree = execFileSync(
        "git",
        ["-C", workspace, "worktree", "list", "--porcelain"],
        { encoding: "utf8" }
      )
        .split(/\r?\n/)
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length))
        .find(
          (candidate) => path.resolve(candidate) !== path.resolve(workspace)
        );
      assert.ok(worktree, "the managed parent created a linked worktree");
      const cwds = (await fs.readFile(path.join(probe, "cwd"), "utf8"))
        .split("\n")
        .filter(Boolean);
      assert.strictEqual(cwds.length, 2, "ran once, then once more continued");
      for (const cwd of cwds) {
        assert.strictEqual(await fs.realpath(cwd), await fs.realpath(worktree));
      }
      assert.deepStrictEqual(recorder.sentPrompts, ["FROM-FLOWS"]);
    } finally {
      restoreGitTimeouts();
      await fs.writeFile(path.join(probe, "sentinel"), "go").catch(() => {});
      await disposeAll(instances, workspace);
      removeTempDir(probe);
    }
  });

  test("a continued inline child re-resolves its ./ reference from the parent's folder and keeps the parent's trust identity", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-continue-base-");
    const recorder = new MockHarnessIntegration(undefined, false);
    // The child's first send fails, so its run ends in ERROR and the parent's
    // continuation (D6) continues that run, re-running the prompt step.
    let sends = 0;
    recorder.onSend = async () => {
      sends += 1;
      return sends === 1 ? { success: false } : { success: true };
    };
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(recorder, () => new MockHarnessIntegration(undefined, false))
    );
    try {
      const flows = path.join(workspace, "flows");
      await fs.mkdir(flows, { recursive: true });
      await fs.writeFile(path.join(flows, "notes.prompt.md"), "FROM-FLOWS");
      // A root decoy: losing the parent's folder as the base finds it.
      await fs.writeFile(path.join(workspace, "notes.prompt.md"), "WRONG");
      const parentPath = path.join(flows, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        errorBehavior: { onError: "stopWorkflow" },
        steps: [
          { type: "workflow", workflow: { prompt: "./notes.prompt.md" } },
        ],
      });

      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.notStrictEqual(parent.promptQueue.getState().status, "completed");
      const failedChild = launchedChild(instances, parent);
      assert.strictEqual(failedChild.promptQueue.getState().status, "error");
      const childRun = runKeyOf(failedChild);

      const state = parent.promptQueue.getState();
      await parent.executeContinuationAtRun(
        state.workflowKey!,
        state.runRef!,
        state.definitionRevision
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );

      const continued = instances.filter(
        (instance) =>
          instance !== parent &&
          instance !== failedChild &&
          runKeyOf(instance) === childRun
      );
      assert.strictEqual(continued.length, 1, "the failed child is continued");
      const child = continued[0];
      assert.strictEqual(child.promptQueue.getState().status, "completed");
      // The re-run step resolved `./` beside the parent's file again.
      assert.deepStrictEqual(recorder.sentPrompts, [
        "FROM-FLOWS",
        "FROM-FLOWS",
      ]);
      // Its restored lineage records no source file: both come from the parent.
      assert.strictEqual(child.getSourceDefinitionPath(), parentPath);
      assert.ok(parent.getWorkflowTrustSourcePath());
      assert.strictEqual(
        child.getWorkflowTrustSourcePath(),
        parent.getWorkflowTrustSourcePath()
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  // ── I7: a child run is continued only through its parent ──────────────

  const SECOND_STEP_SCRIPT =
    "node -e \"require('fs').appendFileSync('marker','second\\n')\"";

  /**
   * Runs a parent whose file child waits on `sentinel` in its first step,
   * stops the parent there, and hands back the stopped child run.
   */
  async function stopParentMidTwoStepChild(
    workspace: string,
    createInstance: () => WorkflowInstance,
    instances: WorkflowInstance[]
  ): Promise<{ parent: WorkflowInstance; child: ChildRunAddress }> {
    await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
      steps: [
        { type: "script", script: startFinishScript("sentinel") },
        { type: "script", script: SECOND_STEP_SCRIPT },
      ],
    });
    const parentPath = path.join(workspace, "parent.ctrlyoke.json");
    await writeJson(parentPath, {
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });
    const parent = createInstance();
    instances.push(parent);
    assert.strictEqual(await parent.loadPromptFile(parentPath), true);
    const execution = parent.executeLoadedPromptFile();
    await waitForFile(path.join(workspace, "marker"));
    await withoutStopFallback(async () => {
      await parent.stop();
      await execution;
    });
    const stopped = launchedChild(instances, parent);
    assert.strictEqual(stopped.promptQueue.getState().status, "stopped");
    assert.strictEqual(
      stopped.promptQueue.getState().results[0].status,
      STEP_STATUS.CANCELLED
    );
    return { parent, child: recordedChildAddress(parent, 0) };
  }

  async function runFileAndManifestBytes(
    workspace: string,
    run: RunAddress
  ): Promise<string[]> {
    return Promise.all([
      fs.readFile(
        isChildRunAddress(run)
          ? WorkflowPaths.childRunStatePath(workspace, run)
          : runAddressFilePath(workspace, run),
        "utf8"
      ),
      fs.readFile(WorkflowPaths.runAddressManifestPath(workspace, run), "utf8"),
    ]);
  }

  test("a stopped file child refuses a row's continue and a resume, unchanged, is continued directly like any joined child, and its parent's continue then finds it finished (I7)", async () => {
    const workspace = makeTempDir("ctrlyoke-child-direct-continue-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, child } = await stopParentMidTwoStepChild(
        workspace,
        createInstance,
        instances
      );
      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      const before = await runFileAndManifestBytes(workspace, child);

      // The CLI's or a row's Continue: refused before anything is written.
      await assert.rejects(
        RunContinuationService.validateContinuationTarget(workspace, child),
        ChildRunDirectActionError
      );
      const direct = createInstance();
      instances.push(direct);
      const revision = (await readRunFileAt(workspace, child))
        .definitionRevision!;
      await assert.rejects(
        direct.executeContinuationAtAddress(child, revision),
        ChildRunDirectActionError
      );
      assert.strictEqual(
        await readWorkflowLock(workspace, child.workflowKey),
        null,
        "the refusal took no tree lock"
      );
      // The dashboard's Continue on a loaded child run: load it, then resume.
      const resident = createInstance();
      instances.push(resident);
      await resident.loadWorkingFile(
        WorkflowPaths.childRunStatePath(workspace, child)
      );
      assert.deepStrictEqual(resident.getRunAddress(), child);
      assert.strictEqual(resident.promptQueue.getState().status, "stopped");
      await assert.rejects(resident.resume(), ChildRunDirectActionError);
      assert.deepStrictEqual(
        await runFileAndManifestBytes(workspace, child),
        before
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "marker"), "utf8"),
        "start\n"
      );

      // A file child is joined, so it is continued directly like an inline
      // one: the interrupted step runs again.
      await withoutStopFallback(() =>
        direct.continueChildRunDirectly(child, revision)
      );
      assert.strictEqual(
        direct.promptQueue.getState().status,
        "completed",
        JSON.stringify(direct.promptQueue.getState().results)
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "marker"), "utf8"),
        "start\nstart\ndone\nsecond\n"
      );
      // D6 re-entry from the parent settles from the recorded finished
      // attempt without launching it again.
      await withoutStopFallback(() => continueParent(parent));
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      assert.deepStrictEqual(recordedChildAddress(parent, 0), child);
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "marker"), "utf8"),
        "start\nstart\ndone\nsecond\n"
      );
      // A child takes no runner lock of its own: there is no child lineage.
      assert.deepStrictEqual(await lineageKeys(workspace), [child.workflowKey]);
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  /**
   * A follow-up step that marks `direct-started`, then waits for `direct-go`
   * and exits with the code written there.
   */
  const HELD_FOLLOW_UP_SCRIPT =
    "node -e \"const fs=require('fs');fs.writeFileSync('direct-started','x');const t=setInterval(()=>{if(fs.existsSync('direct-go')){clearInterval(t);const code=Number(fs.readFileSync('direct-go','utf8'));if(!code)fs.writeFileSync('direct-done','x');process.exit(code)}},50)\"";

  /** Append the held follow-up to a joined child through its transaction. */
  async function appendHeldFollowUp(
    workspace: string,
    address: ChildRunAddress,
    after: readonly WorkflowStep[] = []
  ): Promise<number> {
    const appended = await RunContinuationService.appendStepsToRun(
      workspace,
      address,
      [{ type: "script", script: HELD_FOLLOW_UP_SCRIPT }, ...after],
      (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
      100
    );
    return appended.definitionRevision;
  }

  /** What a direct continue must leave alone in the parent run. */
  async function parentRunRecord(
    workspace: string,
    root: { workflowKey: WorkflowKey; runRef: RunRef }
  ): Promise<unknown[]> {
    const file = await readRunFileAt(workspace, root);
    return [
      file._runtime,
      (file.steps ?? []).map((step) => step._runtime),
      await fs.readFile(
        WorkflowPaths.runAddressEventsPath(workspace, root),
        "utf8"
      ),
    ];
  }

  test("a finished joined child continued directly runs its follow-up under its idle root's tree lock and records nothing in the parent", async () => {
    const workspace = makeTempDir("ctrlyoke-direct-child-continue-");
    const { createInstance, instances, runTreeLockHosts } =
      makeInstanceFactory(workspace);
    try {
      const { parent, address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const root = rootOf(address);
      const revision = await appendHeldFollowUp(workspace, address);
      const parentBefore = await parentRunRecord(workspace, root);

      const direct = createInstance();
      instances.push(direct);
      const run = direct.continueChildRunDirectly(address, revision);
      await waitForFile(path.join(workspace, "direct-started"));

      // The root's lock names the root run and lists the child (§7.2).
      const lock = await readWorkflowLock(workspace, root.workflowKey);
      assert.strictEqual(lock?.runRef, root.runRef);
      assert.deepStrictEqual(lock?.executingChildren, [address.child]);
      assert.strictEqual(
        await isTreeExecuting(workspace, root, { hosts: runTreeLockHosts }),
        true
      );
      // Q7: the root is not continued while its child runs directly.
      await assert.rejects(
        RunContinuationService.validateContinuationTarget(workspace, root),
        { message: SUB_WORKFLOW_RUNNING_MESSAGE }
      );
      // The same child cannot be continued twice at once.
      const second = createInstance();
      instances.push(second);
      await assert.rejects(
        second.continueChildRunDirectly(address, revision),
        /already running/
      );
      // Status reports the child nested under its idle root.
      const status = await new GlobalWorkflowStatusService(
        workspace,
        new WorkflowLineageRepository()
      ).getStatus();
      assert.strictEqual(status.workflowCount, 1);
      assert.strictEqual(
        status.workflows[0].executionState,
        EXECUTION_STATES.COMPLETED
      );
      assert.deepStrictEqual(
        status.workflows[0].children?.map((row) => row.executionState),
        [EXECUTION_STATES.RUNNING]
      );

      await fs.writeFile(path.join(workspace, "direct-go"), "0");
      await run;
      assert.strictEqual(
        direct.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(direct.promptQueue.getState().results)
      );
      await fs.access(path.join(workspace, "direct-done"));
      assert.strictEqual(
        await readWorkflowLock(workspace, root.workflowKey),
        null,
        "the last member released the tree lock"
      );
      assert.deepStrictEqual(
        await parentRunRecord(workspace, root),
        parentBefore,
        "the parent run's runtime and timeline are untouched"
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      // With the lock gone the root is continuable again.
      await RunContinuationService.validateContinuationTarget(
        workspace,
        root,
        undefined,
        RUN_CONTINUATION_ACTIONS.APPEND
      );
    } finally {
      await fs
        .writeFile(path.join(workspace, "direct-go"), "0")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a direct child continue releases the tree lock when the child is stopped or fails", async () => {
    const workspace = makeTempDir("ctrlyoke-direct-child-release-");
    const { createInstance, instances, runTreeLockHosts } =
      makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const root = rootOf(address);
      let revision = await appendHeldFollowUp(workspace, address);

      // Stop, routed in process through the host the child runs under.
      const direct = createInstance();
      instances.push(direct);
      const stopped = direct.continueChildRunDirectly(address, revision);
      await waitForFile(path.join(workspace, "direct-started"));
      await withoutStopFallback(async () => {
        assert.strictEqual(
          await runTreeLockHosts.stopChild(workspace, address),
          true
        );
        await stopped;
      });
      assert.strictEqual(
        direct.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.strictEqual(
        await readWorkflowLock(workspace, root.workflowKey),
        null
      );

      // A failure: the interrupted follow-up re-runs and exits non-zero.
      await fs.rm(path.join(workspace, "direct-started"));
      await fs.writeFile(path.join(workspace, "direct-go"), "3");
      revision =
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1;
      const failing = createInstance();
      instances.push(failing);
      await failing.continueChildRunDirectly(address, revision);
      assert.strictEqual(
        failing.promptQueue.getState().status,
        EXECUTION_STATES.ERROR,
        JSON.stringify(failing.promptQueue.getState().results)
      );
      assert.strictEqual(
        await readWorkflowLock(workspace, root.workflowKey),
        null
      );
      assert.strictEqual(
        await isTreeExecuting(workspace, root, { hosts: runTreeLockHosts }),
        false
      );
    } finally {
      await fs
        .writeFile(path.join(workspace, "direct-go"), "0")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a direct child continue refuses its parent's removed managed worktree before execution", async function () {
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-direct-child-removed-worktree-");
    const { createInstance, instances, runTreeLockHosts } =
      makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        worktree: { mode: "managed", keep: true },
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ type: "script", script: touchScript("child-done") }],
            },
          },
        ],
      });
      commitAll(workspace, "add parent");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      const address = recordedChildAddress(parent, 0);
      const joined = await ChildRunStore.readJoined(workspace, address);
      const executionRoot = joined.launch?.executionCheckoutRoot;
      assert.ok(executionRoot);
      const appended = await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [{ type: "script", script: touchScript("follow-up") }],
        joined.rootRevision,
        100
      );
      const rootPath = runAddressFilePath(workspace, rootOf(address));
      const rootFile = await ChildRunStore.readRunFile(
        workspace,
        rootOf(address)
      );
      const enter = runTreeLockHosts.enter.bind(runTreeLockHosts);
      try {
        for (const lifecycleState of [
          WORKTREE_LIFECYCLE_STATES.BLOCKED,
          WORKTREE_LIFECYCLE_STATES.ORPHANED,
        ]) {
          runTreeLockHosts.enter = async (...args) => {
            const membership = await enter(...args);
            await WorkingFileManager.writeWorkingFileAtomic(rootPath, {
              ...rootFile,
              _runtime: {
                ...rootFile._runtime!,
                worktree: { ...rootFile._runtime!.worktree!, lifecycleState },
              },
            });
            return membership;
          };
          const blocked = createInstance();
          instances.push(blocked);
          await assert.rejects(
            blocked.continueChildRunDirectly(
              address,
              appended.definitionRevision
            ),
            /no longer an active checkout/
          );
          assert.strictEqual(
            await readWorkflowLock(workspace, address.workflowKey),
            null
          );
          await WorkingFileManager.writeWorkingFileAtomic(rootPath, rootFile);
        }
      } finally {
        runTreeLockHosts.enter = enter;
      }
      execFileSync(
        "git",
        ["-C", workspace, "worktree", "remove", "--force", executionRoot],
        { stdio: "ignore" }
      );
      const before = await parentRunRecord(workspace, rootOf(address));
      const direct = createInstance();
      instances.push(direct);
      await assert.rejects(
        direct.continueChildRunDirectly(address, appended.definitionRevision),
        { message: MANAGED_WORKTREE_DIRECTORY_MISSING_MESSAGE }
      );
      await WorkingFileManager.writeWorkingFileAtomic(rootPath, {
        ...rootFile,
        _runtime: {
          ...rootFile._runtime!,
          worktree: {
            ...rootFile._runtime!.worktree!,
            mode: WORKTREE_MODES.NAMED,
          },
        },
      });
      const unmanaged = createInstance();
      instances.push(unmanaged);
      await assert.rejects(
        unmanaged.continueChildRunDirectly(
          address,
          appended.definitionRevision
        ),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.ok(error.message.includes(executionRoot));
          assert.ok(!error.message.includes("Managed"));
          return true;
        }
      );
      await WorkingFileManager.writeWorkingFileAtomic(rootPath, rootFile);
      assert.deepStrictEqual(
        await parentRunRecord(workspace, rootOf(address)),
        before
      );
      assert.strictEqual(
        await readWorkflowLock(workspace, address.workflowKey),
        null
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
    }
  });

  test("a paused direct-continued child resumes in place by re-entering its root's tree lock", async () => {
    const workspace = makeTempDir("ctrlyoke-direct-child-pause-");
    const { createInstance, instances, runTreeLockHosts } =
      makeInstanceFactory(workspace);
    let releaseLeave!: () => void;
    const leaveGate = new Promise<void>((resolve) => {
      releaseLeave = resolve;
    });
    let leaving!: () => void;
    const leaveStarted = new Promise<void>((resolve) => {
      leaving = resolve;
    });
    const enter = runTreeLockHosts.enter.bind(runTreeLockHosts);
    let entries = 0;
    runTreeLockHosts.enter = async (...args) => {
      const membership = await enter(...args);
      if (++entries !== 1) return membership;
      return {
        ...membership,
        leave: async () => {
          await membership.leave();
          leaving();
          await leaveGate;
        },
      };
    };
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const root = rootOf(address);
      const revision = await appendHeldFollowUp(workspace, address, [
        { type: "script", script: touchScript("after-pause.txt") },
      ]);

      const direct = createInstance();
      instances.push(direct);
      const run = direct.continueChildRunDirectly(address, revision);
      await waitForFile(path.join(workspace, "direct-started"));
      await direct.pause();
      await fs.writeFile(path.join(workspace, "direct-go"), "0");
      await leaveStarted;
      assert.strictEqual(
        direct.promptQueue.getState().status,
        EXECUTION_STATES.PAUSED
      );
      // A paused child holds no tree lock, as a paused top-level run holds none.
      assert.strictEqual(
        await readWorkflowLock(workspace, root.workflowKey),
        null
      );

      // The in-place Resume takes the tree lock again under a fresh lease.
      const resumed = direct.resume();
      await resumed;
      assert.strictEqual(
        entries,
        2,
        "resume re-enters while the previous leave is pending"
      );
      await waitForFile(path.join(workspace, "after-pause.txt"));
      releaseLeave();
      await run;
      await direct.whenExecutionSettled();
      assert.strictEqual(
        direct.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(direct.promptQueue.getState().results)
      );
      assert.strictEqual(
        await readWorkflowLock(workspace, root.workflowKey),
        null,
        "the resume released the tree lock it took"
      );
      assert.deepStrictEqual(runTreeLockHosts.memberPaths(workspace, root), []);
    } finally {
      releaseLeave();
      await fs
        .writeFile(path.join(workspace, "direct-go"), "0")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a joined child is not continued directly while its root runs (Q6)", async () => {
    const workspace = makeTempDir("ctrlyoke-direct-child-q6-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ type: "script", script: touchScript("child.txt") }],
            },
          },
          { type: "script", script: startFinishScript("sentinel") },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "marker"));
      const address = recordedChildAddress(parent, 0);
      const revision =
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1;

      const direct = createInstance();
      instances.push(direct);
      await assert.rejects(direct.continueChildRunDirectly(address, revision), {
        message: PARENT_RUN_RUNNING_MESSAGE,
      });
      await assert.rejects(
        RunContinuationService.validateContinuationTarget(
          workspace,
          directContinuationOf(address)
        ),
        { message: PARENT_RUN_RUNNING_MESSAGE }
      );
      // The refusal left the root's own lock alone.
      assert.strictEqual(
        (await readWorkflowLock(workspace, address.workflowKey))
          ?.executingChildren,
        undefined
      );

      await fs.writeFile(path.join(workspace, "sentinel"), "go");
      await execution;
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  // ── Host-level undo of a joined child's append (design §6.6, 16c) ──

  const CHILD_FRAME_CLIENT = "browser:child-frame";

  /**
   * A dashboard client on the run-mode frame of `address` (design §8.3): a
   * real orchestrator on the workspace, the client opened down the child's
   * INLINE path. Edits and undo from the frame go through its join session.
   */
  async function openChildFrame(
    workspace: string,
    address: ChildRunAddress,
    hostId: string
  ): Promise<{
    orchestrator: ReturnType<typeof createInlineTestOrchestrator>;
    frame: Extract<WorkflowViewAddress, { kind: "inline" }>;
  }> {
    const orchestrator = createInlineTestOrchestrator(workspace, hostId);
    const inline = await inlineAddressOf(workspace, address);
    assert.ok(inline, "the child has an INLINE address");
    viewClientsAs(orchestrator, [[CHILD_FRAME_CLIENT, inline.base]]);
    let from: WorkflowViewAddress = inline.base;
    for (const segment of inline.inlinePath) {
      from = await orchestrator.openInlineProjection(
        CHILD_FRAME_CLIENT,
        from,
        segment
      );
    }
    assert.strictEqual(
      orchestrator.inlineProjectionTopFrameMode(CHILD_FRAME_CLIENT),
      INLINE_FRAME_MODES.RUN
    );
    return {
      orchestrator,
      frame: from as Extract<WorkflowViewAddress, { kind: "inline" }>,
    };
  }

  /** The root run's revision on disk: a joined child's commit moves it. */
  async function rootRevisionOf(
    workspace: string,
    address: ChildRunAddress
  ): Promise<number> {
    return (
      (await readRunFileAt(workspace, rootOf(address))).definitionRevision ?? 1
    );
  }

  /** What an undo must leave byte for byte when it is refused. */
  async function childFilesOnDisk(
    workspace: string,
    address: ChildRunAddress
  ): Promise<string[]> {
    return Promise.all([
      fs.readFile(runAddressFilePath(workspace, rootOf(address)), "utf8"),
      fs.readFile(WorkflowPaths.childRunStatePath(workspace, address), "utf8"),
    ]);
  }

  test("undo rebases runtime observed after the session read", async () => {
    const workspace = makeTempDir("ctrlyoke-undo-runtime-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const original = ChildDefinitionTransaction.mutate;
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const appended = await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [{ type: "script", script: NOOP_SCRIPT }],
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
        100
      );
      const { orchestrator, frame } = await openChildFrame(
        workspace,
        address,
        "undo-runtime"
      );
      const joined = (await ChildRunStore.readJoined(workspace, address))
        .workingFile;
      const id = joined.steps![0]._runtime!.stepId!;
      ChildDefinitionTransaction.mutate = (async (
        ...args: Parameters<typeof original>
      ) => {
        const statePath = WorkflowPaths.childRunStatePath(workspace, address);
        const state = JSON.parse(await fs.readFile(statePath, "utf8"));
        state.stepRuntime[id].completedAt = 123456789;
        await fs.writeFile(statePath, JSON.stringify(state));
        return original(...args);
      }) as typeof original;
      await orchestrator.syncStepsForUndoRedo(
        inlineMutation(frame, appended.definitionRevision),
        joined.steps!.slice(0, 1),
        null,
        CHILD_FRAME_CLIENT
      );
      const after = (await ChildRunStore.readJoined(workspace, address))
        .workingFile;
      assert.strictEqual(after.steps!.length, 1);
      assert.strictEqual(after.steps![0]._runtime?.completedAt, 123456789);
    } finally {
      ChildDefinitionTransaction.mutate = original;
      await disposeAll(instances, workspace);
    }
  });

  test("a continuation propagates an unreadable child manifest", async () => {
    expectNoJoinedChildren(
      "its child's manifest is deliberately unreadable, so the child cannot be classified"
    );
    shadowCheckExemption =
      "its child's manifest is deliberately unreadable, so its launch chain cannot be read";
    const workspace = makeTempDir("ctrlyoke-child-bad-manifest-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      await fs.writeFile(
        WorkflowPaths.runAddressManifestPath(workspace, address),
        "{"
      );
      await assert.rejects(
        RunContinuationService.validateContinuationTarget(
          workspace,
          directContinuationOf(address)
        ),
        /manifest is unreadable/
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a stale revision leaves a current child's timeline untouched", async () => {
    const workspace = makeTempDir("ctrlyoke-child-stale-timeline-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const paths = [
        WorkflowPaths.runAddressEventsPath(workspace, address),
        WorkflowPaths.runAddressManifestPath(workspace, address),
      ];
      const manifest = JSON.parse(await fs.readFile(paths[1], "utf8"));
      await fs.writeFile(
        paths[1],
        JSON.stringify({ ...manifest, schemaVersion: 999 })
      );
      const before = await Promise.all(
        paths.map((p) => fs.readFile(p, "utf8"))
      );
      const revision =
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1;
      await assert.rejects(
        RunContinuationService.appendStepsToRun(
          workspace,
          address,
          [{ type: "script", script: NOOP_SCRIPT }],
          revision + 1,
          100
        ),
        /revision/i
      );
      assert.deepStrictEqual(
        await Promise.all(paths.map((p) => fs.readFile(p, "utf8"))),
        before
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("the locked undo transform rejects a staged edit of an executed step", async () => {
    const workspace = makeTempDir("ctrlyoke-child-undo-recheck-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const joined = (await ChildRunStore.readJoined(workspace, address))
        .workingFile;
      const staged = [
        { ...joined.steps![0], script: NOOP_SCRIPT } as WorkflowStep,
      ];
      const before = await childFilesOnDisk(workspace, address);
      await assert.rejects(
        ChildDefinitionTransaction.mutate(
          workspace,
          address,
          joined.definitionRevision ?? 1,
          (current, ids) => transformUndoRedo(current, staged, undefined, ids),
          { action: RUN_CONTINUATION_ACTIONS.EDIT }
        ),
        /already run/
      );
      assert.deepStrictEqual(
        await childFilesOnDisk(workspace, address),
        before
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a nested child transaction appends and removes in the root wrapper", async () => {
    const workspace = makeTempDir("ctrlyoke-child-nested-transaction-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                {
                  type: "workflow",
                  workflow: {
                    steps: [{ type: "script", script: NOOP_SCRIPT }],
                  },
                },
              ],
            },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await rerunParent(parent);
      const child = launchedChild(instances, parent);
      const address = recordedChildAddress(child, 0);
      const revision =
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1;
      const appended = await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [{ type: "script", script: touchScript("nested.txt") }],
        revision,
        100
      );
      const root = await readRunFileAt(workspace, rootOf(address));
      const nested = wrapperBodyItems(
        wrapperBodyItems(root.steps![0])[0] as WorkflowStep
      );
      assert.strictEqual(nested.length, 2);
      assert.deepStrictEqual(scriptsOf(nested), [
        NOOP_SCRIPT,
        touchScript("nested.txt"),
      ]);
      await RunContinuationService.removeStepsAtRun(
        workspace,
        address,
        [1],
        appended.definitionRevision
      );
      const after = await readRunFileAt(workspace, rootOf(address));
      assert.deepStrictEqual(
        scriptsOf(
          wrapperBodyItems(wrapperBodyItems(after.steps![0])[0] as WorkflowStep)
        ),
        [NOOP_SCRIPT]
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("undoing a child's append is a wrapper replacement in its root, and a redo restores the same stable id", async () => {
    const workspace = makeTempDir("ctrlyoke-child-undo-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const appended = await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [{ type: "script", script: touchScript("appended.txt") }],
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
        100
      );
      const { orchestrator, frame } = await openChildFrame(
        workspace,
        address,
        "child-undo"
      );
      const withAppend = (await ChildRunStore.readJoined(workspace, address))
        .workingFile;
      assert.strictEqual(withAppend.steps?.length, 2);
      const appendedId = withAppend.steps![1]._runtime?.stepId;
      assert.ok(appendedId, "the appended step has a stable id");
      assert.strictEqual(
        wrapperBodyItems(
          (await readRunFileAt(workspace, rootOf(address))).steps![0]
        ).length,
        2
      );

      // Undo: the client's earlier list, ids included.
      await orchestrator.syncStepsForUndoRedo(
        inlineMutation(frame, appended.definitionRevision),
        withAppend.steps!.slice(0, 1),
        null,
        CHILD_FRAME_CLIENT
      );
      const undone = await rootRevisionOf(workspace, address);
      assert.strictEqual(undone, appended.definitionRevision + 1);
      const afterUndo = await readRunFileAt(workspace, rootOf(address));
      assert.deepStrictEqual(scriptsOf(wrapperBodyItems(afterUndo.steps![0])), [
        touchScript("child-done.txt"),
      ]);
      const joinedAfterUndo = (
        await ChildRunStore.readJoined(workspace, address)
      ).workingFile;
      assert.strictEqual(joinedAfterUndo.steps?.length, 1);
      assert.strictEqual(
        (await readRunFileAt(workspace, address)).steps?.length,
        1,
        "the derived copy follows the join"
      );

      // Redo: the later list, with the removed step's id.
      await orchestrator.syncStepsForUndoRedo(
        inlineMutation(frame, undone),
        withAppend.steps!,
        null,
        CHILD_FRAME_CLIENT
      );
      assert.strictEqual(await rootRevisionOf(workspace, address), undone + 1);
      const joinedAfterRedo = (
        await ChildRunStore.readJoined(workspace, address)
      ).workingFile;
      assert.deepStrictEqual(
        joinedAfterRedo.steps?.map((step) => step._runtime?.stepId),
        [withAppend.steps![0]._runtime?.stepId, appendedId]
      );
      assert.deepStrictEqual(
        scriptsOf(joinedAfterRedo.steps),
        scriptsOf(withAppend.steps)
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("undoing a joined child past an executed step is refused and writes nothing", async () => {
    const workspace = makeTempDir("ctrlyoke-child-undo-executed-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const { orchestrator, frame } = await openChildFrame(
        workspace,
        address,
        "child-undo-executed"
      );
      const revision =
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1;
      const joined = (await ChildRunStore.readJoined(workspace, address))
        .workingFile;
      const before = await childFilesOnDisk(workspace, address);

      // The executed step removed, and the executed step edited.
      for (const steps of [
        [] as WorkflowStep[],
        [{ ...joined.steps![0], script: NOOP_SCRIPT } as WorkflowStep],
      ]) {
        await assert.rejects(
          orchestrator.syncStepsForUndoRedo(
            inlineMutation(frame, revision),
            steps,
            null,
            CHILD_FRAME_CLIENT
          ),
          /already run/
        );
        assert.deepStrictEqual(
          await childFilesOnDisk(workspace, address),
          before,
          "the root and run.json are untouched"
        );
      }
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("undoing a joined child's definition while its run executes is refused and writes nothing", async () => {
    const workspace = makeTempDir("ctrlyoke-child-undo-running-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { address } = await runInlineChildToCompletion(
        workspace,
        createInstance,
        instances
      );
      const appended = await RunContinuationService.appendStepsToRun(
        workspace,
        address,
        [
          { type: "script", script: HELD_FOLLOW_UP_SCRIPT },
          { type: "script", script: touchScript("tail.txt") },
        ],
        (await readRunFileAt(workspace, address)).definitionRevision ?? 1,
        100
      );
      // Opened before the child runs: the frame's edit re-reads its runtime.
      const { orchestrator, frame } = await openChildFrame(
        workspace,
        address,
        "child-undo-running"
      );
      const direct = createInstance();
      instances.push(direct);
      const run = direct.continueChildRunDirectly(
        address,
        appended.definitionRevision
      );
      await waitForFile(path.join(workspace, "direct-started"));
      try {
        const joined = (await ChildRunStore.readJoined(workspace, address))
          .workingFile;
        const rootBefore = await fs.readFile(
          runAddressFilePath(workspace, rootOf(address)),
          "utf8"
        );
        // The pending tail is the only step this undo would drop.
        await assert.rejects(
          orchestrator.syncStepsForUndoRedo(
            inlineMutation(
              frame,
              joined.definitionRevision ?? appended.definitionRevision
            ),
            joined.steps!.slice(0, -1),
            null,
            CHILD_FRAME_CLIENT
          ),
          /Cannot undo or redo while the child run is in state running/
        );
        assert.strictEqual(
          await fs.readFile(
            runAddressFilePath(workspace, rootOf(address)),
            "utf8"
          ),
          rootBefore,
          "the root run file is untouched"
        );
      } finally {
        await fs.writeFile(path.join(workspace, "direct-go"), "0");
        await run;
      }
    } finally {
      await fs
        .writeFile(path.join(workspace, "direct-go"), "0")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a child run's own claimStepAtRun writes the child's run file, not its root's", async () => {
    const workspace = makeTempDir("ctrlyoke-child-claim-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const { parent, child } = await stopParentMidTwoStepChild(
        workspace,
        createInstance,
        instances
      );
      const rootAddress = parentRootOf(parent);
      const rootBefore = await runFileAndManifestBytes(workspace, rootAddress);
      const childFile = await readRunFileAt(workspace, child);
      // The interrupted first step is settled CANCELLED; the second is pending.
      const stepId = childFile.steps?.[1]?._runtime?.stepId;
      assert.ok(stepId);

      const claimed = await RunContinuationService.claimStepAtRun(
        workspace,
        child,
        stepId,
        Date.now()
      );

      assert.strictEqual(claimed.status, STEP_CLAIM_OUTCOMES.CLAIMED);
      const after = await readRunFileAt(workspace, child);
      assert.ok(after.steps?.[1]?._runtime?.startedAt);
      assert.deepStrictEqual(
        await runFileAndManifestBytes(workspace, rootAddress),
        rootBefore,
        "the root run is untouched"
      );
    } finally {
      await fs
        .writeFile(path.join(workspace, "sentinel"), "go")
        .catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("an inline child checks exported assets beside its parent's file", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-assets-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const missingAssetWarnings = async (child: WorkflowInstance) => {
      const address = child.getRunAddress();
      assert.ok(address, "the child has a run");
      const events = await new TimelineRecorder().readEvents(
        child.outputHistoryManager.getHistoryFilePath(address)
      );
      return events
        .filter(
          (event) =>
            event.eventType === TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED
        )
        .map(
          (event) =>
            (event.payload as { statusMessage: { message: string } })
              .statusMessage.message
        )
        .filter((message) => message.includes("missing exported assets"));
    };
    const runParent = async (): Promise<WorkflowInstance> => {
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        "completed",
        JSON.stringify(parent.promptQueue.getState().results)
      );
      return launchedChild(instances, parent);
    };
    const flows = path.join(workspace, "flows");
    const assets = path.join(flows, "parent.assets");
    const parentPath = path.join(flows, "parent.ctrlyoke.json");
    try {
      await fs.mkdir(assets, { recursive: true });
      await fs.writeFile(path.join(assets, "x.md"), "asset");
      // No `parent.assets` at the workspace root.
      await writeJson(parentPath, {
        steps: [
          {
            type: "workflow",
            workflow: { prompt: "Review @./parent.assets/x.md" },
          },
        ],
      });
      assert.deepStrictEqual(await missingAssetWarnings(await runParent()), []);

      await fs.rm(assets, { recursive: true, force: true });
      const warnings = await missingAssetWarnings(await runParent());
      assert.strictEqual(warnings.length, 1, JSON.stringify(warnings));
      assert.match(
        warnings[0],
        /missing exported assets: flows\/parent\.assets\./
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("an inline child gets a host var override substituted exactly once, named and linked without a path", async () => {
    const workspace = makeTempDir("ctrlyoke-inline-vars-");
    const recorder = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(recorder, () => new MockHarnessIntegration(undefined, false))
    );
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Vars parent",
        vars: { value: "authored", other: "EXPANDED", blank: "" },
        steps: [
          {
            type: "workflow",
            name: "check {{value}} in src/core",
            workflow: {
              type: "script",
              script:
                "node -e \"require('fs').writeFileSync('inline-var.txt','{{value}}')\"",
            },
          },
          {
            type: "workflow",
            // Substitutes to nothing: the default label, not the `{{…}}` text.
            name: "{{blank}}",
            workflow: { prompt: "say {{value}}" },
          },
        ],
        finalStep: {
          type: "workflow",
          workflow: { prompt: "final {{value}}" },
        },
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      // What `ctrlyoke run --var` does after loading.
      const workflowFile = parent.promptQueue.getWorkflowFile();
      parent.promptQueue.updateWorkflowProperty("vars", {
        ...workflowFile.vars,
        value: "cli-{{other}}",
      });
      await parent.promptQueue.updateWorkingFile(true);
      await parent.executeLoadedPromptFile();
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "inline-var.txt"), "utf8"),
        "cli-{{other}}"
      );
      assert.deepStrictEqual(recorder.sentPrompts, [
        "say cli-{{other}}",
        "final cli-{{other}}",
      ]);

      assert.strictEqual(
        launchedChild(instances, parent, 0).promptQueue.getState().workflowName,
        // Substituted once, with the host override: not "cli-EXPANDED".
        "check cli-{{other}} in src/core"
      );
      assert.strictEqual(
        launchedChild(instances, parent, 1).promptQueue.getState().workflowName,
        "Vars parent · step 2"
      );
      const finalChild = instanceAt(
        instances,
        recordedChildAddress(parent, "final", 1)
      );
      assert.strictEqual(
        finalChild?.promptQueue.getState().workflowName,
        "Vars parent · final step pass 1"
      );

      for (const step of state.steps) {
        assert.ok(isSubWorkflowStep(step));
        assert.ok(step._runtime?.childRun);
        // Cleared to undefined (dropped on write), never a path.
        assert.strictEqual(step._runtime?.resolvedWorkflowPath, undefined);
      }
      const events = await new TimelineRecorder().readEvents(
        parent.outputHistoryManager.getHistoryFilePath(
          state.workflowKey!,
          state.runRef!
        )
      );
      const settled = events.filter(
        (event) => event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
      );
      assert.strictEqual(settled.length, 3);
      for (const event of settled) {
        assert.ok(!("resolvedWorkflowPath" in (event.payload as object)));
      }
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("an inline step whose name does not substitute fails before any child is named", async () => {
    expectNoJoinedChildren("the inline child fails substitution before launch");
    const workspace = makeTempDir("ctrlyoke-inline-name-error-");
    const recorder = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(recorder, () => new MockHarnessIntegration(undefined, false))
    );
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Names parent",
        steps: [
          {
            type: "workflow",
            // `{{missing}}` is undefined, so the name does not substitute.
            name: "{{missing}} lane",
            workflow: { prompt: "hello" },
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      // The step substitutes as a whole before launching, so the undefined
      // variable fails it and no child takes the `{{…}}` text as its name
      // (`substituteInlineStepName` covers a caller that names first).
      const state = parent.promptQueue.getState();
      assert.notStrictEqual(state.status, "completed");
      assert.match(
        state.results[0]?.error ?? "",
        /variable "missing"/,
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(
        instances.filter((instance) => instance !== parent),
        []
      );
      assert.deepStrictEqual(recorder.sentPrompts, []);
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  /**
   * A lane script: marks itself started, then waits for every named sibling
   * to start too, so it can only succeed when the lanes run side by side.
   * With no siblings it holds until stopped.
   */
  async function writeLaneScript(workspace: string): Promise<void> {
    await fs.writeFile(
      path.join(workspace, "lane.js"),
      [
        "const fs = require('fs');",
        "const [self, ...others] = process.argv.slice(2);",
        "fs.writeFileSync(self + '-started', '');",
        "if (others.length === 0) {",
        "  setInterval(() => {}, 60000);",
        "} else {",
        "  const deadline = Date.now() + 15000;",
        "  const timer = setInterval(() => {",
        "    if (others.every((other) => fs.existsSync(other + '-started'))) {",
        "      clearInterval(timer);",
        "      process.exit(0);",
        "    }",
        "    if (Date.now() > deadline) process.exit(1);",
        "  }, 25);",
        "}",
      ].join("\n")
    );
  }

  /**
   * The run a parent's queue step recorded, as a comparable key (see
   * `runKeyOf`), or undefined before the step launched a child. `state`
   * defaults to the parent's live queue; pass a snapshot to read an earlier one.
   */
  function childRunKeyOf(
    parent: WorkflowInstance,
    stepIndex: number,
    state = parent.promptQueue.getState()
  ): string | undefined {
    const step = state.steps[stepIndex];
    const parentAddress = parent.getRunAddress();
    if (!step || !isSubWorkflowStep(step) || !parentAddress) return undefined;
    const address = childRunAddressOf(step._runtime, parentAddress);
    return address?.child ? addressKey(address) : undefined;
  }

  /** Each `subWorkflowSettled` payload the parent recorded, in step order. */
  async function settledOutputsByStep(
    parent: WorkflowInstance
  ): Promise<Array<{ stepIndex: number; output: SubWorkflowOutput }>> {
    const state = parent.promptQueue.getState();
    const events = await new TimelineRecorder().readEvents(
      parent.outputHistoryManager.getHistoryFilePath(
        state.workflowKey!,
        state.runRef!
      )
    );
    return events
      .flatMap((event) =>
        event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED &&
        event.target?.kind === FINAL_STEP_PHASES.QUEUE
          ? [{ stepIndex: event.target.stepIndex, output: event.payload }]
          : []
      )
      .sort((left, right) => left.stepIndex - right.stepIndex);
  }

  /** Each `subWorkflowSettled` outcome the parent recorded, in step order. */
  async function settledOutcomesByStep(
    parent: WorkflowInstance
  ): Promise<Array<{ stepIndex: number; outcome: unknown }>> {
    return (await settledOutputsByStep(parent)).map(
      ({ stepIndex, output }) => ({ stepIndex, outcome: output.outcome })
    );
  }

  test("records the failure message when the child cannot start", async () => {
    expectNoJoinedChildren("the inline child fails before publication");
    const workspace = makeTempDir("ctrlyoke-child-failure-summary-");
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      undefined,
      async () => {
        throw new Error(`broken\n \t ${"z".repeat(240)}`);
      }
    );
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        ...HEADLESS,
        steps: [{ type: "workflow", workflow: { prompt: "child prompt" } }],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();
      const [settled] = await settledOutputsByStep(parent);
      const failure = settled.output.outcome.failureMessage;
      assert.ok(failure?.includes("broken"), String(failure));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  const inlineLane = (
    name: string,
    script: string,
    extra: Record<string, unknown> = {}
  ) => ({
    type: "workflow",
    name,
    workflow: { type: "script", script, ...extra },
  });

  /** `inlineLane` as a typed step, for the queue and executor seams. */
  const inlineLaneStep = (name: string, script: string): SubWorkflowStep => ({
    type: STEP_TYPES.WORKFLOW,
    name,
    workflow: { type: STEP_TYPES.SCRIPT, script },
  });

  test("runs inline script lanes side by side and records each on its own member target", async () => {
    const workspace = makeTempDir("ctrlyoke-parallel-lanes-");
    const { createInstance, instances, concurrentLaunches } =
      makeInstanceFactory(workspace);
    try {
      await writeLaneScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Lanes",
        steps: [
          {
            parallel: [
              inlineLane("Lane A", "node lane.js a b"),
              inlineLane("Lane B", "node lane.js b a"),
            ],
            failFast: false,
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(concurrentLaunches, [true, true]);
      for (const stepIndex of [0, 1]) {
        assert.strictEqual(
          launchedChild(instances, parent, stepIndex).promptQueue.getState()
            .status,
          "completed"
        );
      }
      const events = await new TimelineRecorder().readEvents(
        parent.outputHistoryManager.getHistoryFilePath(
          state.workflowKey!,
          state.runRef!
        )
      );
      const settled = events.filter(
        (event) => event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
      );
      assert.deepStrictEqual(
        settled
          .map((event) => ({
            target: event.target,
            child: (event.payload as SubWorkflowOutput).child,
          }))
          .sort(
            (left, right) =>
              (left.target as { stepIndex: number }).stepIndex -
              (right.target as { stepIndex: number }).stepIndex
          ),
        [0, 1].map((stepIndex) => ({
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
          // Each member's settlement names its own segment and attempt.
          child: recordedChildAddress(parent, stepIndex).child[0],
        }))
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("stopping the parent stops every running lane", async () => {
    const workspace = makeTempDir("ctrlyoke-parallel-lanes-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeLaneScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              inlineLane("Lane A", "node lane.js a"),
              inlineLane("Lane B", "node lane.js b"),
            ],
            failFast: false,
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-started"));
      await waitForFile(path.join(workspace, "b-started"));
      // Each lane's script is running; wait until the parent has recorded
      // both children (their handles are attached) and both are RUNNING.
      await waitFor("both lanes attached and running", () =>
        [0, 1].every((stepIndex) => {
          const childRun = childRunKeyOf(parent, stepIndex);
          return instances.some(
            (instance) =>
              instance !== parent &&
              childRun !== undefined &&
              runKeyOf(instance) === childRun &&
              instance.promptQueue.getState().status ===
                EXECUTION_STATES.RUNNING
          );
        })
      );
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });

      assert.strictEqual(parent.promptQueue.getState().status, "stopped");
      assert.strictEqual(parentStops(), 1, "parent confirmed STOPPED once");
      assert.strictEqual(await readExecutionState(parent), "stopped");
      for (const stepIndex of [0, 1]) {
        assert.strictEqual(
          launchedChild(instances, parent, stepIndex).promptQueue.getState()
            .status,
          "stopped"
        );
      }
      assert.deepStrictEqual(
        await settledOutcomesByStep(parent),
        [0, 1].map((stepIndex) => ({
          stepIndex,
          outcome: {
            status: PROMPT_TERMINAL_STATUS.CANCELLED,
            cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT,
          },
        }))
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a failing lane cancels its running sibling under failFast and fails the parent", async () => {
    const workspace = makeTempDir("ctrlyoke-parallel-lanes-failfast-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeLaneScript(workspace);
      await fs.writeFile(
        path.join(workspace, "fail.js"),
        "const fs = require('fs');" +
          "const t = setInterval(() => {" +
          "if (fs.existsSync('b-started')) { clearInterval(t); process.exit(1); }" +
          "}, 25);"
      );
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              inlineLane("Failing lane", "node fail.js"),
              inlineLane("Held lane", "node lane.js b"),
            ],
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await withoutStopFallback(() => parent.executeLoadedPromptFile());

      const state = parent.promptQueue.getState();
      // The sibling's cancellation came from the group, so the group fails
      // for the failing lane's reason under its onFail (stopWorkflow), as it
      // would with prompt members, instead of stopping the parent.
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.ERROR,
        JSON.stringify(state.results)
      );
      assert.strictEqual(await readExecutionState(parent), "error");
      assert.strictEqual(
        launchedChild(instances, parent, 1).promptQueue.getState().status,
        "stopped"
      );
      assert.deepStrictEqual(
        state.steps.map((step) => step._runtime?.terminalStatus),
        [PROMPT_TERMINAL_STATUS.FAILED, PROMPT_TERMINAL_STATUS.CANCELLED]
      );
      assert.match(state.results[0].error ?? "", /exited with code 1/);
      const settled = await settledOutcomesByStep(parent);
      assert.deepStrictEqual(
        settled.map(({ stepIndex, outcome }) => ({
          stepIndex,
          status: (outcome as { status: string }).status,
        })),
        [
          { stepIndex: 0, status: PROMPT_TERMINAL_STATUS.FAILED },
          { stepIndex: 1, status: PROMPT_TERMINAL_STATUS.CANCELLED },
        ]
      );
      assert.strictEqual(
        (settled[1].outcome as { cancelledBy?: string }).cancelledBy,
        SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT,
        "a fail-fast-stopped lane is a sibling cancellation, not a user stop"
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  /** `node gate.js <name>` records each run, then exits once <name>-go exists. */
  async function writeGateScript(workspace: string): Promise<void> {
    await fs.writeFile(
      path.join(workspace, "gate.js"),
      [
        "const fs = require('fs');",
        "const name = process.argv[2];",
        "fs.appendFileSync(name + '-runs', 'ran\\n');",
        "const timer = setInterval(() => {",
        "  if (fs.existsSync(name + '-go')) {",
        "    clearInterval(timer);",
        "    process.exit(0);",
        "  }",
        "}, 25);",
      ].join("\n")
    );
  }

  /** The newest instance running a parent step's recorded child run. */
  function laneChildOf(
    instances: readonly WorkflowInstance[],
    parent: WorkflowInstance,
    stepIndex: number
  ): WorkflowInstance | undefined {
    // Each member has its own segment, so the address tells lanes apart.
    const childRun = childRunKeyOf(parent, stepIndex);
    return [...instances]
      .reverse()
      .find(
        (instance) =>
          instance !== parent &&
          childRun !== undefined &&
          runKeyOf(instance) === childRun
      );
  }

  /**
   * Wait until each lane's child runs and its gate script (`lanes`, by name)
   * has started: a stop that lands before the script spawns is not the stop
   * these tests are about.
   */
  async function waitForLanesRunning(
    workspace: string,
    instances: readonly WorkflowInstance[],
    parent: WorkflowInstance,
    lanes: Readonly<Record<number, string>>
  ): Promise<void> {
    const stepIndices = Object.keys(lanes).map(Number);
    for (const stepIndex of stepIndices) {
      await waitForFile(path.join(workspace, `${lanes[stepIndex]}-runs`));
    }
    await waitFor("every lane attached and running", () =>
      stepIndices.every(
        (stepIndex) =>
          laneChildOf(instances, parent, stepIndex)?.promptQueue.getState()
            .status === EXECUTION_STATES.RUNNING
      )
    );
  }

  /**
   * "Run alongside the current step": promote the running step into a group
   * with `step` and start it beside the anchor, through the same queue and
   * executor seams `executeEphemeralParallelPrompt` uses.
   */
  async function promoteBesideRunningStep(
    parent: WorkflowInstance,
    step: WorkflowStep,
    failFast: boolean
  ): Promise<void> {
    const insertion = await parent.promptQueue.promoteStepToParallelGroup(
      parent.promptQueue.getState().currentIndex,
      step,
      { failFast }
    );
    const join = await parent.workflowExecutor.joinRunningParallelGroup(
      insertion.stepIndex
    );
    assert.ok(join.accepted, JSON.stringify(join));
  }

  const AFTER_SCRIPT_STEP = {
    type: "script",
    script: "node -e \"require('fs').writeFileSync('after','')\"",
  };

  /**
   * Run `members` (a three-member group, then AFTER_SCRIPT_STEP) at width 2
   * and pause it while the first two (gates `a` and `b`) run: the group stops
   * dispatching the third and returns `paused` with the head still inside
   * it. Then stop, and check the stop confirms and a continue re-enters the
   * group, running only its unstarted member.
   */
  async function stopsRunPausedInsideGroup(
    prefix: string,
    members: readonly Record<string, unknown>[],
    waitForMembersRunning: (
      workspace: string,
      instances: readonly WorkflowInstance[],
      parent: WorkflowInstance
    ) => Promise<void>
  ): Promise<void> {
    const workspace = makeTempDir(prefix);
    const { createInstance, instances } = makeInstanceFactory(workspace);
    configService.setCliOverlay({ queue: { maxParallelSteps: 2 } });
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ parallel: members, failFast: false }, AFTER_SCRIPT_STEP],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForMembersRunning(workspace, instances, parent);

      await parent.pause();
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await fs.writeFile(path.join(workspace, "b-go"), "");
      await settlesWithin("the paused execution", execution);
      const paused = parent.promptQueue.getState();
      assert.strictEqual(
        paused.status,
        EXECUTION_STATES.PAUSED,
        JSON.stringify(paused.results)
      );
      assert.strictEqual(paused.currentIndex, 0, "the head stays in the group");
      assert.deepStrictEqual(
        paused.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.PENDING]
      );

      const cancellations = recordAttemptCancellations(parent);
      await withoutStopFallback(() => settlesWithin("the stop", parent.stop()));
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(parentStops(), 1);
      assert.deepStrictEqual(cancellations(), [], "no attempt was cancelled");
      // The stop cancelled nothing: the settled members stay COMPLETED and the
      // unstarted one stays pending for the Continue.
      assert.deepStrictEqual(
        stopped.results.slice(0, 4).map((result) => result.status),
        [
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.PENDING,
          STEP_STATUS.PENDING,
        ]
      );
      // No executor finalizes this run: the transition reaches the manifest
      // through the instance's queued history write.
      const deadline = Date.now() + 10000;
      let manifestState = await readExecutionState(parent);
      while (manifestState !== "stopped" && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        manifestState = await readExecutionState(parent);
      }
      assert.strictEqual(manifestState, "stopped");
      assert.strictEqual(stopped.currentIndex, 0);
      await assert.rejects(fs.access(path.join(workspace, "c-ran")));

      // A continue re-enters the group: the settled members are recovered,
      // only the unstarted one runs, and the run then moves past the group.
      configService.setCliOverlay({});
      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent))
      );
      const resumed = parent.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      assert.deepStrictEqual(
        resumed.results.slice(0, 4).map((result) => result.status),
        [
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
        ]
      );
      assert.strictEqual(await countLines(path.join(workspace, "a-runs")), 1);
      assert.strictEqual(await countLines(path.join(workspace, "b-runs")), 1);
      await fs.access(path.join(workspace, "c-ran"));
      await fs.access(path.join(workspace, "after"));
    } finally {
      configService.setCliOverlay({});
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(workspace, "b-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  }

  const WRITE_C_RAN = "node -e \"require('fs').writeFileSync('c-ran','')\"";

  test("stopping a top-level run paused inside a parallel group confirms STOPPED, and a continue re-enters the group", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    await stopsRunPausedInsideGroup(
      "ctrlyoke-paused-group-stop-",
      [
        { type: "script", script: "node gate.js a" },
        { type: "script", script: "node gate.js b" },
        { type: "script", script: WRITE_C_RAN },
      ],
      async (workspace) => {
        await waitForFile(path.join(workspace, "a-runs"));
        await waitForFile(path.join(workspace, "b-runs"));
      }
    );
  });

  test("stopping a parent paused inside a group of lanes confirms STOPPED, and a continue re-enters the group", async () => {
    await stopsRunPausedInsideGroup(
      "ctrlyoke-paused-lane-group-stop-",
      [
        inlineLane("Lane A", "node gate.js a"),
        inlineLane("Lane B", "node gate.js b"),
        inlineLane("Lane C", WRITE_C_RAN),
      ],
      (workspace, instances, parent) =>
        waitForLanesRunning(workspace, instances, parent, { 0: "a", 1: "b" })
    );
  });

  test("stopping a sequential run paused at a step boundary keeps its next step pending, and a continue runs it", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-paused-sequential-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "script", script: "node gate.js a" },
          { type: "script", script: WRITE_C_RAN },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));

      await parent.pause();
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await settlesWithin("the paused execution", execution);
      const paused = parent.promptQueue.getState();
      assert.strictEqual(paused.status, EXECUTION_STATES.PAUSED);
      assert.strictEqual(paused.currentIndex, 1);

      const cancellations = recordAttemptCancellations(parent);
      await withoutStopFallback(() => settlesWithin("the stop", parent.stop()));
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(parentStops(), 1);
      assert.deepStrictEqual(cancellations(), [], "no attempt was cancelled");
      assert.strictEqual(
        stopped.currentIndex,
        1,
        "the next step is not skipped"
      );
      assert.deepStrictEqual(
        stopped.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.PENDING, STEP_STATUS.PENDING]
      );
      await assert.rejects(fs.access(path.join(workspace, "c-ran")));

      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent))
      );
      const resumed = parent.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      assert.deepStrictEqual(
        resumed.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED]
      );
      assert.strictEqual(await countLines(path.join(workspace, "a-runs")), 1);
      await fs.access(path.join(workspace, "c-ran"));
      await fs.access(path.join(workspace, "after"));
    } finally {
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a stop landing as a parallel group confirms PAUSED waits for it to unwind instead of the detector", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-paused-group-unwind-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    configService.setCliOverlay({ queue: { maxParallelSteps: 2 } });
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              { type: "script", script: "node gate.js a" },
              { type: "script", script: "node gate.js b" },
              { type: "script", script: WRITE_C_RAN },
            ],
            failFast: false,
          },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));
      await waitForFile(path.join(workspace, "b-runs"));

      // Stop the moment the group confirms PAUSED, while the executor is
      // still unwinding from it.
      const cancellations = recordAttemptCancellations(parent);
      let stop: Promise<void> | undefined;
      let liveAtStop: boolean | undefined;
      parent.promptQueue.onDidChangeState((state) => {
        if (stop || state.status !== EXECUTION_STATES.PAUSED) return;
        liveAtStop = parent.workflowExecutor.hasLiveExecution();
        stop = parent.stop();
      });
      await withoutStopFallback(async () => {
        await parent.pause();
        await fs.writeFile(path.join(workspace, "a-go"), "");
        await fs.writeFile(path.join(workspace, "b-go"), "");
        await settlesWithin("the paused execution", execution);
        await waitFor("the stop to start", () => stop !== undefined);
        await settlesWithin("the stop", stop!);
      });
      assert.strictEqual(liveAtStop, true, "the stop landed mid-unwind");
      assert.deepStrictEqual(cancellations(), [], "no attempt was cancelled");
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(stopped.currentIndex, 0);
      assert.deepStrictEqual(
        stopped.results.slice(0, 4).map((result) => result.status),
        [
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.PENDING,
          STEP_STATUS.PENDING,
        ]
      );
      await assert.rejects(fs.access(path.join(workspace, "c-ran")));
    } finally {
      configService.setCliOverlay({});
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(workspace, "b-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  /**
   * Run a two-member gated group (a third member unstarted, a step after
   * it), pause it, and run `press` the moment the group confirms PAUSED,
   * while the executor is still unwinding from the pause. Whatever `press`
   * does, it must end the run STOPPED with nothing cancelled and nothing
   * skipped, without stop()'s 10 s fallback, and a later Continue must run
   * the rest. Returns the feedback the instance raised meanwhile.
   */
  async function pressesWhileAPauseUnwinds(
    prefix: string,
    press: (parent: WorkflowInstance) => Promise<void>[]
  ): Promise<UserFeedback[]> {
    const workspace = makeTempDir(prefix);
    const feedback = new RecordingFeedbackSink();
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      undefined,
      undefined,
      undefined,
      feedback
    );
    configService.setCliOverlay({ queue: { maxParallelSteps: 2 } });
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              { type: "script", script: "node gate.js a" },
              { type: "script", script: "node gate.js b" },
              { type: "script", script: WRITE_C_RAN },
            ],
            failFast: false,
          },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));
      await waitForFile(path.join(workspace, "b-runs"));

      const cancellations = recordAttemptCancellations(parent);
      let presses: Promise<void>[] | undefined;
      let unsettledAtPress: boolean | undefined;
      parent.promptQueue.onDidChangeState((state) => {
        if (presses || state.status !== EXECUTION_STATES.PAUSED) return;
        // The paused execution has not settled (it clears startPending).
        unsettledAtPress = parent.startPending;
        presses = press(parent);
      });
      await withoutStopFallback(async () => {
        await parent.pause();
        await fs.writeFile(path.join(workspace, "a-go"), "");
        await fs.writeFile(path.join(workspace, "b-go"), "");
        await settlesWithin("the paused execution", execution);
        await waitFor("the presses", () => presses !== undefined);
        for (const pressed of presses!) {
          await settlesWithin("a press", pressed);
        }
      });
      assert.strictEqual(unsettledAtPress, true, "pressed mid-unwind");
      assert.deepStrictEqual(cancellations(), [], "no attempt was cancelled");
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(stopped.currentIndex, 0);
      assert.deepStrictEqual(
        stopped.results.slice(0, 4).map((result) => result.status),
        [
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.PENDING,
          STEP_STATUS.PENDING,
        ]
      );
      await assert.rejects(fs.access(path.join(workspace, "c-ran")));
      const raised = [...feedback.notices];

      // Nothing was skipped: a later Continue runs the unstarted member.
      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent))
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      await fs.access(path.join(workspace, "c-ran"));
      await fs.access(path.join(workspace, "after"));
      return raised;
    } finally {
      configService.setCliOverlay({});
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(workspace, "b-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  }

  const continueIgnoredNotice: UserFeedback = {
    severity: USER_FEEDBACK_SEVERITY.INFO,
    message: PAUSED_STOP_IGNORES_CONTINUE_MESSAGE,
  };

  test("a Continue pressed while a stop waits for a pause to unwind is ignored with a notice, and the stop cancels nothing", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const raised = await pressesWhileAPauseUnwinds(
      "ctrlyoke-paused-stop-continue-race-",
      (parent) => [parent.stop(), parent.resume()]
    );
    assert.deepStrictEqual(raised, [continueIgnoredNotice]);
  });

  test("a stop pressed after a Continue, while the pause still unwinds, stops the paused run and cancels nothing", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const raised = await pressesWhileAPauseUnwinds(
      "ctrlyoke-paused-continue-stop-unwind-",
      (parent) => [parent.resume(), parent.stop()]
    );
    // The Continue came first, so it was not ignored: the stop overtook it.
    assert.deepStrictEqual(raised, []);
  });

  test("a second stop of a paused run while its pause unwinds joins the first and cancels nothing", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    await pressesWhileAPauseUnwinds(
      "ctrlyoke-paused-double-stop-unwind-",
      (parent) => [parent.stop(), parent.stop()]
    );
  });

  test("a second stop of an idle paused run joins the first and skips nothing", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-paused-double-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "script", script: "node gate.js a" },
          { type: "script", script: WRITE_C_RAN },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));
      await parent.pause();
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await settlesWithin("the paused execution", execution);
      assert.strictEqual(parent.startPending, false, "the pause has settled");

      // A parent's forwarded stop beside a direct one, or a double click.
      const cancellations = recordAttemptCancellations(parent);
      await withoutStopFallback(async () => {
        const first = parent.stop();
        const second = parent.stop();
        await settlesWithin("the second stop", second);
        await settlesWithin("the first stop", first);
      });
      assert.deepStrictEqual(cancellations(), [], "no attempt was cancelled");
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(stopped.status, EXECUTION_STATES.STOPPED);
      assert.strictEqual(stopped.currentIndex, 1);
      assert.deepStrictEqual(
        stopped.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.PENDING, STEP_STATUS.PENDING]
      );

      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent))
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      await fs.access(path.join(workspace, "c-ran"));
    } finally {
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a stop landing after a Continue resumed a paused run, before its setup began, stops it without skipping the next step", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-paused-continue-stop-race-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "script", script: "node gate.js a" },
          { type: "script", script: WRITE_C_RAN },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));
      await parent.pause();
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await settlesWithin("the paused execution", execution);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.PAUSED
      );

      // Continue makes the run RUNNING at once but begins its setup only
      // after persisting that; the stop lands in between.
      const cancellations = recordAttemptCancellations(parent);
      await withoutStopFallback(async () => {
        const resume = parent.resume();
        assert.strictEqual(
          parent.promptQueue.getState().status,
          EXECUTION_STATES.RUNNING
        );
        await settlesWithin("the stop", parent.stop());
        await settlesWithin("the overtaken continue", resume);
      });
      assert.deepStrictEqual(cancellations(), [], "no attempt was cancelled");
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(stopped.currentIndex, 1);
      assert.deepStrictEqual(
        stopped.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.PENDING, STEP_STATUS.PENDING]
      );
      await assert.rejects(fs.access(path.join(workspace, "c-ran")));

      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent))
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      await fs.access(path.join(workspace, "c-ran"));
      await fs.access(path.join(workspace, "after"));
    } finally {
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("disposing a lane's child paused inside a group stops the parent at the join and keeps the child's pause", async () => {
    const workspace = makeTempDir("ctrlyoke-paused-lane-dispose-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      // Lane A's child pauses at the boundary after its first step.
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [
          { type: "script", script: "node gate.js a" },
          {
            type: "script",
            script: "node -e \"require('fs').writeFileSync('a-after','')\"",
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              { type: "workflow", workflow: "child.ctrlyoke.json" },
              inlineLane("Lane B", "node gate.js b"),
            ],
            failFast: false,
          },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForLanesRunning(workspace, instances, parent, {
        0: "a",
        1: "b",
      });
      const pausedChild = laneChildOf(instances, parent, 0)!;

      await parent.pause();
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await fs.writeFile(path.join(workspace, "b-go"), "");
      await waitForChildPausedCycle(pausedChild);
      await waitFor(
        "lane B to settle",
        () =>
          parent.promptQueue.getState().results[1]?.status ===
          STEP_STATUS.COMPLETED
      );
      // The paused lane never finishes on its own: the parent waits PAUSING.
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.PAUSING
      );

      pausedChild.dispose();
      await withoutStopFallback(() =>
        settlesWithin("the parent's execution", execution)
      );
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(
        state.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.COMPLETED, STEP_STATUS.PENDING]
      );
      assert.strictEqual(await readExecutionState(pausedChild), "paused");
      await assert.rejects(fs.access(path.join(workspace, "a-after")));
      await assert.rejects(fs.access(path.join(workspace, "after")));
    } finally {
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(workspace, "b-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("stopping one lane's child directly lets its sibling finish, stops the parent at the join, and a continue reattaches that lane", async () => {
    const workspace = makeTempDir("ctrlyoke-parallel-lane-user-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              inlineLane("Stopped lane", "node gate.js a"),
              inlineLane("Sibling lane", "node gate.js b"),
            ],
            failFast: true,
          },
          {
            type: "script",
            script: "node -e \"require('fs').writeFileSync('after','')\"",
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));
      await waitForFile(path.join(workspace, "b-runs"));
      const childOf = (stepIndex: number) =>
        laneChildOf(instances, parent, stepIndex);
      await waitFor("both lanes attached and running", () =>
        [0, 1].every(
          (stepIndex) =>
            childOf(stepIndex)?.promptQueue.getState().status ===
            EXECUTION_STATES.RUNNING
        )
      );
      const stoppedChild = childOf(0)!;
      const siblingChild = childOf(1)!;
      const stoppedChildRun = runKeyOf(stoppedChild);

      await withoutStopFallback(() => stoppedChild.stop());
      await waitFor(
        "the stopped lane settles CANCELLED",
        () =>
          parent.promptQueue.getState().results[0]?.status ===
          STEP_STATUS.CANCELLED
      );
      // Only that member settled: the parent keeps running its sibling, and
      // even failFast does not cancel it, because nothing failed.
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.RUNNING
      );
      assert.strictEqual(
        siblingChild.promptQueue.getState().status,
        EXECUTION_STATES.RUNNING
      );

      await fs.writeFile(path.join(workspace, "b-go"), "");
      await withoutStopFallback(() => execution);

      const stoppedState = parent.promptQueue.getState();
      assert.strictEqual(
        stoppedState.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stoppedState.results)
      );
      assert.strictEqual(parentStops(), 1, "parent confirmed STOPPED once");
      assert.strictEqual(await readExecutionState(parent), "stopped");
      assert.deepStrictEqual(
        stoppedState.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.COMPLETED, STEP_STATUS.PENDING]
      );
      assert.strictEqual(
        siblingChild.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      await assert.rejects(fs.access(path.join(workspace, "after")));
      assert.deepStrictEqual(await settledOutcomesByStep(parent), [
        {
          stepIndex: 0,
          outcome: {
            status: PROMPT_TERMINAL_STATUS.CANCELLED,
            cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
          },
        },
        {
          stepIndex: 1,
          outcome: { status: PROMPT_TERMINAL_STATUS.COMPLETED },
        },
      ]);

      // Continuing recovers the completed sibling and reattaches the stopped
      // lane to its recorded child (D6), which re-runs its interrupted step.
      const launchesBefore = instances.length;
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await parent.executeContinuationAtRun(
        stoppedState.workflowKey!,
        stoppedState.runRef!,
        stoppedState.definitionRevision
      );

      const resumed = parent.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      assert.deepStrictEqual(
        resumed.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED]
      );
      assert.strictEqual(childRunKeyOf(parent, 0, resumed), stoppedChildRun);
      assert.strictEqual(
        instances.length,
        launchesBefore + 1,
        "only the stopped lane launched again"
      );
      const continuedChild = instances[instances.length - 1];
      assert.strictEqual(runKeyOf(continuedChild), stoppedChildRun);
      assert.strictEqual(
        continuedChild.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "a-runs"), "utf8"),
        "ran\nran\n"
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "b-runs"), "utf8"),
        "ran\n"
      );
      await fs.access(path.join(workspace, "after"));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a lane stopped directly before a host restart is reattached when the restarted parent continues", async () => {
    const workspace = makeTempDir("ctrlyoke-parallel-lane-restart-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              inlineLane("Sibling lane", "node gate.js b"),
              inlineLane("Stopped lane", "node gate.js a"),
            ],
            failFast: true,
          },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForLanesRunning(workspace, instances, parent, {
        0: "b",
        1: "a",
      });
      const laneRunRefs = [0, 1].map((stepIndex) =>
        childRunKeyOf(parent, stepIndex)
      );

      await withoutStopFallback(() =>
        laneChildOf(instances, parent, 1)!.stop()
      );
      const { workflowKey, runRef, workingFilePath } =
        parent.promptQueue.getState();
      const readParentFile = async () =>
        JSON.parse(await fs.readFile(workingFilePath!, "utf8")) as {
          definitionRevision?: number;
          steps: WorkflowStep[];
        };
      // The host dies here: the stopped lane's CANCELLED is on disk, its
      // sibling is still running, and the group never joined.
      const deadline = Date.now() + 10000;
      let crashed = await fs.readFile(workingFilePath!, "utf8");
      while (
        (JSON.parse(crashed) as { steps: WorkflowStep[] }).steps[1]._runtime
          ?.terminalStatus !== PROMPT_TERMINAL_STATUS.CANCELLED
      ) {
        assert.ok(Date.now() < deadline, "the stopped lane reaches disk");
        await new Promise((resolve) => setTimeout(resolve, 20));
        crashed = await fs.readFile(workingFilePath!, "utf8");
      }
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.RUNNING
      );
      const crashedSteps = (JSON.parse(crashed) as { steps: WorkflowStep[] })
        .steps;
      assert.strictEqual(crashedSteps[0]._runtime?.completedAt, undefined);

      // This process lives on, so end the old host's execution and put back
      // the run file as the crash left it; a restarted host would reclaim
      // the dead process's runner lock, so remove it the same way.
      await withoutStopFallback(async () => {
        await parent.stop();
        await execution;
      });
      for (const instance of instances) {
        await instance.whenExecutionSettled();
        instance.dispose();
      }
      await fs.writeFile(workingFilePath!, crashed);
      await fs.rm(WorkflowPaths.runnerLockPath(workspace, workflowKey!), {
        force: true,
      });

      const restarted = createInstance();
      instances.push(restarted);
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await fs.writeFile(path.join(workspace, "b-go"), "");
      await withoutStopFallback(() =>
        restarted.executeContinuationAtRun(
          workflowKey!,
          runRef!,
          (JSON.parse(crashed) as { definitionRevision?: number })
            .definitionRevision ?? 1
        )
      );

      const resumed = restarted.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      assert.deepStrictEqual(
        resumed.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED, STEP_STATUS.COMPLETED]
      );
      // Both lanes reattached to their recorded child runs (D6) and re-ran
      // the step the stop or the restart interrupted.
      assert.deepStrictEqual(
        [0, 1].map((stepIndex) => childRunKeyOf(restarted, stepIndex, resumed)),
        laneRunRefs
      );
      for (const stepIndex of [0, 1]) {
        assert.strictEqual(
          laneChildOf(instances, restarted, stepIndex)?.promptQueue.getState()
            .status,
          EXECUTION_STATES.COMPLETED
        );
      }
      for (const lane of ["a", "b"]) {
        assert.strictEqual(
          await fs.readFile(path.join(workspace, `${lane}-runs`), "utf8"),
          "ran\nran\n",
          lane
        );
      }
      assert.deepStrictEqual(
        (await readParentFile()).steps
          .slice(0, 2)
          .map((step) => step._runtime?.terminalStatus),
        [PROMPT_TERMINAL_STATUS.COMPLETED, PROMPT_TERMINAL_STATUS.COMPLETED]
      );
      await fs.access(path.join(workspace, "after"));
    } finally {
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(workspace, "b-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("a promoted workflow anchor whose child is stopped directly lets its sibling finish and stops the parent at the join", async () => {
    const workspace = makeTempDir("ctrlyoke-promoted-anchor-user-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [inlineLane("Anchor lane", "node gate.js a"), AFTER_SCRIPT_STEP],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForLanesRunning(workspace, instances, parent, { 0: "a" });
      await promoteBesideRunningStep(
        parent,
        inlineLaneStep("Sibling lane", "node gate.js b"),
        false
      );
      await waitForLanesRunning(workspace, instances, parent, {
        0: "a",
        1: "b",
      });
      const anchorChild = laneChildOf(instances, parent, 0)!;
      const siblingChild = laneChildOf(instances, parent, 1)!;
      const anchorRunRef = runKeyOf(anchorChild);

      await withoutStopFallback(() => anchorChild.stop());
      await waitFor(
        "the anchor settles CANCELLED",
        () =>
          parent.promptQueue.getState().results[0]?.status ===
          STEP_STATUS.CANCELLED
      );
      // The anchor follows the member rule although it runs on the
      // sequential path: its sibling keeps running.
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.RUNNING
      );
      assert.strictEqual(
        siblingChild.promptQueue.getState().status,
        EXECUTION_STATES.RUNNING
      );

      await fs.writeFile(path.join(workspace, "b-go"), "");
      await withoutStopFallback(() => execution);
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(parentStops(), 1, "parent confirmed STOPPED once");
      assert.deepStrictEqual(
        stopped.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.COMPLETED, STEP_STATUS.PENDING]
      );
      await assert.rejects(fs.access(path.join(workspace, "after")));
      assert.deepStrictEqual((await settledOutcomesByStep(parent))[0], {
        stepIndex: 0,
        outcome: {
          status: PROMPT_TERMINAL_STATUS.CANCELLED,
          cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
        },
      });

      await fs.writeFile(path.join(workspace, "a-go"), "");
      await withoutStopFallback(() => continueParent(parent));
      const resumed = parent.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      assert.strictEqual(childRunKeyOf(parent, 0, resumed), anchorRunRef);
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "a-runs"), "utf8"),
        "ran\nran\n"
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "b-runs"), "utf8"),
        "ran\n"
      );
      await fs.access(path.join(workspace, "after"));
    } finally {
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(workspace, "b-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("fail-fast cancels a promoted workflow anchor as a sibling and fails the parent", async () => {
    const workspace = makeTempDir("ctrlyoke-promoted-anchor-failfast-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [inlineLane("Anchor lane", "node gate.js a"), AFTER_SCRIPT_STEP],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForLanesRunning(workspace, instances, parent, { 0: "a" });
      const anchorChild = laneChildOf(instances, parent, 0)!;
      await promoteBesideRunningStep(
        parent,
        {
          type: STEP_TYPES.SCRIPT,
          name: "Failing sibling",
          script: 'node -e "process.exit(1)"',
        },
        true
      );
      await withoutStopFallback(() => execution);

      const state = parent.promptQueue.getState();
      // The anchor's cancel came from the group, so the group fails for the
      // failing member's reason under its onFail instead of stopping.
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.ERROR,
        JSON.stringify(state.results)
      );
      assert.strictEqual(parentStops(), 0);
      assert.strictEqual(await readExecutionState(parent), "error");
      assert.strictEqual(
        anchorChild.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.deepStrictEqual(
        state.results.slice(0, 2).map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.FAILED]
      );
      assert.deepStrictEqual((await settledOutcomesByStep(parent))[0], {
        stepIndex: 0,
        outcome: {
          status: PROMPT_TERMINAL_STATUS.CANCELLED,
          cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT,
        },
      });
      await assert.rejects(fs.access(path.join(workspace, "after")));
    } finally {
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("fail-fast cancels a promoted prompt anchor as a sibling and fails the parent", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-promoted-prompt-anchor-failfast-");
    const harness = new HeldResponseHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        harness,
        () => new HeldResponseHarnessIntegration(undefined, false)
      )
    );
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { prompt: "a turn that only a cancel ends" },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitFor(
        "the anchor to wait on its AI response",
        () =>
          harness.sentPrompts.length === 1 &&
          parent.workflowExecutor.isAwaitingResponse()
      );
      await promoteBesideRunningStep(
        parent,
        {
          type: STEP_TYPES.SCRIPT,
          name: "Failing sibling",
          script: 'node -e "process.exit(1)"',
        },
        true
      );
      await withoutStopFallback(() => settlesWithin("the parent", execution));

      const state = parent.promptQueue.getState();
      // Cancelled by the group like a dispatched member, so its cancel does
      // not read as a completed turn, and the group fails for the failure.
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.ERROR,
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(
        state.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.FAILED, STEP_STATUS.PENDING]
      );
      await assert.rejects(fs.access(path.join(workspace, "after")));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a stale join mark from a stopped cycle does not stop the parent when fail-fast cancels the re-run anchor", async () => {
    const workspace = makeTempDir("ctrlyoke-promoted-anchor-stale-mark-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    // Width 1: the promotion starts no group run, so nothing consumes the
    // anchor's join mark before the parent stops.
    configService.setCliOverlay({ queue: { maxParallelSteps: 1 } });
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [inlineLane("Anchor lane", "node gate.js a"), AFTER_SCRIPT_STEP],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForLanesRunning(workspace, instances, parent, { 0: "a" });
      const anchorChild = laneChildOf(instances, parent, 0)!;
      await promoteBesideRunningStep(
        parent,
        {
          type: STEP_TYPES.SCRIPT,
          name: "Failing sibling",
          script: 'node -e "process.exit(1)"',
        },
        true
      );

      // The parent is stopped while the anchor settles from its child's
      // direct stop: the anchor is marked to stop the parent at the join,
      // and the parent stops before any group run consumes that mark.
      const record = parent.outputHistoryManager.recordSubWorkflowSettled.bind(
        parent.outputHistoryManager
      );
      let parentStop: Promise<void> | undefined;
      parent.outputHistoryManager.recordSubWorkflowSettled = async (
        ...args
      ) => {
        parentStop ??= parent.stop();
        return record(...args);
      };
      await withoutStopFallback(async () => {
        await anchorChild.stop();
        await settlesWithin("the stopped parent", execution);
        await parentStop;
      });
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(stopped.results[0].status, STEP_STATUS.CANCELLED);
      parent.outputHistoryManager.recordSubWorkflowSettled = record;

      // Continue at full width: the anchor re-runs beside its sibling, and
      // the sibling's failure cancels it through fail-fast.
      configService.setCliOverlay({});
      await withoutStopFallback(() =>
        settlesWithin("the continued parent", continueParent(parent))
      );
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.ERROR,
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(
        state.results.slice(0, 2).map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.FAILED]
      );
      await assert.rejects(fs.access(path.join(workspace, "after")));
    } finally {
      configService.setCliOverlay({});
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("stopping the parent while a promoted anchor runs with no group run confirms STOPPED when the anchor settles", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-promoted-anchor-width1-stop-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    // Width 1: the promotion starts no group run, so only the anchor's
    // sequential settlement is left to confirm the stop.
    configService.setCliOverlay({ queue: { maxParallelSteps: 1 } });
    try {
      await writeGateScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          { type: "script", name: "Anchor", script: "node gate.js a" },
          AFTER_SCRIPT_STEP,
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      const parentStops = countStoppedTransitions(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));
      await promoteBesideRunningStep(
        parent,
        { type: STEP_TYPES.SCRIPT, name: "Sibling", script: WRITE_C_RAN },
        false
      );

      await withoutStopFallback(async () => {
        await settlesWithin("the stop", parent.stop());
        await settlesWithin("the stopped parent", execution);
      });
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.strictEqual(parentStops(), 1);
      assert.deepStrictEqual(
        stopped.results.slice(0, 3).map((result) => result.status),
        [STEP_STATUS.CANCELLED, STEP_STATUS.PENDING, STEP_STATUS.PENDING]
      );
      await assert.rejects(fs.access(path.join(workspace, "c-ran")));
      await assert.rejects(fs.access(path.join(workspace, "after")));

      // A continue at full width re-runs the anchor beside its sibling.
      configService.setCliOverlay({});
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await withoutStopFallback(() =>
        settlesWithin("the continued parent", continueParent(parent))
      );
      const resumed = parent.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      await fs.access(path.join(workspace, "c-ran"));
      await fs.access(path.join(workspace, "after"));
    } finally {
      configService.setCliOverlay({});
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  test("checkpoints a dirty managed parent once, before any worktree lane loads", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-lanes-checkpoint-");
    const recordDir = makeTempDir("ctrlyoke-lanes-checkpoint-record-");
    const recordPath = path.join(recordDir, "parent-checkout.txt");
    /** The parent checkout's `git status` each time a lane starts loading. */
    const statusAtLaneLoad: string[] = [];
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      undefined,
      async () => {
        const checkout = await fs.readFile(recordPath, "utf8");
        statusAtLaneLoad.push(
          execFileSync("git", ["-C", checkout, "status", "--porcelain"], {
            encoding: "utf8",
          })
        );
      }
    );
    try {
      initGitRepository(workspace);
      await fs.writeFile(
        path.join(workspace, "dirty.js"),
        "require('fs').writeFileSync('dirty.txt', 'unsaved');" +
          "require('fs').writeFileSync(process.argv[2], process.cwd());"
      );
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Checkpointed lanes",
        worktree: { mode: "managed", keep: true },
        steps: [
          { type: "script", script: `node dirty.js "${recordPath}"` },
          {
            parallel: [
              inlineLane("Lane A", "node --version", {
                worktree: { mode: "managed" },
              }),
              inlineLane("Lane B", "node --version", {
                worktree: { mode: "managed" },
              }),
            ],
            failFast: false,
          },
        ],
      });
      commitAll(workspace, "add parent");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      // The group checked once before fan-out: no lane ever saw it dirty.
      assert.deepStrictEqual(statusAtLaneLoad, ["", ""]);
      const checkout = await fs.readFile(recordPath, "utf8");
      const commitsWithDirtyFile = execFileSync(
        "git",
        ["-C", checkout, "log", "--format=%s", "--", "dirty.txt"],
        { encoding: "utf8" }
      )
        .split(/\r?\n/)
        .filter(Boolean);
      assert.strictEqual(commitsWithDirtyFile.length, 1);
      for (const stepIndex of [1, 2]) {
        assert.strictEqual(
          launchedChild(instances, parent, stepIndex).promptQueue.getState()
            .status,
          "completed"
        );
      }
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
      removeTempDir(recordDir);
    }
  });

  test("a dirty user checkout refuses only the worktree lanes, under their onFail", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-lanes-refuse-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        steps: [
          {
            parallel: [
              {
                ...inlineLane("Worktree lane", "node --version", {
                  worktree: { mode: "managed" },
                }),
                onFail: "continue",
              },
              inlineLane(
                "Shared lane",
                "node -e \"require('fs').writeFileSync('shared.txt','ran')\""
              ),
            ],
            failFast: false,
          },
        ],
      });
      commitAll(workspace, "add parent");
      await fs.writeFile(path.join(workspace, "dirty.txt"), "unsaved");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      assert.match(
        state.steps[0]?._runtime?.failureMessage ?? "",
        /Commit or stash the parent's changes before starting worktree sub-workflows/
      );
      assert.strictEqual(childRecordOf(state.steps[0]), undefined);
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "shared.txt"), "utf8"),
        "ran"
      );
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "log", "--format=%s"], {
          encoding: "utf8",
        }).trim(),
        "add parent",
        "ctrlyoke never commits to a checkout the user owns"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("at width 1 a lane after a member that dirtied the user checkout is refused at its own launch (P6)", async function () {
    expectNoJoinedChildren("the inline lane is refused before launch");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    configService.setCliOverlay({ queue: { maxParallelSteps: 1 } });
    const workspace = makeTempDir("ctrlyoke-lanes-width1-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await fs.writeFile(
        path.join(workspace, "dirty.js"),
        "require('fs').writeFileSync('dirty.txt', 'unsaved');"
      );
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        steps: [
          {
            parallel: [
              // Runs first and leaves the user's checkout dirty.
              { type: "script", script: "node dirty.js" },
              {
                ...inlineLane("Worktree lane", "node --version", {
                  worktree: { mode: "managed" },
                }),
                onFail: "continue",
              },
            ],
            failFast: false,
          },
        ],
      });
      commitAll(workspace, "add parent");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "dirty.txt"), "utf8"),
        "unsaved"
      );
      // The checkout was clean when the group started; the lane's own launch
      // is what saw the earlier member's edit.
      assert.match(
        state.steps[1]?._runtime?.failureMessage ?? "",
        /Commit or stash the parent's changes before starting worktree sub-workflows/
      );
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "log", "--format=%s"], {
          encoding: "utf8",
        }).trim(),
        "add parent",
        "ctrlyoke never commits to a checkout the user owns"
      );
    } finally {
      configService.setCliOverlay({});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a D4a child inside its parent's managed worktree checkpoints it before a worktree grandchild starts", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-d4a-checkpoint-");
    const recordDir = makeTempDir("ctrlyoke-d4a-checkpoint-record-");
    const childCheckoutRecord = path.join(recordDir, "child-checkout.txt");
    const grandchildRecord = path.join(recordDir, "grandchild.json");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      // The child's own step leaves the shared checkout dirty, and records
      // which checkout it ran in.
      await fs.writeFile(
        path.join(workspace, "dirty.js"),
        "require('fs').writeFileSync('dirty.txt', 'unsaved');" +
          "require('fs').writeFileSync(process.argv[2], process.cwd());"
      );
      // The grandchild records where it runs and the shared checkout's state
      // at the moment it starts, which proves the checkpoint came first (the
      // parent's own settlement commits with the same message, but only after
      // the whole run).
      await fs.writeFile(
        path.join(workspace, "grandchild.js"),
        "const fs = require('fs');" +
          "const { execFileSync } = require('child_process');" +
          "const shared = fs.readFileSync(process.argv[3], 'utf8');" +
          "const git = (...args) => execFileSync('git', ['-C', shared, ...args], { encoding: 'utf8' }).trim();" +
          "fs.writeFileSync(process.argv[2], JSON.stringify({" +
          " cwd: process.cwd(), sharedHead: git('rev-parse', 'HEAD')," +
          " sharedStatus: git('status', '--porcelain') }));"
      );
      // No `worktree` key: D4a, so the child shares its parent's checkout and
      // has no managed worktree of its own.
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        name: "Inheriting child",
        steps: [
          { type: "script", script: `node dirty.js "${childCheckoutRecord}"` },
          inlineLane(
            "Grandchild",
            `node grandchild.js "${grandchildRecord}" "${childCheckoutRecord}"`,
            {
              worktree: { mode: "managed", keep: true },
            }
          ),
        ],
      });
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Managed parent",
        worktree: { mode: "managed", keep: true },
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      const child = launchedChild(instances, parent);
      assert.strictEqual(
        child.promptQueue.getState().status,
        "completed",
        JSON.stringify(child.promptQueue.getState().results)
      );

      const sharedCheckout = await fs.realpath(
        await fs.readFile(childCheckoutRecord, "utf8")
      );
      assert.notStrictEqual(
        sharedCheckout,
        await fs.realpath(workspace),
        "the D4a child ran in its parent's managed worktree, not main"
      );
      // The checkpoint is the commit in the shared checkout that added the
      // child's uncommitted file, with settlement's deterministic message.
      const checkpoint = execFileSync(
        "git",
        [
          "-C",
          sharedCheckout,
          "log",
          "--diff-filter=A",
          "--format=%H%x09%s",
          "--",
          "dirty.txt",
        ],
        { encoding: "utf8" }
      )
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, subject] = line.split("\t");
          return { hash, subject };
        });
      assert.strictEqual(checkpoint.length, 1, JSON.stringify(checkpoint));
      assert.strictEqual(
        checkpoint[0]?.subject,
        buildManagedAutoCommitMessage("Managed parent")
      );

      const grandchild = JSON.parse(
        await fs.readFile(grandchildRecord, "utf8")
      ) as { cwd: string; sharedHead: string; sharedStatus: string };
      assert.notStrictEqual(
        await fs.realpath(grandchild.cwd),
        sharedCheckout,
        "the grandchild ran in a worktree of its own"
      );
      assert.strictEqual(
        grandchild.sharedStatus,
        "",
        "the shared checkout was clean when the grandchild started"
      );
      assert.strictEqual(
        grandchild.sharedHead,
        checkpoint[0]?.hash,
        "the checkpoint was committed before the grandchild started"
      );
      // D4b: the grandchild's worktree branches from the shared checkout's
      // checkpoint, targets its branch, and sits beside it under the main
      // checkout's worktrees root rather than in a nested one.
      const grandchildWorktree = await worktreeRuntimeOf(
        launchedChild(instances, child, 1)
      );
      assert.strictEqual(grandchildWorktree.baseCommit, checkpoint[0]?.hash);
      assert.strictEqual(
        await fs.realpath(grandchildWorktree.sourceCheckoutRoot),
        sharedCheckout
      );
      assert.strictEqual(
        grandchildWorktree.targetBranch,
        execFileSync(
          "git",
          ["-C", sharedCheckout, "branch", "--show-current"],
          {
            encoding: "utf8",
          }
        ).trim()
      );
      assert.strictEqual(
        path.dirname(grandchildWorktree.worktreePath),
        path.dirname(sharedCheckout)
      );
      assert.strictEqual(
        path.dirname(sharedCheckout),
        await fs.realpath(`${workspace}.worktrees`)
      );
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "log", "--format=%s"], {
          encoding: "utf8",
        }).trim(),
        "add workflows",
        "the user's main checkout gets no commit"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
      removeTempDir(recordDir);
    }
  });

  /** The worktree runtime a run recorded on disk; fails when it has none. */
  async function worktreeRuntimeOf(
    instance: WorkflowInstance
  ): Promise<WorkingFileWorktreeRuntime> {
    const workingFilePath = instance.promptQueue.getState().workingFilePath;
    assert.ok(workingFilePath, "the run has a working file");
    const workingFile = await readRunFileOfQueuePath(
      instance.getStateRoot()!,
      workingFilePath
    );
    const worktree = workingFile._runtime?.worktree;
    assert.ok(worktree, "the run recorded a worktree");
    return worktree;
  }

  /** A lane script that writes `lane.txt` in the directory it runs in. */
  async function writeMergeLaneScript(workspace: string): Promise<void> {
    await fs.writeFile(
      path.join(workspace, "merge-lane.js"),
      "require('fs').writeFileSync('lane.txt', 'lane');"
    );
  }

  test("a managed child of a managed parent merges back into the parent's worktree branch, not main", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-d4b-merge-parent-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeMergeLaneScript(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Merging parent",
        worktree: { mode: "managed", keep: true },
        steps: [
          inlineLane("Lane", "node merge-lane.js", {
            worktree: { mode: "managed", merge: true },
          }),
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      const parentWorktree = await worktreeRuntimeOf(parent);
      const laneWorktree = await worktreeRuntimeOf(
        launchedChild(instances, parent)
      );
      assert.strictEqual(
        laneWorktree.mergeOutcome,
        "fast-forward",
        String(laneWorktree.message)
      );
      assert.strictEqual(laneWorktree.targetBranch, parentWorktree.branchName);
      assert.strictEqual(
        path.dirname(laneWorktree.worktreePath),
        path.dirname(parentWorktree.worktreePath)
      );
      assert.strictEqual(
        execFileSync(
          "git",
          [
            "-C",
            parentWorktree.worktreePath,
            "log",
            "--format=%s",
            "--",
            "lane.txt",
          ],
          { encoding: "utf8" }
        ).trim(),
        buildManagedAutoCommitMessage("Lane"),
        "the lane's commit is on the parent's worktree branch"
      );
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "log", "--format=%s"], {
          encoding: "utf8",
        }).trim(),
        "add workflows",
        "the user's main checkout gets no commit"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("nested fan-out: a managed child's merging lanes merge into its worktree, which then merges into main", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(240_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-nested-fan-out-");
    const { createInstance, instances, childAt, launchChains } =
      makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await fs.writeFile(
        path.join(workspace, "named-lane.js"),
        "require('fs').writeFileSync(process.argv[2] + '.txt', process.argv[2]);"
      );
      const mergeLane = { worktree: { mode: "managed", merge: true } };
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        name: "Fan-out child",
        worktree: { mode: "managed", merge: true },
        steps: [
          {
            parallel: [
              inlineLane("Lane A", "node named-lane.js a", mergeLane),
              inlineLane("Lane B", "node named-lane.js b", mergeLane),
            ],
            failFast: false,
          },
        ],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Nested parent",
        steps: [
          {
            type: "workflow",
            name: "Fan out",
            workflow: "child.ctrlyoke.json",
          },
        ],
      });
      commitAll(workspace, "add workflows");
      const mainBranch = execFileSync(
        "git",
        ["-C", workspace, "branch", "--show-current"],
        { encoding: "utf8" }
      ).trim();
      const mainHeadBefore = git(workspace, "rev-parse", "HEAD");
      const parent = createInstance();
      instances.push(parent);
      const lines = await runCapturingLog(parent, parentPath);

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        `${JSON.stringify(state.results)}\n${lines.join("\n")}`
      );
      const child = childAt(1);
      const childWorktree = await worktreeRuntimeOf(child);
      const lanes = [0, 1].map((stepIndex) => {
        const lane = laneChildOf(instances, child, stepIndex);
        assert.ok(lane, `lane ${stepIndex + 1} has a child instance`);
        return lane;
      });
      const worktreesRoot = await fs.realpath(`${workspace}.worktrees`);
      // The child branched from main's HEAD, and the group is its first step
      // in a clean worktree (no D4c checkpoint), so its HEAD at fan-out is
      // that same commit. Both lanes must branch from it (D4b), and neither
      // from a commit a faster sibling's merge added to the child's branch.
      assert.strictEqual(childWorktree.baseCommit, mainHeadBefore);
      // The child's worktree is every lane's source checkout and target.
      for (const [index, lane] of lanes.entries()) {
        const laneWorktree = await worktreeRuntimeOf(lane);
        assert.strictEqual(
          laneWorktree.baseCommit,
          childWorktree.baseCommit,
          `lane ${index + 1} branches from the child worktree's HEAD at fan-out`
        );
        assert.ok(
          laneWorktree.mergeOutcome === "fast-forward" ||
            laneWorktree.mergeOutcome === "merge-commit",
          `lane ${index + 1}: ${laneWorktree.mergeOutcome} ${String(laneWorktree.message)}`
        );
        assert.strictEqual(laneWorktree.targetBranch, childWorktree.branchName);
        // Settlement removed both worktrees, so compare the recorded paths.
        assert.strictEqual(
          path.resolve(laneWorktree.sourceCheckoutRoot),
          path.resolve(childWorktree.worktreePath)
        );
        // Under the main checkout's worktrees folder, not a nested one.
        assert.strictEqual(
          path.dirname(laneWorktree.worktreePath),
          path.dirname(childWorktree.worktreePath)
        );
      }
      assert.strictEqual(
        await fs.realpath(path.dirname(childWorktree.worktreePath)),
        worktreesRoot
      );
      // The child carried both lanes' work into the main checkout.
      assert.strictEqual(childWorktree.targetBranch, mainBranch);
      assert.ok(
        childWorktree.mergeOutcome === "fast-forward" ||
          childWorktree.mergeOutcome === "merge-commit",
        `child: ${childWorktree.mergeOutcome} ${String(childWorktree.message)}`
      );
      for (const lane of ["a", "b"]) {
        assert.strictEqual(
          await fs.readFile(path.join(workspace, `${lane}.txt`), "utf8"),
          lane
        );
      }
      // Lease chains: the child is delegated by the parent; both lanes by
      // the parent, then by the child, so they share an immediate delegator
      // (the inner sibling merge wait) that is not the parent.
      assert.strictEqual(launchChains.length, 3, JSON.stringify(launchChains));
      const [childChain, ...laneChains] = launchChains;
      assert.strictEqual(childChain.length, 1, JSON.stringify(childChain));
      for (const laneChain of laneChains) {
        assert.strictEqual(laneChain.length, 2, JSON.stringify(laneChain));
        assert.strictEqual(laneChain[0], childChain[0]);
        assert.notStrictEqual(laneChain[1], childChain[0]);
      }
      assert.strictEqual(laneChains[0][1], laneChains[1][1]);
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a merge: true lane of a main-checkout parent fast-forwards main instead of ending blocked", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-d4d-merge-main-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeMergeLaneScript(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Main parent",
        steps: [
          inlineLane("Lane", "node merge-lane.js", {
            worktree: { mode: "managed", merge: true },
          }),
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      const laneWorktree = await worktreeRuntimeOf(
        launchedChild(instances, parent)
      );
      assert.strictEqual(
        laneWorktree.mergeOutcome,
        "fast-forward",
        String(laneWorktree.message)
      );
      assert.strictEqual(
        path.dirname(laneWorktree.worktreePath),
        await fs.realpath(`${workspace}.worktrees`)
      );
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "log", "-1", "--format=%s"], {
          encoding: "utf8",
        }).trim(),
        buildManagedAutoCommitMessage("Lane")
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "lane.txt"), "utf8"),
        "lane"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a merge: true lane whose merge conflicts with the parent's checkout is reported, not failed: the step completes and the branch is kept", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-merge-conflict-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await fs.writeFile(path.join(workspace, "shared.txt"), "base\n");
      // The lane edits `shared.txt` in its own worktree and, while it runs,
      // commits a different edit to it in the parent's checkout, so the
      // later merge can neither fast-forward nor apply cleanly.
      await fs.writeFile(
        path.join(workspace, "conflict-lane.js"),
        [
          "const fs = require('fs');",
          "const { execFileSync } = require('child_process');",
          `const main = ${JSON.stringify(workspace)};`,
          "fs.writeFileSync('shared.txt', 'lane\\n');",
          "fs.writeFileSync(main + '/shared.txt', 'main\\n');",
          "execFileSync('git', ['-C', main, 'add', 'shared.txt']);",
          "execFileSync('git', ['-C', main, 'commit', '-m', 'main edit']);",
        ].join("\n")
      );
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Conflict parent",
        steps: [
          inlineLane("Lane", "node conflict-lane.js", {
            worktree: { mode: "managed", merge: true },
          }),
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(state.results)
      );
      assert.strictEqual(
        state.steps[0]?._runtime?.terminalStatus,
        PROMPT_TERMINAL_STATUS.COMPLETED
      );

      const [settled] = await settledOutputsByStep(parent);
      assert.strictEqual(
        settled?.output.outcome.status,
        PROMPT_TERMINAL_STATUS.COMPLETED
      );
      const worktree = settled?.output.worktree;
      assert.strictEqual(
        worktree?.mergeOutcome,
        WORKTREE_MERGE_OUTCOMES.CONFLICT,
        JSON.stringify(settled)
      );
      assert.deepStrictEqual(worktree?.conflictFiles, ["shared.txt"]);

      // The branch survives for the user to resolve, and the parent's
      // checkout holds its own edit with no merge left half done.
      const branchName = worktree?.branchName;
      assert.ok(branchName, "the settled event names the lane's branch");
      assert.match(
        execFileSync("git", ["-C", workspace, "branch", "--list", branchName], {
          encoding: "utf8",
        }),
        new RegExp(branchName.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "shared.txt"), "utf8"),
        "main\n"
      );
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "status", "--porcelain"], {
          encoding: "utf8",
        }).trim(),
        ""
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  /**
   * `git worktree list --porcelain` paths of `workspace`'s repository, in the
   * native spelling ctrlyoke records (git prints forward slashes on Windows).
   */
  function gitWorktreePaths(workspace: string): string[] {
    return execFileSync(
      "git",
      ["-C", workspace, "worktree", "list", "--porcelain"],
      { encoding: "utf8" }
    )
      .split(/\r?\n/)
      .filter((line) => line.startsWith("worktree "))
      .map((line) => path.resolve(line.slice("worktree ".length)));
  }

  /**
   * How the host goes away while both lanes run. `reload`: the window
   * reloads, disposing every instance, so each lane's child settles CANCELLED
   * and the parent stops at the join. `crash`: the process dies, so every
   * run directory stays as it was mid-group (RUNNING, members unsettled).
   */
  type HostLoss = "reload" | "crash";

  async function reattachesManagedLanesAfter(loss: HostLoss): Promise<void> {
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir(`ctrlyoke-lanes-${loss}-`);
    // Lanes run in their own worktrees, so the gate script and its records
    // live outside the repository at absolute paths.
    const recordDir = makeTempDir(`ctrlyoke-lanes-${loss}-record-`);
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const gate = (lane: string) =>
      `node ${JSON.stringify(path.join(recordDir, "gate.js"))} ${JSON.stringify(
        path.join(recordDir, lane)
      )}`;
    try {
      initGitRepository(workspace);
      await writeGateScript(recordDir);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Reloaded lanes",
        steps: [
          {
            parallel: [
              inlineLane("Lane A", gate("a"), {
                worktree: { mode: "managed", keep: true },
              }),
              inlineLane("Lane B", gate("b"), {
                worktree: { mode: "managed", keep: true },
              }),
            ],
            failFast: false,
          },
          AFTER_SCRIPT_STEP,
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      const execution = parent.executeLoadedPromptFile();
      await waitForLanesRunning(recordDir, instances, parent, {
        0: "a",
        1: "b",
      });
      const laneRunRefs = [0, 1].map((stepIndex) =>
        childRunKeyOf(parent, stepIndex)
      );
      assert.ok(laneRunRefs.every(Boolean), "both lanes recorded a child run");
      const laneStates = [0, 1].map((stepIndex) =>
        laneChildOf(instances, parent, stepIndex)!.promptQueue.getState()
      );
      // Lanes are published under the parent run: no lane lineage or lock.
      assert.ok(laneStates.every((state) => state.workflowKey === undefined));
      const worktreesBefore = gitWorktreePaths(workspace);
      assert.strictEqual(worktreesBefore.length, 3, worktreesBefore.join("\n"));
      const { workflowKey, runRef, workingFilePath } =
        parent.promptQueue.getState();

      const runDirs = [
        workingFilePath!,
        ...laneStates.map((state) => state.workingFilePath!),
      ].map((filePath) => WorkflowPaths.runDirectoryForWorkingFile(filePath));
      const crashSnapshot = path.join(recordDir, "crash-snapshot");
      if (loss === "crash") {
        // Every lane is parked in its gate script, so nothing is mid-write.
        for (const [index, runDir] of runDirs.entries()) {
          await fs.cp(runDir, path.join(crashSnapshot, String(index)), {
            recursive: true,
          });
        }
      }

      await withoutStopFallback(async () => {
        if (loss === "reload") {
          // The host disposes every instance it holds.
          for (const instance of [...instances]) instance.dispose();
        } else {
          // This process lives on, so end the old host's execution here and
          // put the run directories back as the crash left them below.
          await parent.stop();
        }
        await execution;
      });
      for (const instance of instances) {
        await instance.whenExecutionSettled();
        instance.dispose();
      }
      if (loss === "crash") {
        for (const [index, runDir] of runDirs.entries()) {
          await fs.rm(runDir, { recursive: true, force: true });
          await fs.cp(path.join(crashSnapshot, String(index)), runDir, {
            recursive: true,
          });
        }
      }
      // A reloaded host reclaims the shut-down process's runner lock. This
      // process is still alive, so remove it the way that reclaim would.
      await fs.rm(WorkflowPaths.runnerLockPath(workspace, workflowKey!), {
        force: true,
      });
      const reloadedFile = JSON.parse(
        await fs.readFile(workingFilePath!, "utf8")
      ) as { definitionRevision?: number; steps: WorkflowStep[] };
      assert.notStrictEqual(
        reloadedFile.steps[2]._runtime?.terminalStatus,
        PROMPT_TERMINAL_STATUS.COMPLETED,
        "the step after the group has not run"
      );
      assert.deepStrictEqual(
        reloadedFile.steps
          .slice(0, 2)
          .map((step) => step._runtime?.terminalStatus),
        loss === "crash"
          ? [undefined, undefined]
          : [
              PROMPT_TERMINAL_STATUS.CANCELLED,
              PROMPT_TERMINAL_STATUS.CANCELLED,
            ],
        "the lanes are in flight after a crash and cancelled after a reload"
      );

      const reloaded = createInstance();
      instances.push(reloaded);
      await fs.writeFile(path.join(recordDir, "a-go"), "");
      await fs.writeFile(path.join(recordDir, "b-go"), "");
      await withoutStopFallback(() =>
        reloaded.executeContinuationAtRun(
          workflowKey!,
          runRef!,
          reloadedFile.definitionRevision ?? 1
        )
      );

      const resumed = reloaded.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      assert.deepStrictEqual(
        [0, 1].map((stepIndex) => childRunKeyOf(reloaded, stepIndex, resumed)),
        laneRunRefs,
        "each lane reattached to its recorded child run"
      );
      const worktreesAfter = gitWorktreePaths(workspace);
      assert.deepStrictEqual(
        worktreesAfter,
        worktreesBefore,
        "no lane created a second worktree for the same work"
      );
      for (const stepIndex of [0, 1]) {
        const lane = laneChildOf(instances, reloaded, stepIndex);
        assert.strictEqual(
          lane?.promptQueue.getState().status,
          EXECUTION_STATES.COMPLETED
        );
        assert.ok(
          worktreesBefore.includes(
            (await worktreeRuntimeOf(lane)).worktreePath
          ),
          "the continued lane ran in its original worktree"
        );
      }
      for (const lane of ["a", "b"]) {
        // The reload interrupted each lane's step, and the continued child
        // re-ran it.
        assert.strictEqual(
          await fs.readFile(path.join(recordDir, `${lane}-runs`), "utf8"),
          "ran\nran\n",
          lane
        );
      }
      await fs.access(path.join(workspace, "after"));
    } finally {
      await fs.writeFile(path.join(recordDir, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(recordDir, "b-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
      removeTempDir(recordDir);
    }
  }

  test("a window reload mid-group reattaches each managed-worktree lane to its child run and worktree (D6)", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    await reattachesManagedLanesAfter("reload");
  });

  test("a host crash mid-group reattaches each in-flight managed-worktree lane to its child run and worktree (D6)", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    await reattachesManagedLanesAfter("crash");
  });

  test("a group that runs a merge lane beside a member editing the parent's checkout fails preflight before any lane launches", async () => {
    expectNoJoinedChildren(
      "preflight refuses the group before its file child launches"
    );
    const workspace = makeTempDir("ctrlyoke-merge-into-shared-root-");
    const { createInstance, instances, concurrentLaunches } =
      makeInstanceFactory(workspace);
    try {
      await writeJson(path.join(workspace, "merge-lane.ctrlyoke.json"), {
        worktree: { mode: "managed", merge: true },
        steps: [{ type: "script", script: 'node -e ""' }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [
          {
            parallel: [
              {
                type: "script",
                name: "Edit in place",
                script: "node -e \"require('fs').writeFileSync('edited','')\"",
              },
              {
                type: "workflow",
                name: "Merge lane",
                workflow: "merge-lane.ctrlyoke.json",
              },
            ],
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const log = captureLog();
      try {
        await parent.executeLoadedPromptFile();
      } finally {
        log.restore();
      }

      assert.notStrictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.ok(
        log.lines.some((line) =>
          line.message.includes(
            `Step 2 ("Merge lane") merges into the parent's checkout, which Step 1 ("Edit in place") edits in the same parallel group. ${MERGE_INTO_SHARED_ROOT_GUIDANCE}`
          )
        ),
        log.lines.map((line) => line.message).join("\n")
      );
      assert.deepStrictEqual(concurrentLaunches, [], "no lane launched");
      await assert.rejects(fs.access(path.join(workspace, "edited")));
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a cancelled merge lane commits to its branch and merges only after the parent continues it", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-direct-continue-");
    // The lane runs in its own worktree, so the gate lives outside the
    // repository at an absolute path.
    const recordDir = makeTempDir("ctrlyoke-direct-continue-record-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeGateScript(recordDir);
      await writeJson(path.join(workspace, "lane.ctrlyoke.json"), {
        name: "Lane",
        worktree: { mode: "managed", merge: true },
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('lane.txt','lane')\"",
          },
          {
            type: "script",
            script: `node ${JSON.stringify(path.join(recordDir, "gate.js"))} ${JSON.stringify(path.join(recordDir, "lane"))}`,
          },
        ],
      });
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Managed parent",
        worktree: { mode: "managed", keep: true },
        steps: [{ type: "workflow", workflow: "lane.ctrlyoke.json" }],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(recordDir, "lane-runs"));
      const lane = launchedChild(instances, parent);
      await waitFor(
        "the lane to run",
        () => lane.promptQueue.getState().status === EXECUTION_STATES.RUNNING
      );
      const parentWorktree = await worktreeRuntimeOf(parent);
      const laneBefore = await worktreeRuntimeOf(lane);
      assert.strictEqual(laneBefore.targetBranch, parentWorktree.branchName);

      // Stopped from its own row; the parent stops through the outcome.
      await withoutStopFallback(async () => {
        await lane.stop();
        await execution;
      });
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      await assert.rejects(fs.access(laneBefore.worktreePath));
      assert.ok(
        execFileSync(
          "git",
          ["-C", workspace, "branch", "--list", laneBefore.branchName],
          {
            encoding: "utf8",
          }
        ).trim(),
        "the cancelled lane's branch is kept"
      );
      assert.strictEqual(
        execFileSync(
          "git",
          [
            "-C",
            workspace,
            "log",
            "--format=%s",
            laneBefore.branchName,
            "--",
            "lane.txt",
          ],
          { encoding: "utf8" }
        ).trim(),
        buildManagedAutoCommitMessage("Lane"),
        "the cancelled lane's changes are committed on its branch"
      );
      await assert.rejects(
        fs.access(path.join(parentWorktree.worktreePath, "lane.txt"))
      );
      const laneAddress = lane.getRunAddress();
      assert.ok(laneAddress?.child, "the lane runs under its parent");
      const {
        workflowKey: parentKey,
        runRef: parentRef,
        workingFilePath: parentFilePath,
      } = parent.promptQueue.getState();
      for (const instance of instances) {
        await instance.whenExecutionSettled();
        await instance.outputHistoryManager.flushPendingIndexRefresh();
        instance.dispose();
      }
      // A restarted host reclaims the parent's runner lock; the lane has
      // none of its own.
      await fs.rm(WorkflowPaths.runnerLockPath(workspace, parentKey!), {
        force: true,
      });
      const parentFile = JSON.parse(
        await fs.readFile(parentFilePath!, "utf8")
      ) as { definitionRevision?: number };

      // A lane is continued only through its parent (I7); D6 reattaches it.
      const resumedParent = createInstance();
      instances.push(resumedParent);
      await fs.writeFile(path.join(recordDir, "lane-go"), "");
      await withoutStopFallback(() =>
        resumedParent.executeContinuationAtRun(
          parentKey!,
          parentRef!,
          parentFile.definitionRevision ?? 1
        )
      );

      // The newest instance on the lane's address is the reattached one.
      const continued = instanceAt(instances, laneAddress);
      assert.ok(continued && continued !== lane, "the lane was reattached");
      assert.deepStrictEqual(
        recordedChildAddress(resumedParent, 0),
        laneAddress
      );
      assert.strictEqual(
        continued.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(continued.promptQueue.getState().results)
      );
      const laneAfter = await worktreeRuntimeOf(continued);
      assert.strictEqual(laneAfter.worktreePath, laneBefore.worktreePath);
      assert.strictEqual(laneAfter.baseCommit, laneBefore.baseCommit);
      assert.strictEqual(laneAfter.targetBranch, parentWorktree.branchName);
      assert.strictEqual(
        await fs.realpath(laneAfter.sourceCheckoutRoot),
        await fs.realpath(parentWorktree.worktreePath)
      );
      assert.strictEqual(
        await fs.readFile(
          path.join(parentWorktree.worktreePath, "lane.txt"),
          "utf8"
        ),
        "lane",
        "the continued run's committed work merges after it completes"
      );
      assert.strictEqual(
        execFileSync(
          "git",
          [
            "-C",
            parentWorktree.worktreePath,
            "log",
            "--format=%s",
            "--",
            "lane.txt",
          ],
          { encoding: "utf8" }
        ).trim(),
        buildManagedAutoCommitMessage("Lane"),
        "the lane's commit is on the parent's worktree branch"
      );
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "log", "--format=%s"], {
          encoding: "utf8",
        }).trim(),
        "add workflows",
        "the user's main checkout gets no commit"
      );
    } finally {
      await fs.writeFile(path.join(recordDir, "lane-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
      removeTempDir(recordDir);
    }
  });

  /** A `worktree: false` lane beside a `merge: true` lane. */
  const mainCheckoutAndMergeLanes = (script: string) => ({
    parallel: [
      inlineLane("Main lane", script, { worktree: false }),
      inlineLane("Merge lane", "node merge-lane.js", {
        worktree: { mode: "managed", merge: true },
      }),
    ],
    failFast: false,
  });

  const MERGE_INTO_SHARED_ROOT_MESSAGE = `Step 2 ("Merge lane") merges into the parent's checkout, which Step 1 ("Main lane") edits in the same parallel group. ${MERGE_INTO_SHARED_ROOT_GUIDANCE}`;

  /** Run `definition`'s workflow to its end, capturing the log. */
  async function runCapturingLog(
    parent: WorkflowInstance,
    definitionPath: string
  ): Promise<string[]> {
    assert.strictEqual(await parent.loadPromptFile(definitionPath), true);
    const log = captureLog();
    try {
      await parent.executeLoadedPromptFile();
    } finally {
      log.restore();
    }
    return log.lines.map((line) => line.message);
  }

  test("a parent in the main checkout counts a worktree: false lane as editing its checkout beside a merge lane", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const workspace = makeTempDir("ctrlyoke-main-parent-false-lane-");
    const { createInstance, instances, concurrentLaunches } =
      makeInstanceFactory(workspace);
    try {
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [mainCheckoutAndMergeLanes('node -e ""')],
      });
      const parent = createInstance();
      instances.push(parent);
      const lines = await runCapturingLog(parent, parentPath);

      assert.ok(
        lines.some((line) => line.includes(MERGE_INTO_SHARED_ROOT_MESSAGE)),
        lines.join("\n")
      );
      assert.deepStrictEqual(concurrentLaunches, [], "no lane launched");
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a D4a child of a main-checkout parent counts a worktree: false lane as editing the checkout it inherits", async () => {
    const workspace = makeTempDir("ctrlyoke-d4a-child-false-lane-");
    const { createInstance, instances, concurrentLaunches } =
      makeInstanceFactory(workspace);
    try {
      // No worktree key: the child runs in the parent's main checkout.
      await writeJson(path.join(workspace, "child.ctrlyoke.json"), {
        steps: [mainCheckoutAndMergeLanes('node -e ""')],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
      });
      const parent = createInstance();
      instances.push(parent);
      const lines = await runCapturingLog(parent, parentPath);

      assert.notStrictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.ok(
        lines.some((line) => line.includes(MERGE_INTO_SHARED_ROOT_MESSAGE)),
        lines.join("\n")
      );
      assert.deepStrictEqual(
        concurrentLaunches,
        [false],
        "only the child launched; none of its lanes did"
      );
    } finally {
      await disposeAll(instances, workspace);
    }
  });

  test("a managed parent runs a worktree: false lane beside a merge lane, which merges into its worktree", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-managed-parent-false-lane-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeMergeLaneScript(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Managed parent",
        worktree: { mode: "managed", keep: true },
        steps: [
          mainCheckoutAndMergeLanes(
            "node -e \"require('fs').writeFileSync('main-lane','')\""
          ),
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      const lines = await runCapturingLog(parent, parentPath);

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(state.results)
      );
      assert.ok(
        !lines.some((line) => line.includes(MERGE_INTO_SHARED_ROOT_GUIDANCE)),
        lines.join("\n")
      );
      // The worktree: false lane ran in the main checkout.
      await fs.access(path.join(workspace, "main-lane"));
      const parentWorktree = await worktreeRuntimeOf(parent);
      const mergeLane = await worktreeRuntimeOf(
        launchedChild(instances, parent, 1)
      );
      assert.strictEqual(
        mergeLane.mergeOutcome,
        "fast-forward",
        String(mergeLane.message)
      );
      assert.strictEqual(mergeLane.targetBranch, parentWorktree.branchName);
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  /**
   * A script that proves two members ran at the same time: it writes
   * `<me>.ready` in its working directory, then waits for `<other>.ready`
   * there and fails if the other never appears.
   */
  async function writeRendezvousScript(directory: string): Promise<string> {
    const scriptPath = path.join(directory, "rendezvous.js");
    await fs.writeFile(
      scriptPath,
      [
        "const fs = require('fs');",
        "const [me, other] = process.argv.slice(2);",
        "fs.writeFileSync(me + '.ready', process.cwd());",
        "const deadline = Date.now() + 60000;",
        "const t = setInterval(() => {",
        "  if (fs.existsSync(other + '.ready')) { clearInterval(t); process.exit(0); }",
        "  if (Date.now() > deadline) { clearInterval(t); process.exit(1); }",
        "}, 25);",
      ].join("\n")
    );
    return scriptPath;
  }

  /** The managed worktree `instance`'s run recorded, by real path. */
  async function realWorktreePathOf(instance: WorkflowInstance) {
    return fs.realpath((await worktreeRuntimeOf(instance)).worktreePath);
  }

  // Inheriting children ask for shared-native leases, which were already
  // compatible with each other (and rule 1 admits the parent's exclusive
  // lease), so this case passes without D4d rule 2; rule 2 itself is pinned
  // by ExecutionRootLeaseManager.test.ts's exclusive-mode cases.
  test("two inheriting members of a managed parent run side by side in the parent's worktree", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-inheriting-members-");
    const scriptDir = makeTempDir("ctrlyoke-inheriting-members-script-");
    const { createInstance, instances, concurrentLaunches } =
      makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      const rendezvous = JSON.stringify(await writeRendezvousScript(scriptDir));
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Inheriting members",
        worktree: { mode: "managed", keep: true },
        steps: [
          {
            parallel: [
              inlineLane("Member A", `node ${rendezvous} a b`),
              inlineLane("Member B", `node ${rendezvous} b a`),
            ],
            failFast: false,
          },
          AFTER_SCRIPT_STEP,
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      const lines = await runCapturingLog(parent, parentPath);

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        `${JSON.stringify(state.results)}\n${lines.join("\n")}`
      );
      assert.deepStrictEqual(concurrentLaunches, [true, true]);
      const parentWorktree = await realWorktreePathOf(parent);
      for (const marker of ["a.ready", "b.ready", "after"]) {
        await fs.access(path.join(parentWorktree, marker));
        await assert.rejects(fs.access(path.join(workspace, marker)), marker);
      }
      for (const stepIndex of [0, 1]) {
        const member = launchedChild(instances, parent, stepIndex);
        assert.strictEqual(
          await fs.realpath(
            await fs.readFile(
              path.join(parentWorktree, `${"ab"[stepIndex]}.ready`),
              "utf8"
            )
          ),
          parentWorktree,
          "the member ran in the parent's worktree"
        );
        assert.strictEqual(
          member.promptQueue.getState().status,
          EXECUTION_STATES.COMPLETED
        );
      }
      assert.deepStrictEqual(
        gitWorktreePaths(workspace).length,
        2,
        "the inheriting members created no worktree of their own"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
      removeTempDir(scriptDir);
    }
  });

  test("a window reload mid-group reattaches each inheriting member of a managed parent in the parent's worktree (D6)", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-inheriting-reload-");
    const recordDir = makeTempDir("ctrlyoke-inheriting-reload-record-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const member = (lane: string) =>
      inlineLane(
        `Member ${lane}`,
        `node ${JSON.stringify(path.join(recordDir, "gate.js"))} ${JSON.stringify(
          path.join(recordDir, lane)
        )} && node -e "require('fs').writeFileSync('${lane}-done','')"`
      );
    try {
      initGitRepository(workspace);
      await writeGateScript(recordDir);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Reloaded inheriting members",
        worktree: { mode: "managed", keep: true },
        steps: [
          { parallel: [member("a"), member("b")], failFast: false },
          AFTER_SCRIPT_STEP,
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      const execution = parent.executeLoadedPromptFile();
      await waitForLanesRunning(recordDir, instances, parent, {
        0: "a",
        1: "b",
      });
      const memberRunRefs = [0, 1].map((stepIndex) =>
        childRunKeyOf(parent, stepIndex)
      );
      assert.ok(memberRunRefs.every(Boolean), "both members recorded a run");
      assert.ok(
        [0, 1].every(
          (stepIndex) =>
            laneChildOf(instances, parent, stepIndex)!.promptQueue.getState()
              .workflowKey === undefined
        ),
        "members are published under the parent run"
      );
      const parentWorktree = await realWorktreePathOf(parent);
      const worktreesBefore = gitWorktreePaths(workspace);
      assert.strictEqual(worktreesBefore.length, 2, worktreesBefore.join("\n"));
      const { workflowKey, runRef, workingFilePath } =
        parent.promptQueue.getState();

      await withoutStopFallback(async () => {
        for (const instance of [...instances]) instance.dispose();
        await execution;
      });
      for (const instance of instances) {
        await instance.whenExecutionSettled();
        instance.dispose();
      }
      await fs.rm(WorkflowPaths.runnerLockPath(workspace, workflowKey!), {
        force: true,
      });
      const reloadedFile = JSON.parse(
        await fs.readFile(workingFilePath!, "utf8")
      ) as { definitionRevision?: number };

      const reloaded = createInstance();
      instances.push(reloaded);
      await fs.writeFile(path.join(recordDir, "a-go"), "");
      await fs.writeFile(path.join(recordDir, "b-go"), "");
      await withoutStopFallback(() =>
        reloaded.executeContinuationAtRun(
          workflowKey!,
          runRef!,
          reloadedFile.definitionRevision ?? 1
        )
      );

      const resumed = reloaded.promptQueue.getState();
      assert.strictEqual(
        resumed.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(resumed.results)
      );
      assert.deepStrictEqual(
        [0, 1].map((stepIndex) => childRunKeyOf(reloaded, stepIndex, resumed)),
        memberRunRefs,
        "each member reattached to its recorded child run"
      );
      assert.deepStrictEqual(gitWorktreePaths(workspace), worktreesBefore);
      for (const lane of ["a", "b"]) {
        assert.strictEqual(
          await fs.readFile(path.join(recordDir, `${lane}-runs`), "utf8"),
          "ran\nran\n",
          lane
        );
        // The continued member ran in the parent's worktree again.
        await fs.access(path.join(parentWorktree, `${lane}-done`));
        await assert.rejects(fs.access(path.join(workspace, `${lane}-done`)));
      }
      await fs.access(path.join(parentWorktree, "after"));
    } finally {
      await fs.writeFile(path.join(recordDir, "a-go"), "").catch(() => {});
      await fs.writeFile(path.join(recordDir, "b-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
      removeTempDir(recordDir);
    }
  });

  test("two merge: true lanes of one group that finish together both merge into the parent's checkout", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-d4d-sibling-merge-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await fs.writeFile(
        path.join(workspace, "named-lane.js"),
        "require('fs').writeFileSync(process.argv[2] + '.txt', process.argv[2]);"
      );
      const mergeLane = { worktree: { mode: "managed", merge: true } };
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Merging lanes",
        steps: [
          {
            parallel: [
              inlineLane("Lane A", "node named-lane.js a", mergeLane),
              inlineLane("Lane B", "node named-lane.js b", mergeLane),
            ],
            failFast: false,
          },
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      const outcomes: string[] = [];
      for (const stepIndex of [0, 1]) {
        const lane = laneChildOf(instances, parent, stepIndex);
        assert.ok(lane, `lane ${stepIndex + 1} has a child instance`);
        const laneWorktree = await worktreeRuntimeOf(lane);
        outcomes.push(String(laneWorktree.mergeOutcome));
        assert.ok(
          laneWorktree.mergeOutcome === "fast-forward" ||
            laneWorktree.mergeOutcome === "merge-commit",
          `lane ${stepIndex + 1}: ${laneWorktree.mergeOutcome} ${String(laneWorktree.message)}`
        );
      }
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "a.txt"), "utf8"),
        "a"
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "b.txt"), "utf8"),
        "b"
      );
      assert.ok(
        !outcomes.includes("blocked"),
        `neither lane was blocked: ${outcomes.join(", ")}`
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("an MCP-appended script runs with literal params and workflow settings", async () => {
    expectNoJoinedChildren("it launches no sub-workflow");
    const environment = {
      CTRLYOKE_WORKING_FILE: process.env.CTRLYOKE_WORKING_FILE,
      CTRLYOKE_EXECUTION_ROOT: process.env.CTRLYOKE_EXECUTION_ROOT,
    };
    const workspace = makeTempDir("ctrlyoke-mcp-script-");
    const integration = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      integration
    );
    let parent: WorkflowInstance | undefined;
    let appendError: unknown;
    integration.onSend = async (prompt) => {
      if (prompt.prompt !== "append script") return { responseText: "done" };
      try {
        const queue = parent!.promptQueue;
        process.env.CTRLYOKE_WORKING_FILE = queue.getState().workingFilePath;
        process.env.CTRLYOKE_EXECUTION_ROOT = workspace;
        await new CtrlYokeMCPServer({ workspaceRoot: workspace }).invokeTool(
          MCP_APPEND_STEP_TOOL_NAME,
          {
            position: "end",
            steps: [
              { type: "script", use: "check", params: { VALUE: "{{var}}" } },
            ],
          }
        );
        await queue.mergeStepsFromDisk();
      } catch (error) {
        appendError = error;
      }
      return { responseText: "done" };
    };
    try {
      await ensureMcpStorageInitialized(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Script append",
        vars: { var: "expanded" },
        executionMode: "headless",
        errorBehavior: { onError: "continue" },
        conditions: {
          check: {
            usedAs: "any",
            script: `node -e "process.stdout.write(process.env.VALUE || '')"`,
            params: ["VALUE"],
            compareSource: "stdout",
            operator: "matches",
            expected: "^[{][{]var[}][}]$",
            onFail: "stopWorkflow",
          },
        },
        steps: [{ prompt: "append script" }],
      });
      parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();
      assert.ifError(appendError);
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      assert.strictEqual(state.results[1].status, "completed");
      const step = state.steps[1];
      assert.ok(!("executionMode" in step));
      assert.ok(!("errorBehavior" in step));
      const workflow = {
        executionMode: "headless",
        errorBehavior: { onError: "continue" },
        steps: [],
      } as const;
      const context = SettingsPropertyResolver.createContext();
      const resolved = resolveExecutionProperties(
        step as never,
        workflow as never,
        context
      );
      const authored = resolveExecutionProperties(
        { type: "script", script: "echo ok" } as never,
        workflow as never,
        context
      );
      assert.strictEqual(resolved.properties.executionMode, "headless");
      assert.deepStrictEqual(resolved.properties.errorBehavior, {
        onError: "continue",
      });
      assert.deepStrictEqual(
        resolved.properties.executionMode,
        authored.properties.executionMode
      );
      assert.deepStrictEqual(
        resolved.properties.errorBehavior,
        authored.properties.errorBehavior
      );
    } finally {
      restoreEnvironmentValues(environment);
      await disposeAll(instances, workspace);
    }
  });

  test("an MCP-appended lane runs as an inline child in its own managed worktree", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const environment = {
      CTRLYOKE_WORKING_FILE: process.env.CTRLYOKE_WORKING_FILE,
      CTRLYOKE_EXECUTION_ROOT: process.env.CTRLYOKE_EXECUTION_ROOT,
    };
    const workspace = makeTempDir("ctrlyoke-mcp-lane-");
    const integration = new MockHarnessIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        integration,
        () => new MockHarnessIntegration(undefined, false)
      )
    );
    let parent: WorkflowInstance | undefined;
    let appendError: unknown;
    integration.onSend = async (prompt) => {
      if (prompt.prompt === "lane work") return { responseText: "lane done" };
      try {
        const queue = parent!.promptQueue;
        const runFile = queue.getState().workingFilePath;
        assert.ok(runFile, "the parent run has a working file");
        process.env.CTRLYOKE_WORKING_FILE = runFile;
        process.env.CTRLYOKE_EXECUTION_ROOT = workspace;
        await new CtrlYokeMCPServer({ workspaceRoot: workspace }).invokeTool(
          MCP_APPEND_STEP_TOOL_NAME,
          {
            position: "end",
            steps: [
              { prompt: "lane work", name: "Lane", worktree: { use: "lane" } },
            ],
          }
        );
        // The working-file watcher's merge of an out-of-process append.
        await queue.mergeStepsFromDisk();
      } catch (error) {
        appendError = error;
      }
      return { responseText: "anchor done" };
    };
    try {
      // The MCP server and this host share one project state directory, so
      // register it before the parent writes its first run.
      await ensureMcpStorageInitialized(workspace);
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Agent lanes",
        worktreePresets: { lane: { mode: "managed", keep: true } },
        steps: [{ prompt: "queue a lane" }],
      });
      commitAll(workspace, "add parent");
      parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      await parent.executeLoadedPromptFile();

      assert.ifError(appendError);
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      const lane = state.steps[1];
      assert.ok(isSubWorkflowStep(lane), "the appended step is a lane");
      assert.strictEqual(lane.name, "Lane");
      const child = launchedChild(instances, parent, 1);
      assert.strictEqual(child.promptQueue.getState().status, "completed");
      const laneWorktree = await worktreeRuntimeOf(child);
      assert.strictEqual(laneWorktree.mode, "managed");
      assert.ok(integration.sentPrompts.includes("lane work"));
      assert.notStrictEqual(
        await fs.realpath(laneWorktree.executionRoot),
        await fs.realpath(workspace)
      );
      const linkedWorktrees = execFileSync(
        "git",
        ["-C", workspace, "worktree", "list", "--porcelain"],
        { encoding: "utf8" }
      );
      assert.ok(
        linkedWorktrees.includes(
          `branch refs/heads/${laneWorktree.branchName}`
        ),
        linkedWorktrees
      );
    } finally {
      restoreEnvironmentValues(environment);
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("stopping the parent ends a merging lane's wait for the worktree mutation lock", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-d4d-lock-stop-");
    // Gate files live outside the repository so they never dirty the
    // parent's checkout the lane merges into.
    const gates = makeTempDir("ctrlyoke-d4d-lock-stop-gates-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const log = captureLog();
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      initGitRepository(workspace);
      // Signals it started, then waits for `<name>-go` before writing.
      await fs.writeFile(
        path.join(workspace, "gated-lane.js"),
        [
          "const fs = require('fs');",
          "const path = require('path');",
          "const [name, gates] = process.argv.slice(2);",
          "fs.writeFileSync(path.join(gates, name + '-started'), '');",
          "const timer = setInterval(() => {",
          "  if (!fs.existsSync(path.join(gates, name + '-go'))) return;",
          "  clearInterval(timer);",
          "  fs.writeFileSync(name + '.txt', name);",
          "}, 20);",
        ].join("\n")
      );
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Stopped lane",
        steps: [
          inlineLane(
            "Lane A",
            `node gated-lane.js a ${JSON.stringify(gates)}`,
            {
              worktree: { mode: "managed", merge: true },
            }
          ),
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(gates, "a-started"));

      // A sibling's settlement holds the lock from here on.
      const commonDirectory = await gitCommonDir(workspace);
      assert.ok(commonDirectory);
      let openGate!: () => void;
      const gate = new Promise<void>((resolve) => (openGate = resolve));
      let signalHeld!: () => void;
      const held = new Promise<void>((resolve) => (signalHeld = resolve));
      const holder = withWorktreeMutationLock(commonDirectory, async () => {
        signalHeld();
        await gate;
      });
      releaseLock = async () => {
        openGate();
        await holder;
      };
      await held;

      await fs.writeFile(path.join(gates, "a-go"), "");
      await waitFor("the lane to start settling its worktree", () =>
        log.lines.some((line) =>
          line.message.includes("Settling managed worktree")
        )
      );
      await parent.stop();
      // Awaited while the lock is still held: with no abort the lane would
      // wait out WORKTREE_MERGE_LEASE_WAIT_MS (120 s) and then fail the
      // /Stopped while waiting/ check below.
      await execution;

      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      const lane = laneChildOf(instances, parent, 0);
      assert.ok(lane, "the lane has a child instance");
      const laneWorktree = await worktreeRuntimeOf(lane);
      assert.strictEqual(laneWorktree.mergeOutcome, "blocked");
      assert.match(String(laneWorktree.message), /Stopped while waiting/);
      await assert.rejects(fs.stat(path.join(workspace, "a.txt")), /ENOENT/);
      assert.ok(
        !log.lines.some((line) => line.message.includes(STOP_FALLBACK_WARNING)),
        "stop settled without the 10 s fallback"
      );
    } finally {
      log.restore();
      await releaseLock?.();
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(gates);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a second stop ends the settlement wait of a merging lane stopped during its worktree setup", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-d4d-setup-stop-");
    let releaseLock: (() => Promise<void>) | undefined;
    let stopDuringSetup: Promise<void> | undefined;
    // When the lane's worktree is ready, its setup having just finished, a
    // sibling's settlement takes the mutation lock and the lane is stopped:
    // the startup then settles the worktree behind that lock instead of
    // dispatching. Doing both inside the runtime update the worktree manager
    // awaits pins the order without racing the settlement for the lock.
    const onChildCreated = (child: WorkflowInstance) => {
      const update = child.promptQueue.updateWorktreeRuntime.bind(
        child.promptQueue
      );
      child.promptQueue.updateWorktreeRuntime = async (patch) => {
        await update(patch);
        if (
          patch.lifecycleState !== WORKTREE_LIFECYCLE_STATES.READY ||
          stopDuringSetup
        )
          return;
        const commonDirectory = await gitCommonDir(workspace);
        assert.ok(commonDirectory);
        let openGate!: () => void;
        const gate = new Promise<void>((resolve) => (openGate = resolve));
        let signalHeld!: () => void;
        const held = new Promise<void>((resolve) => (signalHeld = resolve));
        const holder = withWorktreeMutationLock(commonDirectory, async () => {
          signalHeld();
          await gate;
        });
        releaseLock = async () => {
          openGate();
          await holder;
        };
        await held;
        stopDuringSetup = child.stop();
        await stopDuringSetup;
      };
    };
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      undefined,
      undefined,
      onChildCreated
    );
    const log = captureLog();
    try {
      initGitRepository(workspace);
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Lane stopped in setup",
        steps: [
          inlineLane("Lane A", "node --version", {
            worktree: { mode: "managed", merge: true, setup: "node --version" },
          }),
        ],
      });
      commitAll(workspace, "add workflows");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      const execution = parent.executeLoadedPromptFile();

      // Reaching settlement takes a real `git worktree add` and the setup
      // command, which the raised git timeouts above already allow for, so
      // the default 10 s would be the tightest bound in this test.
      await waitFor(
        "the stopped lane to start settling its worktree",
        () =>
          log.lines.some((line) =>
            line.message.includes("Settling managed worktree")
          ),
        60_000
      );
      const lane = laneChildOf(instances, parent, 0);
      assert.ok(lane, "the lane has a child instance");
      // The first stop arrived before settlement began, so the settlement
      // queues behind the sibling as any stopped lane's does; a second stop
      // ends that wait. Without it the lane waits out
      // WORKTREE_MERGE_LEASE_WAIT_MS (120 s), well past this bound.
      await lane.stop();
      let bound: NodeJS.Timeout | undefined;
      await Promise.race([
        execution,
        new Promise<never>((_, reject) => {
          bound = setTimeout(
            () => reject(new Error("the second stop did not end the wait")),
            60_000
          );
        }),
      ]).finally(() => clearTimeout(bound));

      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      const laneWorktree = await worktreeRuntimeOf(lane);
      assert.strictEqual(laneWorktree.landingOutcome, "blocked");
      assert.strictEqual(laneWorktree.mergeOutcome, undefined);
      assert.strictEqual(
        laneWorktree.message,
        STOPPED_WAITING_FOR_SETTLEMENT_MESSAGE
      );
      assert.ok(laneWorktree.worktreePath, "the lane recorded its worktree");
      await fs.stat(laneWorktree.worktreePath);
    } finally {
      log.restore();
      await releaseLock?.();
      await stopDuringSetup?.catch(() => undefined);
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
    }).trim();
  }

  /** Run a fresh `definitionPath` run on a new parent instance to its end. */
  async function runParent(
    createInstance: () => WorkflowInstance,
    instances: WorkflowInstance[],
    definitionPath: string
  ): Promise<WorkflowInstance> {
    const parent = createInstance();
    instances.push(parent);
    assert.strictEqual(await parent.loadPromptFile(definitionPath), true);
    await parent.executeLoadedPromptFile();
    return parent;
  }

  /** A lane script that writes `<name>.txt` and commits it in the checkout it runs in. */
  async function writeCommittingLaneScript(workspace: string): Promise<void> {
    await fs.writeFile(
      path.join(workspace, "commit-lane.js"),
      [
        "const fs = require('fs');",
        "const { execFileSync } = require('child_process');",
        "const name = process.argv[2];",
        "fs.writeFileSync(name + '.txt', name + ' ' + Date.now());",
        "execFileSync('git', ['add', name + '.txt']);",
        "execFileSync('git', ['commit', '-m', 'lane ' + name]);",
      ].join("\n")
    );
  }

  test("named-worktree members branch from the parent's HEAD or their base, never merge, and are reused by the next run", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(240_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-named-members-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      await writeCommittingLaneScript(workspace);
      commitAll(workspace, "initial");
      const initialCommit = git(workspace, "rev-parse", "HEAD");
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Named members",
        steps: [
          {
            parallel: [
              // The string shorthand and the object form name a branch alike.
              inlineLane("Lane A", "node commit-lane.js a", {
                worktree: "lane/a",
              }),
              inlineLane("Lane B", "node commit-lane.js b", {
                worktree: {
                  mode: "named",
                  branch: "lane/b",
                  base: initialCommit,
                },
              }),
            ],
            failFast: false,
          },
        ],
      });
      commitAll(workspace, "add workflows");
      const parentHead = git(workspace, "rev-parse", "HEAD");

      const first = await runParent(createInstance, instances, parentPath);
      const firstState = first.promptQueue.getState();
      assert.strictEqual(
        firstState.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(firstState.results)
      );
      const laneA = await worktreeRuntimeOf(launchedChild(instances, first, 0));
      const laneB = await worktreeRuntimeOf(launchedChild(instances, first, 1));
      assert.deepStrictEqual(
        [laneA.mode, laneA.branchName, laneA.origin],
        ["named", "lane/a", "created"]
      );
      assert.deepStrictEqual(
        [laneB.mode, laneB.branchName, laneB.origin],
        ["named", "lane/b", "created"]
      );
      // D4b: no base branches from the parent's HEAD; `base` wins.
      assert.strictEqual(laneA.baseCommit, parentHead);
      assert.strictEqual(laneB.baseCommit, initialCommit);
      assert.strictEqual(git(workspace, "rev-parse", "lane/a~1"), parentHead);
      assert.strictEqual(
        git(workspace, "rev-parse", "lane/b~1"),
        initialCommit
      );
      // Named never merges, and is kept.
      assert.strictEqual(laneA.mergeOutcome, undefined);
      assert.strictEqual(laneB.mergeOutcome, undefined);
      assert.strictEqual(
        git(workspace, "rev-parse", "HEAD"),
        parentHead,
        "the parent's checkout gets no merge"
      );
      await fs.access(path.join(laneA.worktreePath, "a.txt"));
      const laneATip = git(workspace, "rev-parse", "lane/a");

      // A later run reuses the existing named worktree and its branch.
      const second = await runParent(createInstance, instances, parentPath);
      const secondState = second.promptQueue.getState();
      assert.strictEqual(
        secondState.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(secondState.results)
      );
      assert.notStrictEqual(secondState.runRef, firstState.runRef);
      const reusedA = await worktreeRuntimeOf(
        launchedChild(instances, second, 0)
      );
      assert.strictEqual(reusedA.origin, "discovered");
      assert.strictEqual(reusedA.worktreePath, laneA.worktreePath);
      assert.strictEqual(reusedA.baseCommit, laneATip);
      assert.strictEqual(git(workspace, "rev-parse", "lane/a~1"), laneATip);
      assert.strictEqual(git(workspace, "rev-parse", "HEAD"), parentHead);
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a child naming the named worktree its parent holds fails to start under its onFail", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-named-parent-collision-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Named parent",
        worktree: "parent/work",
        steps: [
          {
            ...inlineLane("Same worktree", "node --version", {
              worktree: { mode: "named", branch: "refs/heads/parent/work" },
            }),
            onFail: "continue",
          },
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('after.txt','ran')\"",
          },
        ],
      });
      commitAll(workspace, "add parent");

      const parent = await runParent(createInstance, instances, parentPath);
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(state.results)
      );
      assert.match(
        state.steps[0]?._runtime?.failureMessage ?? "",
        /Named branch "parent\/work" is already checked out in the initiating source checkout/
      );
      const parentWorktree = await worktreeRuntimeOf(parent);
      assert.strictEqual(parentWorktree.branchName, "parent/work");
      assert.strictEqual(
        await fs.readFile(
          path.join(parentWorktree.worktreePath, "after.txt"),
          "utf8"
        ),
        "ran",
        "onFail: continue moves on to the next step"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  const joinerCollisionCases = [
    {
      label: "with onFail: continue, in a failFast: false group",
      onFail: "continue" as const,
      failFast: false,
    },
    {
      label: "without onFail, in a failFast group",
      onFail: undefined,
      failFast: true,
    },
  ];
  for (const joinerCase of joinerCollisionCases) {
    test(`a parallelWithCurrent joiner naming a running member's named branch fails alone with WORKTREE_COLLISION ${joinerCase.label}`, async function () {
      // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
      this.timeout(180_000);
      const restoreGitTimeouts = setGitTimeoutOverridesForTests({
        shortTimeoutMs: 60_000,
        mutationTimeoutMs: 120_000,
      });
      const workspace = makeTempDir("ctrlyoke-named-joiner-collision-");
      // Gate files live outside the repository, so the holder's worktree and
      // the parent's checkout stay clean.
      const gates = makeTempDir("ctrlyoke-named-joiner-collision-gates-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      try {
        initGitRepository(workspace);
        await fs.writeFile(
          path.join(workspace, "hold.js"),
          [
            "const fs = require('fs');",
            "const path = require('path');",
            "const dir = process.argv[2];",
            "fs.writeFileSync(path.join(dir, 'holder-runs'), 'ran');",
            "const timer = setInterval(() => {",
            "  if (fs.existsSync(path.join(dir, 'holder-go'))) {",
            "    clearInterval(timer);",
            "    process.exit(0);",
            "  }",
            "}, 25);",
          ].join("\n")
        );
        const latePath = path.join(workspace, "flows", "late.ctrlyoke.json");
        await fs.mkdir(path.dirname(latePath), { recursive: true });
        await writeJson(latePath, {
          name: "Late",
          worktree: { mode: "named", branch: "refs/heads/lane/shared" },
          steps: [{ type: "script", script: "node --version" }],
        });
        const parentPath = path.join(workspace, "parent.ctrlyoke.json");
        await writeJson(parentPath, {
          name: "Named joiner",
          steps: [
            {
              parallel: [
                inlineLane("Holder", `node hold.js ${JSON.stringify(gates)}`, {
                  worktree: "lane/shared",
                }),
                inlineLane("Quick", "node --version"),
              ],
              failFast: joinerCase.failFast,
            },
          ],
        });
        commitAll(workspace, "add workflows");

        const parent = createInstance();
        instances.push(parent);
        assert.strictEqual(await parent.loadPromptFile(parentPath), true);
        const execution = parent.executeLoadedPromptFile();
        await waitForFile(path.join(gates, "holder-runs"));
        // The holder's script is already running here, so this wait is only
        // for the parent to record the lane's child run. It once timed out
        // under a full `npm test` and passed alone; a longer budget and the
        // observed state below are what the next failure needs.
        await waitFor(
          "the holder lane running",
          () =>
            laneChildOf(instances, parent, 0)?.promptQueue.getState().status ===
            EXECUTION_STATES.RUNNING,
          25000,
          () => {
            return JSON.stringify({
              parentStatus: parent.promptQueue.getState().status,
              childRun: childRunKeyOf(parent, 0) ?? null,
              childRuns: instances
                .filter((instance) => instance !== parent)
                .map((instance) => ({
                  run: runKeyOf(instance) ?? null,
                  status: instance.promptQueue.getState().status,
                })),
            });
          }
        );
        const launchesBeforeJoin = instances.length;

        // The dashboard's "run alongside" and MCP's `parallelWithCurrent` both
        // join through this transaction; the executor learns of the member
        // from the working-file watcher's merge.
        const { workflowKey, runRef } = parent.promptQueue.getState();
        await RunContinuationService.appendStepsToActiveParallelGroup(
          workspace,
          { workflowKey: workflowKey!, runRef: runRef! },
          [
            {
              type: STEP_TYPES.WORKFLOW,
              name: "Late",
              workflow: "flows/late.ctrlyoke.json",
              ...(joinerCase.onFail ? { onFail: joinerCase.onFail } : {}),
            },
          ],
          await RunContinuationService.readRunDefinitionRevision(workspace, {
            workflowKey: workflowKey!,
            runRef: runRef!,
          }),
          100,
          undefined,
          QUEUE_POSITION.PARALLEL_WITH_CURRENT,
          6,
          workspace
        );
        await parent.promptQueue.mergeStepsFromDisk();
        await waitFor(
          "the joiner to settle",
          () =>
            parent.promptQueue.getState().steps[2]?._runtime?.completedAt !==
            undefined
        );
        const holderStatus = laneChildOf(
          instances,
          parent,
          0
        )?.promptQueue.getState().status;
        await fs.writeFile(path.join(gates, "holder-go"), "");
        await execution;

        const state = parent.promptQueue.getState();
        assert.strictEqual(
          holderStatus,
          EXECUTION_STATES.RUNNING,
          "the holder kept running while the joiner failed"
        );
        assert.strictEqual(state.steps[2]?.name, "Late");
        // D9: onFail: continue records the failure on a COMPLETED step, as a
        // member whose child failed group preflight does.
        assert.strictEqual(
          state.steps[2]?._runtime?.terminalStatus,
          joinerCase.onFail
            ? PROMPT_TERMINAL_STATUS.COMPLETED
            : PROMPT_TERMINAL_STATUS.FAILED
        );
        assert.match(
          state.steps[2]?._runtime?.failureMessage ?? "",
          /use the same named worktree "lane\/shared" in one parallel group/
        );
        assert.strictEqual(
          childRecordOf(state.steps[2]),
          undefined,
          "the joiner never launched a child"
        );
        assert.strictEqual(
          instances.length,
          launchesBeforeJoin,
          "no child instance was created for the joiner"
        );
        assert.strictEqual(
          laneChildOf(instances, parent, 0)?.promptQueue.getState().status,
          EXECUTION_STATES.COMPLETED
        );
        // The joiner never cancels its siblings, even under fail-fast: they
        // complete. Its onFail then decides the join: continue advances, and
        // the default stopWorkflow fails the group there, as a conflict found
        // at group preflight fails its group.
        assert.deepStrictEqual(
          state.steps.slice(0, 2).map((step) => step._runtime?.terminalStatus),
          [PROMPT_TERMINAL_STATUS.COMPLETED, PROMPT_TERMINAL_STATUS.COMPLETED]
        );
        assert.strictEqual(
          state.status,
          joinerCase.onFail
            ? EXECUTION_STATES.COMPLETED
            : EXECUTION_STATES.ERROR,
          JSON.stringify(state.results)
        );
      } finally {
        restoreGitTimeouts();
        await disposeAll(instances, workspace);
        removeTempDir(gates);
        removeTempDir(`${workspace}.worktrees`);
      }
    });
  }

  for (const editWrapper of [false, true]) {
    test(`a member dispatched behind maxParallelSteps ${editWrapper ? "re-prepares an edited wrapper and fails alone with WORKTREE_COLLISION" : "keeps its preflight snapshot when the source file changes"}`, async function () {
      // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
      this.timeout(180_000);
      const restoreGitTimeouts = setGitTimeoutOverridesForTests({
        shortTimeoutMs: 60_000,
        mutationTimeoutMs: 120_000,
      });
      // Two slots for three members: the third is dispatched only once the
      // quick member frees its slot, long after the group preflight.
      configService.setCliOverlay({ queue: { maxParallelSteps: 2 } });
      const workspace = makeTempDir("ctrlyoke-width-late-collision-");
      // Gate files live outside the repository, so the holder's worktree and
      // the parent's checkout stay clean.
      const gates = makeTempDir("ctrlyoke-width-late-collision-gates-");
      const { createInstance, instances } = makeInstanceFactory(workspace);
      try {
        initGitRepository(workspace);
        await fs.writeFile(
          path.join(workspace, "gate.js"),
          [
            "const fs = require('fs');",
            "const path = require('path');",
            "const [dir, name] = process.argv.slice(2);",
            "fs.writeFileSync(path.join(dir, name + '-runs'), 'ran');",
            "const timer = setInterval(() => {",
            "  if (fs.existsSync(path.join(dir, name + '-go'))) {",
            "    clearInterval(timer);",
            "    process.exit(0);",
            "  }",
            "}, 25);",
          ].join("\n")
        );
        const latePath = path.join(workspace, "flows", "late.ctrlyoke.json");
        await fs.mkdir(path.dirname(latePath), { recursive: true });
        // Clean at group preflight: no worktree, so nothing collides yet.
        await writeJson(latePath, {
          name: "Late",
          steps: [{ type: "script", script: "node --version" }],
        });
        await writeJson(
          path.join(workspace, "flows", "collision.ctrlyoke.json"),
          {
            name: "Collision",
            worktree: { mode: "named", branch: "refs/heads/lane/shared" },
            steps: [{ type: "script", script: "node --version" }],
          }
        );
        const gate = (name: string) =>
          `node gate.js ${JSON.stringify(gates)} ${name}`;
        const parentPath = path.join(workspace, "parent.ctrlyoke.json");
        await writeJson(parentPath, {
          name: "Width-held collision",
          steps: [
            {
              parallel: [
                inlineLane("Holder", gate("holder"), {
                  worktree: "lane/shared",
                }),
                inlineLane("Quick", gate("quick")),
                {
                  type: STEP_TYPES.WORKFLOW,
                  name: "Late",
                  workflow: "flows/late.ctrlyoke.json",
                  onFail: "continue",
                },
              ],
            },
          ],
        });
        commitAll(workspace, "add workflows");

        const parent = createInstance();
        instances.push(parent);
        const cancellations = recordAttemptCancellations(parent);
        assert.strictEqual(await parent.loadPromptFile(parentPath), true);
        const execution = parent.executeLoadedPromptFile();
        await waitForFile(path.join(gates, "holder-runs"));
        await waitForFile(path.join(gates, "quick-runs"));
        await waitFor(
          "the holder lane running",
          () =>
            laneChildOf(instances, parent, 0)?.promptQueue.getState().status ===
            EXECUTION_STATES.RUNNING,
          25000,
          () => JSON.stringify(parent.promptQueue.getState().results)
        );
        assert.strictEqual(
          parent.promptQueue.getState().steps[2]?._runtime?.startedAt,
          undefined,
          "the third member waits for a slot"
        );
        const launchesBeforeDispatch = instances.length;

        if (editWrapper) {
          // A new workflow value invalidates the cached preparation. Dispatch
          // must record its new snapshot and check it against the live holder.
          const address = parentRootOf(parent);
          await RunContinuationService.editStepAtRun(
            workspace,
            address,
            2,
            { updates: { workflow: "flows/collision.ctrlyoke.json" } },
            (await readRunFileAt(workspace, address)).definitionRevision!,
            undefined,
            true,
            workspace
          );
          await parent.promptQueue.mergeStepsFromDisk();
        } else {
          // Editing the file itself leaves the recorded definition unchanged.
          await writeJson(latePath, {
            name: "Late",
            worktree: { mode: "named", branch: "refs/heads/lane/shared" },
            steps: [{ type: "script", script: "node --version" }],
          });
        }
        await fs.writeFile(path.join(gates, "quick-go"), "");
        await waitFor(
          "the width-held member to settle",
          () =>
            parent.promptQueue.getState().steps[2]?._runtime?.completedAt !==
            undefined,
          25000,
          () => JSON.stringify(parent.promptQueue.getState().results)
        );
        const holderStatus = laneChildOf(
          instances,
          parent,
          0
        )?.promptQueue.getState().status;
        await fs.writeFile(path.join(gates, "holder-go"), "");
        await execution;

        const state = parent.promptQueue.getState();
        assert.strictEqual(
          holderStatus,
          EXECUTION_STATES.RUNNING,
          "the holder kept running while the late member failed"
        );
        assert.strictEqual(
          state.steps[2]?._runtime?.terminalStatus,
          PROMPT_TERMINAL_STATUS.COMPLETED
        );
        if (editWrapper) {
          assert.match(
            state.steps[2]?._runtime?.failureMessage ?? "",
            /use the same named worktree "lane\/shared" in one parallel group/
          );
          assert.strictEqual(childRecordOf(state.steps[2]), undefined);
          assert.strictEqual(instances.length, launchesBeforeDispatch);
          const wrapper = (await readRunFileAt(workspace, parentRootOf(parent)))
            .steps?.[2];
          assert.ok(wrapper?.type === STEP_TYPES.WORKFLOW);
          assert.strictEqual(
            wrapper.resolvedWorkflow?.sourcePath,
            path.join(workspace, "flows", "collision.ctrlyoke.json")
          );
        } else {
          assert.strictEqual(
            state.steps[2]?._runtime?.failureMessage,
            undefined
          );
          assert.ok(
            childRecordOf(state.steps[2]),
            "the late member launched its preflight snapshot"
          );
          assert.strictEqual(instances.length, launchesBeforeDispatch + 1);
        }
        // Neither sibling was cancelled, under the group's default fail-fast.
        assert.deepStrictEqual(cancellations(), []);
        assert.deepStrictEqual(
          state.steps.slice(0, 2).map((step) => step._runtime?.terminalStatus),
          [PROMPT_TERMINAL_STATUS.COMPLETED, PROMPT_TERMINAL_STATUS.COMPLETED]
        );
        assert.strictEqual(
          state.status,
          EXECUTION_STATES.COMPLETED,
          JSON.stringify(state.results)
        );
      } finally {
        configService.setCliOverlay({});
        restoreGitTimeouts();
        await disposeAll(instances, workspace);
        removeTempDir(gates);
        removeTempDir(`${workspace}.worktrees`);
      }
    });
  }

  test("a file member waiting for a slot runs its group-preflight copy, not a later edit of its file (§3.2)", async () => {
    const workspace = makeTempDir("ctrlyoke-width-held-preflight-copy-");
    // One slot for two file members: B is dispatched only after A settles,
    // long after the group preflight recorded both snapshots. No shared
    // execution harness: the default factory builds one per call.
    configService.setCliOverlay({ queue: { maxParallelSteps: 1 } });
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      await writeGateScript(workspace);
      const flows = path.join(workspace, "flows");
      await fs.mkdir(flows, { recursive: true });
      const bPath = path.join(flows, "b.ctrlyoke.json");
      const markerScript = (text: string) =>
        `node -e "require('fs').writeFileSync('b-ran', '${text}')"`;
      await writeJson(path.join(flows, "a.ctrlyoke.json"), {
        name: "A",
        steps: [{ type: "script", script: "node gate.js a" }],
      });
      await writeJson(bPath, {
        name: "B",
        steps: [{ type: "script", script: markerScript("PREFLIGHT") }],
      });
      const parentPath = path.join(workspace, "parent.ctrlyoke.json");
      await writeJson(parentPath, {
        name: "Width-held file members",
        steps: [
          {
            parallel: [
              {
                type: STEP_TYPES.WORKFLOW,
                name: "A",
                workflow: "flows/a.ctrlyoke.json",
              },
              {
                type: STEP_TYPES.WORKFLOW,
                name: "B",
                workflow: "flows/b.ctrlyoke.json",
              },
            ],
          },
        ],
      });
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "a-runs"));
      const address = parentRootOf(parent);
      const snapshotOfB = async () => {
        const wrapper = (await readRunFileAt(workspace, address)).steps?.[1];
        assert.ok(wrapper?.type === STEP_TYPES.WORKFLOW);
        return wrapper.resolvedWorkflow;
      };
      const preflight = await snapshotOfB();
      assert.ok(preflight, "the group preflight recorded B's snapshot");
      assert.strictEqual(
        parent.promptQueue.getState().steps[1]?._runtime?.startedAt,
        undefined,
        "B waits for a slot"
      );
      assert.strictEqual(
        childRecordOf(parent.promptQueue.getState().steps[1]),
        undefined
      );

      await writeJson(bPath, {
        name: "B",
        steps: [{ type: "script", script: markerScript("EDITED") }],
      });
      await fs.writeFile(path.join(workspace, "a-go"), "");
      await execution;

      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(state.results)
      );
      assert.ok(childRecordOf(state.steps[1]), "B launched");
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "b-ran"), "utf8"),
        "PREFLIGHT",
        "B's child ran the preflight content"
      );
      const after = await snapshotOfB();
      assert.strictEqual(after?.sourceHash, preflight.sourceHash);
      assert.deepStrictEqual(after?.definition, preflight.definition);
      assert.strictEqual(after?.loadedAt, preflight.loadedAt);
    } finally {
      configService.setCliOverlay({});
      await fs.writeFile(path.join(workspace, "a-go"), "").catch(() => {});
      await disposeAll(instances, workspace);
    }
  });

  /**
   * The staging-plan pattern (spec "Parallel Sub-workflow Steps"): wave 1 of
   * managed-worktree file children, a script step that merges the branches
   * the lanes' D12a settlements report and commits, then wave 2. `mergeArgs`
   * is passed to the merge script; `dirty` leaves its fix uncommitted.
   */
  async function writeStagingPlan(
    workspace: string,
    mergeArgs: string
  ): Promise<string> {
    await writeCommittingLaneScript(workspace);
    await fs.writeFile(
      path.join(workspace, "merge-wave.js"),
      [
        "const fs = require('fs');",
        "const path = require('path');",
        "const { execFileSync } = require('child_process');",
        "const [first, last, mode] = process.argv.slice(2);",
        "const events = fs",
        "  .readFileSync(path.join(path.dirname(process.env.CTRLYOKE_WORKING_FILE), 'events.jsonl'), 'utf8')",
        "  .split('\\n')",
        "  .filter(Boolean)",
        "  .map((line) => JSON.parse(line));",
        "const branches = events",
        "  .filter((event) => event.eventType === 'subWorkflowSettled' && event.target && event.target.kind === 'queue'",
        "    && event.target.stepIndex >= Number(first) && event.target.stepIndex <= Number(last))",
        "  .map((event) => event.payload.worktree.branchName);",
        "if (branches.length === 0) process.exit(2);",
        "for (const branch of branches) execFileSync('git', ['merge', '--no-edit', branch]);",
        "fs.writeFileSync('fix.txt', branches.join('\\n'));",
        "if (mode !== 'dirty') {",
        "  execFileSync('git', ['add', 'fix.txt']);",
        "  execFileSync('git', ['commit', '-m', 'merge wave and fix']);",
        "}",
      ].join("\n")
    );
    await fs.mkdir(path.join(workspace, "waves"));
    for (const name of ["w1a", "w1b", "w2a", "w2b"]) {
      await writeJson(path.join(workspace, "waves", `${name}.ctrlyoke.json`), {
        name,
        worktree: { mode: "managed" },
        steps: [{ type: "script", script: `node commit-lane.js ${name}` }],
      });
    }
    const parentPath = path.join(workspace, "staging.ctrlyoke.json");
    await writeJson(parentPath, {
      name: "Staging plan",
      worktree: false,
      steps: [
        {
          parallel: [
            { type: "workflow", workflow: "waves/w1a.ctrlyoke.json" },
            { type: "workflow", workflow: "waves/w1b.ctrlyoke.json" },
          ],
          failFast: false,
        },
        {
          type: "script",
          name: "Merge wave 1 and fix",
          script: `node merge-wave.js 0 1 ${mergeArgs}`,
        },
        {
          parallel: [
            { type: "workflow", workflow: "waves/w2a.ctrlyoke.json" },
            { type: "workflow", workflow: "waves/w2b.ctrlyoke.json" },
          ],
          failFast: false,
        },
      ],
    });
    commitAll(workspace, "add staging plan");
    return parentPath;
  }

  test("authored waves: wave 2 branches from the merge step's commit of wave 1's branches", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(300_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-authored-waves-");
    const { createInstance, instances, concurrentLaunches } =
      makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      const parentPath = await writeStagingPlan(workspace, "commit");
      const planCommit = git(workspace, "rev-parse", "HEAD");

      const parent = await runParent(createInstance, instances, parentPath);
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(
        concurrentLaunches,
        [true, true, true, true],
        "each wave fans out"
      );

      const wave1 = await Promise.all(
        [0, 1].map(async (index) =>
          worktreeRuntimeOf(launchedChild(instances, parent, index))
        )
      );
      for (const lane of wave1) {
        assert.strictEqual(lane.mode, "managed");
        assert.strictEqual(lane.baseCommit, planCommit, "wave 1 shares a base");
        assert.strictEqual(
          lane.mergeOutcome,
          undefined,
          "left to the merge step"
        );
      }
      // The merge step merged both lanes' branches into main and committed.
      const mergeCommit = git(workspace, "rev-parse", "HEAD");
      assert.strictEqual(
        git(workspace, "log", "-1", "--format=%s"),
        "merge wave and fix"
      );
      // The merge step reads branches in settlement order, and the two lanes
      // run concurrently, so either may have settled first.
      assert.deepStrictEqual(
        (await fs.readFile(path.join(workspace, "fix.txt"), "utf8"))
          .split("\n")
          .sort(),
        wave1.map((lane) => lane.branchName).sort()
      );
      for (const name of ["w1a", "w1b"]) {
        await fs.access(path.join(workspace, `${name}.txt`));
      }
      assert.strictEqual(git(workspace, "status", "--porcelain"), "");

      const wave2 = await Promise.all(
        [3, 4].map(async (index) =>
          worktreeRuntimeOf(launchedChild(instances, parent, index))
        )
      );
      for (const lane of wave2) {
        assert.strictEqual(
          lane.baseCommit,
          mergeCommit,
          "wave 2 branches from the merge step's commit"
        );
        assert.strictEqual(
          git(workspace, "rev-parse", `${lane.branchName}~1`),
          mergeCommit
        );
        assert.strictEqual(
          git(workspace, "show", `${lane.branchName}:fix.txt`).split("\n")
            .length,
          2,
          "wave 2 sees the merge step's fix"
        );
      }
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("authored waves: a merge step that leaves the main checkout dirty refuses wave 2 before any lane starts (D4c)", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(300_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-authored-waves-dirty-");
    const { createInstance, instances, concurrentLaunches } =
      makeInstanceFactory(workspace);
    try {
      initGitRepository(workspace);
      const parentPath = await writeStagingPlan(workspace, "dirty");

      const parent = await runParent(createInstance, instances, parentPath);
      const state = parent.promptQueue.getState();
      assert.strictEqual(
        state.status,
        EXECUTION_STATES.ERROR,
        JSON.stringify(state.results)
      );
      assert.deepStrictEqual(
        concurrentLaunches,
        [true, true],
        "no wave 2 lane launched"
      );
      for (const index of [3, 4]) {
        assert.match(
          state.steps[index]?._runtime?.failureMessage ?? "",
          /Commit or stash the parent's changes before starting worktree sub-workflows \(dirty: 1 file/
        );
        assert.strictEqual(childRecordOf(state.steps[index]), undefined);
      }
      // The lanes settle in either order, so the merge step's last commit
      // merges whichever lane's branch it read second.
      const wave1Merges = await Promise.all(
        [0, 1].map(
          async (index) =>
            "Merge branch '" +
            (await worktreeRuntimeOf(launchedChild(instances, parent, index)))
              .branchName +
            "'"
        )
      );
      assert.ok(
        wave1Merges.includes(git(workspace, "log", "-1", "--format=%s")),
        "ctrlyoke commits nothing to the user's checkout"
      );
      assert.strictEqual(git(workspace, "status", "--porcelain"), "?? fix.txt");
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  /**
   * A top-level worktree run paused at its gated step's boundary: that step
   * writes `lane.txt` in its checkout and waits on `<control>/a-go`, the
   * next writes `<control>/second-ran`. `leadingSteps` run before the gated
   * one. The control files live outside the repository so the run's
   * checkout stays the step's own work.
   */
  async function pausedWorktreeRun<T extends WorkflowInstance>(
    workspace: string,
    control: string,
    worktree: unknown,
    createInstance: () => T,
    instances: WorkflowInstance[],
    leadingSteps: readonly unknown[] = []
  ): Promise<T> {
    const { parent, execution } = await pausingWorktreeRun(
      workspace,
      control,
      worktree,
      createInstance,
      instances,
      { leadingSteps }
    );
    await settlesWithin("the paused execution", execution, 60_000);
    assert.strictEqual(
      parent.promptQueue.getState().status,
      EXECUTION_STATES.PAUSED
    );
    return parent;
  }

  /**
   * `pausedWorktreeRun` up to the pause request: the gated step is released
   * and the execution (still unwinding or settling) is returned unawaited.
   * `beforeRelease` runs once the pause is requested, before the gated step
   * may finish.
   */
  async function pausingWorktreeRun<T extends WorkflowInstance>(
    workspace: string,
    control: string,
    worktree: unknown,
    createInstance: () => T,
    instances: WorkflowInstance[],
    options: {
      leadingSteps?: readonly unknown[];
      beforeRelease?: (parent: T) => Promise<void>;
    } = {}
  ): Promise<{ parent: T; execution: Promise<void> }> {
    const leadingSteps = options.leadingSteps ?? [];
    initGitRepository(workspace);
    await writeGateScript(control);
    await fs.writeFile(
      path.join(control, "write.js"),
      "require('fs').writeFileSync(process.argv[2], 'ran\\n');"
    );
    const write = (target: string) =>
      `node "${path.join(control, "write.js")}" "${target}"`;
    await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
      name: "Paused worktree run",
      worktree,
      steps: [
        ...leadingSteps,
        {
          type: "script",
          script: `${write("lane.txt")} && node "${path.join(control, "gate.js")}" "${path.join(control, "a")}"`,
        },
        { type: "script", script: write(path.join(control, "second-ran")) },
      ],
    });
    commitAll(workspace, "add workflow");
    const parent = createInstance();
    instances.push(parent);
    assert.strictEqual(
      await parent.loadPromptFile(path.join(workspace, "parent.ctrlyoke.json")),
      true
    );
    const execution = parent.executeLoadedPromptFile();
    await waitForFile(path.join(control, "a-runs"));
    await parent.pause();
    await options.beforeRelease?.(parent);
    await fs.writeFile(path.join(control, "a-go"), "");
    return { parent, execution };
  }

  /** How many times a captured log settled a managed worktree. */
  function managedSettlements(lines: readonly { message: string }[]): number {
    return lines.filter((line) =>
      line.message.includes("Settling managed worktree")
    ).length;
  }

  /** Wait for the run's manifest to record `state`, failing with what it holds. */
  async function waitForManifestState(
    instance: WorkflowInstance,
    state: string
  ): Promise<void> {
    const deadline = Date.now() + 10000;
    let manifestState = await readExecutionState(instance);
    while (manifestState !== state && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      manifestState = await readExecutionState(instance);
    }
    assert.strictEqual(manifestState, state, "the manifest's run status");
  }

  /**
   * Where a run's worktree keeps its execution leases. Lease scopes live in
   * the Git common directory, so the path outlives a removed worktree.
   */
  async function worktreeLeasesRoot(
    instance: WorkflowInstance
  ): Promise<string> {
    const { executionRoot } = await worktreeRuntimeOf(instance);
    return (await ExecutionRootLeaseManager.getScopeInfo(executionRoot))
      .leasesRoot;
  }

  /** The run's runner lock file, and the leases held on its worktree. */
  async function runReservations(
    instance: WorkflowInstance,
    workspace: string,
    leasesRoot: string
  ): Promise<{ runnerLock: boolean; leases: number }> {
    const { workflowKey } = instance.promptQueue.getState();
    assert.ok(workflowKey);
    const runnerLock = await fs
      .access(WorkflowPaths.runnerLockPath(workspace, workflowKey))
      .then(
        () => true,
        () => false
      );
    const leases = (await fs.readdir(leasesRoot).catch(() => [])).filter(
      (name) => name.endsWith(".json")
    ).length;
    return { runnerLock, leases };
  }

  test("stopping a paused managed merge run settles its worktree and releases its lease and runner lock", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-managed-stop-");
    const control = makeTempDir("ctrlyoke-paused-managed-stop-control-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parent = await pausedWorktreeRun(
        workspace,
        control,
        { mode: "managed", merge: true },
        createInstance,
        instances
      );
      const leasesRoot = await worktreeLeasesRoot(parent);
      // The pause keeps the reservation for Continue.
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        {
          runnerLock: true,
          leases: 1,
        }
      );
      const paused = await worktreeRuntimeOf(parent);
      assert.strictEqual(paused.landingOutcome, undefined);

      await withoutStopFallback(() =>
        settlesWithin("the stop", parent.stop(), 60_000)
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        {
          runnerLock: false,
          leases: 0,
        }
      );
      const settled = await worktreeRuntimeOf(parent);
      assert.strictEqual(settled.landingOutcome, "landed");
      assert.strictEqual(settled.mergeOutcome, undefined);
      assert.ok(settled.branchName);
      assert.strictEqual(
        execFileSync(
          "git",
          ["-C", workspace, "show", `${settled.branchName}:lane.txt`],
          {
            encoding: "utf8",
          }
        ),
        "ran\n",
        "the stopped run's work is committed on its branch"
      );
      await assert.rejects(fs.access(path.join(workspace, "lane.txt")));
      await assert.rejects(fs.access(path.join(control, "second-ran")));

      // Nothing is left to block a Continue, which runs the step after the
      // pause.
      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent), 60_000)
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "lane.txt"), "utf8"),
        "ran\n",
        "the continued run merges its branch after completion"
      );
      await fs.access(path.join(control, "second-ran"));
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        {
          runnerLock: false,
          leases: 0,
        }
      );
    } finally {
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("stopping a managed merge run during Continue setup does not merge the unfinished run", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-continue-setup-stop-");
    const control = makeTempDir("ctrlyoke-continue-setup-stop-control-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parent = await pausedWorktreeRun(
        workspace,
        control,
        { mode: "managed", merge: true },
        createInstance,
        instances
      );
      await withoutStopFallback(() =>
        settlesWithin("the first stop", parent.stop(), 60_000)
      );
      const continuation = continueParent(parent);
      const deadline = Date.now() + 10_000;
      while (
        parent.promptQueue.getState().status !== EXECUTION_STATES.RUNNING &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.RUNNING,
        "Continue entered RUNNING before the second Stop"
      );
      await withoutStopFallback(() =>
        settlesWithin("the setup stop", parent.stop(), 60_000)
      );
      await settlesWithin("the continued execution", continuation, 60_000);
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.strictEqual(
        await fs.readFile(path.join(control, "second-ran"), "utf8").then(
          () => true,
          () => false
        ),
        false,
        "the unfinished step did not run"
      );
      await assert.rejects(fs.access(path.join(workspace, "lane.txt")));
      assert.strictEqual(
        (await worktreeRuntimeOf(parent)).mergeOutcome,
        undefined,
        "the partial branch was not merged"
      );
    } finally {
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("stopping a paused named worktree run keeps its worktree and releases its lease and runner lock", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-named-stop-");
    const control = makeTempDir("ctrlyoke-paused-named-stop-control-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parent = await pausedWorktreeRun(
        workspace,
        control,
        { mode: "named", branch: "lane/paused" },
        createInstance,
        instances
      );
      const worktreePath = await realWorktreePathOf(parent);
      const leasesRoot = await worktreeLeasesRoot(parent);
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        {
          runnerLock: true,
          leases: 1,
        }
      );

      await withoutStopFallback(() =>
        settlesWithin("the stop", parent.stop(), 60_000)
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        {
          runnerLock: false,
          leases: 0,
        }
      );
      // A named worktree is never merged or removed.
      await fs.access(path.join(worktreePath, "lane.txt"));
      await assert.rejects(fs.access(path.join(workspace, "lane.txt")));

      // Another run can take the released worktree.
      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent), 60_000)
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      await fs.access(path.join(control, "second-ran"));
    } finally {
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  /**
   * A managed merge run paused inside a gated group, with `press` run the
   * moment the group confirms PAUSED, while the executor is still unwinding
   * from it: whatever `press` does, the run ends STOPPED with its worktree
   * committed to its branch and its lease and runner lock released. With
   * `siblingHoldsMutationLock`, a sibling's settlement holds the worktree
   * mutation lock throughout, so landing is blocked and the worktree is kept.
   */
  async function stopsManagedGroupMidUnwind(
    prefix: string,
    press: (parent: WorkflowInstance) => Promise<void>[],
    options: { siblingHoldsMutationLock?: boolean } = {}
  ): Promise<void> {
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir(prefix);
    const control = makeTempDir(`${prefix}control-`);
    const { createInstance, instances } = makeInstanceFactory(workspace);
    configService.setCliOverlay({ queue: { maxParallelSteps: 2 } });
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      initGitRepository(workspace);
      await writeGateScript(control);
      const gate = (name: string) =>
        `node "${path.join(control, "gate.js")}" "${path.join(control, name)}"`;
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Paused managed group",
        worktree: { mode: "managed", merge: true },
        steps: [
          {
            parallel: [
              {
                type: "script",
                script: `node -e "require('fs').writeFileSync('lane.txt','')" && ${gate("a")}`,
              },
              { type: "script", script: gate("b") },
              { type: "script", script: gate("c") },
            ],
            failFast: false,
          },
        ],
      });
      commitAll(workspace, "add workflow");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(control, "a-runs"));
      await waitForFile(path.join(control, "b-runs"));
      const leasesRoot = await worktreeLeasesRoot(parent);
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        {
          runnerLock: true,
          leases: 1,
        }
      );

      if (options.siblingHoldsMutationLock) {
        // Nothing before the run's own end settlement takes this lock: the
        // worktree exists, and the pause keeps it.
        const commonDirectory = await gitCommonDir(workspace);
        assert.ok(commonDirectory);
        let openGate!: () => void;
        const gate = new Promise<void>((resolve) => (openGate = resolve));
        let signalHeld!: () => void;
        const held = new Promise<void>((resolve) => (signalHeld = resolve));
        const holder = withWorktreeMutationLock(commonDirectory, async () => {
          signalHeld();
          await gate;
        });
        releaseLock = async () => {
          openGate();
          await holder;
        };
        await held;
      }

      let presses: Promise<void>[] | undefined;
      let unsettledAtPress: boolean | undefined;
      parent.promptQueue.onDidChangeState((state) => {
        if (presses || state.status !== EXECUTION_STATES.PAUSED) return;
        // The paused execution has not settled (it clears startPending).
        unsettledAtPress = parent.startPending;
        presses = press(parent);
      });
      await withoutStopFallback(async () => {
        await parent.pause();
        await fs.writeFile(path.join(control, "a-go"), "");
        await fs.writeFile(path.join(control, "b-go"), "");
        await settlesWithin("the paused execution", execution, 60_000);
        await waitFor("the presses", () => presses !== undefined);
        for (const pressed of presses!) {
          await settlesWithin("a press", pressed, 60_000);
        }
      });
      assert.strictEqual(unsettledAtPress, true, "pressed mid-unwind");
      const stopped = parent.promptQueue.getState();
      assert.strictEqual(
        stopped.status,
        EXECUTION_STATES.STOPPED,
        JSON.stringify(stopped.results)
      );
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        {
          runnerLock: false,
          leases: 0,
        }
      );
      const settled = await worktreeRuntimeOf(parent);
      if (options.siblingHoldsMutationLock) {
        // The stop ends the wait for the mutation lock; it does not attempt a
        // merge, and the worktree remains available for recovery.
        assert.strictEqual(settled.landingOutcome, "blocked");
        assert.strictEqual(settled.mergeOutcome, undefined);
        assert.strictEqual(
          settled.message,
          STOPPED_WAITING_FOR_SETTLEMENT_MESSAGE
        );
        assert.ok(settled.worktreePath, "the run recorded its worktree");
        await fs.access(path.join(settled.worktreePath, "lane.txt"));
        await assert.rejects(fs.access(path.join(workspace, "lane.txt")));
      } else {
        assert.strictEqual(settled.landingOutcome, "landed");
        assert.strictEqual(settled.mergeOutcome, undefined);
        assert.ok(settled.branchName);
        assert.strictEqual(
          execFileSync(
            "git",
            ["-C", workspace, "show", `${settled.branchName}:lane.txt`],
            {
              encoding: "utf8",
            }
          ),
          "",
          "the stopped run's work is committed on its branch"
        );
        await assert.rejects(fs.access(path.join(workspace, "lane.txt")));
      }
      await assert.rejects(fs.access(path.join(control, "c-runs")));
      // The manifest ends as the run does, not on the CANCELLING a stop
      // pressed after a Continue passes through.
      await waitForManifestState(parent, EXECUTION_STATES.STOPPED);
    } finally {
      await releaseLock?.();
      configService.setCliOverlay({});
      for (const name of ["a", "b", "c"]) {
        await fs
          .writeFile(path.join(control, `${name}-go`), "")
          .catch(() => {});
      }
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  }

  test("a stop landing while a managed run's parallel group unwinds its pause settles the worktree", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    // The settlement the stop waits for runs as PAUSED and keeps the
    // reservation, which the stop must then end.
    await stopsManagedGroupMidUnwind(
      "ctrlyoke-paused-managed-group-stop-",
      (parent) => [parent.stop()]
    );
  });

  test("a stop pressed after a Continue while a managed run's parallel group unwinds its pause settles the worktree", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    await stopsManagedGroupMidUnwind(
      "ctrlyoke-paused-managed-group-continue-stop-",
      (parent) => [parent.resume(), parent.stop()]
    );
  });

  test("a stop pressed after a Continue while a paused managed run unwinds ends the settlement's wait behind a sibling's mutation lock", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    await stopsManagedGroupMidUnwind(
      "ctrlyoke-paused-managed-group-locked-stop-",
      (parent) => [parent.resume(), parent.stop()],
      { siblingHoldsMutationLock: true }
    );
  });

  test("stopping a paused managed run lands it only through the strict artifact check, and releases its parked terminals", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-managed-artifact-stop-");
    const control = makeTempDir("ctrlyoke-paused-managed-artifact-control-");
    const integration = new ArtifactLeavingIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        integration,
        () => new ArtifactLeavingIntegration(undefined, false),
        ["bestEffortCleanups", "strictCleanupRoots", "closedTerminals"]
      )
    );
    try {
      const parent = await pausedWorktreeRun(
        workspace,
        control,
        { mode: "managed", merge: true },
        createInstance,
        instances,
        [{ prompt: "write the provider hooks" }]
      );
      assert.deepStrictEqual(integration.sentPrompts, [
        "write the provider hooks",
      ]);
      // The pause kept the worktree, so it ran only the best-effort cleanup
      // and left the integration's terminal open.
      assert.ok(integration.bestEffortCleanups > 0, "best-effort cleanup ran");
      assert.deepStrictEqual(integration.strictCleanupRoots, []);
      assert.deepStrictEqual(integration.closedTerminals, []);
      const leasesRoot = await worktreeLeasesRoot(parent);

      await withoutStopFallback(() =>
        settlesWithin("the stop", parent.stop(), 60_000)
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.ok(
        integration.strictCleanupRoots.length > 0,
        "the stop ran the strict cleanup a terminal settlement runs"
      );
      assert.ok(integration.closedTerminals.length > 0, "terminals closed");
      assert.ok(
        integration.closedTerminals.every(
          (reason) => reason === TERMINAL_END_REASONS.WORKTREE_RELEASED
        ),
        integration.closedTerminals.join(", ")
      );
      const settled = await worktreeRuntimeOf(parent);
      assert.strictEqual(settled.landingOutcome, "blocked");
      assert.ok(
        settled.message?.includes(ArtifactLeavingIntegration.LEFT_ARTIFACT),
        String(settled.message)
      );
      await assert.rejects(
        fs.access(path.join(workspace, "lane.txt")),
        "nothing landed in the main checkout"
      );
      assert.strictEqual(
        (await runReservations(parent, workspace, leasesRoot)).runnerLock,
        false
      );
    } finally {
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a stop landing just as a Continue marks its startup settles the paused managed run's reservation", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-managed-startup-stop-");
    const control = makeTempDir("ctrlyoke-paused-managed-startup-control-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parent = await pausedWorktreeRun(
        workspace,
        control,
        { mode: "managed", merge: true },
        createInstance,
        instances
      );
      const leasesRoot = await worktreeLeasesRoot(parent);
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        { runnerLock: true, leases: 1 }
      );

      // The Continue has marked its pre-dispatch startup but done none of
      // its setup when the stop lands.
      let stop: Promise<void> | undefined;
      parent.afterStartupMarked = async () => {
        stop = parent.stop();
        await stop;
      };
      const cancellations = recordAttemptCancellations(parent);
      await withoutStopFallback(() =>
        settlesWithin("the overtaken continue", parent.resume(), 60_000)
      );
      assert.ok(stop, "the stop landed inside the continue's startup");
      assert.deepStrictEqual(cancellations(), [], "no attempt was cancelled");
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        { runnerLock: false, leases: 0 }
      );
      const settled = await worktreeRuntimeOf(parent);
      assert.strictEqual(settled.landingOutcome, "landed");
      assert.strictEqual(settled.mergeOutcome, undefined);
      assert.ok(settled.branchName);
      assert.strictEqual(
        execFileSync(
          "git",
          ["-C", workspace, "show", `${settled.branchName}:lane.txt`],
          { encoding: "utf8" }
        ),
        "ran\n"
      );
      await assert.rejects(fs.access(path.join(workspace, "lane.txt")));
      await assert.rejects(fs.access(path.join(control, "second-ran")));

      await withoutStopFallback(() =>
        settlesWithin("the continue", continueParent(parent), 60_000)
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      await fs.access(path.join(workspace, "lane.txt"));
      await fs.access(path.join(control, "second-ran"));
    } finally {
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a stop pressed while a paused managed run's settlement still cleans up waits for it, then lands once through the strict check", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-settling-stop-");
    const control = makeTempDir("ctrlyoke-paused-settling-stop-control-");
    const integration = new GatedCleanupIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        integration,
        () => new GatedCleanupIntegration(undefined, false),
        [
          "bestEffortCleanups",
          "strictCleanupRoots",
          "closedTerminals",
          "gate",
          "openGate",
          "heldCleanups",
        ]
      )
    );
    const log = captureLog();
    try {
      let leasesRoot: string | undefined;
      const { parent, execution } = await pausingWorktreeRun(
        workspace,
        control,
        { mode: "managed", merge: true },
        createInstance,
        instances,
        {
          leadingSteps: [{ prompt: "write the provider hooks" }],
          beforeRelease: async (pausing) => {
            leasesRoot = await worktreeLeasesRoot(pausing);
            // The pause's own settlement cleans up the integration after
            // the executor has returned; hold it there.
            pausing.promptQueue.onDidChangeState((state) => {
              if (state.status === EXECUTION_STATES.PAUSED) {
                integration.holdCleanups();
              }
            });
          },
        }
      );
      await waitFor(
        "the pause's settlement to clean up the integration",
        () => integration.heldCleanups > 0,
        60_000,
        () => parent.promptQueue.getState().status
      );
      assert.strictEqual(parent.startPending, true, "the pause is settling");
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.PAUSED
      );

      const stop = parent.stop();
      // Either the stop waits for the settlement, or it ends the run beside
      // it (the bug); release the cleanup once it has done one of them.
      await waitFor(
        "the stop to wait for the pause's settlement",
        () =>
          parent.promptQueue.getState().status === EXECUTION_STATES.STOPPED ||
          log.lines.some((line) =>
            line.message.includes("waiting for the paused execution")
          ),
        60_000,
        () => parent.promptQueue.getState().status
      );
      integration.releaseCleanups();
      await settlesWithin("the stop", stop, 60_000);
      await settlesWithin("the paused execution", execution, 60_000);

      assert.deepStrictEqual(
        log.lines.filter((line) =>
          line.message.includes(STOP_FALLBACK_WARNING)
        ),
        [],
        "stop settled without the fallback"
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.ok(
        integration.strictCleanupRoots.length > 0,
        "the strict cleanup covered the integration the pause was settling"
      );
      assert.ok(integration.closedTerminals.length > 0, "terminals closed");
      assert.ok(
        integration.closedTerminals.every(
          (reason) => reason === TERMINAL_END_REASONS.WORKTREE_RELEASED
        ),
        integration.closedTerminals.join(", ")
      );
      const settled = await worktreeRuntimeOf(parent);
      assert.strictEqual(settled.landingOutcome, "blocked");
      assert.ok(
        settled.message?.includes(ArtifactLeavingIntegration.LEFT_ARTIFACT),
        String(settled.message)
      );
      assert.strictEqual(
        managedSettlements(log.lines),
        1,
        "the worktree settled once"
      );
      await assert.rejects(
        fs.access(path.join(workspace, "lane.txt")),
        "nothing landed in the main checkout"
      );
      assert.ok(leasesRoot);
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        { runnerLock: false, leases: 0 }
      );
      await waitForManifestState(parent, EXECUTION_STATES.STOPPED);
    } finally {
      log.restore();
      integration.releaseCleanups();
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a Continue pressed as a managed run confirms its pause after a final step appended work keeps the worktree, and the run finishes in it with one landing", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-managed-continue-");
    const control = makeTempDir("ctrlyoke-paused-managed-continue-control-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    const log = captureLog();
    try {
      initGitRepository(workspace);
      await writeGateScript(control);
      // The appended step records where it ran and leaves work to land.
      await fs.writeFile(
        path.join(control, "second.js"),
        [
          "const fs = require('fs');",
          "fs.writeFileSync(process.argv[2], fs.realpathSync.native(process.cwd()));",
          "fs.writeFileSync('second.txt', 'ran\\n');",
        ].join("\n")
      );
      const secondCwd = path.join(control, "second-cwd");
      await writeJson(path.join(workspace, "parent.ctrlyoke.json"), {
        name: "Paused final step",
        worktree: { mode: "managed", merge: true },
        steps: [
          {
            type: "script",
            script: `node -e "require('fs').writeFileSync('lane.txt','ran\\n')"`,
          },
        ],
        // Gated on its first pass; every later pass finds the gate open.
        finalStep: {
          type: "script",
          script: `node "${path.join(control, "gate.js")}" "${path.join(control, "a")}"`,
        },
      });
      commitAll(workspace, "add workflow");
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(
        await parent.loadPromptFile(
          path.join(workspace, "parent.ctrlyoke.json")
        ),
        true
      );
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(control, "a-runs"));
      const pausedWorktree = await realWorktreePathOf(parent);
      const leasesRoot = await worktreeLeasesRoot(parent);

      // The final step's pass appends queue work, as an orchestrating final
      // step does through MCP; the run is paused before the pass ends.
      const { workflowKey, runRef } = parent.promptQueue.getState();
      await RunContinuationService.appendStepsToRun(
        workspace,
        { workflowKey: workflowKey!, runRef: runRef! },
        [
          {
            type: STEP_TYPES.SCRIPT,
            script: `node "${path.join(control, "second.js")}" "${secondCwd}"`,
          },
        ],
        await RunContinuationService.readRunDefinitionRevision(workspace, {
          workflowKey: workflowKey!,
          runRef: runRef!,
        }),
        100,
        undefined,
        true
      );
      await parent.pause();
      // Continue the moment the pause is confirmed, before the executor's
      // settlement reads the run's status.
      let resumed: Promise<void> | undefined;
      parent.promptQueue.onDidChangeState((state) => {
        if (resumed || state.status !== EXECUTION_STATES.PAUSED) return;
        resumed = parent.resume();
      });
      await fs.writeFile(path.join(control, "a-go"), "");
      await settlesWithin("the paused execution", execution, 60_000);
      await waitFor("the continue", () => resumed !== undefined);
      await settlesWithin("the continue", resumed!, 60_000);
      await waitFor(
        "the run to complete",
        () =>
          parent.promptQueue.getState().status === EXECUTION_STATES.COMPLETED &&
          !parent.startPending,
        60_000,
        () => parent.promptQueue.getState().status
      );

      assert.deepStrictEqual(
        log.lines.filter((line) =>
          line.message.includes(STOP_FALLBACK_WARNING)
        ),
        []
      );
      assert.strictEqual(
        await fs.readFile(secondCwd, "utf8"),
        pausedWorktree,
        "the step after the pause ran in the paused run's worktree"
      );
      assert.strictEqual(
        managedSettlements(log.lines),
        1,
        "the worktree landed once, when the run completed"
      );
      const settled = await worktreeRuntimeOf(parent);
      assert.strictEqual(settled.landingOutcome, "landed");
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "lane.txt"), "utf8"),
        "ran\n"
      );
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "second.txt"), "utf8"),
        "ran\n",
        "the landing carried the work from both sides of the pause"
      );
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        { runnerLock: false, leases: 0 }
      );
    } finally {
      log.restore();
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });
  test("a stop pressed while a paused managed run's settlement throws still ends the run, and nothing is left waiting on that settlement", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-throwing-settle-");
    const control = makeTempDir("ctrlyoke-paused-throwing-settle-control-");
    const integration = new DisposeThrowingIntegration(undefined, false);
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      perInstance(
        integration,
        () => new DisposeThrowingIntegration(undefined, false),
        ["throwOnNextDispose", "disposeFailures"]
      )
    );
    const log = captureLog();
    try {
      let leasesRoot: string | undefined;
      let stop: Promise<void> | undefined;
      const { parent, execution } = await pausingWorktreeRun(
        workspace,
        control,
        { mode: "managed", merge: true },
        createInstance,
        instances,
        {
          leadingSteps: [{ prompt: "open a terminal" }],
          beforeRelease: async (pausing) => {
            leasesRoot = await worktreeLeasesRoot(pausing);
            // The pause's settlement, which runs once the executor has
            // unwound, disposes the integration: that throws, and the stop
            // pressed at the pause waits for that settlement.
            pausing.promptQueue.onDidChangeState((state) => {
              if (stop || state.status !== EXECUTION_STATES.PAUSED) return;
              integration.throwOnNextDispose = true;
              stop = pausing.stop();
            });
          },
        }
      );
      await settlesWithin("the paused execution", execution, 60_000);
      await waitFor("the stop", () => stop !== undefined);
      // Before the fix the settlement never resolved, so this never did.
      await settlesWithin("the stop", stop!, 60_000);

      assert.strictEqual(
        integration.disposeFailures,
        1,
        "the settlement's dispose threw"
      );
      assert.ok(
        log.lines.some(
          (line) =>
            line.message.includes("Settling execution integration") &&
            line.message.includes("failed")
        ),
        "the failure was logged"
      );
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.STOPPED
      );
      assert.strictEqual(parent.startPending, false);
      assert.ok(leasesRoot);
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        { runnerLock: false, leases: 0 },
        "the stop settled the reservation the pause kept"
      );
      assert.ok(
        (await worktreeRuntimeOf(parent)).landingOutcome,
        "the stop settled the worktree"
      );
      await waitForManifestState(parent, EXECUTION_STATES.STOPPED);
      // Nothing is left waiting on a settlement that never finished: a
      // later stop, a Continue or a launcher waits on this.
      await settlesWithin(
        "the execution's settlement",
        parent.whenExecutionSettled()
      );
      assert.deepStrictEqual(
        log.lines.filter((line) =>
          line.message.includes(STOP_FALLBACK_WARNING)
        ),
        [],
        "stop settled without the fallback"
      );
    } finally {
      log.restore();
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a Continue of a paused managed run whose start fails before execution settles the worktree, lease and runner lock as an ending run does", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(180_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-paused-failed-continue-");
    const control = makeTempDir("ctrlyoke-paused-failed-continue-control-");
    const integrations: RestoreFailingIntegration[] = [];
    const { createInstance, instances } = makeInstanceFactory(workspace, () => {
      const integration = new RestoreFailingIntegration(undefined, false);
      integrations.push(integration);
      return integration;
    });
    const restoreFailures = () =>
      integrations.reduce((sum, each) => sum + each.restoreFailures, 0);
    try {
      const parent = await pausedWorktreeRun(
        workspace,
        control,
        { mode: "managed", merge: true },
        createInstance,
        instances,
        [{ prompt: "open a terminal" }]
      );
      const leasesRoot = await worktreeLeasesRoot(parent);
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        { runnerLock: true, leases: 1 },
        "the pause keeps the reservation for Continue"
      );

      // The pause retained the integration's terminal; restoring it is the
      // first thing the Continue's start does after it begins execution,
      // before `execute()`.
      for (const integration of integrations)
        integration.failNextRestore = true;
      await withoutStopFallback(() =>
        settlesWithin("the continue", parent.resume(), 60_000)
      );

      assert.strictEqual(restoreFailures(), 1, "the restore threw");
      // The start ended the run: it settles as an ending run, not as the
      // pause the previous execution ended on.
      assert.deepStrictEqual(
        await runReservations(parent, workspace, leasesRoot),
        { runnerLock: false, leases: 0 }
      );
      const settled = await worktreeRuntimeOf(parent);
      assert.strictEqual(settled.landingOutcome, "landed");
      assert.strictEqual(
        await fs.readFile(path.join(workspace, "lane.txt"), "utf8"),
        "ran\n"
      );
      await assert.rejects(fs.access(path.join(control, "second-ran")));
      // Failed as a failed resume setup is, rather than left RUNNING.
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.ERROR
      );
      assert.strictEqual(parent.startPending, false);
    } finally {
      await fs.writeFile(path.join(control, "a-go"), "").catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(control);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  // Named worktree presets as MCP lanes (WORKTREE_PRESETS_UX_PLAN decision 1).

  /** A working file declaring one named preset, as an orchestrator's workflow does. */
  const NAMED_PRESET_CATALOG = {
    worktreePresets: { docs: { mode: "named", branch: "agent/docs" } },
  } as unknown as WorkingFile;

  /** The by-value worktree copy `append_step` builds for `{ use: "docs" }`. */
  const docsPresetCopy = () =>
    materializeMcpWorktreePreset(NAMED_PRESET_CATALOG, { use: "docs" });

  /** A script lane in the `docs` preset's worktree, shaped like an appended lane. */
  const docsScriptLane = (name: string, script: string) => ({
    type: STEP_TYPES.WORKFLOW,
    name,
    workflow: { type: STEP_TYPES.SCRIPT, script, worktree: docsPresetCopy() },
  });

  /** A repository whose parent declares the named `docs` preset and a plain first step. */
  async function writeNamedPresetParent(workspace: string, steps: unknown[]) {
    initGitRepository(workspace);
    await fs.writeFile(path.join(workspace, ".gitignore"), "*.txt\n");
    await fs.writeFile(
      path.join(workspace, "lane-one.js"),
      [
        "const fs = require('fs');",
        "const cp = require('child_process');",
        "fs.writeFileSync('committed.md', 'one');",
        "cp.execFileSync('git', ['add', 'committed.md']);",
        "cp.execFileSync('git', ['-c', 'user.name=Lane', '-c', 'user.email=lane@example.com', 'commit', '-m', 'lane one']);",
        "fs.writeFileSync('leftover.md', 'uncommitted');",
      ].join("\n")
    );
    await fs.writeFile(
      path.join(workspace, "lane-two.js"),
      [
        "const fs = require('fs');",
        "fs.writeFileSync('seen.txt', JSON.stringify({",
        "  cwd: process.cwd(),",
        "  committed: fs.existsSync('committed.md'),",
        "  leftover: fs.existsSync('leftover.md'),",
        "}));",
      ].join("\n")
    );
    const parentPath = path.join(workspace, "parent.ctrlyoke.json");
    await writeJson(parentPath, {
      worktreePresets: NAMED_PRESET_CATALOG.worktreePresets,
      steps,
    });
    commitAll(workspace, "add workflows");
    return parentPath;
  }

  test("a named-preset MCP lane appended to a run executes in the named branch's worktree and has no merge outcome", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-named-lane-");
    const { createInstance, instances } = makeInstanceFactory(
      workspace,
      () => new MockHarnessIntegration(undefined, false)
    );
    try {
      const parentPath = await writeNamedPresetParent(workspace, [
        { prompt: "first" },
      ]);
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);

      // Built the way `append_step` builds a lane: a by-value copy of the
      // preset around the prompt step.
      const lane = wrapPromptStepAsLane(
        { prompt: "docs lane", name: "Docs lane" },
        docsPresetCopy()
      );
      assert.ok(agentLaneParts(lane), "a named lane is an editable lane");
      await parent.promptQueue.appendSteps([lane], "test");
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );

      const child = launchedChild(instances, parent, 1);
      assert.strictEqual(
        child.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      const runtime = await recordedWorktree(workspace, child);
      assert.ok(runtime, "the lane recorded a worktree");
      assert.strictEqual(runtime.mode, "named");
      assert.strictEqual(runtime.branchName, "agent/docs");
      assert.strictEqual(
        execFileSync(
          "git",
          ["-C", runtime.executionCheckoutRoot, "branch", "--show-current"],
          { encoding: "utf8" }
        ).trim(),
        "agent/docs"
      );
      assert.notStrictEqual(
        await fs.realpath(runtime.executionCheckoutRoot),
        await fs.realpath(workspace),
        "the lane did not run in the main checkout"
      );
      assert.ok(
        gitWorktreePaths(workspace).length === 2,
        "the branch got a linked worktree"
      );
      // ctrlyoke never merges a named branch.
      assert.strictEqual(runtime.mergeOutcome, undefined);
      assert.strictEqual(runtime.targetBranch, undefined);
      // The lane still holds its by-value copy, not a reference.
      const runFile = await readRunFileOfQueuePath(
        workspace,
        parent.promptQueue.getState().workingFilePath!
      );
      assert.deepStrictEqual(
        (runFile.steps![1] as { workflow: { worktree?: unknown } }).workflow
          .worktree,
        { mode: "named", branch: "agent/docs" }
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("two sequential lanes on one named preset share its worktree: the second sees the first's commit and uncommitted file", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-named-lane-sequential-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    try {
      const parentPath = await writeNamedPresetParent(workspace, [
        { type: "script", script: 'node -e ""' },
      ]);
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      await parent.promptQueue.appendSteps(
        [
          docsScriptLane("Lane one", "node lane-one.js"),
          docsScriptLane("Lane two", "node lane-two.js"),
        ] as WorkflowStep[],
        "test"
      );
      await parent.executeLoadedPromptFile();
      assert.strictEqual(
        parent.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED,
        JSON.stringify(parent.promptQueue.getState().results)
      );

      const first = await recordedWorktree(
        workspace,
        launchedChild(instances, parent, 1)
      );
      const second = await recordedWorktree(
        workspace,
        launchedChild(instances, parent, 2)
      );
      assert.ok(first && second, "both lanes recorded a worktree");
      assert.strictEqual(first.branchName, "agent/docs");
      assert.strictEqual(second.branchName, "agent/docs");
      const shared = await fs.realpath(first.executionCheckoutRoot);
      assert.strictEqual(
        await fs.realpath(second.executionCheckoutRoot),
        shared,
        "the second lane started in the first lane's worktree"
      );
      assert.strictEqual(
        gitWorktreePaths(workspace).length,
        2,
        "one linked worktree for both lanes"
      );

      const seen = JSON.parse(
        await fs.readFile(path.join(shared, "seen.txt"), "utf8")
      ) as { cwd: string; committed: boolean; leftover: boolean };
      assert.strictEqual(await fs.realpath(seen.cwd), shared);
      assert.strictEqual(seen.committed, true, "the first lane's commit");
      assert.strictEqual(
        seen.leftover,
        true,
        "the first lane's uncommitted file"
      );
      assert.match(
        execFileSync(
          "git",
          ["-C", shared, "log", "--format=%s", "agent/docs"],
          {
            encoding: "utf8",
          }
        ),
        /lane one/
      );
      // ctrlyoke committed and merged nothing on the lanes' behalf.
      await assert.rejects(fs.access(path.join(workspace, "committed.md")));
      assert.strictEqual(second.mergeOutcome, undefined);
      assert.strictEqual(
        execFileSync("git", ["-C", workspace, "log", "--format=%s"], {
          encoding: "utf8",
        }).trim(),
        "add workflows"
      );
    } finally {
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });

  test("a named-preset lane fails at start with the retryable lease error while another run holds its worktree", async function () {
    // Real git under a loaded `npm test` (see WorktreeManager.test.ts).
    this.timeout(120_000);
    const restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
    const workspace = makeTempDir("ctrlyoke-named-lane-lease-");
    const { createInstance, instances } = makeInstanceFactory(workspace);
    let holder:
      Awaited<ReturnType<typeof ExecutionRootLeaseManager.acquire>> | undefined;
    try {
      const parentPath = await writeNamedPresetParent(workspace, [
        { type: "script", script: 'node -e ""' },
      ]);
      const parent = createInstance();
      instances.push(parent);
      assert.strictEqual(await parent.loadPromptFile(parentPath), true);
      // Lane one creates the worktree; the gate step holds the run while
      // another "run" takes the worktree's lease; lane two must then fail.
      await parent.promptQueue.appendSteps(
        [
          docsScriptLane("Lane one", "node lane-one.js"),
          {
            type: "script",
            script: sentinelScript("gate-marker.txt", "gate-go.txt"),
          },
          docsScriptLane("Lane two", "node lane-two.js"),
        ] as WorkflowStep[],
        "test"
      );
      const execution = parent.executeLoadedPromptFile();
      await waitForFile(path.join(workspace, "gate-marker.txt"));
      const worktree = await recordedWorktree(
        workspace,
        launchedChild(instances, parent, 1)
      );
      assert.ok(worktree, "lane one created the named worktree");
      holder = await ExecutionRootLeaseManager.acquire({
        mode: "exclusive-worktree",
        stateRoot: workspace,
        executionRoot: worktree.executionRoot,
        workflowKey: "other-workflow",
        runRef: "run-other",
        runner: RUNNER_IDS.VSCODE,
        instanceId: "other-instance",
      });
      await fs.writeFile(path.join(workspace, "gate-go.txt"), "go");
      await execution;

      const state = parent.promptQueue.getState();
      assert.strictEqual(state.status, EXECUTION_STATES.ERROR);
      assert.strictEqual(state.results[1].status, STEP_STATUS.COMPLETED);
      assert.strictEqual(state.results[3].status, STEP_STATUS.FAILED);
      assert.match(
        state.results[3].error ?? "",
        /Execution root is in use: workflow other-workflow, run run-other/
      );
      // It failed before running: lane two's probe never wrote its file.
      await assert.rejects(
        fs.access(path.join(worktree.executionCheckoutRoot, "seen.txt"))
      );
    } finally {
      await holder?.release();
      await fs
        .writeFile(path.join(workspace, "gate-go.txt"), "go")
        .catch(() => {});
      restoreGitTimeouts();
      await disposeAll(instances, workspace);
      removeTempDir(`${workspace}.worktrees`);
    }
  });
});
