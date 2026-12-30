import { suite, test, setup, teardown } from "mocha";
import { followExternalRootsApprovalInputs } from "../../ui/ExternalRootsApprovalStateSync";
import {
  isolateExternalRoots,
  type IsolatedExternalRoots,
} from "../helpers/isolatedExternalRoots";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type { WorkflowOrchestratorDependencies } from "../../core/WorkflowOrchestrator";
import type {
  Disposable,
  DisposableRegistry,
  FileWatcher,
  FileWatcherFactory,
  KeyValueStore,
} from "../../core/HostPorts";
import type {
  UserFeedback,
  UserFeedbackSink,
} from "../../core/UserFeedbackSink";
import type {
  PromptStep,
  QueueState,
  RunRef,
  WorkflowKey,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import type { RunnerHostIdentity } from "../../types/CtrlYokeTypes";
import { HARNESS_IDS, TRUST_DECISIONS } from "../../types/DashboardConstants";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "../../config/ExternalRootsTrustStore";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type {
  MessageBatchMessage,
  WorkflowDefinitionMutation,
} from "../../types/WebviewMessageTypes";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { PromptQueue } from "../../core/PromptQueue";
import { stripInlineIdentities } from "../../core/InlineIdentity";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { RunDidNotPrepareError } from "../../core/orchestration/RunLifecycleService";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import type {
  ChildRunAddress,
  ChildRunLaunchContext,
} from "../../types/SubWorkflowTypes";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { HistoryTrashRepository } from "../../core/orchestration/HistoryTrashRepository";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import { ExternalExecutionResolver } from "../../core/orchestration/ExternalExecutionResolver";
import { TypedEmitter } from "../../utils/TypedEmitter";
import { DashboardUserInteractionPort } from "../../ui/DashboardUserInteractionPort";
import { UndoRedoCoordinator } from "../../ui/UndoRedoCoordinator";
import type { PostMessageFn } from "../../ui/DashboardClientEndpoint";
import { IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE } from "../../utils/InFlightRunUndo";
import {
  initPtyProcessManager,
  PtySession,
} from "../../core/harness/PtyProcessManager";
import { MockPlatform } from "../helpers/mockHarness";
import { inlinePathKey } from "../../utils/InlinePath";
import type { AuthoredInlineWorkflowDefinition } from "../../types/CtrlYokeTypes";
import {
  resolveSubWorkflowReference,
  subWorkflowUnresolvedMessage,
} from "../../core/SubWorkflowReferenceStep";
import {
  buildPromptFileResolutionOptions,
  type PromptFileResolutionInput,
} from "../../core/PromptFileResolutionOptions";
import { createNoWorktreeExecutionWorkspace } from "../../platform/PlatformAdapter";
import {
  ACTION_TYPES,
  APPEND_MODES,
  FINAL_STEP_PHASES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  INLINE_PROJECTION_NOT_AVAILABLE,
  STEP_TYPES,
  EXTERNAL_EXECUTION_REASONS,
  EXTERNAL_EXECUTION_RESOLUTION_KINDS,
  EXECUTION_STATES,
  MESSAGE_TYPES,
  PANEL_CLIENT_ID,
  PROMPT_TERMINAL_STATUS,
  QUEUE_POSITION,
  RUNNER_IDS,
  SCHEDULER_CLIENT_ID,
  UNDO_FILE_ACTIONS,
  VSCODE_CONTEXT_KEYS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";

const NOOP_DISPOSABLE: Disposable = { dispose: () => {} };

class TestFileWatcher implements FileWatcher {
  onDidCreate(_listener: (filePath: string) => void): Disposable {
    return NOOP_DISPOSABLE;
  }

  onDidChange(_listener: (filePath: string) => void): Disposable {
    return NOOP_DISPOSABLE;
  }

  onDidDelete(_listener: (filePath: string) => void): Disposable {
    return NOOP_DISPOSABLE;
  }

  dispose(): void {}
}

class TestFileWatcherFactory implements FileWatcherFactory {
  create(_basePath: string, _glob: string): FileWatcher {
    return new TestFileWatcher();
  }
  createForFile(_absolutePath: string): FileWatcher {
    return new TestFileWatcher();
  }
}

class TestDisposableRegistry implements DisposableRegistry {
  add(_disposable: Disposable): void {}
}

class TestWorkspaceState implements KeyValueStore {
  get<T>(_key: string): T | undefined {
    return undefined;
  }

  async update(_key: string, _value: unknown): Promise<void> {}
}

class TestUserFeedbackSink implements UserFeedbackSink {
  readonly messages: UserFeedback[] = [];

  notify(message: UserFeedback): void {
    this.messages.push(message);
  }
}

const TEST_RUNNER_HOST_IDENTITY: RunnerHostIdentity = {
  runner: RUNNER_IDS.VSCODE,
  hostInstanceId: "workflow-orchestrator-test",
  pid: process.pid,
};

suite("WorkflowOrchestrator unseen failed runs", () => {
  test("opening a missing failed run acknowledges it without changing the view", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.openPanel = async () => undefined;
    const currentAddress = {
      workflowKey: "current-lineage" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    };
    internal.viewAddressRegistry = new Map([[PANEL_CLIENT_ID, currentAddress]]);
    const failedSummary = {
      id: "failed-instance",
      workflowKey: "missing-lineage" as never,
      runRef: "missing-run" as never,
      workflowName: "Missing",
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 0,
      totalSteps: 1,
      finalStepRunning: false,
    };
    internal.observeWorkflowActivity(failedSummary);
    internal.observeWorkflowActivity({
      ...failedSummary,
      executionState: EXECUTION_STATES.ERROR,
    });

    await orchestrator.openUnseenFailedRun();

    assert.deepStrictEqual(
      internal.getWorkflowActivityTracker().buildSummary([]).unseenFailures,
      []
    );
    assert.deepStrictEqual(
      internal.viewAddressRegistry.get(PANEL_CLIENT_ID),
      currentAddress
    );
  });
});

suite("WorkflowOrchestrator preferred view recovery", () => {
  test("silently falls back when a remembered run no longer exists", async () => {
    const feedback = new TestUserFeedbackSink();
    const orchestrator = createTestOrchestrator({ userFeedbackSink: feedback });
    const internal = orchestrator as any;
    internal.runLifecycleServiceInstance = {
      runAddressExists: async () => false,
    };
    internal.currentWorkspaceFolderPath = undefined;
    internal.workspaceSessionManager.getMostRecentWorkingFilePath = async () =>
      undefined;
    internal.getWorkflowSummaries = () => [];
    const sent: unknown[] = [];

    await orchestrator.handleClientReady(
      "browser:stale-view",
      (message) => sent.push(message),
      {
        preferredViewAddress: {
          workflowKey: "deleted-lineage" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "deleted-run" as never,
        },
      }
    );

    assert.ok(
      sent.some(
        (message) =>
          (message as { type?: string }).type === MESSAGE_TYPES.WORKFLOWS_LIST
      )
    );
    assert.deepStrictEqual(feedback.messages, []);
  });

  test("disposes an instance whose working file fails to load", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    let disposed = false;
    const instance = {
      id: "discarded-instance",
      loadWorkingFile: async () => {
        throw new Error("missing working file");
      },
      dispose: () => {
        disposed = true;
      },
    };
    internal.buildWorkflowInstance = () => instance;
    internal.viewerRegistry = new Map();
    internal.viewAddressRegistry = new Map();
    internal.instances = new Map();
    internal.getViewedWorkflowId = () => undefined;
    internal.setViewedWorkflowId = () => {};

    await assert.rejects(
      internal.loadFreshInstanceAndReplay(
        "missing.json",
        "browser:test",
        () => {}
      ),
      /missing working file/
    );
    assert.strictEqual(disposed, true);
  });
});

suite(
  "WorkflowOrchestrator autoLoadRecentSession and the remembered view",
  () => {
    const originalShouldAutoLoad =
      ConfigurationUtils.shouldAutoLoadRecentSession;
    const rememberedAddress = {
      workflowKey: "remembered" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-remembered" as never,
    };

    teardown(() => {
      ConfigurationUtils.shouldAutoLoadRecentSession = originalShouldAutoLoad;
    });

    function createReadyHarness(autoLoad: boolean) {
      ConfigurationUtils.shouldAutoLoadRecentSession = () => autoLoad;
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      const loadedViews: unknown[] = [];
      let mostRecentLookups = 0;
      internal.runLifecycleServiceInstance = {
        runAddressExists: async () => true,
      };
      internal.loadRunViewForClient = async (address: unknown) => {
        loadedViews.push(address);
      };
      internal.currentWorkspaceFolderPath = "C:\\workspace";
      internal.workspaceSessionManager.getMostRecentWorkingFilePath =
        async () => {
          mostRecentLookups += 1;
          return undefined;
        };
      internal.getWorkflowSummaries = () => [];
      return {
        orchestrator,
        internal,
        loadedViews,
        getMostRecentLookups: () => mostRecentLookups,
      };
    }

    test("reopens the panel's last workflow at startup when on", async () => {
      const { orchestrator, loadedViews } = createReadyHarness(true);

      await orchestrator.handleClientReady(PANEL_CLIENT_ID, () => {}, {
        preferredViewAddress: rememberedAddress,
      });

      assert.deepStrictEqual(loadedViews, [rememberedAddress]);
    });

    test("starts a fresh window on a new workflow when off", async () => {
      const { orchestrator, loadedViews } = createReadyHarness(false);

      await orchestrator.handleClientReady(PANEL_CLIENT_ID, () => {}, {
        preferredViewAddress: rememberedAddress,
      });

      assert.deepStrictEqual(loadedViews, []);
    });

    test("keeps the panel's view on a reload later in the session when off", async () => {
      const { orchestrator, internal, loadedViews } = createReadyHarness(false);
      await orchestrator.handleClientReady(PANEL_CLIENT_ID, () => {});
      internal._autoLoadHasSettled = true;

      await orchestrator.handleClientReady(PANEL_CLIENT_ID, () => {}, {
        preferredViewAddress: rememberedAddress,
      });

      assert.deepStrictEqual(loadedViews, [rememberedAddress]);
    });

    test("drops the remembered view on a first panel READY that arrives after startup settled", async () => {
      const { orchestrator, internal, loadedViews } = createReadyHarness(false);
      internal._autoLoadHasSettled = true;

      await orchestrator.handleClientReady(PANEL_CLIENT_ID, () => {}, {
        preferredViewAddress: rememberedAddress,
      });

      assert.deepStrictEqual(loadedViews, []);
    });

    test("still honours a browser's own route when off", async () => {
      const { orchestrator, loadedViews } = createReadyHarness(false);

      await orchestrator.handleClientReady("browser:1", () => {}, {
        preferredViewAddress: rememberedAddress,
      });

      assert.deepStrictEqual(loadedViews, [rememberedAddress]);
    });

    test("a browser without a route mirrors the panel instead of loading the most recent workflow when off", async () => {
      const off = createReadyHarness(false);
      await off.orchestrator.handleClientReady("browser:1", () => {});
      assert.strictEqual(off.getMostRecentLookups(), 0);

      const on = createReadyHarness(true);
      await on.orchestrator.handleClientReady("browser:1", () => {});
      assert.strictEqual(on.getMostRecentLookups(), 1);
    });
  }
);

suite("WorkflowOrchestrator panel READY grace period", () => {
  test("settles startup without a panel and accepts a later panel READY", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    for (const integration of [
      internal.copilotCliIntegration,
      internal.claudeCliIntegration,
      internal.codexCliIntegration,
      internal.openCodeCliIntegration,
      internal.qwenCliIntegration,
      internal.antigravityCliIntegration,
    ]) {
      integration.initialize = async () => {};
    }
    internal.viewerRegistry = new Map();
    internal.instances = new Map();
    internal.retiredInstances = new Map();
    internal.replayWorkflowStateTo = async (workflowId: string) => {
      replayed.push(workflowId);
    };
    const replayed: string[] = [];

    await orchestrator.initialize();
    await orchestrator.awaitStartupAutoLoad();
    assert.strictEqual(orchestrator.isAutoLoadTriggered, true);

    internal.viewerRegistry.set(PANEL_CLIENT_ID, "late-panel-view");
    const panelSend = () => {};
    await orchestrator.setDashboardReady(panelSend);

    assert.deepStrictEqual(replayed, ["late-panel-view"]);
  });
});

suite("WorkflowOrchestrator harness detection retry", () => {
  /**
   * Stubs every detector: `ready` holds the harnesses whose CLI answers, and
   * a retry flips each one listed in `becomesReady` to answering.
   */
  function createRetryHarness(ready: Set<string>, becomesReady: string[]) {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const retried: string[] = [];
    let modelRefreshes = 0;
    internal.refreshSearchPath = async () => {
      // Detection must run against the refreshed PATH, never before it.
      assert.strictEqual(retried.length, 0);
      retried.push("path");
    };
    internal.refreshModels = async () => {
      modelRefreshes += 1;
    };
    const integrations: Array<[string, any]> = [
      ["copilot", internal.copilotCliIntegration],
      ["claude", internal.claudeCliIntegration],
      ["codex", internal.codexCliIntegration],
      ["opencode", internal.openCodeCliIntegration],
      ["qwen", internal.qwenCliIntegration],
      ["antigravity", internal.antigravityCliIntegration],
    ];
    for (const [name, integration] of integrations) {
      integration.retryDetection = async () => {
        retried.push(name);
        if (becomesReady.includes(name)) ready.add(name);
      };
      integration.isReady = () => ready.has(name);
    }
    return { orchestrator, retried, getModelRefreshes: () => modelRefreshes };
  }

  test("refreshes PATH, then re-detects every harness and reports the available ones", async () => {
    const { orchestrator, retried, getModelRefreshes } = createRetryHarness(
      new Set(),
      ["claude"]
    );

    const available = await orchestrator.retryHarnessDetection();

    assert.strictEqual(getModelRefreshes(), 1);
    assert.strictEqual(retried[0], "path");
    assert.deepStrictEqual(retried.slice(1).sort(), [
      "antigravity",
      "claude",
      "codex",
      "copilot",
      "opencode",
      "qwen",
    ]);
    assert.deepStrictEqual(available, [HARNESS_IDS.CLAUDE_CLI]);
  });

  test("leaves model discovery alone when no harness newly appeared", async () => {
    const { orchestrator, getModelRefreshes } = createRetryHarness(
      new Set(["claude"]),
      []
    );

    assert.deepStrictEqual(await orchestrator.retryHarnessDetection(), [
      HARNESS_IDS.CLAUDE_CLI,
    ]);
    assert.strictEqual(getModelRefreshes(), 0);
  });

  test("shares one in-flight harness detection retry", async () => {
    const { orchestrator, retried } = createRetryHarness(new Set(), []);
    let releaseDetection!: () => void;
    const detectionPending = new Promise<void>((resolve) => {
      releaseDetection = resolve;
    });
    const internal = orchestrator as any;
    const integrations = internal.getDetectorIntegrations();
    let detectionRuns = 0;
    for (const [, integration] of integrations) {
      integration.retryDetection = async () => {
        detectionRuns += 1;
        await detectionPending;
      };
    }

    const first = orchestrator.retryHarnessDetection();
    const second = orchestrator.retryHarnessDetection();
    assert.strictEqual(first, second);
    await Promise.resolve();
    assert.strictEqual(detectionRuns, integrations.length);

    releaseDetection();
    await Promise.all([first, second]);
    assert.strictEqual(retried.filter((entry) => entry === "path").length, 1);
  });
});

suite("WorkflowOrchestrator running workflow count", () => {
  test("counts only locally running or pausing workflows", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.instances = new Map([
      [
        "running",
        { getSummary: () => ({ executionState: EXECUTION_STATES.RUNNING }) },
      ],
      [
        "pausing",
        { getSummary: () => ({ executionState: EXECUTION_STATES.PAUSING }) },
      ],
      [
        "paused",
        { getSummary: () => ({ executionState: EXECUTION_STATES.PAUSED }) },
      ],
    ]);

    // External watched runs are exposed in getWorkflowSummaries(), not this
    // process-owned instance registry.
    internal.externalRunWatchCoordinator.getSummaries = () => [
      { executionState: EXECUTION_STATES.RUNNING },
    ];

    assert.strictEqual(orchestrator.countRunningWorkflows(), 2);
  });
});

suite("WorkflowOrchestrator run in flight", () => {
  test("a run another process holds is in flight while its run file says so", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-in-flight-")
    );
    const workflowKey = "external-in-flight" as WorkflowKey;
    const runRef = "run-2026-11-26T00-00-00-000Z" as RunRef;
    const ownerToken = "external-in-flight-owner";
    try {
      const orchestrator = createTestOrchestrator();
      (orchestrator as any).currentWorkspaceFolderPath = workspace;
      const runFilePath = WorkflowPaths.runFilePath(
        workspace,
        workflowKey,
        runRef
      );
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      const writeState = (executionState: string) =>
        fs.writeFile(
          runFilePath,
          JSON.stringify({ steps: [], _runtime: { executionState } }),
          "utf8"
        );
      await writeState(EXECUTION_STATES.RUNNING);
      const address = { workflowKey, runRef };

      // No lock and no local instance: nothing is executing it.
      assert.strictEqual(await orchestrator.isRunInFlight(address), false);

      // The local instance was retired, so only the lock shows the owner.
      await WorkflowLockManager.acquireLock(workspace, workflowKey, {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef,
        runner: RUNNER_IDS.CLI,
        pid: process.ppid,
        ownerToken,
        hostInstanceId: "another-process",
        executionInstanceId: "another-instance",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
      });
      assert.strictEqual(await orchestrator.isRunInFlight(address), true);
      assert.strictEqual(
        await orchestrator.isRunInFlight({
          workflowKey,
          runRef: "run-2026-11-25T00-00-00-000Z" as RunRef,
        }),
        false
      );

      // A paused worktree run keeps its lock, but no step is in flight.
      await writeState(EXECUTION_STATES.PAUSED);
      assert.strictEqual(await orchestrator.isRunInFlight(address), false);
    } finally {
      await WorkflowLockManager.releaseLock(workspace, workflowKey, ownerToken);
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("a child continued directly under an idle root puts the tree in flight and refuses undo", async () => {
    const workspace = makeTempDir("ctrlyoke-in-flight-direct-child-");
    const workflowKey = "direct-child-in-flight" as WorkflowKey;
    const runRef = "run-2026-12-01T00-00-00-000Z" as RunRef;
    const address = { workflowKey, runRef };
    const childPath: ChildRunAddress["child"] = [{ segment: "p1", attempt: 1 }];
    const child: ChildRunAddress = { ...address, child: childPath };
    const sibling: ChildRunAddress = {
      ...address,
      child: [{ segment: "p2", attempt: 1 }],
    };
    const ownerToken = "external-direct-child-owner";
    const orchestrator = createTestOrchestrator();
    (orchestrator as any).currentWorkspaceFolderPath = workspace;
    const hosts = orchestrator.getRunTreeLockHosts();
    try {
      const runFilePath = WorkflowPaths.runFilePath(
        workspace,
        workflowKey,
        runRef
      );
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          steps: [],
          _runtime: { executionState: EXECUTION_STATES.COMPLETED },
        }),
        "utf8"
      );
      assert.strictEqual(await orchestrator.isRunInFlight(address), false);

      const undo = async (): Promise<string[]> => {
        const messages: Array<Record<string, any>> = [];
        await new UndoRedoCoordinator(
          () => orchestrator,
          () => ({ executionRoot: workspace, namedWorkspaceRoots: [] })
        ).handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "undo-direct-child",
              target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
              workflowKey,
              runRef,
              child: childPath,
              files: [{ path: "a.txt", action: UNDO_FILE_ACTIONS.DELETE }],
            },
          },
          ((message: Record<string, any>) => {
            messages.push(message);
          }) as PostMessageFn
        );
        const result = messages.find(
          (message) => message.type === MESSAGE_TYPES.UNDO_PROMPT_RESULT
        );
        return (
          (
            result?.data.failedFiles as Array<{ error: string }> | undefined
          )?.map((file) => file.error) ?? []
        );
      };

      // This window continues the child directly: the root's run file stays idle.
      const membership = await hosts.enter(workspace, child, {
        runnerHostIdentity: {
          runner: RUNNER_IDS.VSCODE,
          hostInstanceId: "direct-child-host",
          pid: process.pid,
        },
        stop: async () => undefined,
        stopChild: async () => false,
      });
      try {
        assert.strictEqual(await orchestrator.isRunInFlight(address), true);
        assert.strictEqual(await orchestrator.isRunInFlight(child), true);
        assert.strictEqual(await orchestrator.isRunInFlight(sibling), false);
        assert.deepStrictEqual(await undo(), [
          IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE,
        ]);
      } finally {
        await membership.leave();
      }
      assert.strictEqual(await orchestrator.isRunInFlight(address), false);

      // Another process continues it: only its lock lists the child.
      await WorkflowLockManager.acquireLock(workspace, workflowKey, {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef,
        runner: RUNNER_IDS.CLI,
        pid: process.ppid,
        ownerToken,
        hostInstanceId: "another-process",
        executionInstanceId: "another-instance",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
        executingChildren: [childPath],
      });
      assert.strictEqual(await orchestrator.isRunInFlight(address), true);
      assert.strictEqual(await orchestrator.isRunInFlight(child), true);
      assert.strictEqual(await orchestrator.isRunInFlight(sibling), false);
      assert.deepStrictEqual(await undo(), [
        IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE,
      ]);
    } finally {
      await WorkflowLockManager.releaseLock(workspace, workflowKey, ownerToken);
      await hosts.dispose();
      removeTempDir(workspace);
    }
  });
});

suite("WorkflowOrchestrator inline projection mutation refusal", () => {
  const workflowKey = "inline-base" as WorkflowKey;
  const inlineMutation: WorkflowDefinitionMutation = {
    address: {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      inlinePath: ["step-1", "p2"],
    },
    expectedDefinitionRevision: 1,
    expectedDescriptorRevision: 1,
  };
  const step: PromptStep = { type: "prompt", prompt: "x" } as PromptStep;
  const client = "inline-client";
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-refusal-");
    orchestrator = createTestOrchestrator({
      workspaceFolderPathResolver: () => workspace,
    });
  });

  teardown(async () => {
    await removeTempDir(workspace);
  });

  const operations: Array<[string, () => Promise<unknown>]> = [
    [
      "updateWorkflowName",
      () => orchestrator.updateWorkflowName(inlineMutation, "n", client),
    ],
    [
      "updateWorkingFileProperties",
      () =>
        orchestrator.updateWorkingFileProperties(
          inlineMutation,
          { model: "m" },
          {},
          client
        ),
    ],
    [
      "updatePromptInQueue",
      () =>
        orchestrator.updatePromptInQueue(
          inlineMutation,
          0,
          "t",
          {},
          undefined,
          undefined,
          client
        ),
    ],
    [
      "updateStepColorInQueue",
      () =>
        orchestrator.updateStepColorInQueue(inlineMutation, [0], "red", client),
    ],
    [
      "updateStepsInQueue",
      () =>
        orchestrator.updateStepsInQueue(
          inlineMutation,
          [0],
          {},
          undefined,
          client
        ),
    ],
    [
      "insertWorkflowStepAfterIndex",
      () =>
        orchestrator.insertWorkflowStepAfterIndex(
          inlineMutation,
          0,
          step,
          client
        ),
    ],
    [
      "updateFinalStepInQueue",
      () =>
        orchestrator.updateFinalStepInQueue(
          inlineMutation,
          null,
          undefined,
          client
        ),
    ],
    [
      "deletePromptFromQueue",
      () => orchestrator.deletePromptFromQueue(inlineMutation, [0], client),
    ],
    [
      "reorderPendingPrompts",
      () => orchestrator.reorderPendingPrompts(inlineMutation, [0], client),
    ],
    [
      "syncStepsForUndoRedo",
      () => orchestrator.syncStepsForUndoRedo(inlineMutation, [], null, client),
    ],
    [
      "updateCompletedPromptInQueue",
      () =>
        orchestrator.updateCompletedPromptInQueue(
          inlineMutation,
          1,
          "t",
          {},
          undefined,
          undefined,
          client
        ),
    ],
    [
      "appendFromFileForClient",
      () =>
        orchestrator.appendFromFileForClient(
          inlineMutation,
          path.join(workspace, "x.ctrlyoke.json"),
          client
        ),
    ],
    [
      "appendFromFileForClient (sub-workflow)",
      () =>
        orchestrator.appendFromFileForClient(
          inlineMutation,
          path.join(workspace, "x.ctrlyoke.json"),
          client,
          undefined,
          APPEND_MODES.SUB_WORKFLOW
        ),
    ],
    [
      "executeEphemeralPrompt",
      () =>
        orchestrator.executeEphemeralPrompt(
          "t",
          {},
          ACTION_TYPES.RUN,
          undefined,
          client,
          inlineMutation
        ),
    ],
    [
      "prepareDefinitionMutation",
      () => orchestrator.prepareDefinitionMutation(inlineMutation, client),
    ],
    [
      "prepareWorkflowPropertiesMutation",
      () =>
        orchestrator.prepareWorkflowPropertiesMutation(inlineMutation, client),
    ],
  ];

  // Methods with an `inline` dispatch arm (and prepare) refuse a projection
  // the client never opened as a stale target; the rest never act on one.
  const staleTarget = /no longer targets this client's open inline workflow/;
  for (const [name, run] of operations) {
    test(`${name} refuses an unopened INLINE address and writes nothing`, async () => {
      await assert.rejects(run(), (error: Error) => {
        assert.ok(
          error.message.startsWith(INLINE_PROJECTION_NOT_AVAILABLE) ||
            staleTarget.test(error.message),
          error.message
        );
        return true;
      });
      assert.deepStrictEqual(await fs.readdir(workspace), []);
    });
  }
});

function createTestOrchestrator(
  overrides: Partial<WorkflowOrchestratorDependencies> = {}
): WorkflowOrchestrator {
  const orchestrator = new WorkflowOrchestrator({
    platform: new MockPlatform(os.tmpdir()),
    dashboardHostActions: {
      openWorkspaceTarget: async () => ({ status: "unsupported" }),
    },
    workspaceFolderPathResolver: () => undefined,
    userFeedbackSink: new TestUserFeedbackSink(),
    runnerHostIdentity: TEST_RUNNER_HOST_IDENTITY,
    fileWatcherFactory: new TestFileWatcherFactory(),
    disposableRegistry: new TestDisposableRegistry(),
    workspaceState: new TestWorkspaceState(),
    ...overrides,
  });
  // The orchestrator's own constructor already wires a hosted registry, so
  // these façade tests exercise the same construction seam production uses.
  // The lazy collaborators are cleared so they rebuild against whatever fields
  // an individual test overrides after construction.
  const internal = orchestrator as unknown as {
    runViewPublisherInstance?: unknown;
    runLifecycleServiceInstance?: unknown;
  };
  internal.runViewPublisherInstance = undefined;
  internal.runLifecycleServiceInstance = undefined;
  return orchestrator;
}

suite("WorkflowOrchestrator run-view pin wiring", () => {
  test("drops the client's pin on navigation and unregister", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const dropped: string[] = [];
    const forgotten: string[] = [];
    internal.runViewPublisherInstance = {
      dropClientPin: (id: string) => dropped.push(id),
      forgetClient: (id: string) => forgotten.push(id),
    };
    internal.workflowInstanceRegistry.setViewAddress("client-a", {
      workflowKey: "lineage-a",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    internal.workflowInstanceRegistry.setViewAddress("client-a", {
      workflowKey: "lineage-b",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    orchestrator.unregisterClient("client-a");
    // Navigation drops the pin; disconnecting forgets the client (which drops
    // the pin itself in the real publisher).
    assert.deepStrictEqual(dropped, ["client-a", "client-a"]);
    assert.deepStrictEqual(forgotten, ["client-a"]);
  });
});

suite("WorkflowOrchestrator execution preview definition sources", () => {
  // Reaches the private seam the dry run builds its request from.
  interface DefinitionSourcesSeam {
    getViewDefinitionSources(
      clientId: string,
      instance: unknown
    ): Promise<{
      sourceDefinitionPath?: string;
      workflowTrustSourcePath?: string;
    }>;
  }
  const childKey = "child-lineage" as WorkflowKey;
  const olderRun = "run-2026-11-26T00-00-00-000Z" as RunRef;
  const liveRun = "run-2026-11-27T00-00-00-000Z" as RunRef;
  // An inline child: the parent's authored file is its base, and the
  // parent's identity its trust, though its descriptor records neither.
  const inlineChildOwning = (runRef?: RunRef) => ({
    getQueueState: () => ({ workflowKey: childKey, runRef }),
    getSourceDefinitionPath: () => "/ws/flows/parent.ctrlyoke.json",
    getWorkflowTrustSourcePath: () => "/ws/parent identity",
  });
  const childInstance = inlineChildOwning();

  function createSeam(
    viewedKey: WorkflowKey,
    viewedRunRef?: RunRef
  ): {
    seam: DefinitionSourcesSeam;
    descriptorReads: string[];
  } {
    const orchestrator = createTestOrchestrator();
    const descriptorReads: string[] = [];
    Object.assign(orchestrator, {
      getViewAddress: () =>
        viewedRunRef
          ? {
              workflowKey: viewedKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
              runRef: viewedRunRef,
            }
          : { workflowKey: viewedKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      getViewSourceDefinitionPath: async (clientId: string) => {
        descriptorReads.push(clientId);
        return "/ws/descriptor.ctrlyoke.json";
      },
    });
    return {
      seam: orchestrator as unknown as DefinitionSourcesSeam,
      descriptorReads,
    };
  }

  test("takes the base and trust identity from the instance that owns the viewed lineage", async () => {
    const { seam, descriptorReads } = createSeam(childKey);
    assert.deepStrictEqual(
      await seam.getViewDefinitionSources("client", childInstance),
      {
        sourceDefinitionPath: "/ws/flows/parent.ctrlyoke.json",
        workflowTrustSourcePath: "/ws/parent identity",
      }
    );
    assert.deepStrictEqual(descriptorReads, []);
  });

  test("falls back to the descriptor for a lineage the instance does not own", async () => {
    const { seam } = createSeam("other-lineage" as WorkflowKey);
    assert.deepStrictEqual(
      await seam.getViewDefinitionSources("client", childInstance),
      { sourceDefinitionPath: "/ws/descriptor.ctrlyoke.json" }
    );
    assert.deepStrictEqual(
      await seam.getViewDefinitionSources("client", undefined),
      { sourceDefinitionPath: "/ws/descriptor.ctrlyoke.json" }
    );
  });

  test("takes them from the instance only for the exact run it owns", async () => {
    const { seam, descriptorReads } = createSeam(childKey, liveRun);
    assert.deepStrictEqual(
      await seam.getViewDefinitionSources("client", inlineChildOwning(liveRun)),
      {
        sourceDefinitionPath: "/ws/flows/parent.ctrlyoke.json",
        workflowTrustSourcePath: "/ws/parent identity",
      }
    );
    assert.deepStrictEqual(descriptorReads, []);
  });

  test("an older run of the instance's lineage previews with the stored sources, not the live run's", async () => {
    const { seam, descriptorReads } = createSeam(childKey, olderRun);
    assert.deepStrictEqual(
      await seam.getViewDefinitionSources("client", inlineChildOwning(liveRun)),
      { sourceDefinitionPath: "/ws/descriptor.ctrlyoke.json" }
    );
    // A draft-holding instance does not own a run address either.
    assert.deepStrictEqual(
      await seam.getViewDefinitionSources("client", childInstance),
      { sourceDefinitionPath: "/ws/descriptor.ctrlyoke.json" }
    );
    assert.deepStrictEqual(descriptorReads, ["client", "client"]);
  });
});

suite("WorkflowOrchestrator addressed run launch context", () => {
  let root: string;
  let key: WorkflowKey;
  const runA = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 1));
  const runB = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 2));
  const runPlain = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 3));

  setup(async () => {
    root = makeTempDir("ctrlyoke-orch-launch-context-");
    // The lineage's latest source is file B, as after a slot switched files.
    const lineage = await new WorkflowLineageRepository().createLineage(
      root,
      "child",
      "child",
      "/ws/b.ctrlyoke.yaml"
    );
    key = lineage.workflowKey;
    const recorder = new TimelineRecorder();
    const record = async (
      runRef: RunRef,
      runId: number,
      launchContext?: ChildRunLaunchContext
    ) => {
      await recorder.initializeRunAt(
        WorkflowPaths.runDir(root, key, runRef),
        key,
        runId,
        Date.now(),
        EXECUTION_STATES.COMPLETED,
        1,
        undefined,
        launchContext
      );
      await writeTrustedRunFile(
        WorkflowPaths.runFilePath(root, key, runRef),
        { steps: [] },
        launchContext ? { launchContext } : {}
      );
    };
    await record(runA, 1, {
      sourceDefinitionPath: "/ws/a.ctrlyoke.yaml",
      trustIdentityPath: "/ws/a identity",
      ancestorPaths: [],
    });
    await record(runB, 2, {
      sourceDefinitionPath: "/ws/b.ctrlyoke.yaml",
      ancestorPaths: [],
    });
    await record(runPlain, 3);
  });

  teardown(async () => {
    await fs.rm(WorkflowPaths.runsRoot(root), { recursive: true, force: true });
    removeTempDir(root);
  });

  function orchestratorViewing(runRef?: RunRef): WorkflowOrchestrator {
    const orchestrator = createTestOrchestrator({
      workspaceFolderPathResolver: () => root,
    });
    Object.assign(orchestrator, {
      getViewAddress: () =>
        runRef
          ? { workflowKey: key, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef }
          : { workflowKey: key, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
    });
    return orchestrator;
  }

  test("a child run resolves against its own recorded base, not the lineage's latest file", async () => {
    assert.strictEqual(
      await orchestratorViewing(runA).getViewSourceDefinitionPath("c"),
      "/ws/a.ctrlyoke.yaml"
    );
    assert.strictEqual(
      await orchestratorViewing(runB).getViewSourceDefinitionPath("c"),
      "/ws/b.ctrlyoke.yaml"
    );
  });

  test("a run without a launch context, and a draft, keep the descriptor's file", async () => {
    assert.strictEqual(
      await orchestratorViewing(runPlain).getViewSourceDefinitionPath("c"),
      "/ws/b.ctrlyoke.yaml"
    );
    assert.strictEqual(
      await orchestratorViewing().getViewSourceDefinitionPath("c"),
      "/ws/b.ctrlyoke.yaml"
    );
  });

  test("a non-resident child run is trusted by its recorded identity", async () => {
    const seam = orchestratorViewing(runA) as unknown as {
      getViewDefinitionSources(
        clientId: string,
        instance: undefined
      ): Promise<{
        sourceDefinitionPath?: string;
        workflowTrustSourcePath?: string;
      }>;
    };
    assert.deepStrictEqual(
      await seam.getViewDefinitionSources("c", undefined),
      {
        sourceDefinitionPath: "/ws/a.ctrlyoke.yaml",
        workflowTrustSourcePath: "/ws/a identity",
      }
    );
  });

  test("an imported run gains no base or trust from its launch context", async () => {
    const descriptorPath = WorkflowPaths.descriptorPath(root, key);
    const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8"));
    descriptor.importedFrom = {
      kind: "run-bundle",
      provenance: {
        workflowKey: "src",
        runRef: "run-src",
        runId: 1,
        steps: [],
      },
      exportedAt: "2026-11-01T00:00:00.000Z",
      exportedByVersion: "0.0.0",
      sourceRoot: "/elsewhere",
    };
    await fs.writeFile(descriptorPath, JSON.stringify(descriptor));
    const orchestrator = orchestratorViewing(runA);
    assert.strictEqual(
      await orchestrator.getViewSourceDefinitionPath("c"),
      "/ws/b.ctrlyoke.yaml"
    );
    const sources = await (
      orchestrator as unknown as {
        getViewDefinitionSources(
          clientId: string,
          instance: undefined
        ): Promise<{ workflowTrustSourcePath?: string }>;
      }
    ).getViewDefinitionSources("c", undefined);
    assert.strictEqual(sources.workflowTrustSourcePath, undefined);
  });
});

suite("WorkflowOrchestrator snapshot content requests", () => {
  test("deduplicates concurrent requests for the same address, target, and path", async () => {
    const orchestrator = createTestOrchestrator();
    let resolveRead!: (value: { beforeContent: string }) => void;
    const result = new Promise<{ beforeContent: string }>((resolve) => {
      resolveRead = resolve;
    });
    let reads = 0;
    (orchestrator as any).readWorkspaceSnapshotFileContent = () => {
      reads += 1;
      return result;
    };
    const address = { workflowKey: "wf-dedupe", runRef: "run-dedupe" } as any;
    const target = { kind: "queue", stepIndex: 0 } as any;

    const first = orchestrator.getWorkspaceSnapshotFileContent(
      address,
      target,
      "src/file.ts"
    );
    const second = orchestrator.getWorkspaceSnapshotFileContent(
      address,
      target,
      "src/file.ts"
    );
    assert.strictEqual(reads, 1);
    resolveRead({ beforeContent: "before" });
    assert.deepStrictEqual(await Promise.all([first, second]), [
      { beforeContent: "before" },
      { beforeContent: "before" },
    ]);
  });
});

function createEmptyExternalRunWatchCoordinator() {
  return {
    getEntry: () => undefined,
    hasSession: () => false,
    ensureExternalRunWatchSession: async () => false,
    resolveExternalExecutionForPath: async () => ({
      kind: EXTERNAL_EXECUTION_RESOLUTION_KINDS.NOT_EXTERNAL,
      reason: EXTERNAL_EXECUTION_REASONS.TERMINAL_RUN,
    }),
    shouldDeclineUntrackedOwnership: () => false,
    getActivationWorktreeOwnership: () => undefined,
    watchShownChildRun: () => undefined,
    unwatchShownChildRun: () => undefined,
  };
}

function createOrchestratorHarness() {
  const orchestrator = createTestOrchestrator();
  const internal = orchestrator as any;

  internal.dashboardReady = false;
  internal.orchestratorInitialized = false;
  internal.startupAutoLoadTriggered = false;
  internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
  internal.viewerRegistry = new Map<string, string | null>();

  let autoLoadCalls = 0;
  internal.triggerAutoLoad = async () => {
    autoLoadCalls += 1;
  };

  return {
    orchestrator,
    internal,
    getAutoLoadCalls: () => autoLoadCalls,
  };
}

/**
 * A client already bound to instance "instance-bound" of lineage "bound",
 * with the replay and fresh-instance seams recorded instead of executed.
 */
function createLineageBindingHarness() {
  const orchestrator = createTestOrchestrator();
  const internal = orchestrator as any;
  const boundKey = "bound" as never;

  internal.currentWorkspaceFolderPath = path.join("/", "ws");
  internal.instances = new Map<string, unknown>([
    [
      "instance-bound",
      {
        id: "instance-bound",
        getQueueState: () => ({ workflowKey: boundKey }),
      },
    ],
  ]);
  internal.retiredInstances = new Map<string, unknown>();
  internal.externalRunWatchCoordinator =
    createEmptyExternalRunWatchCoordinator();
  internal.viewerRegistry = new Map([["client-a", "instance-bound"]]);
  internal.viewAddressRegistry = new Map();
  internal.viewMessageSinks = new Map();
  internal.lineageBindingClients = new Set<string>();
  internal.lineageExecutionOwners = new Map<
    string,
    { instanceId: string; promoted: boolean }
  >();

  const replays: string[] = [];
  const replayOptions: unknown[] = [];
  const freshLoads: string[] = [];
  const freshLoadOptions: unknown[] = [];
  internal.replayWorkflowStateTo = async (
    workflowId: string,
    _send: unknown,
    _clientId: unknown,
    options: unknown
  ) => {
    replays.push(workflowId);
    replayOptions.push(options);
  };
  internal.loadFreshInstanceAndReplay = async (
    filePath: string,
    _clientId: unknown,
    _send: unknown,
    options: unknown
  ) => {
    freshLoads.push(filePath);
    freshLoadOptions.push(options);
  };

  return {
    orchestrator,
    internal,
    boundKey,
    replays,
    replayOptions,
    freshLoads,
    freshLoadOptions,
  };
}

suite("WorkflowOrchestrator steer dispatch", () => {
  test("resolves the workflow instance and delegates the session and text", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const calls: unknown[] = [];
    internal.instances = new Map([
      [
        "workflow-1",
        {
          sendSteerMessage: async (...args: unknown[]) => {
            calls.push(args);
          },
        },
      ],
    ]);
    internal.retiredInstances = new Map();

    await orchestrator.sendSteerMessage(
      "workflow-1",
      "session-1",
      "steer text"
    );

    assert.deepStrictEqual(calls, [["session-1", "steer text"]]);
  });

  test("resolves the workflow instance and delegates the headless interrupt", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const calls: unknown[] = [];
    internal.instances = new Map([
      [
        "workflow-1",
        {
          interruptHeadlessTurn: async (...args: unknown[]) => {
            calls.push(args);
          },
        },
      ],
    ]);
    internal.retiredInstances = new Map();

    await orchestrator.interruptHeadlessTurn("workflow-1", "control-1");

    assert.deepStrictEqual(calls, [["control-1"]]);
  });
});

suite("WorkflowOrchestrator agent folders for a client", () => {
  // Each case builds a real orchestrator with one bound workflow, then asks
  // which external folders that client's workflow gives agents.
  const CLIENT_ID = "browser:agent-folders";
  const INSTANCE_ID = "agent-folders-instance";
  let workspace: string;
  let storeDir: string;
  let store: ExternalRootsTrustStore;
  let trusted: string;
  let shared: string;
  let declared: string;
  let sourcePath: string;

  setup(async () => {
    configService.setCliOverlay({});
    workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-agent-folders-ws-")
    );
    storeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-agent-folders-store-")
    );
    // A store in a temp folder: approvals never reach the real home.
    store = new ExternalRootsTrustStore(
      path.join(storeDir, "external-roots-trust.json")
    );
    trusted = path.join(storeDir, "trusted");
    shared = path.join(storeDir, "shared");
    declared = path.join(storeDir, "declared");
    sourcePath = path.join(workspace, "workflow.ctrlyoke.yaml");
  });

  teardown(async () => {
    configService.setCliOverlay({});
    configService.setUserBackend({ getAll: () => ({}), set: async () => ({}) });
    await fs.rm(workspace, { recursive: true, force: true });
    await fs.rm(storeDir, { recursive: true, force: true });
  });

  /** The user trusts `trusted`; the default is `value` (unset = "all"). */
  function useDefault(value: "all" | string[] | null | undefined): void {
    configService.setUserBackend({
      getAll: () => ({
        permissions: { trustedExternalRoots: [trusted] },
        ...(value === undefined
          ? {}
          : { defaults: { trustedExternalRoots: value } }),
      }),
      set: async () => ({}),
    });
  }

  /**
   * An orchestrator whose client views one workflow. `declared` is the
   * workflow's own list (`undefined` = inherits); `withSource` says whether
   * the workflow has a source path, which approvals are keyed by.
   */
  function orchestratorViewing(
    declaredRoots: string[] | null | undefined,
    withSource = true
  ): WorkflowOrchestrator {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.currentWorkspaceFolderPath = workspace;
    const instance = {
      id: INSTANCE_ID,
      promptQueue: {
        getWorkflowFile: () => ({
          steps: [{ prompt: "noop" }],
          ...(declaredRoots === undefined
            ? {}
            : { trustedExternalRoots: declaredRoots }),
        }),
      },
      getWorkflowTrustSourcePath: () => (withSource ? sourcePath : undefined),
      // Read when a client starts viewing the instance.
      getQueueState: () => ({ steps: [] }),
    };
    internal.workflowInstanceRegistry.promoteInstanceToLive(instance);
    internal.workflowInstanceRegistry.setViewedWorkflowId(
      CLIENT_ID,
      INSTANCE_ID
    );
    return orchestrator;
  }

  function approve(roots: string[]): Promise<void> {
    return store.setDecisions(
      ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
        workspace,
        sourcePath
      ),
      roots,
      TRUST_DECISIONS.ALLOW
    );
  }

  test("a client with no bound workflow gets the default", () => {
    useDefault([shared]);
    const orchestrator = createTestOrchestrator();
    (orchestrator as any).currentWorkspaceFolderPath = workspace;
    assert.deepStrictEqual(
      orchestrator.getAgentExternalRootsForClient("browser:unbound", store),
      [shared]
    );
  });

  test("a panel that shows a run of another process keeps showing it", () => {
    useDefault([shared]);
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.currentWorkspaceFolderPath = workspace;
    // A run no instance here holds is bound by its lineage key.
    internal.workflowInstanceRegistry.setViewedWorkflowId(
      PANEL_CLIENT_ID,
      "external-lineage"
    );
    const held = internal.workflowInstanceRegistry.getAllWorkflows().length;

    assert.deepStrictEqual(
      orchestrator.getAgentExternalRootsForClient(PANEL_CLIENT_ID, store),
      [shared]
    );
    assert.strictEqual(
      orchestrator.getWorkflowExternalRootsForClient(PANEL_CLIENT_ID),
      undefined
    );
    assert.strictEqual(
      internal.workflowInstanceRegistry.getViewedWorkflowId(PANEL_CLIENT_ID),
      "external-lineage"
    );
    assert.strictEqual(
      internal.workflowInstanceRegistry.getAllWorkflows().length,
      held
    );
  });

  test("an inheriting workflow gets the default, whatever the default is", () => {
    useDefault("all");
    assert.deepStrictEqual(
      orchestratorViewing(undefined).getAgentExternalRootsForClient(
        CLIENT_ID,
        store
      ),
      [trusted]
    );
    useDefault([shared]);
    assert.deepStrictEqual(
      orchestratorViewing(undefined).getAgentExternalRootsForClient(
        CLIENT_ID,
        store
      ),
      [shared]
    );
    useDefault(null);
    assert.deepStrictEqual(
      orchestratorViewing(undefined).getAgentExternalRootsForClient(
        CLIENT_ID,
        store
      ),
      []
    );
  });

  test("a listed folder reaches agents only once it is approved for the workflow", async () => {
    useDefault(null);
    const orchestrator = orchestratorViewing([declared]);
    assert.deepStrictEqual(
      orchestrator.getAgentExternalRootsForClient(CLIENT_ID, store),
      []
    );

    await approve([declared]);
    assert.deepStrictEqual(
      orchestrator.getAgentExternalRootsForClient(CLIENT_ID, store),
      [declared]
    );
  });

  test("a listed folder the default already gives needs no approval", () => {
    useDefault([shared]);
    assert.deepStrictEqual(
      orchestratorViewing([shared, declared]).getAgentExternalRootsForClient(
        CLIENT_ID,
        store
      ),
      [shared]
    );
  });

  test("a null list gives no folders, even an approved one", async () => {
    useDefault("all");
    await approve([trusted]);
    assert.deepStrictEqual(
      orchestratorViewing(null).getAgentExternalRootsForClient(
        CLIENT_ID,
        store
      ),
      []
    );
  });

  test("a workflow with no source path gets only the listed folders the default gives", () => {
    useDefault(null);
    assert.deepStrictEqual(
      orchestratorViewing([declared], false).getAgentExternalRootsForClient(
        CLIENT_ID,
        store
      ),
      []
    );

    useDefault([declared]);
    assert.deepStrictEqual(
      orchestratorViewing([declared], false).getAgentExternalRootsForClient(
        CLIENT_ID,
        store
      ),
      [declared]
    );
  });
});

suite("WorkflowOrchestrator external folder approval state", () => {
  // Real settings, trust store, and pending-folder rules, all in temp files.
  const BROWSER = "browser:approval-state";
  let roots: IsolatedExternalRoots;
  let openOnly: string;
  let orchestrator: WorkflowOrchestrator;
  let internal: any;
  let panel: any[];
  let browser: any[];
  let prompts: number;
  let executed: number;
  let feedback: string[];
  let unsubscribers: Array<() => void>;

  setup(async () => {
    roots = await isolateExternalRoots();
    openOnly = path.join(roots.home, "open-only");
    panel = [];
    browser = [];
    prompts = 0;
    executed = 0;
    feedback = [];
    const ask = async () => {
      prompts += 1;
      return undefined;
    };
    orchestrator = createTestOrchestrator({
      userInteractionPort: {
        requestBatchApproval: ask,
        requestChoice: ask,
      } as any,
    });
    internal = orchestrator as any;
    internal.currentWorkspaceFolderPath = roots.workspace;
    internal.userFeedbackSink = {
      notify: ({ message }: { message: string }) => feedback.push(message),
    };
    internal.storedPanelSend = (message: unknown) => panel.push(message);
    view(PANEL_CLIENT_ID, "panel-instance");
    orchestrator.registerClient(BROWSER, (message) => browser.push(message));
    view(BROWSER, "browser-instance");
    // A client with nothing loaded must not be given an instance.
    orchestrator.registerClient("browser:empty", () => {
      assert.fail("nothing to tell a client with no workflow");
    });
    unsubscribers = followExternalRootsApprovalInputs(() => orchestrator);
  });

  teardown(async () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    await roots.restore();
  });

  /** Bind a client to a workflow that lists the folder trusted for opening. */
  function view(clientId: string, instanceId: string): void {
    internal.workflowInstanceRegistry.promoteInstanceToLive({
      id: instanceId,
      promptQueue: {
        getWorkflowFile: () => ({ trustedExternalRoots: [openOnly] }),
      },
      getWorkflowTrustSourcePath: () =>
        path.join(roots.workspace, "flow.ctrlyoke.yaml"),
      getQueueState: () => ({ steps: [], status: "idle" }),
      executeLoadedPromptFile: async () => {
        executed += 1;
      },
    });
    internal.workflowInstanceRegistry.setViewedWorkflowId(clientId, instanceId);
  }

  const useDefault = (value: unknown) =>
    roots.writeUserSettings({
      permissions: { trustedExternalRoots: [openOnly] },
      defaults: { trustedExternalRoots: value },
    });

  const lastPending = (messages: any[]) => messages.at(-1)?.pendingRoots;

  for (const value of [[], null]) {
    test(`a folder trusted only for opening is pending and refuses to run under ${JSON.stringify(value)}`, async () => {
      await useDefault(value);

      orchestrator.publishWorkflowExternalRootsApprovalStates();
      await orchestrator.executeWorkflow();

      assert.deepStrictEqual(lastPending(panel), [openOnly]);
      assert.deepStrictEqual(lastPending(browser), [openOnly]);
      assert.strictEqual(executed, 0);
      assert.match(feedback[0], /require approval before running/);
    });
  }

  test('the same folder is not pending under "all"', async () => {
    await useDefault("all");

    orchestrator.publishWorkflowExternalRootsApprovalStates();
    await orchestrator.executeWorkflow();

    assert.deepStrictEqual(lastPending(panel), []);
    assert.deepStrictEqual(lastPending(browser), []);
    assert.strictEqual(executed, 1);
  });

  test("is sent to every client after each kind of change, without a prompt", async () => {
    await useDefault("all");
    const expectAfter = async (
      change: () => Promise<unknown> | void,
      pending: string[]
    ) => {
      panel.length = 0;
      browser.length = 0;
      await change();
      assert.deepStrictEqual(lastPending(panel), pending);
      assert.deepStrictEqual(lastPending(browser), pending);
    };
    const set = (key: string, value: unknown, scope: "user" | "workspace") =>
      configService.set(key, value, scope);
    const DEFAULT = "defaults.trustedExternalRoots";
    const TRUSTED = "permissions.trustedExternalRoots";

    await expectAfter(() => set(DEFAULT, null, "user"), [openOnly]);
    await expectAfter(() => set(DEFAULT, "all", "user"), []);
    await expectAfter(() => set(DEFAULT, null, "workspace"), [openOnly]);
    await expectAfter(() => set(DEFAULT, undefined, "workspace"), []);
    await expectAfter(() => set(TRUSTED, [], "user"), [openOnly]);
    await expectAfter(() => set(TRUSTED, [openOnly], "user"), []);
    await set(TRUSTED, [], "user");
    await expectAfter(() => set(TRUSTED, [openOnly], "workspace"), [openOnly]);
    // The workspace approval is recorded after the setting is written.
    await expectAfter(
      () =>
        externalRootsTrustStore.setDecisions(
          ExternalRootsTrustStore.canonicalizeRoot(roots.workspace),
          [openOnly],
          TRUST_DECISIONS.ALLOW
        ),
      []
    );
    // Another window or a hand edit: the file watcher only notifies.
    await expectAfter(async () => {
      await useDefault(null);
      configService.notify();
    }, [openOnly]);

    assert.strictEqual(prompts, 0);
  });
});

suite("WorkflowOrchestrator startup auto-load gating", () => {
  test("triggers startup auto-load immediately when dashboard becomes ready after init", async () => {
    const { orchestrator, internal, getAutoLoadCalls } =
      createOrchestratorHarness();
    internal.orchestratorInitialized = true;

    await orchestrator.setDashboardReady();

    assert.strictEqual(getAutoLoadCalls(), 1);
    assert.strictEqual(internal.dashboardReady, true);
    assert.strictEqual(internal.startupAutoLoadTriggered, true);
  });

  suite("WorkflowOrchestrator workflow-root approval", () => {
    const originalPending =
      ConfigurationUtils.getPendingWorkflowExternalFileRoots;

    teardown(() => {
      ConfigurationUtils.getPendingWorkflowExternalFileRoots = originalPending;
    });

    function createApprovalHarness() {
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      const sent: unknown[] = [];
      const requests: unknown[] = [];
      const port = new DashboardUserInteractionPort(
        (message) => requests.push(message),
        () => true
      );
      const instance = {
        id: "workflow-instance",
        promptQueue: {
          getWorkflowFile: () => ({
            trustedExternalRoots: ["C:\\external"],
          }),
        },
        getWorkflowTrustSourcePath: () =>
          "C:\\workspace\\workflow.ctrlyoke.json",
        getQueueState: () => ({ status: "idle" }),
      };
      internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
      internal.currentWorkspaceFolderPath = "C:\\workspace";
      internal.workspaceTrustPredicate = () => true;
      internal.viewerRegistry = new Map([["browser:1", "workflow-instance"]]);
      internal.instances = new Map([["workflow-instance", instance]]);
      internal.retiredInstances = new Map();
      return { orchestrator, internal, port, sent, requests };
    }

    test("prompts only the active workflow client and publishes its pending state", async () => {
      const { orchestrator, port, sent, requests } = createApprovalHarness();
      ConfigurationUtils.getPendingWorkflowExternalFileRoots = () => [
        "C:\\external",
      ];

      const pendingPromise =
        orchestrator.approvePendingWorkflowExternalRootsForClient(
          "browser:1",
          (message) => sent.push(message),
          port
        );
      await new Promise<void>((resolve) => setImmediate(resolve));
      const request = requests[0] as { request: { id: string } };
      port.handleResponse(request.request.id, undefined);
      const pending = await pendingPromise;

      assert.deepStrictEqual(pending, ["C:\\external"]);
      assert.strictEqual(requests.length, 1);
      assert.deepStrictEqual(sent, [
        {
          type: MESSAGE_TYPES.WORKFLOW_EXTERNAL_ROOTS_APPROVAL_REQUIRED,
          workflowId: "workflow-instance",
          pendingRoots: ["C:\\external"],
        },
      ]);
    });

    test("does not prompt when the host reports an untrusted workspace", async () => {
      const { orchestrator, internal, port, requests } =
        createApprovalHarness();
      internal.workspaceTrustPredicate = () => false;
      ConfigurationUtils.getPendingWorkflowExternalFileRoots = () => [
        "C:\\external",
      ];

      const pending =
        await orchestrator.approvePendingWorkflowExternalRootsForClient(
          "browser:1",
          undefined,
          port
        );

      assert.deepStrictEqual(pending, ["C:\\external"]);
      assert.strictEqual(requests.length, 0);
    });

    test("blocks the panel Run path while workflow roots remain pending", async () => {
      const { orchestrator, internal } = createApprovalHarness();
      const feedback: string[] = [];
      let executed = false;
      internal.viewerRegistry = new Map([
        [PANEL_CLIENT_ID, "workflow-instance"],
      ]);
      internal.userFeedbackSink = {
        notify: ({ message }: { message: string }) => feedback.push(message),
      };
      internal.instances.get("workflow-instance").executeLoadedPromptFile =
        async () => {
          executed = true;
        };
      ConfigurationUtils.getPendingWorkflowExternalFileRoots = () => [
        "C:\\external",
      ];

      await orchestrator.executeWorkflow();

      assert.strictEqual(executed, false);
      assert.strictEqual(feedback.length, 1);
      assert.match(feedback[0], /require approval before running/);
    });
  });

  test("defers startup auto-load until init completes if dashboard becomes ready first", async () => {
    const { orchestrator, internal, getAutoLoadCalls } =
      createOrchestratorHarness();

    await orchestrator.setDashboardReady();

    assert.strictEqual(getAutoLoadCalls(), 0);
    assert.strictEqual(internal.dashboardReady, true);
    assert.strictEqual(internal.startupAutoLoadTriggered, false);

    internal.orchestratorInitialized = true;
    await internal.triggerStartupAutoLoadIfReady();

    assert.strictEqual(getAutoLoadCalls(), 1);
    assert.strictEqual(internal.startupAutoLoadTriggered, true);
  });

  test("with no folder open, asks for one on every READY and never auto-loads", async () => {
    const { orchestrator, internal, getAutoLoadCalls } =
      createOrchestratorHarness();
    const posted: string[] = [];
    internal.dashboardBroadcastHub.postMessage = (message: { type: string }) =>
      posted.push(message.type);
    internal.orchestratorInitialized = true;
    orchestrator.setWorkspaceFolderRequired();

    await orchestrator.setDashboardReady();
    // A reloaded panel must land on the same prompt, not a blank dashboard.
    await orchestrator.setDashboardReady();

    assert.strictEqual(getAutoLoadCalls(), 0);
    assert.deepStrictEqual(posted, [
      MESSAGE_TYPES.WORKSPACE_FOLDER_REQUIRED,
      MESSAGE_TYPES.WORKSPACE_FOLDER_REQUIRED,
    ]);
  });

  test("does not rerun startup auto-load when the dashboard reconnects", async () => {
    const { orchestrator, internal, getAutoLoadCalls } =
      createOrchestratorHarness();
    internal.orchestratorInitialized = true;

    await orchestrator.setDashboardReady();
    await orchestrator.setDashboardReady();

    assert.strictEqual(getAutoLoadCalls(), 1);
    assert.strictEqual(internal.startupAutoLoadTriggered, true);
  });

  test("records the panel's hydrated view so a deferred auto-load can detect a move", async () => {
    const { orchestrator, internal } = createOrchestratorHarness();
    internal.viewerRegistry.set(PANEL_CLIENT_ID, "startup-hydrated");

    await orchestrator.setDashboardReady();

    assert.strictEqual(internal.startupPanelViewedId, "startup-hydrated");
  });

  test("re-records the hydrated view on later pre-settle READY messages", async () => {
    // The panel sends three READYs during boot and the first can land before
    // handleClientReady finished hydrating the persisted view. A stale null
    // snapshot would read as "the user moved the view" on a healthy startup.
    const { orchestrator, internal } = createOrchestratorHarness();

    await orchestrator.setDashboardReady();
    assert.strictEqual(internal.startupPanelViewedId, null);

    internal.viewerRegistry.set(PANEL_CLIENT_ID, "startup-hydrated");
    await orchestrator.setDashboardReady();

    assert.strictEqual(internal.startupPanelViewedId, "startup-hydrated");
  });

  suite("panel READY grace timer", () => {
    const waitPastGrace = () =>
      new Promise((resolve) => setTimeout(resolve, 30));
    let internalRef: any;

    teardown(() => {
      if (internalRef?.panelReadyGraceTimer) {
        clearTimeout(internalRef.panelReadyGraceTimer);
      }
      internalRef = undefined;
    });

    function createGraceHarness() {
      const harness = createOrchestratorHarness();
      harness.internal.orchestratorInitialized = true;
      harness.internal.panelReadyGracePeriodMs = 5;
      internalRef = harness.internal;
      return harness;
    }

    test("starts the auto-load without the panel when no READY arrived", async () => {
      const { internal, getAutoLoadCalls } = createGraceHarness();

      internal.armPanelReadyGraceTimer(Date.now() + 60_000);
      await waitPastGrace();

      assert.strictEqual(getAutoLoadCalls(), 1);
    });

    test("waits for a panel READY that is still being handled", async () => {
      // The panel READY hydrates the persisted view before it marks the
      // dashboard ready. Starting the auto-load during that window loaded two
      // workflows into two instances and left the panel on a blank one.
      const { orchestrator, internal, getAutoLoadCalls } = createGraceHarness();
      orchestrator.notePanelReadyStarted();

      internal.armPanelReadyGraceTimer(Date.now() + 60_000);
      await waitPastGrace();

      assert.strictEqual(getAutoLoadCalls(), 0);
      assert.ok(internal.panelReadyGraceTimer, "grace timer re-armed");

      await orchestrator.setDashboardReady(() => {});
      await waitPastGrace();

      assert.strictEqual(getAutoLoadCalls(), 1);
      assert.strictEqual(internal.panelReadyInFlight, false);
      assert.strictEqual(internal.panelReadyGraceTimer, undefined);
    });

    test("stops waiting on an in-flight READY once its deadline passes", async () => {
      const { orchestrator, internal, getAutoLoadCalls } = createGraceHarness();
      orchestrator.notePanelReadyStarted();

      internal.armPanelReadyGraceTimer(Date.now());
      await waitPastGrace();

      assert.strictEqual(getAutoLoadCalls(), 1);
    });
  });

  test("freezes the hydrated view once startup has settled", async () => {
    const { orchestrator, internal } = createOrchestratorHarness();
    internal.viewerRegistry.set(PANEL_CLIENT_ID, "startup-hydrated");
    internal._autoLoadHasSettled = true;
    internal.startupPanelViewedId = "startup-hydrated";

    // A post-startup reconnect while the user views something else must not
    // rewrite the snapshot — triggerAutoLoad never runs again anyway.
    internal.viewerRegistry.set(PANEL_CLIENT_ID, "user-selected");
    await orchestrator.setDashboardReady();

    assert.strictEqual(internal.startupPanelViewedId, "startup-hydrated");
  });
});

suite("WorkflowOrchestrator SESSION_RESTORED revision forwarding", () => {
  test("replays a lineage-less instance as a replacement, not a replay", async () => {
    const replayCalls: Array<{ asReplacement?: boolean } | undefined> = [];
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const instance = {
      getSummary: () => ({ workingFilePath: null }),
      // A brand-new workflow: no workflowKey, so nothing publishes an address
      // before the SESSION_RESTORED that follows.
      getQueueState: () => ({ workflowKey: undefined, runRef: undefined }),
      replayFullStateTo: (
        _sink: unknown,
        options?: { asReplacement?: boolean }
      ) => replayCalls.push(options),
      replayOpenHeadlessControlTargets: () => {},
      replayPendingHeadlessApprovals: () => {},
    };
    internal.instances = new Map([["inst-new", instance]]);
    internal.retiredInstances = new Map();
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.getActiveTerminalWorkflowRefs = () => [];
    internal.setViewedWorkflowId = () => {};
    internal.loadRunViewForClient = async () => {
      assert.fail("a lineage-less instance has no address to load");
    };

    await orchestrator.replayWorkflowStateTo("inst-new", () => {}, "panel", {
      skipTerminalReplay: true,
    });

    assert.deepStrictEqual(replayCalls, [{ asReplacement: true }]);
  });

  test("sends a lineage-less full-state replay as one ordered batch", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const instance = {
      getSummary: () => ({ workingFilePath: null }),
      getQueueState: () => ({ workflowKey: undefined, runRef: undefined }),
      replayFullStateTo: (sink: IDashboardSink) => {
        void sink.updateSessionRestored("wf.yaml", [], [], "running", 0);
        sink.updateCliOutput(0, { text: "a" });
        sink.updateCliOutput(1, { text: "b" });
      },
      replayOpenHeadlessControlTargets: () => {},
      replayPendingHeadlessApprovals: () => {},
    };
    internal.instances = new Map([["inst-new", instance]]);
    internal.retiredInstances = new Map();
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.getActiveTerminalWorkflowRefs = () => [];
    internal.setViewedWorkflowId = () => {};

    const sent: Array<{ type: string; [key: string]: unknown }> = [];
    await orchestrator.replayWorkflowStateTo(
      "inst-new",
      (message) => sent.push(message as (typeof sent)[number]),
      "panel",
      { skipTerminalReplay: true }
    );

    assert.deepStrictEqual(
      sent.map((message) => message.type),
      [
        MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS,
        MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED,
        MESSAGE_TYPES.MESSAGE_BATCH,
      ]
    );
    const batch = sent[2] as unknown as MessageBatchMessage;
    assert.deepStrictEqual(
      batch.messages.map((message) => [message.type, message.stepIndex]),
      [
        [MESSAGE_TYPES.SESSION_RESTORED, undefined],
        [MESSAGE_TYPES.CLI_OUTPUT, 0],
        [MESSAGE_TYPES.CLI_OUTPUT, 1],
      ]
    );
  });
});

suite("WorkflowOrchestrator active queue context key", () => {
  test("sets and clears the queue context key as the active queue changes", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const queueState = (stepCount: number): QueueState => ({
      status: EXECUTION_STATES.IDLE,
      stopped: false,
      totalPausedDuration: 0,
      currentIndex: 0,
      steps: Array.from({ length: stepCount }, (_, index) => ({
        prompt: `step ${index}`,
      })),
      parallelGroups: [],
      results: [],
      completedIndices: new Set<string>(),
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 1,
    });

    let activeState = queueState(0);
    const activeInstance = {
      id: "active-instance",
      getQueueState: () => activeState,
    };
    const queuedInstance = {
      id: "queued-instance",
      getQueueState: () => queueState(1),
    };
    const emptyInstance = {
      id: "empty-instance",
      getQueueState: () => queueState(0),
    };

    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, activeInstance.id]]);
    internal.instances = new Map([
      [activeInstance.id, activeInstance],
      [queuedInstance.id, queuedInstance],
      [emptyInstance.id, emptyInstance],
    ]);
    internal.retiredInstances = new Map();
    internal.activeQueueStateChangedEmitter = new TypedEmitter<
      QueueState | undefined
    >();

    const originalExecuteCommand = vscode.commands.executeCommand;
    const updates: Array<{ key: string; value: boolean }> = [];
    internal.statusBarSink = {
      updateStatusBar: () => undefined,
      setHasQueuedStepsContext: (hasQueuedSteps: boolean) => {
        updates.push({
          key: VSCODE_CONTEXT_KEYS.HAS_QUEUED_STEPS,
          value: hasQueuedSteps,
        });
      },
      setHarnessDetectedContext: () => undefined,
    };
    vscode.commands.executeCommand = (async (
      command: string,
      ...args: unknown[]
    ) => {
      if (command === "setContext") {
        updates.push({ key: String(args[0]), value: Boolean(args[1]) });
      }
      return undefined;
    }) as typeof vscode.commands.executeCommand;

    try {
      const disposable = orchestrator.registerActiveQueueContextKey();
      assert.deepStrictEqual(updates, [
        { key: VSCODE_CONTEXT_KEYS.HAS_QUEUED_STEPS, value: false },
      ]);

      activeState = queueState(1);
      internal.activeQueueStateChangedEmitter.fire(activeState);
      activeState = queueState(0);
      internal.activeQueueStateChangedEmitter.fire(activeState);
      internal.setViewedWorkflowId(PANEL_CLIENT_ID, queuedInstance.id);
      internal.setViewedWorkflowId(PANEL_CLIENT_ID, emptyInstance.id);

      assert.deepStrictEqual(
        updates.map(({ key, value }) => ({ key, value })),
        [
          { key: VSCODE_CONTEXT_KEYS.HAS_QUEUED_STEPS, value: false },
          { key: VSCODE_CONTEXT_KEYS.HAS_QUEUED_STEPS, value: true },
          { key: VSCODE_CONTEXT_KEYS.HAS_QUEUED_STEPS, value: false },
          { key: VSCODE_CONTEXT_KEYS.HAS_QUEUED_STEPS, value: true },
          { key: VSCODE_CONTEXT_KEYS.HAS_QUEUED_STEPS, value: false },
        ]
      );
      disposable.dispose();
    } finally {
      vscode.commands.executeCommand = originalExecuteCommand;
    }
  });
});

suite("WorkflowOrchestrator output history manager", () => {
  test("reads history without re-binding a panel that watches an external run", () => {
    const orchestrator = createTestOrchestrator({
      workspaceFolderPathResolver: () => os.tmpdir(),
    });
    const internal = orchestrator as any;
    // The panel shows a run another process executes: its binding names the
    // watched lineage, which is not a resident instance.
    const watchedKey = "cli-run-2026-12-07T20-12-13-636";
    internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, watchedKey]]);
    internal.instances = new Map();
    internal.retiredInstances = new Map();

    const first = orchestrator.getOutputHistoryManager();
    const second = orchestrator.getOutputHistoryManager();

    assert.strictEqual(
      internal.viewerRegistry.get(PANEL_CLIENT_ID),
      watchedKey,
      "the panel must stay on the run it watches"
    );
    assert.strictEqual(internal.instances.size, 0, "no instance is built");
    assert.strictEqual(first, second, "the detached manager is reused");
  });

  test("returns the bound instance's manager when the panel has one", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const outputHistoryManager = new OutputHistoryManager(os.tmpdir());
    const instance = { id: "panel-instance", outputHistoryManager };
    internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, instance.id]]);
    internal.instances = new Map([[instance.id, instance]]);
    internal.retiredInstances = new Map();

    assert.strictEqual(
      orchestrator.getOutputHistoryManager(),
      outputHistoryManager
    );
  });
});

suite("WorkflowOrchestrator session command facade", () => {
  test("reports the no-workspace early exit without discovering sessions", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const feedback: Array<{ message: string }> = [];
    let discovered = false;

    internal.userFeedbackSink = {
      notify: (message: { message: string }) => feedback.push(message),
    };
    internal.workspaceSessionManager = {
      discoverSessions: async () => {
        discovered = true;
        return [];
      },
    };

    const sessions = await orchestrator.listResumableSessions();

    assert.deepStrictEqual(sessions, []);
    assert.strictEqual(discovered, false);
    assert.deepStrictEqual(
      feedback.map(({ message }) => message),
      ["No workspace folder open"]
    );
  });

  test("returns the session metadata produced by the session manager", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const sessions = [
      {
        label: "✓ workflow",
        description: "1/1 completed",
        detail: "Started: now",
        filePath: "/workspace/.ctrlyoke/.runs/workflow/run/workflow.json",
      },
    ];
    let requestedRoot: string | undefined;

    internal.currentWorkspaceFolderPath = "/workspace";
    internal.workspaceSessionManager = {
      discoverSessions: async (workspaceRoot: string) => {
        requestedRoot = workspaceRoot;
        return sessions;
      },
    };

    assert.deepStrictEqual(
      await orchestrator.listResumableSessions(),
      sessions
    );
    assert.strictEqual(requestedRoot, "/workspace");
  });

  test("restores the selected working file before focusing the dashboard", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const calls: string[] = [];
    const filePath = "/workspace/.ctrlyoke/.runs/workflow/run/workflow.json";

    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.storedPanelSend = undefined;
    internal.createWorkflowForClient = async (
      _send: unknown,
      clientId: string
    ) => {
      calls.push(`create:${clientId}`);
    };
    internal.getActiveInstance = () => ({
      restoreWorkflowFromWorkingFile: async (selectedPath: string) => {
        calls.push(`restore:${selectedPath}`);
      },
    });
    internal.dashboardHostActions = {
      focusDashboard: () => calls.push("focus"),
      openWorkspaceTarget: async () => ({ status: "unsupported" }),
    };

    await orchestrator.resumeSessionFromWorkingFile(filePath);

    assert.deepStrictEqual(calls, [
      `create:${PANEL_CLIENT_ID}`,
      `restore:${filePath}`,
      "focus",
    ]);
  });
});

suite("WorkflowOrchestrator duplicate workflow policy", () => {
  test("reuses a running instance without prompting for a conflicting choice", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const existing = {
      id: "existing-instance",
      filePath: "workflow.ctrlyoke.yaml",
      getQueueState: () => ({ status: EXECUTION_STATES.RUNNING }),
    };
    const replayed: string[] = [];

    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.instances = new Map([[existing.id, existing]]);
    internal.retiredInstances = new Map();
    internal.getViewedWorkflowId = () => undefined;
    internal.storedPanelSend = undefined;
    internal.replayWorkflowStateTo = async (workflowId: string) => {
      replayed.push(workflowId);
    };

    const result = await internal.createWorkflow(existing.filePath);

    assert.strictEqual(result, existing);
    assert.deepStrictEqual(replayed, [existing.id]);
  });
});

/**
 * The startup auto-load is deferred behind `initialize()`, which on a real
 * workspace can take 15s+ (six harness version probes, model discovery, prompt
 * file scan). It resolves its target through `getActiveInstance()` — whatever
 * the panel views *now* — so if anything moved the view during that window the
 * recent session gets loaded into the user's workflow, replacing its steps and
 * name and rebinding the view to the recent lineage's older instance.
 */
suite("WorkflowOrchestrator triggerAutoLoad view-ownership", () => {
  const RECENT_WORKING_FILE = path.join(
    os.tmpdir(),
    "ctrlyoke-ws",
    "recent-working-file.json"
  );

  let originalShouldAutoLoad: () => boolean;

  setup(() => {
    originalShouldAutoLoad = ConfigurationUtils.shouldAutoLoadRecentSession;
    ConfigurationUtils.shouldAutoLoadRecentSession = () => true;
  });

  teardown(() => {
    ConfigurationUtils.shouldAutoLoadRecentSession = originalShouldAutoLoad;
  });

  interface AutoLoadHarnessOptions {
    panelViewedId: string | null;
    startupPanelViewedId: string | null;
    workspacePath?: string;
    workingFilePath?: string;
    recentWorkingFilePath?: string;
    findsRecentSession?: boolean;
  }

  function createAutoLoadHarness(options: AutoLoadHarnessOptions) {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    const autoLoadedInto: string[] = [];
    const autoLoadedPaths: string[] = [];
    let recentSessionScans = 0;
    let postAutoLoadCallbacks = 0;
    let startupBroadcasts = 0;
    let settledWith: string | null | undefined;

    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.currentWorkspaceFolderPath =
      options.workspacePath ?? path.join(os.tmpdir(), "ctrlyoke-ws");
    internal.runnerHostIdentity = {
      runner: RUNNER_IDS.VSCODE,
      hostInstanceId: "observer-host",
      pid: process.pid,
    };
    internal.externalRunWatchCoordinator = {
      ...createEmptyExternalRunWatchCoordinator(),
      resolveExternalExecutionForPath: (
        workingFilePath: string,
        workspaceRoot: string
      ) =>
        new ExternalExecutionResolver(
          workspaceRoot,
          internal.runnerHostIdentity
        ).resolve(workingFilePath),
      shouldDeclineUntrackedOwnership: (
        _workingFilePath: string,
        resolution: {
          kind: string;
          reason?: string;
        }
      ) =>
        resolution.kind === EXTERNAL_EXECUTION_RESOLUTION_KINDS.NOT_EXTERNAL &&
        (resolution.reason === EXTERNAL_EXECUTION_REASONS.SELF_OWNED ||
          resolution.reason === EXTERNAL_EXECUTION_REASONS.INDETERMINATE_OWNER),
    };
    internal.startupPanelViewedId = options.startupPanelViewedId;
    internal.viewerRegistry = new Map<string, string | null>([
      [PANEL_CLIENT_ID, options.panelViewedId],
    ]);
    internal.viewAddressRegistry = new Map();
    internal.retiredInstances = new Map<string, unknown>();
    internal.instances = new Map<string, unknown>();
    if (options.panelViewedId) {
      internal.instances.set(options.panelViewedId, {
        id: options.panelViewedId,
        getSummary: () => ({ workingFilePath: options.workingFilePath }),
        autoLoadFromWorkingFile: async (workingFilePath: string) => {
          autoLoadedInto.push(options.panelViewedId!);
          autoLoadedPaths.push(workingFilePath);
        },
      });
    }

    internal.workspaceSessionManager = {
      autoLoadRecentSession: async (
        _root: string,
        onLoad: (workingFilePath: string) => Promise<void>
      ) => {
        recentSessionScans += 1;
        if (options.findsRecentSession !== false) {
          await onLoad(options.recentWorkingFilePath ?? RECENT_WORKING_FILE);
        }
      },
    };
    // Leaving storedPanelSend unset skips the replay seam; this suite is about
    // which instance the auto-load targets, not about message delivery.
    internal.storedPanelSend = undefined;
    internal.panelStartupReplayedWorkflowId = null;
    internal.dashboardReadyAt = Date.now();
    internal.storedPostAutoLoadCallback = async () => {
      postAutoLoadCallbacks += 1;
    };
    internal.resolveStartupAutoLoad = (id: string | null) => {
      settledWith = id;
    };
    internal.dashboardBroadcastHub = {
      notifyStartupComplete: () => {
        startupBroadcasts += 1;
      },
    };

    return {
      orchestrator,
      internal,
      autoLoadedInto,
      autoLoadedPaths,
      getRecentSessionScans: () => recentSessionScans,
      getPostAutoLoadCallbacks: () => postAutoLoadCallbacks,
      getStartupBroadcasts: () => startupBroadcasts,
      getSettledWith: () => settledWith,
    };
  }

  test("skips the recent-session load when the panel view moved during startup", async () => {
    // A brand-new workflow has no working file until the user types, so the
    // pre-existing workingFilePath guard falls through in exactly this case.
    const harness = createAutoLoadHarness({
      panelViewedId: "user-created",
      startupPanelViewedId: "startup-hydrated",
    });

    await (harness.internal as any).triggerAutoLoad();

    assert.strictEqual(
      harness.getRecentSessionScans(),
      0,
      "must not scan for a recent session once the user owns the view"
    );
    assert.deepStrictEqual(
      harness.autoLoadedInto,
      [],
      "must not load the recent session into the user's own instance"
    );
    assert.strictEqual(
      harness.getSettledWith(),
      "user-created",
      "browser clients must replay the workflow the user actually has open"
    );
  });

  test("loads the recent session when the panel view is still the hydrated one", async () => {
    const harness = createAutoLoadHarness({
      panelViewedId: "startup-hydrated",
      startupPanelViewedId: "startup-hydrated",
    });

    await (harness.internal as any).triggerAutoLoad();

    assert.strictEqual(harness.getRecentSessionScans(), 1);
    assert.deepStrictEqual(harness.autoLoadedInto, ["startup-hydrated"]);
    assert.deepStrictEqual(harness.autoLoadedPaths, [RECENT_WORKING_FILE]);
    assert.strictEqual(harness.getSettledWith(), "startup-hydrated");
  });

  test("keeps the panel's persisted workflow without scanning for a recent session", async () => {
    const harness = createAutoLoadHarness({
      panelViewedId: "startup-hydrated",
      startupPanelViewedId: "startup-hydrated",
      workingFilePath: RECENT_WORKING_FILE,
    });

    await (harness.internal as any).triggerAutoLoad();

    assert.strictEqual(harness.getRecentSessionScans(), 0);
    assert.deepStrictEqual(harness.autoLoadedInto, []);
    assert.strictEqual(harness.getSettledWith(), "startup-hydrated");
  });

  test("always settles startup and runs the follow-up on every exit path", async () => {
    // WORKFLOW_LOADED (emitted by the follow-up) is what re-enables editing, so
    // a path that settled without it left the properties panel dead with no
    // second chance.
    const cases: Array<{ name: string; options: AutoLoadHarnessOptions }> = [
      {
        name: "view moved",
        options: {
          panelViewedId: "user-created",
          startupPanelViewedId: "startup-hydrated",
        },
      },
      {
        name: "no recent session found",
        options: {
          panelViewedId: "startup-hydrated",
          startupPanelViewedId: "startup-hydrated",
          findsRecentSession: false,
        },
      },
      {
        name: "recent session loaded",
        options: {
          panelViewedId: "startup-hydrated",
          startupPanelViewedId: "startup-hydrated",
        },
      },
      {
        name: "persisted workflow kept",
        options: {
          panelViewedId: "startup-hydrated",
          startupPanelViewedId: "startup-hydrated",
          workingFilePath: RECENT_WORKING_FILE,
        },
      },
    ];

    for (const { name, options } of cases) {
      const harness = createAutoLoadHarness(options);

      await (harness.internal as any).triggerAutoLoad();

      assert.strictEqual(
        harness.getPostAutoLoadCallbacks(),
        1,
        `${name}: post-auto-load follow-up must fire exactly once`
      );
      assert.strictEqual(
        harness.internal.storedPostAutoLoadCallback,
        undefined,
        `${name}: follow-up must be cleared so it cannot fire twice`
      );
      assert.strictEqual(
        harness.getStartupBroadcasts(),
        1,
        `${name}: STARTUP_COMPLETE must be broadcast exactly once`
      );
      assert.strictEqual(
        harness.internal._autoLoadHasSettled,
        true,
        `${name}: startup must be marked settled`
      );
    }
  });

  test("still settles startup when the follow-up throws", async () => {
    const harness = createAutoLoadHarness({
      panelViewedId: "startup-hydrated",
      startupPanelViewedId: "startup-hydrated",
    });
    harness.internal.storedPostAutoLoadCallback = async () => {
      throw new Error("properties send failed");
    };

    await (harness.internal as any).triggerAutoLoad();

    assert.strictEqual(harness.getStartupBroadcasts(), 1);
    assert.strictEqual(harness.internal._autoLoadHasSettled, true);
  });

  test("does not adopt a self-owned active lock without a local execution", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-self-owned-auto-load-")
    );
    const workflowKey = "self-owned-auto-load" as never;
    const runRef = "run-2026-08-28T00-00-00-000Z" as never;
    const workingFilePath = WorkflowPaths.runFilePath(
      workspace,
      workflowKey,
      runRef
    );
    const now = Date.now();
    try {
      await fs.mkdir(path.dirname(workingFilePath), { recursive: true });
      await fs.writeFile(
        workingFilePath,
        JSON.stringify({
          workflowName: "self-owned",
          startedAt: now,
          steps: [{ prompt: "live" }],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.RUNNING,
          },
        }),
        "utf8"
      );
      await fs.writeFile(
        WorkflowLockManager.getLockPath(workspace, workflowKey),
        JSON.stringify({
          schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
          workflowKey,
          runRef,
          runner: RUNNER_IDS.VSCODE,
          pid: process.pid,
          ownerToken: "self-owner",
          hostInstanceId: "observer-host",
          executionInstanceId: "self-execution",
          startedAt: now,
          lastHeartbeat: now,
        }),
        "utf8"
      );

      const harness = createAutoLoadHarness({
        panelViewedId: "startup-hydrated",
        startupPanelViewedId: "startup-hydrated",
        workspacePath: workspace,
        recentWorkingFilePath: workingFilePath,
      });

      await (harness.internal as any).triggerAutoLoad();

      assert.deepStrictEqual(harness.autoLoadedPaths, []);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowOrchestrator handleClientReady", () => {
  async function writeRunTimeline(
    workspace: string,
    workflowKey: import("../../types/CtrlYokeTypes").WorkflowKey,
    runRef: import("../../types/CtrlYokeTypes").RunRef,
    executionState: string
  ): Promise<void> {
    const runDir = WorkflowPaths.runDir(workspace, workflowKey, runRef);
    await fs.mkdir(runDir, { recursive: true });
    await fs.writeFile(
      WorkflowPaths.manifestPath(workspace, workflowKey, runRef),
      JSON.stringify({
        schemaVersion: 1,
        storageKind: "timeline",
        workflowId: workflowKey,
        runId: 1,
        startedAt: Date.now(),
        executionState,
        definitionRevision: 1,
      })
    );
    await fs.writeFile(
      WorkflowPaths.eventsPath(workspace, workflowKey, runRef),
      ""
    );
  }

  test("announces a replay boundary before restoring a retained preferred view", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const clientId = "browser:mobile";
    const workflowId = "workflow-output-pane";
    const workflowKey = "output-pane-rendering-overlay" as never;
    const runRef = "run-2026-08-05T23-41-43-745Z" as never;
    const address = { workflowKey, kind: "run" as const, runRef };
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-preferred-view-")
    );
    const runFilePath = WorkflowPaths.runFilePath(
      workspace,
      workflowKey,
      runRef
    );
    await fs.mkdir(path.dirname(runFilePath), { recursive: true });
    await fs.writeFile(
      runFilePath,
      JSON.stringify({
        workflowName: "Output pane rendering overlay",
        definitionRevision: 1,
        steps: [{ prompt: "current" }],
      })
    );
    await writeRunTimeline(workspace, workflowKey, runRef, "running");
    const instance = {
      id: workflowId,
      getSummary: () => ({ workingFilePath: "C:\\workflow.json" }),
      getQueueState: () => ({
        workflowKey,
        runRef,
        status: EXECUTION_STATES.RUNNING,
      }),
      getExecutionRunRef: () => runRef,
      replayBufferedOutputTo: () => undefined,
      replayOpenHeadlessControlTargets: () => undefined,
      replayPendingHeadlessApprovals: () => undefined,
      getActiveStepIndices: () => [],
      getRunViewLiveState: () => ({
        executionState: EXECUTION_STATES.RUNNING,
        currentIndex: 0,
        steps: [{ prompt: "current" }],
        results: [],
        parallelGroups: [],
        finalStep: null,
        finalStepRuntime: undefined,
        workflowProperties: {},
        schemaWarnings: [],
      }),
    };

    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.currentWorkspaceFolderPath = workspace;
    internal.viewerRegistry = new Map([[clientId, workflowId]]);
    internal.viewAddressRegistry = new Map([[clientId, address]]);
    internal.viewMessageSinks = new Map();
    internal.instances = new Map([[workflowId, instance]]);
    internal.retiredInstances = new Map();
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.lineageRepository = {
      readDescriptor: async () => ({ revision: 1, lastModifiedAt: 1 }),
    };
    internal.getActiveTerminalWorkflowRefs = () => [];
    internal.readAddressedRunView = async () => ({
      workingFile: {
        workflowName: "Output pane rendering overlay",
        definitionRevision: 1,
        steps: [{ prompt: "current" }],
      },
      history: null,
      runSummaries: [],
      workflowProperties: {},
      descriptorRevision: 1,
    });
    internal.getWorkflowSummaries = () => [];

    const sent: Array<{ type?: string; workflowId?: string }> = [];
    await orchestrator.handleClientReady(
      clientId,
      (message) => sent.push(message as { type?: string; workflowId?: string }),
      { preferredViewAddress: address }
    );

    const announcementIndex = sent.findIndex(
      (message) => message.type === MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED
    );
    const snapshotIndex = sent.findIndex(
      (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
    );
    assert.ok(announcementIndex >= 0);
    assert.strictEqual(sent[announcementIndex]?.workflowId, workflowId);
    assert.ok(snapshotIndex > announcementIndex);
    assert.strictEqual(
      (sent[snapshotIndex] as { runDirectory?: string }).runDirectory,
      WorkflowPaths.runDir(
        internal.currentWorkspaceFolderPath,
        workflowKey,
        runRef
      )
    );
    await fs.rm(workspace, { recursive: true, force: true });
  });

  test("keeps client run views independent from the execution target", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "demo" as never;
    const executingRun = "run-2026-07-20T10-30-00-000Z" as never;
    const viewedRun = "run-2026-07-20T09-30-00-000Z" as never;

    internal.viewAddressRegistry = new Map([
      [
        "client-a",
        {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: executingRun,
        },
      ],
      [
        "client-b",
        {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: viewedRun,
        },
      ],
    ]);
    internal.instances = new Map([
      [
        "execution-instance",
        {
          getQueueState: () => ({
            workflowKey,
            runRef: executingRun,
            status: EXECUTION_STATES.RUNNING,
          }),
          getExecutionRunRef: () => executingRun,
        },
      ],
    ]);
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();

    assert.deepStrictEqual(orchestrator.getViewAddress("client-a"), {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: executingRun,
    });
    assert.deepStrictEqual(orchestrator.getViewAddress("client-b"), {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: viewedRun,
    });
    assert.strictEqual(internal.findExecutionRunRef(workflowKey), executingRun);
  });

  test("does not treat an idle resident instance as a lineage execution owner", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "demo" as never;
    const restoredRun = "run-2026-06-08T21-27-08-408Z" as never;

    internal.instances = new Map([
      [
        "restored-instance",
        {
          getQueueState: () => ({
            workflowKey,
            runRef: restoredRun,
            status: EXECUTION_STATES.IDLE,
          }),
          getExecutionRunRef: () => restoredRun,
        },
      ],
    ]);
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();

    assert.strictEqual(internal.findExecutionRunRef(workflowKey), undefined);
  });

  test("registers the client's view sink so draft viewers follow their promoted run", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "demo" as never;
    const runRef = "run-2026-07-20T10-30-00-000Z" as never;

    internal.viewerRegistry = new Map();
    internal.viewAddressRegistry = new Map();
    internal.viewMessageSinks = new Map();

    // A client that never explicitly loaded a run view still has to be
    // reachable, otherwise it never learns its draft was promoted to a run.
    const send = () => undefined;
    orchestrator.registerClient("client-a", send);
    internal.viewerRegistry.set("client-a", "instance-1");
    internal.viewAddressRegistry.set("client-a", {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });

    const loaded: unknown[] = [];
    internal.publishRunViewToClients = async (
      address: unknown,
      targets: Array<{ clientId: string }>
    ) => {
      loaded.push({ address, clients: targets.map((t) => t.clientId) });
    };
    internal.syncExecutingRunViews({
      id: "instance-1",
      getQueueState: () => ({ workflowKey, runRef }),
    });

    assert.deepStrictEqual(loaded, [
      {
        address: { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef },
        clients: ["client-a"],
      },
    ]);
  });

  test("binds a switching client to the addressed lineage's resident instance", async () => {
    const { internal, replays, replayOptions } = createLineageBindingHarness();
    const other = "other" as never;

    internal.instances.set("instance-other", {
      id: "instance-other",
      getQueueState: () => ({ workflowKey: other }),
    });

    await internal.runViewPublisher.bindClientToAddressedLineage(
      { workflowKey: other, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      () => undefined,
      "client-a"
    );

    // Without this the client keeps editing/running/terminalling the workflow
    // it was bound to before the switch. The caller sends one exact snapshot
    // and overlays only buffered runtime output, so binding itself remains
    // side-effect free beyond updating the client-to-instance registry.
    assert.strictEqual(
      internal.viewerRegistry.get("client-a"),
      "instance-other"
    );
    assert.deepStrictEqual(replays, []);
    assert.deepStrictEqual(replayOptions, []);
  });

  test("leaves the binding alone when the address is another run of the same lineage", async () => {
    const { internal, replays } = createLineageBindingHarness();

    await internal.runViewPublisher.bindClientToAddressedLineage(
      {
        workflowKey: "bound" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-07-19T10-30-00-000Z" as never,
      },
      () => undefined,
      "client-a"
    );

    assert.deepStrictEqual(replays, []);
  });

  test("prefers a live instance over a retired duplicate of the same lineage", async () => {
    const { internal, replays } = createLineageBindingHarness();
    const other = "other" as never;

    internal.retiredInstances.set("instance-retired", {
      id: "instance-retired",
      getQueueState: () => ({ workflowKey: other }),
    });
    internal.instances.set("instance-live", {
      id: "instance-live",
      getQueueState: () => ({ workflowKey: other }),
    });

    await internal.runViewPublisher.bindClientToAddressedLineage(
      { workflowKey: other, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      () => undefined,
      "client-a"
    );

    assert.strictEqual(
      internal.viewerRegistry.get("client-a"),
      "instance-live"
    );
    assert.deepStrictEqual(replays, []);
  });

  /*
  const { internal, replays } = createLineageBindingHarness();
  const other = "other" as never;
  const historicalRun = "run-2026-07-24T04-48-38-282Z" as never;
  const liveRun = "run-2026-07-24T16-44-11-345Z" as never;

  // Reproduce a completed older run lingering before the newer run's
  // terminal-owning instance in insertion order.
  internal.retiredInstances.set("instance-historical", {
    id: "instance-historical",
    getQueueState: () => ({
      workflowKey: other,
      runRef: historicalRun,
    }),
  });
  internal.retiredInstances.set("instance-terminal-owner", {
    id: "instance-terminal-owner",
    getQueueState: () => ({
      workflowKey: other,
      runRef: liveRun,
    }),
  });
  internal.getActiveTerminalWorkflowRefs = () => [
    {
      workflowId: "instance-terminal-owner",
      workflowKey: other,
      runRef: liveRun,
    },
  ];

  await internal.runViewPublisher.bindClientToAddressedLineage(
    {
      workflowKey: other,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: historicalRun,
    },
    () => undefined,
    "client-a"
  );

  assert.strictEqual(
    internal.viewerRegistry.get("client-a"),
    "instance-terminal-owner",
    "historical snapshots must retain the lineage's live TerminalView"
  );
  assert.deepStrictEqual(replays, []);
}); */

  /*
  const { internal, boundKey } = createLineageBindingHarness();
  const historicalRun = "run-2026-07-24T04-48-38-282Z" as never;
  const liveRun = "run-2026-07-24T16-44-11-345Z" as never;

  const staleBound = internal.instances.get("instance-bound");
  internal.instances.delete("instance-bound");
  internal.retiredInstances.set("instance-bound", {
    ...staleBound,
    getQueueState: () => ({
      workflowKey: boundKey,
      runRef: historicalRun,
    }),
  });
  internal.retiredInstances.set("instance-terminal-owner", {
    id: "instance-terminal-owner",
    getQueueState: () => ({
      workflowKey: boundKey,
      runRef: liveRun,
    }),
  });
  internal.getActiveTerminalWorkflowRefs = () => [
    {
      workflowId: "instance-terminal-owner",
      workflowKey: boundKey,
      runRef: liveRun,
    },
  ];

  await internal.runViewPublisher.bindClientToAddressedLineage(
    {
      workflowKey: boundKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: historicalRun,
    },
    () => undefined,
    "client-a"
  );

  assert.strictEqual(
    internal.viewerRegistry.get("client-a"),
    "instance-terminal-owner"
  );
}); */

  test("keeps a re-running client on the prepared instance while the old run's PTY dies", async () => {
    const { internal, boundKey } = createLineageBindingHarness();
    const outgoingRun = "run-2026-07-24T18-55-53-230Z" as never;
    const seededRun = "run-2026-07-25T01-26-33-951Z" as never;

    // Re-run of a completed run: the outgoing instance retired but still owns
    // the ai-cli PTY being gracefully killed, and the seeded instance is parked
    // in retiredInstances until its RUNNING transition promotes it.
    internal.instances.delete("instance-bound");
    internal.retiredInstances.set("instance-outgoing", {
      id: "instance-outgoing",
      getQueueState: () => ({ workflowKey: boundKey, runRef: outgoingRun }),
    });
    internal.retiredInstances.set("instance-seeded", {
      id: "instance-seeded",
      getQueueState: () => ({ workflowKey: boundKey, runRef: seededRun }),
    });
    internal.lineageExecutionOwners.set(boundKey, {
      instanceId: "instance-seeded",
      promoted: false,
    });
    internal.viewerRegistry.set("client-a", "instance-seeded");
    internal.getActiveTerminalWorkflowRefs = () => [
      {
        workflowId: "instance-outgoing",
        workflowKey: boundKey,
        runRef: outgoingRun,
      },
    ];

    await internal.runViewPublisher.bindClientToAddressedLineage(
      {
        workflowKey: boundKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: seededRun,
      },
      () => undefined,
      "client-a"
    );

    assert.strictEqual(
      internal.viewerRegistry.get("client-a"),
      "instance-seeded",
      "the run-view load inside the switch must not hand the client back to the run it just re-ran"
    );
  });

  test("claims the lineage for the instance prepared to execute it", async () => {
    const { internal, boundKey } = createLineageBindingHarness();
    const outgoingRun = "run-2026-07-24T18-55-53-230Z" as never;
    const seededRun = "run-2026-07-25T01-26-33-951Z" as never;

    internal.instances.delete("instance-bound");
    internal.retiredInstances.set("instance-outgoing", {
      id: "instance-outgoing",
      getQueueState: () => ({ workflowKey: boundKey, runRef: outgoingRun }),
    });
    internal.getActiveTerminalWorkflowRefs = () => [
      {
        workflowId: "instance-outgoing",
        workflowKey: boundKey,
        runRef: outgoingRun,
      },
    ];
    const prepared = {
      id: "instance-seeded",
      getQueueState: () => ({ workflowKey: boundKey, runRef: seededRun }),
    };

    await internal.switchClientToPreparedExecution(prepared, "client-a");

    assert.deepStrictEqual(internal.lineageExecutionOwners.get(boundKey), {
      instanceId: "instance-seeded",
      promoted: false,
    });
    assert.strictEqual(
      internal.workflowInstanceRegistry.findInstanceForLineage(boundKey),
      prepared,
      "the prepared instance must outrank the outgoing run's terminal owner"
    );
  });

  // Re-run's outgoing instance is retired (it had reached a terminal state), but
  // running a never-executed run from a client that is *browsing* the lineage
  // leaves the outgoing instance live and idle. Residency alone then hands the
  // client straight back to it, and every message from the run it just started
  // is dropped as belonging to a non-active workflow.
  test("keeps the client on the prepared instance when the outgoing one is live and idle", async () => {
    const { internal, boundKey } = createLineageBindingHarness();
    const browsedRun = "run-2026-07-27T03-06-48-798Z" as never;
    const startedRun = "run-2026-07-27T03-06-41-976Z" as never;

    internal.instances.delete("instance-bound");
    internal.instances.set("instance-browsing", {
      id: "instance-browsing",
      getQueueState: () => ({
        workflowKey: boundKey,
        runRef: browsedRun,
        status: EXECUTION_STATES.IDLE,
      }),
    });
    internal.viewerRegistry.set("client-a", "instance-browsing");
    const prepared = {
      id: "instance-starting",
      getQueueState: () => ({
        workflowKey: boundKey,
        runRef: startedRun,
        status: EXECUTION_STATES.IDLE,
      }),
    };

    await internal.switchClientToPreparedExecution(prepared, "client-a");
    // The nested bind that `replayWorkflowStateTo` performs via its own
    // `loadRunViewForClient` — the step that used to revert the binding.
    await internal.runViewPublisher.bindClientToAddressedLineage(
      {
        workflowKey: boundKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: startedRun,
      },
      () => undefined,
      "client-a"
    );

    assert.strictEqual(
      internal.viewerRegistry.get("client-a"),
      "instance-starting",
      "a live idle instance of the same lineage must not outrank the one prepared to execute it"
    );
  });

  test("prefers the executing instance over an earlier-registered live one", () => {
    const { internal, boundKey } = createLineageBindingHarness();

    internal.instances.delete("instance-bound");
    // Insertion order matters: the idle instance is registered first, so a
    // plain "first live match" resolves to it even after the run starts.
    internal.instances.set("instance-idle", {
      id: "instance-idle",
      getQueueState: () => ({
        workflowKey: boundKey,
        status: EXECUTION_STATES.IDLE,
      }),
    });
    const executing = {
      id: "instance-executing",
      getQueueState: () => ({
        workflowKey: boundKey,
        status: EXECUTION_STATES.RUNNING,
      }),
    };
    internal.instances.set("instance-executing", executing);

    assert.strictEqual(
      internal.workflowInstanceRegistry.findInstanceForLineage(boundKey),
      executing
    );
  });

  // Nothing deletes `lineageExecutionOwners` entries, so the rank they confer
  // has to expire on its own once the execution they describe is over.
  test("ignores a prepared-execution claim whose run already finished", () => {
    const { internal, boundKey } = createLineageBindingHarness();

    internal.instances.delete("instance-bound");
    const live = {
      id: "instance-live",
      getQueueState: () => ({
        workflowKey: boundKey,
        status: EXECUTION_STATES.IDLE,
      }),
    };
    internal.instances.set("instance-live", live);
    internal.retiredInstances.set("instance-finished", {
      id: "instance-finished",
      getQueueState: () => ({
        workflowKey: boundKey,
        status: EXECUTION_STATES.COMPLETED,
      }),
    });
    internal.lineageExecutionOwners.set(boundKey, {
      instanceId: "instance-finished",
      promoted: true,
    });

    assert.strictEqual(
      internal.workflowInstanceRegistry.findInstanceForLineage(boundKey),
      live
    );
  });

  // The bug this reproduces: continuing an already-completed run reuses that
  // run's own retired instance, whose status is still COMPLETED (left over
  // from the run just finished) right up until the continuation's own RUNNING
  // transition — which happens *after* this claim is set. A live idle instance
  // of the same lineage (e.g. one the client had drifted onto while browsing)
  // must not steal residency back during that window just because the claimed
  // instance's status happens to read as terminal.
  test("keeps a not-yet-promoted claim pinned even though its instance's status is still terminal from its own previous run", () => {
    const { internal, boundKey } = createLineageBindingHarness();

    internal.instances.delete("instance-bound");
    const liveIdle = {
      id: "instance-live-idle",
      getQueueState: () => ({
        workflowKey: boundKey,
        status: EXECUTION_STATES.IDLE,
      }),
    };
    internal.instances.set("instance-live-idle", liveIdle);
    const continuing = {
      id: "instance-continuing",
      getQueueState: () => ({
        workflowKey: boundKey,
        status: EXECUTION_STATES.COMPLETED,
      }),
    };
    internal.retiredInstances.set("instance-continuing", continuing);
    internal.lineageExecutionOwners.set(boundKey, {
      instanceId: "instance-continuing",
      promoted: false,
    });

    assert.strictEqual(
      internal.workflowInstanceRegistry.findInstanceForLineage(boundKey),
      continuing
    );
  });

  test("materializes an addressed instance only when the lineage has none resident", async () => {
    const { internal, freshLoads, freshLoadOptions } =
      createLineageBindingHarness();
    const other = "other" as never;
    const runRef = "run-2026-07-21T10-30-00-000Z" as never;

    await internal.runViewPublisher.bindClientToAddressedLineage(
      { workflowKey: other, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef },
      () => undefined,
      "client-a"
    );

    assert.strictEqual(freshLoads.length, 1);
    assert.ok(
      freshLoads[0].endsWith(
        path.join(other, runRef, "workflow.ctrlyoke.json")
      ),
      `unexpected addressed file path: ${freshLoads[0]}`
    );
    assert.deepStrictEqual(freshLoadOptions, [{ skipReplay: true }]);
  });

  test("does not rebind when the client already owns the target lineage", async () => {
    const { internal, replays } = createLineageBindingHarness();
    const other = "other" as never;
    const address = { workflowKey: other, kind: "draft" as const };

    internal.instances.set("instance-other", {
      id: "instance-other",
      getQueueState: () => ({ workflowKey: other }),
    });
    await internal.runViewPublisher.bindClientToAddressedLineage(
      address,
      () => undefined,
      "client-a"
    );
    await internal.runViewPublisher.bindClientToAddressedLineage(
      address,
      () => undefined,
      "client-a"
    );

    assert.strictEqual(
      internal.viewerRegistry.get("client-a"),
      "instance-other"
    );
    assert.deepStrictEqual(replays, []);
  });

  test("deleting a viewed run falls every affected client back deterministically", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-delete-multiclient-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const fileManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "one" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Delete clients",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await fileManager.createWorkingFile(
        "delete-clients",
        [{ prompt: "one" }],
        workspace,
        "Delete clients"
      );
      const older = await fileManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now() - 1_000
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        older.runRef,
        older.runDir,
        older.runId,
        Date.now() - 1_000
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, older.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );
      const newer = await WorkingFileManager.seedNewRun(
        workspace,
        workflowKey,
        older.runRef
      );
      await history.initializeRunAt(
        workflowKey,
        newer.runRef,
        newer.runDir,
        newer.runId,
        newer.startedAt
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, newer.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );
      const newest = await WorkingFileManager.seedNewRun(
        workspace,
        workflowKey,
        newer.runRef
      );
      await history.initializeRunAt(
        workflowKey,
        newest.runRef,
        newest.runDir,
        newest.runId,
        newest.startedAt
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, newest.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: newer.runRef,
          },
        ],
        [
          "browser:delete",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: newer.runRef,
          },
        ],
        [
          "browser:older",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: older.runRef,
          },
        ],
      ]);
      const refreshed: Array<{ clientId: string; address: unknown }> = [];
      internal.viewMessageSinks = new Map([
        ["browser:delete", () => undefined],
        ["browser:older", () => undefined],
      ]);
      internal.loadRunViewForClient = async (
        address: unknown,
        _send: unknown,
        clientId: string
      ) => {
        refreshed.push({ clientId, address });
        internal.viewAddressRegistry.set(clientId, address);
      };
      const feedbackCalls: Array<{ severity: string; message: string }> = [];
      internal.userFeedbackSink = {
        notify: (feedback: { severity: string; message: string }) =>
          feedbackCalls.push(feedback),
      };

      await orchestrator.deleteRunAtAddress(
        { workflowKey, runRef: newer.runRef },
        () => undefined,
        PANEL_CLIENT_ID
      );

      // Every displaced client shares one lineage-wide fallback, so the
      // deleted-run toast fires once, not once per client.
      assert.strictEqual(feedbackCalls.length, 1);
      assert.strictEqual(feedbackCalls[0].severity, "info");
      assert.strictEqual(
        feedbackCalls[0].message,
        `Run ${newer.runId} was deleted — you're now viewing Run ${newest.runId}.`
      );

      const fallback = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: newest.runRef,
      };
      assert.deepStrictEqual(
        orchestrator.getViewAddress(PANEL_CLIENT_ID),
        fallback
      );
      assert.deepStrictEqual(
        orchestrator.getViewAddress("browser:delete"),
        fallback
      );
      assert.deepStrictEqual(orchestrator.getViewAddress("browser:older"), {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: older.runRef,
      });
      assert.deepStrictEqual(
        refreshed.map(({ clientId }) => clientId).sort(),
        [PANEL_CLIENT_ID, "browser:delete", "browser:older"].sort()
      );
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("deleteRunAtAddress deletes a run the requesting client is not currently viewing", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-delete-non-viewed-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const fileManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "one" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Delete non-viewed",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await fileManager.createWorkingFile(
        "delete-non-viewed",
        [{ prompt: "one" }],
        workspace,
        "Delete non-viewed"
      );
      const older = await fileManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now() - 1_000
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        older.runRef,
        older.runDir,
        older.runId,
        Date.now() - 1_000
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, older.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );
      const newer = await WorkingFileManager.seedNewRun(
        workspace,
        workflowKey,
        older.runRef
      );
      await history.initializeRunAt(
        workflowKey,
        newer.runRef,
        newer.runDir,
        newer.runId,
        newer.startedAt
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, newer.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      // The requester (the run-navigation panel's client) is viewing an
      // unrelated lineage, not this one at all — proving delete no longer
      // requires the target to be the client's own viewed run.
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey: "other-lineage" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      internal.lineageRepository = {
        readDescriptor: async () => ({ revision: 1, lastModifiedAt: 123 }),
      };
      const failedSummary = {
        id: "failed-instance",
        workflowKey,
        runRef: older.runRef,
        workflowName: "Delete non-viewed",
        executionState: EXECUTION_STATES.RUNNING,
        currentStep: 0,
        totalSteps: 1,
        finalStepRunning: false,
      };
      internal.observeWorkflowActivity(failedSummary);
      internal.observeWorkflowActivity({
        ...failedSummary,
        executionState: EXECUTION_STATES.ERROR,
      });
      assert.strictEqual(
        internal.getWorkflowActivityTracker().getOldestUnseenFailure()?.runRef,
        older.runRef
      );
      const pushed: Array<{ type?: string; runSummaries?: unknown[] }> = [];
      const feedbackCalls: Array<{ severity: string; message: string }> = [];
      internal.userFeedbackSink = {
        notify: (feedback: { severity: string; message: string }) =>
          feedbackCalls.push(feedback),
      };

      await orchestrator.deleteRunAtAddress(
        { workflowKey, runRef: older.runRef },
        (message) => pushed.push(message as { type?: string }),
        PANEL_CLIENT_ID
      );

      const remaining = await history.getRunSummaries(workflowKey);
      assert.strictEqual(remaining.length, 1);
      assert.strictEqual(remaining[0].runRef, newer.runRef);
      assert.deepStrictEqual(
        internal.getWorkflowActivityTracker().buildSummary([]).unseenFailures,
        []
      );

      // The requester is told the run went to Recently deleted (its Undo
      // toast) and, not being a registered viewer of this lineage, gets only
      // the manifest-only push — never a full RUN_VIEW_LOADED snapshot.
      assert.deepStrictEqual(
        pushed.map((message) => message.type),
        [MESSAGE_TYPES.HISTORY_TRASHED, MESSAGE_TYPES.RUN_SUMMARIES_LOADED]
      );
      assert.strictEqual(pushed[1].runSummaries?.length, 1);

      // Nobody was actually looking at the deleted run, so the toast must
      // stay silent.
      assert.strictEqual(feedbackCalls.length, 0);
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("deleteAllRunsForLineage deletes every non-executing run and leaves the executing run untouched", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-delete-all-runs-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const fileManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "one" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Delete all runs",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await fileManager.createWorkingFile(
        "delete-all-runs",
        [{ prompt: "one" }],
        workspace,
        "Delete all runs"
      );
      const first = await fileManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now() - 2_000
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        first.runRef,
        first.runDir,
        first.runId,
        Date.now() - 2_000
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, first.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );
      // Seeded for immediate execution, so its manifest opens RUNNING — the
      // seed-then-execute window where the manifest is the only record naming
      // the run as live. The executing run must survive the bulk delete.
      const second = await WorkingFileManager.seedNewRun(
        workspace,
        workflowKey,
        first.runRef,
        {},
        undefined,
        undefined,
        EXECUTION_STATES.RUNNING
      );
      await history.initializeRunAt(
        workflowKey,
        second.runRef,
        second.runDir,
        second.runId,
        second.startedAt
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map([
        [
          "instance-1",
          {
            getQueueState: () => ({ workflowKey, runRef: second.runRef }),
            getExecutionRunRef: () => second.runRef,
          },
        ],
      ]);
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: first.runRef,
          },
        ],
      ]);
      const refreshed: Array<{ clientId: string; address: unknown }> = [];
      internal.viewMessageSinks = new Map();
      internal.loadRunViewForClient = async (
        address: unknown,
        _send: unknown,
        clientId: string
      ) => {
        refreshed.push({ clientId, address });
        internal.viewAddressRegistry.set(clientId, address);
      };

      await orchestrator.deleteAllRunsForLineage(
        workflowKey,
        () => undefined,
        PANEL_CLIENT_ID
      );

      const remaining = await history.getRunsForWorkflow(workflowKey);
      assert.deepStrictEqual(remaining, [second.runRef]);
      // The client viewing the now-deleted first run falls back to the
      // surviving (executing) run.
      assert.deepStrictEqual(refreshed, [
        {
          clientId: PANEL_CLIENT_ID,
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: second.runRef,
          },
        },
      ]);
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("deleting the last run trashes the empty lineage and unloads its viewers", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-delete-last-run-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const fileManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "one" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Delete last run",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await fileManager.createWorkingFile(
        "delete-last-run",
        [{ prompt: "one" }],
        workspace,
        "Delete last run"
      );
      const run = await fileManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now() - 2_000
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        run.runRef,
        run.runDir,
        run.runId,
        Date.now() - 2_000
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, run.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      const address = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: run.runRef,
      };
      internal.viewAddressRegistry = new Map([
        [PANEL_CLIENT_ID, address],
        ["browser:delete-last", address],
      ]);
      const viewerMessages: unknown[] = [];
      internal.viewMessageSinks = new Map([
        [
          "browser:delete-last",
          (message: unknown) => viewerMessages.push(message),
        ],
      ]);

      const sent: Array<{ type?: string; entryId?: string }> = [];
      await orchestrator.deleteRunAtAddress(
        { workflowKey, runRef: run.runRef },
        (message) => sent.push(message as { type?: string; entryId?: string }),
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(await history.getRunsForWorkflow(workflowKey), []);
      assert.deepStrictEqual(
        sent.map((message) => message.type),
        [MESSAGE_TYPES.HISTORY_TRASHED, MESSAGE_TYPES.WORKFLOW_UNLOADED]
      );
      assert.deepStrictEqual(viewerMessages, [
        { type: MESSAGE_TYPES.WORKFLOW_UNLOADED },
      ]);
      assert.strictEqual(
        internal.viewAddressRegistry.get(PANEL_CLIENT_ID),
        null
      );

      const [entry] = await new HistoryTrashRepository(workspace).list(30);
      assert.ok(entry);
      assert.strictEqual(entry.items.length, 1);
      assert.strictEqual(entry.items[0].wholeLineage, true);
      assert.deepStrictEqual(entry.items[0].runRefs, [run.runRef]);

      const restored = await new HistoryTrashRepository(workspace).restore(
        entry.id
      );
      assert.deepStrictEqual(restored.restoredWorkflowKeys, [workflowKey]);
      assert.deepStrictEqual(await history.getRunsForWorkflow(workflowKey), [
        run.runRef,
      ]);
      const descriptor = JSON.parse(
        await fs.readFile(
          WorkflowPaths.descriptorPath(workspace, workflowKey),
          "utf8"
        )
      ) as { latestRunRef?: string };
      assert.strictEqual(descriptor.latestRunRef, run.runRef);
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("deleting the last run falls back to a draft that still exists", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-delete-run-draft-fallback-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const fileManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "one" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Draft fallback",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await fileManager.createWorkingFile(
        "draft-fallback",
        [{ prompt: "one" }],
        workspace,
        "Draft fallback"
      );
      const run = await fileManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now() - 2_000
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        run.runRef,
        run.runDir,
        run.runId,
        Date.now() - 2_000
      );
      await history.finalizeRun(
        history.getHistoryFilePath(workflowKey, run.runRef),
        EXECUTION_STATES.COMPLETED,
        1
      );
      const draftPath = WorkflowPaths.draftFilePath(workspace, workflowKey);
      await fs.mkdir(path.dirname(draftPath), { recursive: true });
      await fs.copyFile(
        WorkflowPaths.runFilePath(workspace, workflowKey, run.runRef),
        draftPath
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run.runRef,
          },
        ],
      ]);
      const refreshed: unknown[] = [];
      internal.loadRunViewForClient = async (address: unknown) => {
        refreshed.push(address);
      };

      await orchestrator.deleteRunAtAddress(
        { workflowKey, runRef: run.runRef },
        () => undefined,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(refreshed, [
        { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      ]);
      assert.deepStrictEqual(await history.getRunsForWorkflow(workflowKey), []);
      await fs.access(draftPath);
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("loads the current most-recent run file for a first-time browser client", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    internal.viewerRegistry = new Map<string, string | null>();
    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.currentWorkspaceFolderPath = "C:\\dev\\ctrlyoke";
    internal.workspaceSessionManager = {
      getMostRecentWorkingFilePath: async () =>
        "C:\\dev\\ctrlyoke\\.ctrlyoke\\.runs\\recent-2026-07-20T10-30-00\\run-2026-07-20T10-31-00-000Z\\workflow.ctrlyoke.json",
    };

    let loaded: { filePath: string; clientId: string } | undefined;
    internal.loadWorkflowForClient = async (
      filePath: string,
      _send: (msg: unknown) => void,
      clientId: string
    ) => {
      loaded = { filePath, clientId };
    };
    internal.getWorkflowSummaries = () => [];

    const sent: unknown[] = [];
    await orchestrator.handleClientReady("browser:1", (msg) => sent.push(msg));

    assert.deepStrictEqual(loaded, {
      filePath:
        "C:\\dev\\ctrlyoke\\.ctrlyoke\\.runs\\recent-2026-07-20T10-30-00\\run-2026-07-20T10-31-00-000Z\\workflow.ctrlyoke.json",
      clientId: "browser:1",
    });
    assert.deepStrictEqual(sent, [
      { type: MESSAGE_TYPES.WORKFLOWS_LIST, workflows: [] },
    ]);
  });

  test("falls back to the panel's viewed workflow when no recent working file exists", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    internal.viewerRegistry = new Map<string, string | null>([
      [PANEL_CLIENT_ID, "panel-workflow-id"],
    ]);
    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.currentWorkspaceFolderPath = "C:\\dev\\ctrlyoke";
    internal.workspaceSessionManager = {
      getMostRecentWorkingFilePath: async () => undefined,
    };
    internal.getWorkflowSummaries = () => [];

    let replayed: { workflowId: string; clientId: string } | undefined;
    internal.replayWorkflowStateTo = async (
      workflowId: string,
      _send: (msg: unknown) => void,
      clientId: string
    ) => {
      replayed = { workflowId, clientId };
    };

    const sent: unknown[] = [];
    await orchestrator.handleClientReady("browser:2", (msg) => sent.push(msg));

    assert.deepStrictEqual(replayed, {
      workflowId: "panel-workflow-id",
      clientId: "browser:2",
    });
    assert.deepStrictEqual(sent, [
      { type: MESSAGE_TYPES.WORKFLOWS_LIST, workflows: [] },
    ]);
  });

  test("loads the addressed run view before replaying live output to a reconnecting client", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowId = "workflow-live";
    const workflowKey = "live-lineage" as never;
    const runRef = "run-2026-07-21T12-00-00-000Z" as never;
    const operations: string[] = [];

    internal.viewerRegistry = new Map<string, string | null>();
    internal.viewAddressRegistry = new Map();
    internal.instances = new Map([
      [
        workflowId,
        {
          getSummary: () => ({ workingFilePath: "C:\\workflow.json" }),
          getQueueState: () => ({ workflowKey, runRef }),
          replayFullStateTo: () => operations.push("session-restored"),
          replayOpenHeadlessControlTargets: () => {},
          replayPendingHeadlessApprovals: () => {},
        },
      ],
    ]);
    internal.retiredInstances = new Map();
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.getActiveTerminalWorkflowRefs = () => [];
    internal.loadRunViewForClient = async (
      address: unknown,
      _send: (message: unknown) => void,
      clientId: string,
      _requestId: string | undefined,
      _definitionRollback: unknown,
      _announceReplayBoundary: boolean,
      skipTerminalReplay: boolean
    ) => {
      assert.strictEqual(skipTerminalReplay, true);
      assert.strictEqual(
        internal.viewerRegistry.get(clientId),
        workflowId,
        "the client must be bound before addressed loading awaits"
      );
      assert.deepStrictEqual(address, {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      });
      operations.push("run-view");
    };

    await orchestrator.replayWorkflowStateTo(
      workflowId,
      () => undefined,
      "browser:reconnect",
      { skipTerminalReplay: true }
    );

    assert.deepStrictEqual(operations, ["run-view"]);
  });

  test("replays the live PTY sessions to a client connecting to a lineage-backed workflow", async () => {
    // Regression: the client is bound before the addressed load, so the
    // publisher's bind-change-keyed terminal replay never fired and a fresh
    // browser connect to a running workflow showed an empty terminal tab.
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowId = "workflow-live";
    const workflowKey = "live-lineage" as never;
    const runRef = "run-2026-07-21T12-00-00-000Z" as never;
    const operations: string[] = [];

    internal.viewerRegistry = new Map<string, string | null>();
    internal.viewAddressRegistry = new Map();
    internal.instances = new Map([
      [
        workflowId,
        {
          getSummary: () => ({ workingFilePath: "C:\\workflow.json" }),
          getQueueState: () => ({ workflowKey, runRef }),
          replayFullStateTo: () => operations.push("session-restored"),
          replayOpenHeadlessControlTargets: () => {},
          replayPendingHeadlessApprovals: () => {},
        },
      ],
    ]);
    internal.retiredInstances = new Map();
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.getActiveTerminalWorkflowRefs = () => [];
    internal.loadRunViewForClient = async (
      _address: unknown,
      _send: (message: unknown) => void,
      _clientId: string,
      _requestId: string | undefined,
      _definitionRollback: unknown,
      _announceReplayBoundary: boolean,
      skipTerminalReplay: boolean
    ) => {
      assert.strictEqual(
        skipTerminalReplay,
        true,
        "the caller owns the terminal replay"
      );
      operations.push("run-view");
    };
    internal.replayTerminalSessionsTo = (replayedId: string) => {
      operations.push(`terminals:${replayedId}`);
    };

    await orchestrator.replayWorkflowStateTo(
      workflowId,
      () => undefined,
      "browser:connect"
    );

    assert.deepStrictEqual(operations, ["run-view", `terminals:${workflowId}`]);
  });

  test("replayed shell TERMINAL_STARTED retains shellKind", () => {
    const orchestrator = createTestOrchestrator();
    const workflowId = "workflow-shell-replay";
    const manager = initPtyProcessManager(() => undefined);
    const session = new PtySession(
      "shell-session",
      workflowId,
      "interactive",
      -1,
      "shell",
      { cols: 80, rows: 24 } as any,
      undefined,
      undefined,
      undefined,
      "bash"
    );
    (manager as any).sessions.set(session.id, session);
    const sent: any[] = [];

    (orchestrator as any).replayTerminalSessionsTo(
      workflowId,
      (message: unknown) => sent.push(message),
      "browser:reconnect"
    );

    assert.strictEqual(sent[0].type, MESSAGE_TYPES.TERMINAL_STARTED);
    assert.strictEqual(sent[0].shellKind, "bash");
    // The replay closes with the live set, so a reconnecting client can end
    // any session whose TERMINAL_ENDED it missed.
    assert.deepStrictEqual(sent[sent.length - 1], {
      type: MESSAGE_TYPES.TERMINAL_OPEN_TABS,
      workflowId,
      sessionIds: ["shell-session"],
    });
  });

  test("loadRunSummariesForClient sends a request-correlated summary snapshot without binding a client view", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-summaries-")
    );
    try {
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      const workflowKey = "summaries-lineage" as never;
      const sent: Array<{ type?: string }> = [];
      let bindCalls = 0;
      let resolveCalls = 0;

      internal.currentWorkspaceFolderPath = workspace;
      internal.viewAddressRegistry = new Map();
      internal.viewMessageSinks = new Map();
      internal.resolveAddressFilePath = () => {
        resolveCalls += 1;
        return "";
      };
      internal.findExecutionRunRef = () => undefined;
      internal.lineageRepository = {
        readDescriptor: async () => ({
          revision: 4,
          lastModifiedAt: 1_753_000_000_000,
        }),
      };
      internal.runViewPublisher.bindClientToAddressedLineage = async () => {
        bindCalls += 1;
        return null;
      };

      await orchestrator.loadRunSummariesForClient(
        workflowKey,
        (message) => sent.push(message as { type?: string }),
        "run-summaries-request-1"
      );

      assert.strictEqual(sent.length, 1);
      assert.deepStrictEqual(sent[0], {
        type: MESSAGE_TYPES.RUN_SUMMARIES_LOADED,
        requestId: "run-summaries-request-1",
        workflowKey,
        descriptorRevision: 4,
        lastModifiedAt: 1_753_000_000_000,
        runSummaries: [],
        executionRunRef: undefined,
      });
      assert.strictEqual(
        bindCalls,
        0,
        "must not bind the client to the lineage — that would switch its view"
      );
      assert.strictEqual(
        resolveCalls,
        0,
        "must not load a working file for the lineage"
      );
      assert.strictEqual(internal.viewAddressRegistry.size, 0);
      assert.strictEqual(internal.viewMessageSinks.size, 0);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("a lineage bind uses only the addressed run-view sender", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowId = "workflow-live";
    const workflowKey = "live-lineage" as never;
    const runRef = "run-2026-07-21T12-00-00-000Z" as never;
    const operations: string[] = [];
    const sent: unknown[] = [];

    internal.viewerRegistry = new Map<string, string | null>();
    internal.viewAddressRegistry = new Map();
    internal.instances = new Map([
      [
        workflowId,
        {
          getSummary: () => ({ workingFilePath: "C:\\workflow.json" }),
          getQueueState: () => ({ workflowKey, runRef }),
          replayFullStateTo: () => {
            sent.push({ type: MESSAGE_TYPES.SESSION_RESTORED });
          },
          replayOpenHeadlessControlTargets: () => {},
          replayPendingHeadlessApprovals: () => {},
        },
      ],
    ]);
    internal.retiredInstances = new Map();
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.getActiveTerminalWorkflowRefs = () => [];
    internal.loadRunViewForClient = async () => {
      operations.push("run-view");
    };
    await orchestrator.replayWorkflowStateTo(
      workflowId,
      (msg) => sent.push(msg),
      "browser:reconnect",
      { skipTerminalReplay: true }
    );

    assert.deepStrictEqual(operations, ["run-view"]);
    assert.ok(
      !sent.some((msg) => {
        const type = (msg as { type?: string }).type;
        return (
          type === MESSAGE_TYPES.SESSION_RESTORED ||
          type === MESSAGE_TYPES.OUTPUT_HISTORY_LOADED ||
          type === MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY
        );
      }),
      "the addressed run-view path owns the lineage snapshot and identity"
    );
  });
});

suite("WorkflowOrchestrator draft mutation preparation", () => {
  async function createDraftMutationFixture(workspace: string) {
    const manager = new WorkingFileManager({
      getWorkingFilePath: () => undefined,
      getSteps: () => [{ prompt: "draft mutation" }],
      getCurrentIndex: () => 0,
      getStatus: () => EXECUTION_STATES.IDLE,
      getDefinitionRevision: () => 1,
      setDefinitionRevision: () => undefined,
      getWorkflowName: () => "Draft mutation",
      mergeDiskSteps: () => [],
      emitStateChange: () => undefined,
      getFinalStepRuntime: () => undefined,
      updateWorkflowProperty: () => undefined,
    });
    const { workflowKey } = await manager.createWorkingFile(
      "draft-mutation",
      [{ prompt: "draft mutation" }],
      workspace,
      "Draft mutation"
    );
    const repository = new WorkflowLineageRepository();
    const descriptor = await repository.readDescriptor(workspace, workflowKey);
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.currentWorkspaceFolderPath = workspace;
    internal.lineageRepository = repository;
    internal.viewAddressRegistry = new Map([
      ["client-a", { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }],
    ]);
    internal.getInstanceForClient = () => ({
      expectDefinitionRevision: () => undefined,
    });
    return { descriptor, internal, orchestrator, repository, workflowKey };
  }

  test("checks the descriptor revision before reading a missing draft", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-mutation-stale-descriptor-")
    );
    try {
      const { descriptor, internal, orchestrator, workflowKey } =
        await createDraftMutationFixture(workspace);
      internal.lineageRepository = {
        readDescriptor: async () => ({
          ...descriptor,
          revision: descriptor.revision + 1,
        }),
      };
      await fs.rm(WorkflowPaths.draftFilePath(workspace, workflowKey));

      await assert.rejects(
        orchestrator.prepareDefinitionMutation(
          {
            address: {
              workflowKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
            },
            expectedDefinitionRevision: 1,
            expectedDescriptorRevision: descriptor.revision,
          },
          "client-a"
        ),
        new RegExp(
          `Descriptor revision conflict: expected ${descriptor.revision}, found ${descriptor.revision + 1}`
        )
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("rejects a stale draft definition revision", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-mutation-stale-definition-")
    );
    try {
      const { descriptor, orchestrator, workflowKey } =
        await createDraftMutationFixture(workspace);

      await assert.rejects(
        orchestrator.prepareDefinitionMutation(
          {
            address: {
              workflowKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
            },
            expectedDefinitionRevision: 2,
            expectedDescriptorRevision: descriptor.revision,
          },
          "client-a"
        ),
        /Definition revision conflict: expected 2, found 1/
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("reconciles a client's own addressed definition revision before the deep guard", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-ledger-orchestrator-")
    );
    try {
      const workflowKey =
        "ledger-workflow" as import("../../types/CtrlYokeTypes").WorkflowKey;
      const runRef = "run-1" as import("../../types/CtrlYokeTypes").RunRef;
      const address = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      } as const;
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      let primedRevision: number | undefined;
      internal.currentWorkspaceFolderPath = workspace;
      internal.viewerRegistry = new Map([["client-a", "ledger-instance"]]);
      internal.viewAddressRegistry = new Map([["client-a", address]]);
      internal.viewMessageSinks = new Map();
      internal.instances = new Map([
        [
          "ledger-instance",
          {
            getQueueState: () => ({
              workflowKey,
              runRef,
              status: EXECUTION_STATES.RUNNING,
              definitionRevision: 4,
            }),
            getExecutionRunRef: () => runRef,
            ownsRunnerLock: () => true,
            expectDefinitionRevision: (revision: number) => {
              primedRevision = revision;
            },
          },
        ],
      ]);
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.definitionAuthorLedger.recordDefinition(address, "client-a", 4);

      const mutation = {
        address,
        expectedDefinitionRevision: 3,
        expectedDescriptorRevision: 1,
      };
      await orchestrator.prepareDefinitionMutation(mutation, "client-a");

      assert.strictEqual(mutation.expectedDefinitionRevision, 4);
      assert.strictEqual(primedRevision, 4);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("validates a promoted run's edit in place, primes the live instance's revision guard, and never forks a draft", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-edit-")
    );
    try {
      const sourceManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "source", _runtime: { startedAt: 1 } }],
        getCurrentIndex: () => 1,
        getStatus: () => EXECUTION_STATES.COMPLETED,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Source",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await sourceManager.createWorkingFile(
        "source",
        [{ prompt: "source", _runtime: { startedAt: 1 } }],
        workspace,
        "Source"
      );
      const promoted = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const sourceBefore = await fs.readFile(promoted.workingFilePath, "utf8");
      const repository = new WorkflowLineageRepository();
      const descriptor = await repository.readDescriptor(
        workspace,
        workflowKey
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = repository;
      internal.viewerRegistry = new Map([
        ["client-a", "source-instance"],
        ["client-b", "execution-instance"],
      ]);
      internal.viewAddressRegistry = new Map([
        [
          "client-a",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
        [
          "client-b",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      let primedRevision: number | undefined;
      internal.instances = new Map([
        [
          "execution-instance",
          {
            getQueueState: () => ({ workflowKey, runRef: promoted.runRef }),
            getExecutionRunRef: () => promoted.runRef,
            ownsRunnerLock: () => false,
            expectDefinitionRevision: (revision: number) => {
              primedRevision = revision;
            },
          },
        ],
      ]);
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.loadFreshInstanceAndReplay = async () => {
        throw new Error("An idle run edit must not fork a draft");
      };

      await orchestrator.prepareDefinitionMutation(
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        },
        "client-a"
      );

      assert.strictEqual(primedRevision, 1);
      assert.deepStrictEqual(orchestrator.getViewAddress("client-a"), {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: promoted.runRef,
      });
      assert.deepStrictEqual(orchestrator.getViewAddress("client-b"), {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: promoted.runRef,
      });
      assert.strictEqual(
        await fs.readFile(promoted.workingFilePath, "utf8"),
        sourceBefore
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("keeps workflow property edits on the actively executing run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-properties-")
    );
    try {
      const sourceManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "source" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.RUNNING,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Source",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await sourceManager.createWorkingFile(
        "source",
        [{ prompt: "source" }],
        workspace,
        "Source"
      );
      const promoted = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const repository = new WorkflowLineageRepository();
      const descriptor = await repository.readDescriptor(
        workspace,
        workflowKey
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      let expectedRevision: number | undefined;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = repository;
      internal.viewerRegistry = new Map([["client-a", "execution-instance"]]);
      internal.viewAddressRegistry = new Map([
        [
          "client-a",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.instances = new Map([
        [
          "execution-instance",
          {
            getQueueState: () => ({
              workflowKey,
              runRef: promoted.runRef,
              status: EXECUTION_STATES.RUNNING,
              definitionRevision: 1,
            }),
            getExecutionRunRef: () => promoted.runRef,
            ownsRunnerLock: () => true,
            expectDefinitionRevision: (revision: number) => {
              expectedRevision = revision;
            },
          },
        ],
      ]);
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.loadFreshInstanceAndReplay = () => {
        throw new Error("An executing run must not fork a draft for settings");
      };

      await orchestrator.prepareWorkflowPropertiesMutation(
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        },
        "client-a"
      );

      assert.strictEqual(expectedRevision, 1);
      assert.deepStrictEqual(orchestrator.getViewAddress("client-a"), {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: promoted.runRef,
      });
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("keeps completed-run property edits on the resident instance while its reusable PTY retains the lock", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-retained-run-properties-")
    );
    const ownerToken = WorkflowLockManager.generateOwnerToken();
    let workflowKey:
      import("../../types/CtrlYokeTypes").WorkflowKey | undefined;
    try {
      const sourceManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "source" }],
        getCurrentIndex: () => 1,
        getStatus: () => EXECUTION_STATES.COMPLETED,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Source",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const created = await sourceManager.createWorkingFile(
        "source",
        [{ prompt: "source" }],
        workspace,
        "Source"
      );
      workflowKey = created.workflowKey;
      const promoted = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const repository = new WorkflowLineageRepository();
      const descriptor = await repository.readDescriptor(
        workspace,
        workflowKey
      );
      await WorkflowLockManager.acquireLock(workspace, workflowKey, {
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef: promoted.runRef,
        runner: RUNNER_IDS.VSCODE,
        pid: process.pid,
        ownerToken,
        hostInstanceId: "retained-host",
        executionInstanceId: "retained-instance",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
      });

      let primedRevision: number | undefined;
      const retained = {
        id: "retained-instance",
        getQueueState: () => ({
          workflowKey,
          runRef: promoted.runRef,
          status: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
        }),
        getExecutionRunRef: () => promoted.runRef,
        ownsRunnerLock: () => true,
        expectDefinitionRevision: (revision: number) => {
          primedRevision = revision;
        },
      };
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = repository;
      internal.viewerRegistry = new Map([["client-a", retained.id]]);
      internal.viewAddressRegistry = new Map([
        [
          "client-a",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.instances = new Map();
      internal.retiredInstances = new Map([[retained.id, retained]]);
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();

      await orchestrator.prepareWorkflowPropertiesMutation(
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        },
        "client-a"
      );

      assert.strictEqual(primedRevision, 1);
    } finally {
      if (workflowKey) {
        await WorkflowLockManager.releaseLock(
          workspace,
          workflowKey,
          ownerToken
        );
      }
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowOrchestrator run-addressed step edits", () => {
  test("changes completed step colors in place at index 0 and nonzero indexes", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-color-edit-")
    );
    try {
      const runtime = [
        { startedAt: 1, completedAt: 2 },
        { startedAt: 3, completedAt: 4 },
      ];
      const steps = [
        { prompt: "first", color: "#111111", _runtime: runtime[0] },
        { prompt: "second", color: "#222222", _runtime: runtime[1] },
      ];
      const sourceManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => steps,
        getCurrentIndex: () => steps.length,
        getStatus: () => EXECUTION_STATES.COMPLETED,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Color edit",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await sourceManager.createWorkingFile(
        "color-edit",
        steps,
        workspace,
        "Color edit"
      );
      const promoted = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const repository = new WorkflowLineageRepository();
      const descriptor = await repository.readDescriptor(
        workspace,
        workflowKey
      );
      const messages: unknown[] = [];
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = repository;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          "client-a",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map([
        ["client-a", (message: unknown) => messages.push(message)],
      ]);

      let expectedDefinitionRevision = 1;
      for (const [index, expectedRuntime, color] of [
        [0, runtime[0], "#abcdef"],
        [1, runtime[1], "#fedcba"],
      ] as const) {
        await orchestrator.updateStepColorInQueue(
          {
            address: {
              workflowKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
              runRef: promoted.runRef,
            },
            expectedDefinitionRevision,
            expectedDescriptorRevision: descriptor.revision,
          },
          [index],
          color,
          "client-a"
        );

        const written = JSON.parse(
          await fs.readFile(promoted.workingFilePath, "utf8")
        );
        assert.strictEqual(written.steps[index].color, color);
        assert.deepStrictEqual(written.steps[index]._runtime, {
          ...expectedRuntime,
          stepId: written.steps[index]._runtime.stepId,
        });
        assert.strictEqual(written._runtime?.pendingRewind, undefined);
        const pendingRewindExists = await fs
          .access(
            WorkflowPaths.pendingRewindBaseFilePath(
              workspace,
              workflowKey,
              promoted.runRef
            )
          )
          .then(() => true)
          .catch(() => false);
        assert.strictEqual(pendingRewindExists, false);
        expectedDefinitionRevision = written.definitionRevision;
      }

      assert.ok(
        messages.some(
          (message) =>
            (message as { type?: string }).type ===
            MESSAGE_TYPES.STEP_COLOR_UPDATED
        )
      );
      assert.ok(
        messages.every(
          (message) =>
            (message as { type?: string }).type !==
            MESSAGE_TYPES.RUN_VIEW_LOADED
        )
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("edits an idle run's steps directly on disk when no live instance owns it, without creating a draft", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-static-edit-")
    );
    try {
      const sourceManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "keep" }, { prompt: "delete-me" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Source",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await sourceManager.createWorkingFile(
        "source",
        [{ prompt: "keep" }, { prompt: "delete-me" }],
        workspace,
        "Source"
      );
      const promoted = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const repository = new WorkflowLineageRepository();
      const descriptor = await repository.readDescriptor(
        workspace,
        workflowKey
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = repository;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          "client-a",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map([["client-a", () => undefined]]);

      await orchestrator.deletePromptFromQueue(
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        },
        [1],
        "client-a"
      );

      const written = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf8")
      );
      assert.strictEqual(written.steps.length, 1);
      assert.strictEqual(written.steps[0].prompt, "keep");
      assert.strictEqual(written.definitionRevision, 2);

      const draftExists = await fs
        .access(WorkflowPaths.draftFilePath(workspace, workflowKey))
        .then(() => true)
        .catch(() => false);
      assert.strictEqual(draftExists, false);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("reconciles a retired instance with a run another process advanced before editing through it", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-stale-retired-")
    );
    try {
      const queue = new PromptQueue();
      const initialSteps: PromptStep[] = [
        { prompt: "s0" },
        { prompt: "s1" },
        { prompt: "s2" },
      ];
      const draftPath = await queue.createWorkingFile(
        "stale-retired",
        initialSteps,
        workspace
      );
      queue.loadPrompts({ steps: initialSteps }, draftPath);
      const promotion = await queue.promoteToNewRun(workspace, 100);
      assert.ok(promotion);
      const workflowKey = queue.getState().workflowKey!;
      const readRunFile = async () =>
        fs.readFile(promotion.workingFilePath, "utf8");
      const finishRun = async (
        prompts: string[],
        definitionRevision: number,
        costUsd: number
      ) => {
        const file = JSON.parse(await readRunFile()) as WorkingFile;
        const finished = {
          ...file,
          definitionRevision,
          steps: prompts.map((prompt, index) => ({
            ...(file.steps?.[index] ?? {}),
            prompt,
            _runtime: {
              ...file.steps?.[index]?._runtime,
              startedAt: 1_000 + index,
              completedAt: 2_000 + index,
              terminalStatus: PROMPT_TERMINAL_STATUS.COMPLETED,
            },
          })),
          _runtime: {
            ...file._runtime,
            currentIndex: prompts.length,
            executionState: EXECUTION_STATES.COMPLETED,
            tokenTotals: { attemptCount: prompts.length, costUsd },
          },
        } as WorkingFile;
        await writeTrustedRunFile(promotion.workingFilePath, finished);
      };

      // This process ran the first three steps and retired the instance...
      const ownRevision = queue.getState().definitionRevision;
      await finishRun(["s0", "s1", "s2"], ownRevision, 1.37);
      await queue.resyncFromDisk();
      assert.strictEqual(queue.getState().currentIndex, 3);
      // ...then another process sharing the state home appended and ran two.
      await finishRun(["s0", "s1", "s2", "s3", "s4"], ownRevision + 2, 2.28);
      const advanced = await readRunFile();

      const retired = {
        id: "instance-retired",
        getQueueState: () => queue.getState(),
        getExecutionRunRef: () => undefined,
        ownsRunnerLock: () => false,
        resyncWorkingFileFromDisk: () => queue.resyncFromDisk(),
        reorderPendingPrompts: (order: number[]) =>
          queue.reorderPendingPrompts(order),
      };
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = new WorkflowLineageRepository();
      internal.instances = new Map();
      internal.retiredInstances = new Map([["instance-retired", retired]]);
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          "client-a",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promotion.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      const descriptor = await internal.lineageRepository.readDescriptor(
        workspace,
        workflowKey
      );

      // The stale cache would treat steps 4 and 5 as pending and accept this
      // reorder, writing `currentIndex: 3` and three steps' totals back.
      await assert.rejects(() =>
        orchestrator.reorderPendingPrompts(
          {
            address: {
              workflowKey,
              kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
              runRef: promotion.runRef,
            },
            expectedDefinitionRevision: ownRevision + 2,
            expectedDescriptorRevision: descriptor.revision,
          },
          [1, 0],
          "client-a"
        )
      );

      assert.strictEqual(await readRunFile(), advanced);
      assert.strictEqual(queue.getState().currentIndex, 5);
      assert.strictEqual(queue.getState().steps.length, 5);
      assert.strictEqual(queue.getState().tokenTotals?.costUsd, 2.28);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("routes to the run's own live instance, not the client's unrelated bound instance", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-live-edit-")
    );
    try {
      const wf1 =
        "wf-1" as unknown as import("../../types/CtrlYokeTypes").WorkflowKey;
      const run1 =
        "run-1" as unknown as import("../../types/CtrlYokeTypes").RunRef;
      const wf2 =
        "wf-2" as unknown as import("../../types/CtrlYokeTypes").WorkflowKey;
      const run2 =
        "run-2" as unknown as import("../../types/CtrlYokeTypes").RunRef;

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.viewerRegistry = new Map([["client-a", "unrelated-instance"]]);
      internal.viewAddressRegistry = new Map([
        [
          "client-a",
          {
            workflowKey: wf1,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run1,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map();

      const deletedFrom: string[] = [];
      const runOwningInstance = {
        getQueueState: () => ({ workflowKey: wf1, runRef: run1 }),
        ownsRunnerLock: () => false,
        resyncWorkingFileFromDisk: async () => undefined,
        deletePromptFromQueue: async () => {
          deletedFrom.push("run-owning-instance");
        },
      };
      const unrelatedInstance = {
        getQueueState: () => ({ workflowKey: wf2, runRef: run2 }),
        deletePromptFromQueue: async () => {
          deletedFrom.push("unrelated-instance");
        },
      };
      internal.instances = new Map([
        ["run-owning-instance", runOwningInstance],
        ["unrelated-instance", unrelatedInstance],
      ]);
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();

      await orchestrator.deletePromptFromQueue(
        {
          address: {
            workflowKey: wf1,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run1,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: 1,
        },
        [0],
        "client-a"
      );

      assert.deepStrictEqual(deletedFrom, ["run-owning-instance"]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowInstanceRegistry promoteInstanceToLive", () => {
  // Regression: a multi-step run that briefly hits a terminal state gets retired
  // (moved to retiredInstances), then re-registered as RUNNING on the next step.
  // The re-registration must remove the retired copy so the instance is never in
  // both maps — otherwise the still-running workflow looks "retired" to
  // setViewedWorkflowId/unregisterClient, which can dispose it mid-run.
  test("removes the retired copy when an instance is promoted back to live", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    const instance = { id: "wf-1" };
    internal.instances = new Map<string, any>();
    internal.retiredInstances = new Map<string, any>([["wf-1", instance]]);

    const wasRetired =
      internal.workflowInstanceRegistry.promoteInstanceToLive(instance);

    assert.strictEqual(wasRetired, true);
    assert.strictEqual(internal.instances.get("wf-1"), instance);
    assert.strictEqual(
      internal.retiredInstances.has("wf-1"),
      false,
      "instance must not remain in retiredInstances after promotion"
    );
  });

  test("reports no stale entry when promoting a never-retired instance", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    const instance = { id: "wf-2" };
    internal.instances = new Map<string, any>();
    internal.retiredInstances = new Map<string, any>();

    const wasRetired =
      internal.workflowInstanceRegistry.promoteInstanceToLive(instance);

    assert.strictEqual(wasRetired, false);
    assert.strictEqual(internal.instances.get("wf-2"), instance);
  });
});

suite("WorkflowOrchestrator loadWorkflowForClient path matching", () => {
  // Regression: navigation routes are forward-slash normalized, but instance
  // summaries carry native paths (backslashes on Windows). A LOAD_WORKFLOW for
  // a running workflow must resolve to its live instance instead of building a
  // fresh instance from disk (which restores as STOPPED).
  test("matches a live instance whose working file path uses native separators", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    const nativePath =
      "c:\\dev\\ctrlyoke\\.ctrlyoke\\.runs\\wf\\run-2026-01-01T00-00-00-000Z\\workflow.ctrlyoke.json";
    const routePath =
      "c:/dev/ctrlyoke/.ctrlyoke/.runs/wf/run-2026-01-01T00-00-00-000Z/workflow.ctrlyoke.json";

    const liveInstance = {
      id: "live-1",
      getSummary: () => ({ workingFilePath: nativePath }),
    };

    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.instances = new Map<string, any>([["live-1", liveInstance]]);
    internal.retiredInstances = new Map<string, any>();
    internal.ensureExternalRunWatchSession = async () => false;
    // liveInstance is a minimal double (id + getSummary only) predating the
    // workflow external-roots approval flow, and setViewedWorkflowId below is
    // stubbed rather than real, so the registry-backed resolution behind
    // approvePendingWorkflowExternalRootsForClient has nothing to resolve
    // against. Stub it out the same way the "checks workflow roots when
    // reloading a retired active working file" fixture does — this test is
    // only about path-matching, not roots approval.
    internal.approvePendingWorkflowExternalRootsForClient = async () => [];

    let viewed: { clientId: string; workflowId: string } | undefined;
    internal.setViewedWorkflowId = (clientId: string, workflowId: string) => {
      viewed = { clientId, workflowId };
    };

    let freshLoaded = false;
    internal.loadFreshInstanceAndReplay = async () => {
      freshLoaded = true;
    };

    let replayedId: string | undefined;
    internal.replayWorkflowStateTo = async (workflowId: string) => {
      replayedId = workflowId;
    };

    await orchestrator.loadWorkflowForClient(
      routePath,
      () => {},
      PANEL_CLIENT_ID
    );

    assert.strictEqual(freshLoaded, false, "must not build a fresh instance");
    assert.deepStrictEqual(viewed, {
      clientId: PANEL_CLIENT_ID,
      workflowId: "live-1",
    });
    assert.strictEqual(replayedId, "live-1");
  });
});

suite("WorkflowOrchestrator addressed write revision publishing", () => {
  // The client echoes `definitionRevision` on its next mutation *and* on every
  // run-start action, so it is unusable until the write's new revision reaches
  // it. Sequencing that behind `invalidateRunViews` made the wait as long as a
  // lineage-wide summary scan (over four seconds on a large history), and a
  // Continue pressed inside that window was rejected as a revision conflict
  // and only worked on a second press.
  test("publishes a run-addressed write's revisions to viewers before its snapshot invalidation", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-write-revisions-")
    );
    try {
      const sourceAccess = {
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "prefix" }, { prompt: "suffix" }],
        getCurrentIndex: () => 2,
        getStatus: () => EXECUTION_STATES.ERROR,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Published",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      };
      const sourceManager = new WorkingFileManager(sourceAccess);
      const { workflowKey } = await sourceManager.createWorkingFile(
        "published",
        sourceAccess.getSteps(),
        workspace,
        "Published"
      );
      const run = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const address = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: run.runRef,
      };

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.lineageRepository = new WorkflowLineageRepository();
      internal.viewAddressRegistry = new Map([
        [PANEL_CLIENT_ID, address],
        ["browser:watcher", address],
      ]);
      const operations: string[] = [];
      const identities: unknown[] = [];
      const recordIdentity = (clientId: string) => (message: unknown) => {
        operations.push(`identity:${clientId}`);
        identities.push(message);
      };
      internal.viewMessageSinks = new Map([
        [PANEL_CLIENT_ID, recordIdentity(PANEL_CLIENT_ID)],
        ["browser:watcher", recordIdentity("browser:watcher")],
      ]);
      internal.invalidateRunViews = async () => {
        operations.push("snapshot");
      };

      await orchestrator.updateFinalStepInQueue(
        {
          address,
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: 1,
        } as never,
        { prompt: "wrap up" } as never,
        undefined,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(operations, [
        `identity:${PANEL_CLIENT_ID}`,
        "identity:browser:watcher",
        "snapshot",
      ]);
      // Every viewer of the written address is armed, not just the actor: the
      // revision a write supersedes is per-address, not per-client.
      for (const identity of identities) {
        assert.deepStrictEqual(
          (identity as { type: string; definitionRevision: number }).type,
          MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY
        );
        assert.strictEqual(
          (identity as { definitionRevision: number }).definitionRevision,
          2
        );
      }
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  // Setting a start position is the most common prelude to pressing Continue,
  // and `RunLifecycleService.validateExplicitContinuationTarget` checks both
  // revisions the rewind just moved.
  test("publishes a rewind's revisions before its snapshot invalidation", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-rewind-revisions-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const sourceAccess = {
        getWorkingFilePath: () => undefined,
        getSteps: () => [
          { prompt: "prefix", _runtime: { startedAt: 1, completedAt: 2 } },
          { prompt: "suffix", _runtime: { startedAt: 3, completedAt: 4 } },
        ],
        getCurrentIndex: () => 2,
        getStatus: () => EXECUTION_STATES.ERROR,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Rewound",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      };
      const sourceManager = new WorkingFileManager(sourceAccess);
      const { workflowKey } = await sourceManager.createWorkingFile(
        "rewound",
        sourceAccess.getSteps(),
        workspace,
        "Rewound"
      );
      const run = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        run.runRef,
        run.runDir,
        run.runId,
        Date.now()
      );
      const address = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: run.runRef,
      };

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.lineageRepository = new WorkflowLineageRepository();
      internal.viewAddressRegistry = new Map([[PANEL_CLIENT_ID, address]]);
      const operations: string[] = [];
      const identities: Array<{ definitionRevision: number }> = [];
      internal.viewMessageSinks = new Map([
        [
          PANEL_CLIENT_ID,
          (message: { definitionRevision: number }) => {
            operations.push("identity");
            identities.push(message);
          },
        ],
      ]);
      internal.invalidateRunViews = async () => {
        operations.push("snapshot");
      };

      const result = await orchestrator.setStartPositionAtRun(
        { workflowKey, runRef: run.runRef },
        1,
        1,
        await new WorkflowLineageRepository()
          .readDescriptor(workspace, workflowKey)
          .then((descriptor) => descriptor.revision),
        PANEL_CLIENT_ID
      );

      assert.strictEqual(result.kind, "rewind");
      assert.deepStrictEqual(operations, ["identity", "snapshot"]);
      assert.strictEqual(
        identities[0]?.definitionRevision,
        result.definitionRevision
      );
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowOrchestrator addressed start position", () => {
  test("seeding at index 0 moves the initiating client onto the fork and reports the descriptor's real revision", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-addressed-seed-")
    );
    try {
      const sourceAccess = {
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "prefix" }, { prompt: "suffix" }],
        getCurrentIndex: () => 2,
        getStatus: () => EXECUTION_STATES.ERROR,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Seeded",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      };
      const sourceManager = new WorkingFileManager(sourceAccess);
      const { workflowKey } = await sourceManager.createWorkingFile(
        "seeded",
        sourceAccess.getSteps(),
        workspace,
        "Seeded"
      );
      const source = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const lineageRepository = new WorkflowLineageRepository();
      const before = await lineageRepository.readDescriptor(
        workspace,
        workflowKey
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: source.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map([[PANEL_CLIENT_ID, () => undefined]]);
      internal.lineageRepository = lineageRepository;
      const loaded: Array<{ address: any; clientId: string }> = [];
      internal.loadRunViewForClient = async (
        address: any,
        _send: unknown,
        clientId: string
      ) => {
        loaded.push({ address, clientId });
        internal.viewAddressRegistry.set(clientId, address);
      };
      const invalidated: Array<[string, string]> = [];
      internal.invalidateRunViews = async (key: string, runRef: string) => {
        invalidated.push([key, runRef]);
      };

      const result = await orchestrator.setStartPositionAtRun(
        { workflowKey, runRef: source.runRef },
        0,
        1,
        before.revision,
        PANEL_CLIENT_ID
      );

      assert.strictEqual(result.kind, "seeded");
      if (result.kind !== "seeded") return;

      // The regression: the seed advances the descriptor revision, and the
      // client was left echoing the pre-seed pair — so a second Set Start
      // Position failed with "Descriptor revision conflict".
      const after = await lineageRepository.readDescriptor(
        workspace,
        workflowKey
      );
      assert.strictEqual(result.descriptorRevision, after.revision);
      assert.strictEqual(result.definitionRevision, 1);
      assert.notStrictEqual(result.runRef, source.runRef);

      assert.deepStrictEqual(loaded, [
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: result.runRef,
          },
          clientId: PANEL_CLIENT_ID,
        },
      ]);
      assert.deepStrictEqual(
        internal.viewAddressRegistry.get(PANEL_CLIENT_ID),
        {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: result.runRef,
        }
      );
      // Clients left on the source run hold the same superseded revision.
      assert.deepStrictEqual(invalidated, [[workflowKey, source.runRef]]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("rewinds an explicit historical run without touching the descriptor's latest run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-addressed-rewind-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const sourceAccess = {
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "prefix" }, { prompt: "suffix" }],
        getCurrentIndex: () => 2,
        getStatus: () => EXECUTION_STATES.COMPLETED,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Addressed",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      };
      const sourceManager = new WorkingFileManager(sourceAccess);
      const { workflowKey } = await sourceManager.createWorkingFile(
        "addressed",
        sourceAccess.getSteps(),
        workspace,
        "Addressed"
      );
      const historical = await sourceManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        historical.runRef,
        historical.runDir,
        historical.runId,
        Date.now()
      );
      const latest = await WorkingFileManager.seedNewRun(
        workspace,
        workflowKey,
        historical.runRef
      );
      const latestBefore = await fs.readFile(latest.workingFilePath, "utf8");

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: historical.runRef,
          },
        ],
        [
          "browser:rewind",
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: historical.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map([
        [PANEL_CLIENT_ID, () => undefined],
        ["browser:rewind", () => undefined],
      ]);
      internal.lineageRepository = new WorkflowLineageRepository();

      const result = await orchestrator.setStartPositionAtRun(
        { workflowKey, runRef: historical.runRef },
        1,
        1,
        3,
        PANEL_CLIENT_ID
      );

      assert.strictEqual(result.kind, "rewind");
      assert.strictEqual(
        await fs.readFile(latest.workingFilePath, "utf8"),
        latestBefore
      );
      const rewound = JSON.parse(
        await fs.readFile(historical.workingFilePath, "utf8")
      );
      assert.strictEqual(rewound._runtime.pendingRewind.fromStepIndex, 1);
      assert.ok(rewound.steps[1]._runtime?.stepId);
      assert.strictEqual(
        Object.keys(rewound.steps[1]._runtime ?? {}).length,
        1
      );
      const events = (
        await fs.readFile(path.join(historical.runDir, "events.jsonl"), "utf8")
      )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepStrictEqual(events[0].payload.definition.rewindBoundary, 1);
      assert.strictEqual(events[0].payload.definitionRevision, 2);
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("editing a completed suffix rewinds before editing and discard restores the completed head", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-completed-edit-rewind-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const completedSteps = [
        {
          prompt: "completed prefix",
          _runtime: { startedAt: 1, completedAt: 2 },
        },
        {
          prompt: "completed suffix",
          _runtime: { startedAt: 3, completedAt: 4 },
        },
      ];
      const draftManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => completedSteps,
        getCurrentIndex: () => completedSteps.length,
        getStatus: () => EXECUTION_STATES.COMPLETED,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Completed edit",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await draftManager.createWorkingFile(
        "completed-edit",
        completedSteps,
        workspace,
        "Completed edit"
      );
      const promoted = await draftManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        promoted.runRef,
        promoted.runDir,
        promoted.runId,
        Date.now()
      );
      const descriptorBefore =
        await new WorkflowLineageRepository().readDescriptor(
          workspace,
          workflowKey
        );
      const completedHead = await fs.readFile(promoted.workingFilePath);

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      internal.lineageRepository = new WorkflowLineageRepository();

      await orchestrator.updateCompletedPromptInQueue(
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptorBefore.revision,
        },
        1,
        "edited suffix",
        {},
        undefined,
        undefined,
        PANEL_CLIENT_ID
      );

      const edited = JSON.parse(
        await fs.readFile(promoted.workingFilePath, "utf8")
      );
      const descriptorAfter =
        await new WorkflowLineageRepository().readDescriptor(
          workspace,
          workflowKey
        );
      assert.strictEqual(edited.definitionRevision, 3);
      // Only the rewind (beginPendingRewind) bumps the descriptor — the
      // subsequent step edit is an ordinary run-content write and no longer
      // touches it.
      assert.strictEqual(
        descriptorAfter.revision,
        descriptorBefore.revision + 1
      );
      assert.strictEqual(edited._runtime.pendingRewind.fromStepIndex, 1);
      assert.strictEqual(edited._runtime.currentIndex, 1);
      assert.ok(edited.steps[0]._runtime?.completedAt);
      assert.strictEqual(edited.steps[1].prompt, "edited suffix");
      assert.ok(edited.steps[1]._runtime?.stepId);
      assert.strictEqual(Object.keys(edited.steps[1]._runtime ?? {}).length, 1);
      assert.deepStrictEqual(
        await fs.readFile(
          WorkflowPaths.pendingRewindBaseFilePath(
            workspace,
            workflowKey,
            promoted.runRef
          )
        ),
        completedHead,
        "Discard must retain the exact pre-edit completed definition"
      );

      const discarded = await WorkingFileManager.discardPendingRewind(
        workspace,
        workflowKey,
        promoted.runRef,
        edited.definitionRevision,
        descriptorAfter.revision,
        true
      );
      assert.strictEqual(discarded.discarded, true);
      assert.deepStrictEqual(
        await fs.readFile(promoted.workingFilePath),
        completedHead
      );
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("editing a completed first step edits a new unstarted run and leaves the completed run untouched", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-completed-edit-first-step-")
    );
    let history: OutputHistoryManager | undefined;
    try {
      const completedSteps = [
        {
          prompt: "completed prefix",
          _runtime: { startedAt: 1, completedAt: 2 },
        },
        {
          prompt: "completed suffix",
          _runtime: { startedAt: 3, completedAt: 4 },
        },
      ];
      const draftManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => completedSteps,
        getCurrentIndex: () => completedSteps.length,
        getStatus: () => EXECUTION_STATES.COMPLETED,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Completed edit",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await draftManager.createWorkingFile(
        "completed-edit-first",
        completedSteps,
        workspace,
        "Completed edit"
      );
      const promoted = await draftManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      history = new OutputHistoryManager(workspace);
      await history.initializeRunAt(
        workflowKey,
        promoted.runRef,
        promoted.runDir,
        promoted.runId,
        Date.now()
      );
      const descriptorBefore =
        await new WorkflowLineageRepository().readDescriptor(
          workspace,
          workflowKey
        );
      const completedHead = await fs.readFile(promoted.workingFilePath);

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      internal.lineageRepository = new WorkflowLineageRepository();

      const written = await orchestrator.updateCompletedPromptInQueue(
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptorBefore.revision,
        },
        0,
        "edited first step",
        {},
        undefined,
        undefined,
        PANEL_CLIENT_ID
      );

      assert.ok(written.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN);
      assert.notStrictEqual(written.runRef, promoted.runRef);
      assert.deepStrictEqual(
        orchestrator.getViewAddress(PANEL_CLIENT_ID),
        written,
        "the editing client is moved to the new run"
      );
      assert.deepStrictEqual(
        await fs.readFile(promoted.workingFilePath),
        completedHead
      );
      const edited = JSON.parse(
        await fs.readFile(
          WorkflowPaths.runFilePath(workspace, workflowKey, written.runRef),
          "utf8"
        )
      );
      assert.deepStrictEqual(
        edited.steps.map((step: { prompt: string }) => step.prompt),
        ["edited first step", "completed suffix"]
      );
      assert.ok(
        edited.steps.every(
          (step: { _runtime?: { startedAt?: number } }) =>
            step._runtime?.startedAt === undefined
        )
      );
      assert.strictEqual(edited._runtime.currentIndex, 0);
      assert.strictEqual(edited._runtime.executionState, EXECUTION_STATES.IDLE);
      assert.strictEqual(edited._runtime.pendingRewind, undefined);
    } finally {
      await history?.flushPendingIndexRefresh();
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("a refused presets patch on a completed-step edit leaves the run unrewound", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-completed-edit-patch-refused-")
    );
    try {
      const completedSteps = [
        {
          prompt: "completed prefix",
          _runtime: { startedAt: 1, completedAt: 2 },
        },
        {
          prompt: "completed suffix",
          _runtime: { startedAt: 3, completedAt: 4 },
        },
      ];
      const draftManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => completedSteps,
        getCurrentIndex: () => completedSteps.length,
        getStatus: () => EXECUTION_STATES.COMPLETED,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Completed edit",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await draftManager.createWorkingFile(
        "completed-edit-refused",
        completedSteps,
        workspace,
        "Completed edit"
      );
      const promoted = await draftManager.promoteToNewRun(
        workspace,
        workflowKey,
        Date.now()
      );
      const repository = new WorkflowLineageRepository();
      const withPreset = await WorkingFileManager.updatePropertiesAtRun(
        workspace,
        workflowKey,
        promoted.runRef,
        { worktreePresets: { isolated: { mode: "managed" } } },
        1,
        repository
      );
      const descriptorBefore = await repository.readDescriptor(
        workspace,
        workflowKey
      );
      const before = await fs.readFile(promoted.workingFilePath);

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: promoted.runRef,
          },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      internal.lineageRepository = repository;

      await assert.rejects(
        () =>
          orchestrator.updateCompletedPromptInQueue(
            {
              address: {
                workflowKey,
                kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
                runRef: promoted.runRef,
              },
              expectedDefinitionRevision: withPreset.definitionRevision,
              expectedDescriptorRevision: descriptorBefore.revision,
            },
            1,
            "edited suffix",
            {},
            undefined,
            undefined,
            PANEL_CLIENT_ID,
            { worktreePresets: { isolated: { mode: "merge-back" } as any } }
          ),
        /Cannot save the step: .*different worktree preset named 'isolated'/
      );

      assert.deepStrictEqual(
        await fs.readFile(promoted.workingFilePath),
        before,
        "the refused save must not have made the rewind durable"
      );
      assert.strictEqual(
        (await repository.readDescriptor(workspace, workflowKey)).revision,
        descriptorBefore.revision
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("a never-run draft's start position edits the draft in place instead of seeding a run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-addressed-draft-start-position-")
    );
    try {
      const draftSteps = [
        { prompt: "step one" },
        { prompt: "step two" },
        { prompt: "step three" },
      ];
      const sourceManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => draftSteps,
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Draft Start Position",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await sourceManager.createWorkingFile(
        "draft-start-position",
        draftSteps,
        workspace,
        "Draft Start Position"
      );
      const lineageRepository = new WorkflowLineageRepository();
      const before = await lineageRepository.readDescriptor(
        workspace,
        workflowKey
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        ],
      ]);
      internal.viewMessageSinks = new Map([[PANEL_CLIENT_ID, () => undefined]]);
      internal.lineageRepository = lineageRepository;
      const applied: number[] = [];
      internal.getInstanceForClient = () => ({
        getQueueState: () => ({ workflowKey }),
        setDraftStartPosition: async (toIndex: number) => {
          applied.push(toIndex);
        },
      });
      const invalidatedDrafts: string[] = [];
      internal.invalidateDraftViews = async (key: string) => {
        invalidatedDrafts.push(key);
      };

      await orchestrator.setStartPositionAtDraft(
        { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        2,
        1,
        before.revision,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(applied, [2]);
      assert.deepStrictEqual(invalidatedDrafts, [workflowKey]);

      // No run was minted and the client stays on the draft — repositioning is
      // an edit, so repeating it cannot accumulate throwaway runs.
      const after = await lineageRepository.readDescriptor(
        workspace,
        workflowKey
      );
      assert.strictEqual(after.revision, before.revision);
      assert.strictEqual(after.nextRunId, before.nextRunId);
      assert.strictEqual(after.latestRunRef, undefined);
      await fs.access(WorkflowPaths.draftFilePath(workspace, workflowKey));
      assert.deepStrictEqual(
        internal.viewAddressRegistry.get(PANEL_CLIENT_ID),
        { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("rejects a draft start position against a superseded descriptor revision", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-addressed-draft-start-position-stale-")
    );
    try {
      const draftSteps = [{ prompt: "only step" }, { prompt: "second step" }];
      const sourceManager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => draftSteps,
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Draft Stale",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await sourceManager.createWorkingFile(
        "draft-stale",
        draftSteps,
        workspace,
        "Draft Stale"
      );
      const lineageRepository = new WorkflowLineageRepository();
      const current = await lineageRepository.readDescriptor(
        workspace,
        workflowKey
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        ],
      ]);
      internal.viewMessageSinks = new Map([[PANEL_CLIENT_ID, () => undefined]]);
      internal.lineageRepository = lineageRepository;
      let applied = false;
      internal.getInstanceForClient = () => ({
        getQueueState: () => ({ workflowKey }),
        setDraftStartPosition: async () => {
          applied = true;
        },
      });

      await assert.rejects(
        orchestrator.setStartPositionAtDraft(
          { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
          1,
          1,
          current.revision + 1,
          PANEL_CLIENT_ID
        )
      );
      assert.strictEqual(applied, false);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

// "New Run (Don't Start)" and step-1 "Set start position" both prepare an
// unstarted run; neither may strand an existing unstarted run by copying it.
suite("WorkflowOrchestrator prepare new run", () => {
  async function createCompletedRun(workspace: string) {
    const steps = [
      { prompt: "first", _runtime: { startedAt: 1, completedAt: 2 } },
      { prompt: "second", _runtime: { startedAt: 3, completedAt: 4 } },
    ];
    const sourceAccess = {
      getWorkingFilePath: () => undefined,
      getSteps: () => steps,
      getCurrentIndex: () => 2,
      getStatus: () => EXECUTION_STATES.COMPLETED,
      getDefinitionRevision: () => 1,
      setDefinitionRevision: () => undefined,
      getWorkflowName: () => "Prepared",
      mergeDiskSteps: () => [],
      emitStateChange: () => undefined,
      getFinalStepRuntime: () => undefined,
      updateWorkflowProperty: () => undefined,
    };
    const manager = new WorkingFileManager(sourceAccess);
    const { workflowKey } = await manager.createWorkingFile(
      "prepared",
      steps,
      workspace,
      "Prepared"
    );
    const run = await manager.promoteToNewRun(
      workspace,
      workflowKey,
      Date.now()
    );
    return { workflowKey, runRef: run.runRef };
  }

  function wireOrchestrator(
    workspace: string,
    viewed: { workflowKey: string; runRef: string }
  ) {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.currentWorkspaceFolderPath = workspace;
    internal.instances = new Map();
    internal.retiredInstances = new Map();
    internal.lineageRepository = new WorkflowLineageRepository();
    internal.viewAddressRegistry = new Map([
      [PANEL_CLIENT_ID, { ...viewed, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN }],
    ]);
    internal.viewMessageSinks = new Map([[PANEL_CLIENT_ID, () => undefined]]);
    const loaded: string[] = [];
    internal.loadRunViewForClient = async (
      address: any,
      _send: unknown,
      clientId: string
    ) => {
      loaded.push(address.runRef);
      internal.viewAddressRegistry.set(clientId, address);
    };
    internal.invalidateRunViews = async () => undefined;
    return { orchestrator, internal, loaded };
  }

  async function listRuns(
    workspace: string,
    source: { workflowKey: string; runRef: string }
  ) {
    const lineageDir = path.dirname(
      WorkflowPaths.runDir(
        workspace,
        source.workflowKey as never,
        source.runRef as never
      )
    );
    return (await fs.readdir(lineageDir)).filter((entry) =>
      entry.startsWith("run-")
    );
  }

  test("seeds an idle, unstarted run from a completed run and switches the client to it", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prepare-run-")
    );
    try {
      const source = await createCompletedRun(workspace);
      const { orchestrator, loaded } = wireOrchestrator(workspace, source);

      const result = await orchestrator.prepareNewRun(
        {
          workflowKey: source.workflowKey as never,
          runRef: source.runRef as never,
        },
        PANEL_CLIENT_ID
      );

      assert.strictEqual(result.reused, false);
      assert.notStrictEqual(result.runRef, source.runRef);
      assert.deepStrictEqual(loaded, [result.runRef]);
      const seeded = JSON.parse(
        await fs.readFile(
          WorkflowPaths.runFilePath(
            workspace,
            source.workflowKey as never,
            result.runRef
          ),
          "utf8"
        )
      );
      assert.strictEqual(seeded._runtime.executionState, EXECUTION_STATES.IDLE);
      assert.strictEqual(seeded._runtime.currentIndex, 0);
      // Identity survives the seed; execution evidence does not.
      for (const step of seeded.steps) {
        assert.ok(step._runtime?.stepId);
        assert.strictEqual(step._runtime.startedAt, undefined);
      }
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("reopens an unstarted run instead of copying it", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prepare-reuse-")
    );
    try {
      const source = await createCompletedRun(workspace);
      const unstarted = await WorkingFileManager.seedNewRun(
        workspace,
        source.workflowKey as never,
        source.runRef as never,
        {},
        new WorkflowLineageRepository()
      );
      const { orchestrator, loaded } = wireOrchestrator(workspace, source);
      const runsBefore = await listRuns(workspace, source);

      const result = await orchestrator.prepareNewRun(
        {
          workflowKey: source.workflowKey as never,
          runRef: unstarted.runRef,
        },
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(result, {
        runRef: unstarted.runRef,
        reused: true,
      });
      assert.deepStrictEqual(loaded, [unstarted.runRef]);
      assert.deepStrictEqual(await listRuns(workspace, source), runsBefore);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("set start position 0 on an unstarted run keeps that run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prepare-start0-")
    );
    try {
      const source = await createCompletedRun(workspace);
      const lineageRepository = new WorkflowLineageRepository();
      const unstarted = await WorkingFileManager.seedNewRun(
        workspace,
        source.workflowKey as never,
        source.runRef as never,
        {},
        lineageRepository
      );
      const { orchestrator } = wireOrchestrator(workspace, {
        workflowKey: source.workflowKey,
        runRef: unstarted.runRef,
      });
      const descriptor = await lineageRepository.readDescriptor(
        workspace,
        source.workflowKey as never
      );
      const runsBefore = await listRuns(workspace, source);

      const result = await orchestrator.setStartPositionAtRun(
        {
          workflowKey: source.workflowKey as never,
          runRef: unstarted.runRef,
        },
        0,
        1,
        descriptor.revision,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(result, {
        kind: "seeded",
        runRef: unstarted.runRef,
        definitionRevision: 1,
        descriptorRevision: descriptor.revision,
      });
      assert.deepStrictEqual(await listRuns(workspace, source), runsBefore);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowOrchestrator explicit append and continue", () => {
  async function createRun(workspace: string): Promise<{
    workflowKey: import("../../types/CtrlYokeTypes").WorkflowKey;
    runRef: import("../../types/CtrlYokeTypes").RunRef;
    workingFilePath: string;
  }> {
    const manager = new WorkingFileManager({
      getWorkingFilePath: () => undefined,
      getSteps: () => [{ prompt: "prefix" }],
      getCurrentIndex: () => 1,
      getStatus: () => EXECUTION_STATES.COMPLETED,
      getDefinitionRevision: () => 1,
      setDefinitionRevision: () => undefined,
      getWorkflowName: () => "Continuation",
      mergeDiskSteps: () => [],
      emitStateChange: () => undefined,
      getFinalStepRuntime: () => undefined,
      updateWorkflowProperty: () => undefined,
    });
    const { workflowKey } = await manager.createWorkingFile(
      "continuation",
      [{ prompt: "prefix" }],
      workspace,
      "Continuation"
    );
    const promoted = await manager.promoteToNewRun(
      workspace,
      workflowKey,
      Date.now()
    );
    return { workflowKey, ...promoted };
  }

  function createHarness(
    workspace: string,
    workflowKey: import("../../types/CtrlYokeTypes").WorkflowKey,
    runRef: import("../../types/CtrlYokeTypes").RunRef,
    instance?: any
  ): { orchestrator: WorkflowOrchestrator; internal: any } {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.currentWorkspaceFolderPath = workspace;
    internal.instances = new Map(instance ? [["active", instance]] : []);
    internal.retiredInstances = new Map();
    internal.externalRunWatchCoordinator =
      createEmptyExternalRunWatchCoordinator();
    internal.viewerRegistry = new Map();
    internal.viewAddressRegistry = new Map([
      [
        PANEL_CLIENT_ID,
        { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef },
      ],
    ]);
    internal.viewMessageSinks = new Map();
    internal.lineageRepository = new WorkflowLineageRepository();
    internal.invalidateRunViews = async () => undefined;
    // This suite's instance doubles (sourceInstance/resident/executionInstance/etc.)
    // are narrow fakes scoped to each test's own assertions; none implement the
    // full WorkflowInstance surface the external-roots approval guard reads
    // (promptQueue, getWorkflowTrustSourcePath). Roots approval itself is covered
    // separately by the dedicated "WorkflowOrchestrator workflow-root approval"
    // suite, so stub the guard here rather than growing every double.
    internal.assertNoPendingWorkflowExternalRoots = async () => undefined;
    return { orchestrator, internal };
  }

  test("targets a historical run explicitly rather than mutating the latest run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-explicit-append-")
    );
    try {
      const historical = await createRun(workspace);
      const latest = await WorkingFileManager.seedNewRun(
        workspace,
        historical.workflowKey,
        historical.runRef
      );
      const latestBefore = await fs.readFile(latest.workingFilePath, "utf8");
      const { orchestrator, internal } = createHarness(
        workspace,
        historical.workflowKey,
        historical.runRef
      );
      let executed: [string, string, number] | undefined;
      internal.buildWorkflowInstance = () => ({
        executeContinuationAtRun: async (...args: [string, string, number]) => {
          executed = args;
        },
      });

      await orchestrator.appendAndContinueAtRun(
        { workflowKey: historical.workflowKey, runRef: historical.runRef },
        [{ prompt: "tail" }],
        1,
        3,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(executed?.slice(0, 3), [
        historical.workflowKey,
        historical.runRef,
        2,
      ]);
      assert.strictEqual(
        await fs.readFile(latest.workingFilePath, "utf8"),
        latestBefore
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("append and continue writes a presets patch with the tail, and refuses a conflicting one before writing", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-append-continue-patch-")
    );
    try {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      internal.buildWorkflowInstance = () => ({
        executeContinuationAtRun: async () => undefined,
      });
      const gate = { usedAs: "any", script: "npm test" } as any;
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        run.workflowKey
      );

      const first = await orchestrator.appendAndContinueAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        [{ prompt: "tail" }],
        1,
        descriptor.revision,
        PANEL_CLIENT_ID,
        {
          conditions: { tests: gate },
          worktreePresets: { isolated: { mode: "managed" } as any },
        }
      );

      const written = JSON.parse(
        await fs.readFile(run.workingFilePath, "utf8")
      );
      assert.strictEqual(written.steps.at(-1).prompt, "tail");
      assert.deepStrictEqual(written.conditions, { tests: gate });
      assert.deepStrictEqual(written.worktreePresets, {
        isolated: { mode: "managed" },
      });
      assert.strictEqual(written.definitionRevision, 2);

      const before = await fs.readFile(run.workingFilePath, "utf8");
      await assert.rejects(
        () =>
          orchestrator.appendAndContinueAtRun(
            { workflowKey: run.workflowKey, runRef: run.runRef },
            [{ prompt: "refused" }],
            first.definitionRevision,
            first.descriptorRevision,
            PANEL_CLIENT_ID,
            { conditions: { tests: { usedAs: "any", script: "other" } as any } }
          ),
        /different condition preset named 'tests'/
      );
      assert.strictEqual(
        await fs.readFile(run.workingFilePath, "utf8"),
        before
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("prompt-editor run submission addressed at an older run continues that run, not the instance's run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-ephemeral-addressed-")
    );
    try {
      const historical = await createRun(workspace);
      const latest = await WorkingFileManager.seedNewRun(
        workspace,
        historical.workflowKey,
        historical.runRef
      );
      const latestBefore = await fs.readFile(latest.workingFilePath, "utf8");
      const boundInstance = {
        id: "bound-latest",
        getQueueState: () => ({
          workflowKey: historical.workflowKey,
          runRef: latest.runRef,
        }),
        executeEphemeralPrompt: async () => {
          throw new Error("must not append through the instance's loaded run");
        },
      };
      const { orchestrator, internal } = createHarness(
        workspace,
        historical.workflowKey,
        historical.runRef,
        boundInstance
      );
      internal.viewerRegistry.set(PANEL_CLIENT_ID, "active");
      let executed: [string, string, number] | undefined;
      internal.buildWorkflowInstance = () => ({
        id: "continuation-owner",
        executeContinuationAtRun: async (...args: [string, string, number]) => {
          executed = args;
        },
      });

      await orchestrator.executeEphemeralPrompt(
        "appended tail",
        {},
        ACTION_TYPES.RUN,
        undefined,
        PANEL_CLIENT_ID,
        {
          address: {
            workflowKey: historical.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: historical.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: 3,
        }
      );

      assert.deepStrictEqual(executed?.slice(0, 3), [
        historical.workflowKey,
        historical.runRef,
        2,
      ]);
      const appended = JSON.parse(
        await fs.readFile(historical.workingFilePath, "utf8")
      );
      assert.strictEqual(appended.steps.length, 2);
      assert.strictEqual(appended.steps[1].prompt, "appended tail");
      assert.strictEqual(
        await fs.readFile(latest.workingFilePath, "utf8"),
        latestBefore
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("prompt-editor queue submission addressed at an older run appends to its head without executing", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-ephemeral-queue-")
    );
    try {
      const historical = await createRun(workspace);
      const latest = await WorkingFileManager.seedNewRun(
        workspace,
        historical.workflowKey,
        historical.runRef
      );
      const latestBefore = await fs.readFile(latest.workingFilePath, "utf8");
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        historical.workflowKey
      );
      const boundInstance = {
        id: "bound-latest",
        getQueueState: () => ({
          workflowKey: historical.workflowKey,
          runRef: latest.runRef,
        }),
        executeEphemeralPrompt: async () => {
          throw new Error("must not append through the instance's loaded run");
        },
      };
      const { orchestrator, internal } = createHarness(
        workspace,
        historical.workflowKey,
        historical.runRef,
        boundInstance
      );
      internal.viewerRegistry.set(PANEL_CLIENT_ID, "active");
      internal.buildWorkflowInstance = () => {
        throw new Error("queueing a step must not execute the run");
      };

      await orchestrator.executeEphemeralPrompt(
        "queued tail",
        {},
        ACTION_TYPES.QUEUE,
        undefined,
        PANEL_CLIENT_ID,
        {
          address: {
            workflowKey: historical.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: historical.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        }
      );

      const appended = JSON.parse(
        await fs.readFile(historical.workingFilePath, "utf8")
      );
      assert.strictEqual(appended.steps.length, 2);
      assert.strictEqual(appended.steps[1].prompt, "queued tail");
      assert.strictEqual(appended.definitionRevision, 2);
      assert.strictEqual(
        await fs.readFile(latest.workingFilePath, "utf8"),
        latestBefore
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("prompt-editor submission whose addressed run the instance owns keeps the instance-bound path", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-ephemeral-owned-")
    );
    try {
      const run = await createRun(workspace);
      let instanceAppend: unknown[] | undefined;
      const calls: string[] = [];
      const boundInstance = {
        id: "bound-owner",
        getQueueState: () => ({
          workflowKey: run.workflowKey,
          runRef: run.runRef,
        }),
        getSummary: () => ({
          totalSteps: 1,
          executionState: EXECUTION_STATES.COMPLETED,
        }),
        ownsRunnerLock: () => false,
        // A finished instance is only a cache of the run file; another
        // process may have advanced the run since, so it is reconciled first.
        resyncWorkingFileFromDisk: async () => {
          calls.push("resync");
        },
        executeEphemeralPrompt: async (...args: unknown[]) => {
          calls.push("append");
          instanceAppend = args;
        },
      };
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef,
        boundInstance
      );
      internal.viewerRegistry.set(PANEL_CLIENT_ID, "active");
      internal.buildWorkflowInstance = () => {
        throw new Error("owned-run submissions must reuse the bound instance");
      };

      await orchestrator.executeEphemeralPrompt(
        "same run",
        {},
        ACTION_TYPES.RUN,
        undefined,
        PANEL_CLIENT_ID,
        {
          address: {
            workflowKey: run.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: 2,
        }
      );

      assert.deepStrictEqual(instanceAppend, [
        "same run",
        {},
        ACTION_TYPES.RUN,
        undefined,
        undefined,
      ]);
      assert.deepStrictEqual(calls, ["resync", "append"]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("starts a new workflow for one client without touching the source instance", async () => {
    const sourceInstance = {
      id: "source-instance",
      getQueueState: () => ({ status: EXECUTION_STATES.RUNNING }),
      getSummary: () => ({
        executionState: EXECUTION_STATES.RUNNING,
        workflowName: "Source workflow",
      }),
    };
    const { orchestrator, internal } = createHarness(
      path.join(os.tmpdir(), "ctrlyoke-new-workflow-test"),
      "source-key" as never,
      "source-run" as never,
      sourceInstance
    );
    internal.instances.delete("active");
    internal.instances.set(sourceInstance.id, sourceInstance);
    const clientId = "browser:new-workflow";
    internal.viewerRegistry.set(clientId, sourceInstance.id);
    const events: string[] = [];
    const sent: unknown[] = [];
    let initialized: unknown[] | undefined;
    let startedWith: unknown;
    const newInstance = {
      id: "new-instance",
      initializeEphemeralPrompt: async (...args: unknown[]) => {
        events.push("seed");
        initialized = args;
        return "claude-cli";
      },
      executeLoadedPromptFile: async (harness: unknown) => {
        events.push("execute");
        startedWith = harness;
      },
      getSummary: () => ({ workflowName: "Spin-off" }),
      getQueueState: () => ({ status: EXECUTION_STATES.IDLE }),
    };
    // Instance construction is owned by the registry, so that is the seam a
    // test must replace to hand back a double.
    internal.workflowInstanceRegistry.buildWorkflowInstanceForHost = () => {
      events.push("register");
      return newInstance;
    };
    internal.replayWorkflowStateTo = async (
      workflowId: string,
      _send: unknown,
      replayClientId: string
    ) => {
      events.push("replay");
      assert.strictEqual(workflowId, newInstance.id);
      assert.strictEqual(replayClientId, clientId);
      assert.strictEqual(internal.viewerRegistry.get(clientId), newInstance.id);
    };

    const ptyManager = initPtyProcessManager(() => undefined);
    try {
      const explicitProperties = {
        harness: "claude-cli",
        model: "model-from-draft",
      };
      await orchestrator.runInNewWorkflowForClient(
        "spin-off prompt",
        explicitProperties,
        "Spin-off",
        (message) => sent.push(message),
        clientId
      );

      assert.deepStrictEqual(events, ["register", "seed", "replay", "execute"]);
      assert.deepStrictEqual(initialized, [
        "spin-off prompt",
        explicitProperties,
        "Spin-off",
      ]);
      assert.strictEqual(startedWith, "claude-cli");
      assert.strictEqual(sent.length, 0);
      assert.strictEqual(
        ptyManager.getExpectedController(newInstance.id),
        clientId
      );
      assert.strictEqual(
        internal.instances.get(sourceInstance.id),
        sourceInstance
      );
      assert.strictEqual(
        sourceInstance.getSummary().executionState,
        EXECUTION_STATES.RUNNING
      );
      assert.strictEqual(internal.instances.get(newInstance.id), newInstance);
    } finally {
      ptyManager.dispose();
    }
  });

  test("re-run closes the source terminal and switches the initiating client before execution", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-rerun-switch-")
    );
    try {
      const source = await createRun(workspace);
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        source.workflowKey
      );
      const { orchestrator, internal } = createHarness(
        workspace,
        source.workflowKey,
        source.runRef
      );
      let sourceCloseCalls = 0;
      const sourceInstance = {
        id: "source-instance",
        getQueueState: () => ({
          workflowKey: source.workflowKey,
          runRef: source.runRef,
        }),
        closeRetainedTerminalsForFreshRun: async () => {
          sourceCloseCalls += 1;
        },
      };
      internal.retiredInstances.set(sourceInstance.id, sourceInstance);
      internal.viewerRegistry.set(PANEL_CLIENT_ID, sourceInstance.id);
      internal.viewMessageSinks.set(PANEL_CLIENT_ID, () => undefined);

      const replayed: string[] = [];
      internal.replayWorkflowStateTo = async (instanceId: string) => {
        replayed.push(instanceId);
      };
      let preparedRunRef: string | undefined;
      const executionInstance = {
        id: "seeded-instance",
        getQueueState: () => ({
          workflowKey: source.workflowKey,
          runRef: preparedRunRef,
        }),
        executeSeededRun: async (
          seeded: { runRef: string },
          _workflowKey: string,
          _harness: unknown,
          onPrepared: () => Promise<void>
        ) => {
          preparedRunRef = seeded.runRef;
          await onPrepared();
        },
      };
      internal.buildWorkflowInstance = () => executionInstance;

      const result = await orchestrator.seedAndExecuteAtRun(
        { workflowKey: source.workflowKey, runRef: source.runRef },
        1,
        descriptor.revision,
        PANEL_CLIENT_ID
      );
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.strictEqual(sourceCloseCalls, 1);
      assert.strictEqual(preparedRunRef, result.runRef);
      assert.deepStrictEqual(replayed, [executionInstance.id]);
      assert.strictEqual(
        internal.retiredInstances.get(executionInstance.id),
        executionInstance,
        "the prepared run must be addressable during the client switch"
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("running a draft moves the initiating client onto the promoted run before execution finishes", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-execute-draft-")
    );
    try {
      const manager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "step one" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Draft run",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await manager.createWorkingFile(
        "draft-run",
        [{ prompt: "step one" }],
        workspace,
        "Draft run"
      );
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        workflowKey
      );

      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      internal.lineageRepository = new WorkflowLineageRepository();
      // fakeInstance below is a narrow double for the execution/address-switch
      // behavior this test covers; it doesn't implement the WorkflowInstance
      // surface the external-roots approval guard reads. That's covered
      // separately by the dedicated "WorkflowOrchestrator workflow-root
      // approval" suite, so stub the guard here.
      internal.assertNoPendingWorkflowExternalRoots = async () => undefined;

      // Execution never resolves until the test releases it — proves
      // executeDraftAtAddress resolves once the client is switched onto the
      // promoted run's address, not once the whole run finishes.
      const promotedRunRef = "run-2026-08-14T00-00-00-000Z" as never;
      let releaseExecution!: () => void;
      const executionGate = new Promise<void>((resolve) => {
        releaseExecution = resolve;
      });
      const fakeInstance = {
        getQueueState: () => ({ workflowKey, runRef: promotedRunRef }),
        executeLoadedPromptFile: async (
          _mode: unknown,
          _continueFromCurrent: unknown,
          _preinitializedHistoryFilePath: unknown,
          _prePromotedFreshStart: unknown,
          onPrepared?: () => Promise<void>
        ) => {
          await onPrepared?.();
          await executionGate;
        },
      };
      internal.getInstanceForClient = () => fakeInstance;

      await orchestrator.executeDraftAtAddress(
        { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        1,
        descriptor.revision,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(
        internal.viewAddressRegistry.get(PANEL_CLIENT_ID),
        {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: promotedRunRef,
        }
      );

      releaseExecution();
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("scheduled draft fire binds only the scheduler client", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-scheduled-draft-")
    );
    try {
      const manager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "scheduled draft" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Scheduled draft",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await manager.createWorkingFile(
        "scheduled-draft",
        [{ prompt: "scheduled draft" }],
        workspace,
        "Scheduled draft"
      );
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = new WorkflowLineageRepository();
      internal.viewAddressRegistry = new Map([
        [PANEL_CLIENT_ID, { workflowKey: "panel-lineage", kind: "draft" }],
      ]);
      internal.viewMessageSinks = new Map();
      const schedulerId = SCHEDULER_CLIENT_ID;
      const addressRegistry =
        internal.workflowInstanceRegistry.getViewAddressRegistry();
      const panelAddress = internal.viewAddressRegistry.get(PANEL_CLIENT_ID);
      let executedAddress: unknown;
      internal.loadWorkflowForClient = async (
        _filePath: string,
        _send: (message: unknown) => void,
        clientId: string,
        options: { skipReplay?: boolean }
      ) => {
        assert.strictEqual(clientId, schedulerId);
        assert.strictEqual(options.skipReplay, true);
        addressRegistry.set(clientId, { workflowKey, kind: "draft" });
      };
      internal.executeDraftAtAddress = async (
        address: unknown,
        _definitionRevision: number,
        _descriptorRevision: number,
        clientId: string
      ) => {
        assert.strictEqual(clientId, schedulerId);
        assert.deepStrictEqual(addressRegistry.get(clientId), {
          workflowKey,
          kind: "draft",
        });
        executedAddress = address;
      };

      await internal.fireScheduledWorkflow(workspace, workflowKey);

      assert.ok(executedAddress, "the draft execution path should run");
      assert.deepStrictEqual(
        internal.viewAddressRegistry.get(PANEL_CLIENT_ID),
        panelAddress
      );
      assert.ok(addressRegistry.has(schedulerId));
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("scheduled fire keeps the prepared, not-yet-running instance alive", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-scheduled-prepared-")
    );
    try {
      const manager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "scheduled run" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Scheduled run",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await manager.createWorkingFile(
        "scheduled-prepared",
        [{ prompt: "scheduled run" }],
        workspace,
        "Scheduled run"
      );
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.currentWorkspaceFolderPath = workspace;
      internal.lineageRepository = new WorkflowLineageRepository();
      const registry = internal.workflowInstanceRegistry;
      let disposed = false;
      const incoming = {
        id: "incoming-scheduled-instance",
        dispose: () => {
          disposed = true;
        },
        getQueueState: () => ({
          status: EXECUTION_STATES.IDLE,
          workflowKey,
        }),
      };
      internal.loadWorkflowForClient = async () => undefined;
      // Mirror RunLifecycleService at prepare time: the incoming instance is
      // parked as retired, viewed only by the scheduler client, and still idle
      // because execution starts after onPrepared resolves.
      internal.executeDraftAtAddress = async (
        _address: unknown,
        _definitionRevision: number,
        _descriptorRevision: number,
        clientId: string
      ) => {
        registry.getRetiredInstances().set(incoming.id, incoming);
        registry.setViewedWorkflowId(clientId, incoming.id);
      };

      await internal.fireScheduledWorkflow(workspace, workflowKey);

      assert.strictEqual(
        disposed,
        false,
        "releasing the scheduler binding must not dispose the run about to execute"
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("does not record successful revisions when a draft never prepares", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-draft-unprepared-revisions-")
    );
    try {
      const manager = new WorkingFileManager({
        getWorkingFilePath: () => undefined,
        getSteps: () => [{ prompt: "step one" }],
        getCurrentIndex: () => 0,
        getStatus: () => EXECUTION_STATES.IDLE,
        getDefinitionRevision: () => 1,
        setDefinitionRevision: () => undefined,
        getWorkflowName: () => "Draft run",
        mergeDiskSteps: () => [],
        emitStateChange: () => undefined,
        getFinalStepRuntime: () => undefined,
        updateWorkflowProperty: () => undefined,
      });
      const { workflowKey } = await manager.createWorkingFile(
        "draft-run",
        [{ prompt: "step one" }],
        workspace,
        "Draft run"
      );
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        workflowKey
      );
      const orchestrator = createTestOrchestrator();
      const internal = orchestrator as any;
      internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
      internal.currentWorkspaceFolderPath = workspace;
      internal.instances = new Map();
      internal.retiredInstances = new Map();
      internal.externalRunWatchCoordinator =
        createEmptyExternalRunWatchCoordinator();
      internal.viewAddressRegistry = new Map([
        [
          PANEL_CLIENT_ID,
          { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        ],
      ]);
      internal.viewMessageSinks = new Map();
      internal.lineageRepository = new WorkflowLineageRepository();
      internal.assertNoPendingWorkflowExternalRoots = async () => undefined;
      let revisionRecords = 0;
      internal.recordSuccessfulRevisions = async () => {
        revisionRecords += 1;
      };
      internal.getInstanceForClient = () => ({
        executeLoadedPromptFile: async () => undefined,
      });

      await assert.rejects(
        orchestrator.executeDraftAtAddress(
          { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
          1,
          descriptor.revision,
          PANEL_CLIENT_ID
        ),
        RunDidNotPrepareError
      );
      assert.strictEqual(revisionRecords, 0);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("same-run continuation reuses the retired run owner and switches before executing", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-continue-owner-")
    );
    try {
      const run = await createRun(workspace);
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        run.workflowKey
      );
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let executionArgs: unknown[] | undefined;
      const resident = {
        id: "retired-run-owner",
        getQueueState: () => ({
          workflowKey: run.workflowKey,
          runRef: run.runRef,
        }),
        clearPendingRewind: () => undefined,
        ownsRunnerLock: () => false,
        executeContinuationAtRun: async (...args: unknown[]) => {
          executionArgs = args;
          await (args[3] as () => Promise<void>)();
        },
      };
      internal.retiredInstances.set(resident.id, resident);
      internal.viewerRegistry.set(PANEL_CLIENT_ID, resident.id);
      internal.viewMessageSinks.set(PANEL_CLIENT_ID, () => undefined);
      internal.buildWorkflowInstance = () => {
        throw new Error("must reuse the exact resident run owner");
      };
      const replayed: string[] = [];
      internal.replayWorkflowStateTo = async (instanceId: string) => {
        replayed.push(instanceId);
      };

      await orchestrator.appendAndContinueAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        [{ prompt: "continued tail" }],
        1,
        descriptor.revision,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(executionArgs?.slice(0, 3), [
        run.workflowKey,
        run.runRef,
        2,
      ]);
      assert.deepStrictEqual(replayed, [resident.id]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("permits paused continuation only when the live owner targets the same run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-paused-continue-")
    );
    try {
      const run = await createRun(workspace);
      const paused = {
        getQueueState: () => ({
          workflowKey: run.workflowKey,
          status: EXECUTION_STATES.PAUSED,
        }),
        getExecutionRunRef: () => run.runRef,
        executeContinuationAtRun: async () => undefined,
      };
      const file = JSON.parse(await fs.readFile(run.workingFilePath, "utf8"));
      file._runtime.executionState = EXECUTION_STATES.PAUSED;
      await fs.writeFile(run.workingFilePath, JSON.stringify(file), "utf8");
      const { orchestrator } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef,
        paused
      );

      await assert.doesNotReject(() =>
        orchestrator.continueAtRun(
          { workflowKey: run.workflowKey, runRef: run.runRef },
          1,
          2,
          PANEL_CLIENT_ID
        )
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("rejects a continuation while another run in the lineage owns execution", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-busy-continue-")
    );
    try {
      const run = await createRun(workspace);
      const busy = {
        getQueueState: () => ({
          workflowKey: run.workflowKey,
          status: EXECUTION_STATES.PAUSED,
        }),
        getExecutionRunRef: () => "run-other",
      };
      const { orchestrator } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef,
        busy
      );
      await assert.rejects(
        () =>
          orchestrator.continueAtRun(
            { workflowKey: run.workflowKey, runRef: run.runRef },
            1,
            2,
            PANEL_CLIENT_ID
          ),
        /Another run in this workflow lineage is executing/
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("continues a run whose lock is retained by a resident instance in a spent state", async () => {
    // A named-worktree run that errored while retaining its injectable PTY
    // (`preserveWorktreeReservation` in `WorkflowInstance`) stays resident and
    // keeps the runner lock, but its queue status is a terminal, non-owner
    // state (ERROR). The owner-state-filtered lookup misses it, so the
    // self-owned-active-lock branch must fall back to `findResidentInstanceForRun`
    // instead of treating this as an untracked invariant violation.
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-retained-lock-continue-")
    );
    try {
      const run = await createRun(workspace);
      const file = JSON.parse(await fs.readFile(run.workingFilePath, "utf8"));
      file._runtime.executionState = EXECUTION_STATES.ERROR;
      await fs.writeFile(run.workingFilePath, JSON.stringify(file), "utf8");
      await fs.writeFile(
        WorkflowLockManager.getLockPath(workspace, run.workflowKey),
        JSON.stringify({
          schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          runner: RUNNER_IDS.VSCODE,
          pid: process.pid,
          ownerToken: "retained-owner",
          hostInstanceId: "test-host",
          executionInstanceId: "retained-instance",
          startedAt: Date.now(),
          lastHeartbeat: Date.now(),
        }),
        "utf8"
      );
      let continued = false;
      const retained = {
        id: "retained-worktree-owner",
        getQueueState: () => ({
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          status: EXECUTION_STATES.ERROR,
        }),
        getExecutionRunRef: () => run.runRef,
        ownsRunnerLock: () => true,
        clearPendingRewind: () => undefined,
        executeContinuationAtRun: async () => {
          continued = true;
        },
      };
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef,
        retained
      );
      internal.runnerHostIdentity = {
        runner: RUNNER_IDS.VSCODE,
        hostInstanceId: "test-host",
        pid: process.pid,
      };

      await orchestrator.continueAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        1,
        2,
        PANEL_CLIENT_ID
      );

      assert.strictEqual(continued, true);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("allows an interrupted running file to be rebound only through explicit continuation", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-crash-continue-")
    );
    try {
      const run = await createRun(workspace);
      const file = JSON.parse(await fs.readFile(run.workingFilePath, "utf8"));
      file._runtime.executionState = EXECUTION_STATES.RUNNING;
      await fs.writeFile(run.workingFilePath, JSON.stringify(file), "utf8");
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let called = false;
      internal.buildWorkflowInstance = () => ({
        executeContinuationAtRun: async () => {
          called = true;
        },
      });

      await orchestrator.continueAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        1,
        2,
        PANEL_CLIENT_ID
      );
      assert.strictEqual(called, true);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("refuses to continue a completed run that has no pending rewind", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-completed-continue-")
    );
    try {
      const run = await createRun(workspace);
      const file = JSON.parse(await fs.readFile(run.workingFilePath, "utf8"));
      file._runtime.executionState = EXECUTION_STATES.COMPLETED;
      await fs.writeFile(run.workingFilePath, JSON.stringify(file), "utf8");
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let called = false;
      internal.buildWorkflowInstance = () => ({
        executeContinuationAtRun: async () => {
          called = true;
        },
      });

      await assert.rejects(
        () =>
          orchestrator.continueAtRun(
            { workflowKey: run.workflowKey, runRef: run.runRef },
            1,
            2,
            PANEL_CLIENT_ID
          ),
        /completed and has no pending work to continue/
      );
      assert.strictEqual(called, false);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("appendFromFileForClient with a run-kind mutation appends the file's steps to the addressed run without continuing it", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-append-file-run-")
    );
    try {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let parsedPath: string | undefined;
      internal.promptFileParser = {
        parsePromptFile: async (filePath: string) => {
          parsedPath = filePath;
          return {
            steps: [{ prompt: "from file" }],
            finalStep: { prompt: "the file's final step" },
          };
        },
      };
      internal.buildWorkflowInstance = () => {
        throw new Error("appending steps from a file must not run them");
      };
      const descriptor = await internal.lineageRepository.readDescriptor(
        workspace,
        run.workflowKey
      );

      await orchestrator.appendFromFileForClient(
        {
          address: {
            workflowKey: run.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        },
        "/fake/prompts.ctrlyoke.yaml",
        PANEL_CLIENT_ID
      );

      assert.strictEqual(parsedPath, "/fake/prompts.ctrlyoke.yaml");
      const written = JSON.parse(
        await fs.readFile(run.workingFilePath, "utf8")
      );
      assert.strictEqual(written.steps.length, 2);
      assert.strictEqual(written.steps[1].prompt, "from file");
      assert.strictEqual(written.definitionRevision, 2);
      // Only the steps are copied; the file's workflow-level fields are not.
      assert.strictEqual(written.finalStep, undefined);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("appendFromFileForClient onto a run that is not resident keeps the file's parallel groups", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-append-file-groups-")
    );
    try {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      internal.promptFileParser = {
        parsePromptFile: async () => ({
          steps: [
            { prompt: "lane a" },
            { prompt: "lane b" },
            { prompt: "after" },
          ],
          parallelGroups: [
            { id: "lanes", startIndex: 0, endIndex: 1, failFast: false },
          ],
        }),
      };
      const descriptor = await internal.lineageRepository.readDescriptor(
        workspace,
        run.workflowKey
      );

      await orchestrator.appendFromFileForClient(
        {
          address: {
            workflowKey: run.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        },
        "/fake/groups.ctrlyoke.yaml",
        PANEL_CLIENT_ID
      );

      const written = JSON.parse(
        await fs.readFile(run.workingFilePath, "utf8")
      );
      assert.strictEqual(written.steps.length, 4);
      // The group now sits after the run's one existing step.
      assert.deepStrictEqual(
        (written.parallelGroups ?? []).map(
          (group: { startIndex: number; endIndex: number }) => [
            group.startIndex,
            group.endIndex,
          ]
        ),
        [[1, 2]]
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("appendFromFileForClient with no mutation keeps the legacy instance-bound queue-only append", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-append-file-legacy-")
    );
    try {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let parseCalled = false;
      internal.promptFileParser = {
        parsePromptFile: async () => {
          parseCalled = true;
          return { steps: [{ prompt: "should not be used" }] };
        },
      };
      let appended: [string, string | undefined] | undefined;
      const legacyInstance = {
        appendFromFile: async (filePath: string, position?: string) => {
          appended = [filePath, position];
        },
      };
      internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "legacy-instance"]]);
      internal.instances = new Map([["legacy-instance", legacyInstance]]);
      internal.retiredInstances = new Map();

      await orchestrator.appendFromFileForClient(
        undefined,
        "/fake/legacy.ctrlyoke.yaml",
        PANEL_CLIENT_ID,
        QUEUE_POSITION.END
      );

      assert.strictEqual(parseCalled, false);
      assert.deepStrictEqual(appended, [
        "/fake/legacy.ctrlyoke.yaml",
        QUEUE_POSITION.END,
      ]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  suite("appendFromFileForClient in sub-workflow mode", () => {
    let workspace: string;

    setup(async () => {
      workspace = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-append-subworkflow-")
      );
      // The parse is stubbed, but the reference is resolved on disk as its
      // launch resolves it, so the file has to exist.
      await fs.mkdir(path.dirname(childPath()), { recursive: true });
      await fs.writeFile(childPath(), "steps:\n  - prompt: c\n");
    });

    teardown(async () => {
      await fs.rm(workspace, { recursive: true, force: true });
    });

    const childPath = () =>
      path.join(workspace, "flows", "child.ctrlyoke.yaml");

    /**
     * What an instance that has not prepared a worktree resolves from: the
     * default execution workspace every instance starts with.
     */
    const idleResolutionInput = (): PromptFileResolutionInput => ({
      executionWorkspace: createNoWorktreeExecutionWorkspace(
        new MockPlatform(workspace),
        workspace
      ),
      workspaceFolderPath: workspace,
    });

    async function patchRun(
      workingFilePath: string,
      patch: (file: any) => void
    ): Promise<void> {
      const file = JSON.parse(await fs.readFile(workingFilePath, "utf8"));
      patch(file);
      await writeTrustedRunFile(workingFilePath, file);
    }

    /** The created run's only step is in flight. */
    async function markRunning(workingFilePath: string): Promise<void> {
      await patchRun(workingFilePath, (file) => {
        file._runtime.executionState = EXECUTION_STATES.RUNNING;
        file._runtime.currentIndex = 0;
        file.steps[0]._runtime = {
          ...file.steps[0]._runtime,
          startedAt: Date.now(),
        };
      });
    }

    async function runMutation(run: Awaited<ReturnType<typeof createRun>>) {
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        run.workflowKey
      );
      return {
        address: {
          workflowKey: run.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: run.runRef,
        },
        expectedDefinitionRevision: 1,
        expectedDescriptorRevision: descriptor.revision,
      } as const;
    }

    function stubParser(internal: any, parsed: unknown): string[] {
      const calls: string[] = [];
      internal.promptFileParser = {
        parsePromptFile: async (filePath: string) => {
          calls.push(filePath);
          return parsed;
        },
        lastParseError: parsed ? undefined : new Error("YAML parsing error"),
      };
      return calls;
    }

    async function readRun(workingFilePath: string): Promise<any> {
      return JSON.parse(await fs.readFile(workingFilePath, "utf8"));
    }

    test("without a run address it appends one sub-workflow step to the bound instance", async () => {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      const parseCalls = stubParser(internal, { steps: [{ prompt: "c" }] });
      const appended: unknown[][] = [];
      internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "draft"]]);
      internal.instances = new Map([
        [
          "draft",
          {
            getQueueState: () => ({ status: EXECUTION_STATES.IDLE }),
            getPromptFileResolutionInput: idleResolutionInput,
            appendFromFile: async (...args: unknown[]) => {
              appended.push(args);
            },
          },
        ],
      ]);

      await orchestrator.appendFromFileForClient(
        undefined,
        childPath(),
        PANEL_CLIENT_ID,
        QUEUE_POSITION.NEXT,
        APPEND_MODES.SUB_WORKFLOW
      );

      // The orchestrator builds the reference step against the workspace
      // root a launch resolves it from, so the instance never derives one
      // from the file's own folder (a bare "child.ctrlyoke.yaml").
      assert.deepStrictEqual(appended, [
        [
          childPath(),
          QUEUE_POSITION.NEXT,
          { type: STEP_TYPES.WORKFLOW, workflow: "flows/child.ctrlyoke.yaml" },
        ],
      ]);
      // The instance parses the file itself; the orchestrator does not.
      assert.deepStrictEqual(parseCalls, []);
    });

    test("queueSubWorkflowFromFileForPanel queues one sub-workflow step on the run the panel is showing", async () => {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      stubParser(internal, { steps: [{ prompt: "c" }] });
      const appended: unknown[][] = [];
      internal.instances = new Map([
        [
          "live",
          {
            getQueueState: () => ({
              workflowKey: run.workflowKey,
              runRef: run.runRef,
              status: EXECUTION_STATES.RUNNING,
            }),
            getPromptFileResolutionInput: idleResolutionInput,
            appendFromFile: async (...args: unknown[]) => {
              appended.push(args);
            },
          },
        ],
      ]);

      await orchestrator.queueSubWorkflowFromFileForPanel(childPath());

      assert.deepStrictEqual(appended, [
        [
          childPath(),
          QUEUE_POSITION.END,
          { type: STEP_TYPES.WORKFLOW, workflow: "flows/child.ctrlyoke.yaml" },
        ],
      ]);
    });

    for (const status of [
      EXECUTION_STATES.RUNNING,
      EXECUTION_STATES.PAUSING,
      EXECUTION_STATES.PAUSED,
    ]) {
      test(`a ${status} run executing here takes the step in memory, not through a continuation`, async () => {
        const run = await createRun(workspace);
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        stubParser(internal, { steps: [{ prompt: "c" }] });
        const appended: unknown[][] = [];
        internal.instances = new Map([
          [
            "live",
            {
              getQueueState: () => ({
                workflowKey: run.workflowKey,
                runRef: run.runRef,
                status,
              }),
              getPromptFileResolutionInput: idleResolutionInput,
              appendFromFile: async (...args: unknown[]) => {
                appended.push(args);
              },
            },
          ],
        ]);
        let continued = false;
        internal.buildWorkflowInstance = () => ({
          executeContinuationAtRun: async () => {
            continued = true;
          },
        });
        const before = await fs.readFile(run.workingFilePath, "utf8");

        await orchestrator.appendFromFileForClient(
          await runMutation(run),
          childPath(),
          PANEL_CLIENT_ID,
          QUEUE_POSITION.END,
          APPEND_MODES.SUB_WORKFLOW
        );

        assert.deepStrictEqual(appended, [
          [
            childPath(),
            QUEUE_POSITION.END,
            {
              type: STEP_TYPES.WORKFLOW,
              workflow: "flows/child.ctrlyoke.yaml",
            },
          ],
        ]);
        assert.strictEqual(continued, false);
        assert.strictEqual(
          await fs.readFile(run.workingFilePath, "utf8"),
          before,
          "the in-memory append is the instance's; nothing is written here"
        );
      });
    }

    for (const status of [
      EXECUTION_STATES.COMPLETED,
      EXECUTION_STATES.STOPPED,
      EXECUTION_STATES.ERROR,
    ]) {
      test(`a ${status} run takes exactly one workspace-relative workflow step without being continued`, async () => {
        const run = await createRun(workspace);
        await patchRun(run.workingFilePath, (file) => {
          file._runtime.executionState = status;
        });
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        const parseCalls = stubParser(internal, {
          steps: [{ prompt: "child one" }, { prompt: "child two" }],
        });
        internal.buildWorkflowInstance = () => {
          throw new Error("appending a sub-workflow must not run it");
        };

        await orchestrator.appendFromFileForClient(
          await runMutation(run),
          childPath(),
          PANEL_CLIENT_ID,
          QUEUE_POSITION.END,
          APPEND_MODES.SUB_WORKFLOW
        );

        assert.deepStrictEqual(parseCalls, [childPath()]);
        const written = await readRun(run.workingFilePath);
        assert.strictEqual(written.steps.length, 2);
        assert.strictEqual(written.steps[1].type, STEP_TYPES.WORKFLOW);
        assert.strictEqual(
          written.steps[1].workflow,
          "flows/child.ctrlyoke.yaml"
        );
      });
    }
    suite("appendInlineSubWorkflowForClient", () => {
      const COPY_SOURCE = {
        action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
        source: {
          kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
          workflowKey: "wf-source" as WorkflowKey,
        },
      } as const;

      const definition = (): AuthoredInlineWorkflowDefinition => ({
        name: "Copied flow",
        steps: [{ prompt: "child one" }, { prompt: "child two" }],
      });

      const expectedStep = () => ({
        type: STEP_TYPES.WORKFLOW,
        workflow: definition(),
        name: "Copied flow",
      });

      function draftInstance(appended: unknown[][]) {
        return {
          getQueueState: () => ({ status: EXECUTION_STATES.IDLE }),
          getPromptFileResolutionInput: idleResolutionInput,
          appendSubWorkflowStep: async (...args: unknown[]) => {
            appended.push(args);
          },
        };
      }

      async function sources(workflowKey: WorkflowKey) {
        return (
          await new WorkflowLineageRepository().readDescriptor(
            workspace,
            workflowKey
          )
        ).inlineCopySources;
      }

      for (const position of [QUEUE_POSITION.END, QUEUE_POSITION.NEXT]) {
        test(`a draft takes one named inline step at ${position}, without parsing any file`, async () => {
          const run = await createRun(workspace);
          const { orchestrator, internal } = createHarness(
            workspace,
            run.workflowKey,
            run.runRef
          );
          const parseCalls = stubParser(internal, undefined);
          const appended: unknown[][] = [];
          internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "draft"]]);
          internal.instances = new Map([["draft", draftInstance(appended)]]);

          await orchestrator.appendInlineSubWorkflowForClient(
            undefined,
            definition(),
            PANEL_CLIENT_ID,
            position
          );

          assert.deepStrictEqual(appended, [
            [expectedStep(), position, "Copied flow"],
          ]);
          assert.deepStrictEqual(parseCalls, []);
        });
      }

      test("a run executing here takes the step in memory, not through a continuation", async () => {
        const run = await createRun(workspace);
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        const appended: unknown[][] = [];
        internal.instances = new Map([
          [
            "live",
            {
              ...draftInstance(appended),
              getQueueState: () => ({
                workflowKey: run.workflowKey,
                runRef: run.runRef,
                status: EXECUTION_STATES.RUNNING,
              }),
            },
          ],
        ]);
        let continued = false;
        internal.buildWorkflowInstance = () => ({
          executeContinuationAtRun: async () => {
            continued = true;
          },
        });
        const before = await fs.readFile(run.workingFilePath, "utf8");

        await orchestrator.appendInlineSubWorkflowForClient(
          await runMutation(run),
          definition(),
          PANEL_CLIENT_ID,
          QUEUE_POSITION.END
        );

        assert.deepStrictEqual(appended, [
          [expectedStep(), QUEUE_POSITION.END, "Copied flow"],
        ]);
        assert.strictEqual(continued, false);
        assert.strictEqual(
          await fs.readFile(run.workingFilePath, "utf8"),
          before
        );
      });

      test("a settled run takes exactly the one inline step without being continued, and its copy source is recorded under that step's key", async () => {
        const run = await createRun(workspace);
        await patchRun(run.workingFilePath, (file) => {
          file._runtime.executionState = EXECUTION_STATES.COMPLETED;
        });
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        const parseCalls = stubParser(internal, undefined);
        internal.buildWorkflowInstance = () => {
          throw new Error("appending a sub-workflow must not run it");
        };

        await orchestrator.appendInlineSubWorkflowForClient(
          await runMutation(run),
          definition(),
          PANEL_CLIENT_ID,
          QUEUE_POSITION.END,
          COPY_SOURCE
        );

        assert.deepStrictEqual(parseCalls, []);
        const written = await readRun(run.workingFilePath);
        assert.strictEqual(written.steps.length, 2);
        assert.strictEqual(written.steps[1].type, STEP_TYPES.WORKFLOW);
        assert.strictEqual(written.steps[1].name, "Copied flow");
        // The run stores the body's stable ids; the definition is otherwise as given.
        assert.deepStrictEqual(
          stripInlineIdentities(written.steps[1].workflow),
          definition()
        );
        assert.deepStrictEqual(await sources(run.workflowKey), {
          [inlinePathKey([written.steps[1]._runtime.stepId])]:
            COPY_SOURCE.source,
        });
      });

      test("without a copy source nothing is recorded", async () => {
        const run = await createRun(workspace);
        await patchRun(run.workingFilePath, (file) => {
          file._runtime.executionState = EXECUTION_STATES.COMPLETED;
        });
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        internal.buildWorkflowInstance = () => ({
          executeContinuationAtRun: async () => undefined,
        });

        await orchestrator.appendInlineSubWorkflowForClient(
          await runMutation(run),
          definition(),
          PANEL_CLIENT_ID
        );

        assert.strictEqual(
          (await readRun(run.workingFilePath)).steps.length,
          2
        );
        assert.strictEqual(await sources(run.workflowKey), undefined);
      });

      test("parallelWithCurrent joins the running step with the inline step and records its copy source", async () => {
        const run = await createRun(workspace);
        await markRunning(run.workingFilePath);
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        const parseCalls = stubParser(internal, undefined);

        await orchestrator.appendInlineSubWorkflowForClient(
          await runMutation(run),
          definition(),
          PANEL_CLIENT_ID,
          QUEUE_POSITION.PARALLEL_WITH_CURRENT,
          COPY_SOURCE
        );

        assert.deepStrictEqual(parseCalls, []);
        const written = await readRun(run.workingFilePath);
        assert.strictEqual(written.steps.length, 2);
        assert.strictEqual(written.steps[1].name, "Copied flow");
        // The run stores the body's stable ids; the definition is otherwise as given.
        assert.deepStrictEqual(
          stripInlineIdentities(written.steps[1].workflow),
          definition()
        );
        assert.deepStrictEqual(
          written.parallelGroups.map((group: any) => [
            group.startIndex,
            group.endIndex,
          ]),
          [[0, 1]]
        );
        assert.deepStrictEqual(await sources(run.workflowKey), {
          [inlinePathKey([written.steps[1]._runtime.stepId])]:
            COPY_SOURCE.source,
        });
      });

      test("an invalid definition is refused on every route, with nothing written or recorded", async () => {
        const run = await createRun(workspace);
        await patchRun(run.workingFilePath, (file) => {
          file._runtime.executionState = EXECUTION_STATES.COMPLETED;
        });
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        const appended: unknown[][] = [];
        internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "draft"]]);
        internal.instances = new Map([["draft", draftInstance(appended)]]);
        let continued = false;
        internal.buildWorkflowInstance = () => ({
          executeContinuationAtRun: async () => {
            continued = true;
          },
        });
        const before = await fs.readFile(run.workingFilePath, "utf8");
        // `$schema` is a key an inline definition rejects (I2).
        const invalid = {
          steps: [{ prompt: "x" }],
          $schema: "https://example.invalid/schema.json",
        } as unknown as AuthoredInlineWorkflowDefinition;
        const refused = /Cannot queue the workflow: .*nothing was queued\./;

        for (const [mutation, position] of [
          [await runMutation(run), QUEUE_POSITION.END],
          [await runMutation(run), QUEUE_POSITION.PARALLEL_WITH_CURRENT],
          [undefined, QUEUE_POSITION.NEXT],
        ] as const) {
          await assert.rejects(
            orchestrator.appendInlineSubWorkflowForClient(
              mutation,
              invalid,
              PANEL_CLIENT_ID,
              position,
              COPY_SOURCE
            ),
            refused
          );
        }

        assert.strictEqual(continued, false);
        assert.deepStrictEqual(appended, []);
        assert.strictEqual(
          await fs.readFile(run.workingFilePath, "utf8"),
          before
        );
        assert.strictEqual(await sources(run.workflowKey), undefined);
      });

      test("an empty definition is refused", async () => {
        const run = await createRun(workspace);
        const { orchestrator } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );

        await assert.rejects(
          orchestrator.appendInlineSubWorkflowForClient(
            undefined,
            { steps: [] } as unknown as AuthoredInlineWorkflowDefinition,
            PANEL_CLIENT_ID
          ),
          /Cannot queue the workflow/
        );
      });

      test("a definition that is not a plain object is refused with nothing written, on every route", async () => {
        const run = await createRun(workspace);
        await patchRun(run.workingFilePath, (file) => {
          file._runtime.executionState = EXECUTION_STATES.COMPLETED;
        });
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        const appended: unknown[][] = [];
        internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "draft"]]);
        internal.instances = new Map([["draft", draftInstance(appended)]]);
        let continued = false;
        internal.buildWorkflowInstance = () => ({
          executeContinuationAtRun: async () => {
            continued = true;
          },
        });
        const before = await fs.readFile(run.workingFilePath, "utf8");

        for (const bad of [
          "child.ctrlyoke.yaml",
          ["steps"],
          null,
          42,
        ] as unknown as AuthoredInlineWorkflowDefinition[]) {
          for (const [mutation, position] of [
            [await runMutation(run), QUEUE_POSITION.END],
            [await runMutation(run), QUEUE_POSITION.PARALLEL_WITH_CURRENT],
            [undefined, QUEUE_POSITION.NEXT],
          ] as const) {
            await assert.rejects(
              orchestrator.appendInlineSubWorkflowForClient(
                mutation,
                bad,
                PANEL_CLIENT_ID,
                position,
                COPY_SOURCE
              ),
              /must be an object; nothing was queued/
            );
          }
        }

        assert.strictEqual(continued, false);
        assert.deepStrictEqual(appended, []);
        assert.strictEqual(
          await fs.readFile(run.workingFilePath, "utf8"),
          before
        );
        assert.strictEqual(await sources(run.workflowKey), undefined);
      });

      test("a template parent accepts a {placeholder} harness inline; a plain parent refuses it", async () => {
        const placeholder = {
          name: "Templated",
          harness: "{harness}",
          steps: [{ prompt: "child" }],
        } as unknown as AuthoredInlineWorkflowDefinition;
        const append = async (template: boolean) => {
          const run = await createRun(workspace);
          await patchRun(run.workingFilePath, (file) => {
            file._runtime.executionState = EXECUTION_STATES.COMPLETED;
            if (template) file._templateMeta = { description: "t" };
          });
          const { orchestrator, internal } = createHarness(
            workspace,
            run.workflowKey,
            run.runRef
          );
          internal.buildWorkflowInstance = () => ({
            executeContinuationAtRun: async () => undefined,
          });
          await orchestrator.appendInlineSubWorkflowForClient(
            await runMutation(run),
            placeholder,
            PANEL_CLIENT_ID
          );
          return readRun(run.workingFilePath);
        };

        const written = await append(true);
        assert.strictEqual(written.steps.length, 2);
        assert.strictEqual(written.steps[1].workflow.harness, "{harness}");
        await assert.rejects(
          append(false),
          /Cannot queue the workflow: .*nothing was queued\./
        );
      });

      test("a stale definition revision is refused with nothing written or recorded", async () => {
        const run = await createRun(workspace);
        await patchRun(run.workingFilePath, (file) => {
          file._runtime.executionState = EXECUTION_STATES.COMPLETED;
        });
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        let continued = false;
        internal.buildWorkflowInstance = () => ({
          executeContinuationAtRun: async () => {
            continued = true;
          },
        });
        const before = await fs.readFile(run.workingFilePath, "utf8");
        const mutation = await runMutation(run);

        await assert.rejects(
          orchestrator.appendInlineSubWorkflowForClient(
            { ...mutation, expectedDefinitionRevision: 99 },
            definition(),
            PANEL_CLIENT_ID,
            QUEUE_POSITION.END,
            COPY_SOURCE
          )
        );

        assert.strictEqual(continued, false);
        assert.strictEqual(
          await fs.readFile(run.workingFilePath, "utf8"),
          before
        );
        assert.strictEqual(await sources(run.workflowKey), undefined);
      });
    });

    suite("a file outside the workspace", () => {
      let outside: string;

      setup(async () => {
        outside = await fs.mkdtemp(
          path.join(os.tmpdir(), "ctrlyoke-append-subworkflow-outside-")
        );
        await fs.writeFile(
          path.join(outside, "child.ctrlyoke.yaml"),
          "steps:\n  - prompt: c\n"
        );
      });

      teardown(async () => {
        await fs.rm(outside, { recursive: true, force: true });
      });

      const outsidePath = () => path.join(outside, "child.ctrlyoke.yaml");

      /** A settled run in a harness whose only workspace root is `workspace`. */
      async function outsideHarness(approvedExternalRoots: string[] = []) {
        const run = await createRun(workspace);
        await patchRun(run.workingFilePath, (file) => {
          file._runtime.executionState = EXECUTION_STATES.COMPLETED;
        });
        const harness = createHarness(workspace, run.workflowKey, run.runRef);
        harness.internal.platform.getWorkspaceRoots = () => [workspace];
        harness.internal.platform.getNamedWorkspaceRoots = () => [];
        harness.internal.platform.getApprovedExternalFileRoots = () =>
          approvedExternalRoots;
        stubParser(harness.internal, { steps: [{ prompt: "c" }] });
        let continued = false;
        harness.internal.buildWorkflowInstance = () => ({
          executeContinuationAtRun: async () => {
            continued = true;
          },
        });
        return { run, ...harness, wasContinued: () => continued };
      }

      test("is refused at queue time with the message its launch would fail with", async () => {
        const { run, orchestrator, internal, wasContinued } =
          await outsideHarness();
        const appended: unknown[][] = [];
        internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "draft"]]);
        internal.instances = new Map([
          [
            "draft",
            {
              getQueueState: () => ({ status: EXECUTION_STATES.IDLE }),
              getPromptFileResolutionInput: idleResolutionInput,
              appendFromFile: async (...args: unknown[]) => {
                appended.push(args);
              },
            },
          ],
        ]);
        const before = await fs.readFile(run.workingFilePath, "utf8");
        const expected = `${subWorkflowUnresolvedMessage(outsidePath())}; nothing was queued.`;
        const isExpected = (error: unknown) =>
          error instanceof Error && error.message === expected;

        // A settled run's addressed append, and an unaddressed in-memory append.
        await assert.rejects(
          orchestrator.appendFromFileForClient(
            await runMutation(run),
            outsidePath(),
            PANEL_CLIENT_ID,
            QUEUE_POSITION.END,
            APPEND_MODES.SUB_WORKFLOW
          ),
          isExpected
        );
        await assert.rejects(
          orchestrator.appendFromFileForClient(
            undefined,
            outsidePath(),
            PANEL_CLIENT_ID,
            QUEUE_POSITION.END,
            APPEND_MODES.SUB_WORKFLOW
          ),
          isExpected
        );

        assert.strictEqual(wasContinued(), false);
        assert.deepStrictEqual(appended, []);
        assert.strictEqual(
          await fs.readFile(run.workingFilePath, "utf8"),
          before
        );
      });

      test("is queued by its absolute path under an approved external root", async () => {
        const { run, orchestrator, wasContinued } = await outsideHarness([
          outside,
        ]);

        await orchestrator.appendFromFileForClient(
          await runMutation(run),
          outsidePath(),
          PANEL_CLIENT_ID,
          QUEUE_POSITION.END,
          APPEND_MODES.SUB_WORKFLOW
        );

        assert.strictEqual(wasContinued(), false);
        const written = await readRun(run.workingFilePath);
        assert.strictEqual(written.steps[1].workflow, outsidePath());
      });

      test("the step editor's pick is built and refused exactly as a queued file is", async () => {
        const { orchestrator, internal } = await outsideHarness();
        internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "draft"]]);
        internal.instances = new Map([
          [
            "draft",
            {
              getQueueState: () => ({ status: EXECUTION_STATES.IDLE }),
              getPromptFileResolutionInput: idleResolutionInput,
            },
          ],
        ]);

        assert.deepStrictEqual(
          await orchestrator.buildSubWorkflowStepReferenceForClient(
            childPath(),
            PANEL_CLIENT_ID
          ),
          { ok: true, workflow: "flows/child.ctrlyoke.yaml" }
        );
        // A client bound to nothing is checked as a fresh instance would be.
        assert.deepStrictEqual(
          await orchestrator.buildSubWorkflowStepReferenceForClient(
            outsidePath(),
            "browser:unbound"
          ),
          { ok: false, message: subWorkflowUnresolvedMessage(outsidePath()) }
        );
      });
    });

    suite("a worktree run", () => {
      let worktree: string;

      setup(async () => {
        worktree = await fs.mkdtemp(
          path.join(os.tmpdir(), "ctrlyoke-append-subworkflow-worktree-")
        );
      });

      teardown(async () => {
        await fs.rm(worktree, { recursive: true, force: true });
      });

      /**
       * A RUNNING instance executing in `worktree`, a linked checkout of
       * `workspace`: the execution workspace a managed worktree run holds.
       */
      function worktreeResolutionInput(): PromptFileResolutionInput {
        return {
          executionWorkspace: {
            stateRoot: workspace,
            executionRoot: worktree,
            sourceCheckoutRoot: workspace,
            executionCheckoutRoot: worktree,
            workspaceRoots: [worktree],
            namedWorkspaceRoots: [
              { name: path.basename(workspace), fsPath: worktree },
            ],
            approvedExternalRoots: [],
          },
          workspaceFolderPath: workspace,
        };
      }

      test("resolves a file that so far exists only on the run's branch, as its launch will, and stores it against the workspace root", async () => {
        const branchOnly = path.join(worktree, "flows", "new.ctrlyoke.yaml");
        await fs.mkdir(path.dirname(branchOnly), { recursive: true });
        await fs.writeFile(branchOnly, "steps:\n  - prompt: c\n");
        const run = await createRun(workspace);
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        internal.platform.getWorkspaceRoots = () => [workspace];
        internal.platform.getNamedWorkspaceRoots = () => [];
        stubParser(internal, { steps: [{ prompt: "c" }] });
        const appended: unknown[][] = [];
        internal.instances = new Map([
          [
            "live",
            {
              getQueueState: () => ({
                workflowKey: run.workflowKey,
                runRef: run.runRef,
                status: EXECUTION_STATES.RUNNING,
              }),
              getPromptFileResolutionInput: worktreeResolutionInput,
              appendFromFile: async (...args: unknown[]) => {
                appended.push(args);
              },
            },
          ],
        ]);

        // The main checkout's resolver, which queue time used to build,
        // refuses it: the file is in neither the workspace nor an approved
        // root. The run's launch resolves from its own checkout.
        const mainCheckout = buildPromptFileResolutionOptions(
          idleResolutionInput(),
          () => []
        );
        assert.strictEqual(
          (
            await resolveSubWorkflowReference(
              branchOnly,
              mainCheckout.promptFileResolver
            )
          ).ok,
          false
        );

        await orchestrator.appendFromFileForClient(
          await runMutation(run),
          branchOnly,
          PANEL_CLIENT_ID,
          QUEUE_POSITION.END,
          APPEND_MODES.SUB_WORKFLOW
        );

        // Named where the source checkout keeps it, so the reference outlives
        // the worktree; the launch finds it in the worktree first.
        assert.deepStrictEqual(appended, [
          [
            branchOnly,
            QUEUE_POSITION.END,
            { type: STEP_TYPES.WORKFLOW, workflow: "flows/new.ctrlyoke.yaml" },
          ],
        ]);
        const launch = buildPromptFileResolutionOptions(
          worktreeResolutionInput(),
          () => []
        );
        assert.deepStrictEqual(
          await resolveSubWorkflowReference(
            "flows/new.ctrlyoke.yaml",
            launch.promptFileResolver
          ),
          { ok: true, path: branchOnly }
        );
      });

      test("still refuses a file outside both checkouts", async () => {
        const outside = await fs.mkdtemp(
          path.join(os.tmpdir(), "ctrlyoke-append-subworkflow-wt-outside-")
        );
        try {
          const outsideFile = path.join(outside, "child.ctrlyoke.yaml");
          await fs.writeFile(outsideFile, "steps:\n  - prompt: c\n");
          const run = await createRun(workspace);
          const { orchestrator, internal } = createHarness(
            workspace,
            run.workflowKey,
            run.runRef
          );
          internal.platform.getWorkspaceRoots = () => [workspace];
          internal.platform.getNamedWorkspaceRoots = () => [];
          stubParser(internal, { steps: [{ prompt: "c" }] });
          const appended: unknown[][] = [];
          internal.instances = new Map([
            [
              "live",
              {
                getQueueState: () => ({
                  workflowKey: run.workflowKey,
                  runRef: run.runRef,
                  status: EXECUTION_STATES.RUNNING,
                }),
                getPromptFileResolutionInput: worktreeResolutionInput,
                appendFromFile: async (...args: unknown[]) => {
                  appended.push(args);
                },
              },
            ],
          ]);

          await assert.rejects(
            orchestrator.appendFromFileForClient(
              await runMutation(run),
              outsideFile,
              PANEL_CLIENT_ID,
              QUEUE_POSITION.END,
              APPEND_MODES.SUB_WORKFLOW
            ),
            (error: unknown) =>
              error instanceof Error &&
              error.message ===
                `${subWorkflowUnresolvedMessage(outsideFile)}; nothing was queued.`
          );
          assert.deepStrictEqual(appended, []);
        } finally {
          await fs.rm(outside, { recursive: true, force: true });
        }
      });
    });

    test("a settled run refuses a file that does not parse, before writing anything", async () => {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      stubParser(internal, null);
      let continued = false;
      internal.buildWorkflowInstance = () => ({
        executeContinuationAtRun: async () => {
          continued = true;
        },
      });
      const before = await fs.readFile(run.workingFilePath, "utf8");

      await assert.rejects(
        orchestrator.appendFromFileForClient(
          await runMutation(run),
          childPath(),
          PANEL_CLIENT_ID,
          QUEUE_POSITION.END,
          APPEND_MODES.SUB_WORKFLOW
        ),
        /Cannot queue child\.ctrlyoke\.yaml: YAML parsing error/
      );
      assert.strictEqual(continued, false);
      assert.strictEqual(
        await fs.readFile(run.workingFilePath, "utf8"),
        before
      );
    });

    test("parallelWithCurrent joins the running step as a promoted group with the workflow step", async () => {
      const run = await createRun(workspace);
      await markRunning(run.workingFilePath);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      const parseCalls = stubParser(internal, { steps: [{ prompt: "c" }] });

      await orchestrator.appendFromFileForClient(
        await runMutation(run),
        childPath(),
        PANEL_CLIENT_ID,
        QUEUE_POSITION.PARALLEL_WITH_CURRENT,
        APPEND_MODES.SUB_WORKFLOW
      );

      assert.deepStrictEqual(parseCalls, [childPath()]);
      const written = await readRun(run.workingFilePath);
      assert.strictEqual(written.steps.length, 2);
      assert.strictEqual(written.steps[1].type, STEP_TYPES.WORKFLOW);
      assert.strictEqual(
        written.steps[1].workflow,
        "flows/child.ctrlyoke.yaml"
      );
      assert.deepStrictEqual(
        written.parallelGroups.map((group: any) => [
          group.startIndex,
          group.endIndex,
        ]),
        [[0, 1]]
      );
      assert.strictEqual(
        written._runtime.activeParallelGroup.groupId,
        written.parallelGroups[0].id
      );
    });

    test("parallelWithCurrent republishes the join's revision to the run's viewers and records its author", async () => {
      const run = await createRun(workspace);
      await markRunning(run.workingFilePath);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      stubParser(internal, { steps: [{ prompt: "c" }] });
      const mutation = await runMutation(run);
      internal.viewAddressRegistry = new Map([
        [PANEL_CLIENT_ID, mutation.address],
        ["browser:watcher", mutation.address],
      ]);
      const operations: string[] = [];
      const identities: any[] = [];
      const recordIdentity = (clientId: string) => (message: unknown) => {
        operations.push(`identity:${clientId}`);
        identities.push(message);
      };
      internal.viewMessageSinks = new Map([
        [PANEL_CLIENT_ID, recordIdentity(PANEL_CLIENT_ID)],
        ["browser:watcher", recordIdentity("browser:watcher")],
      ]);
      internal.invalidateRunViews = async () => {
        operations.push("snapshot");
      };

      await orchestrator.appendFromFileForClient(
        mutation,
        childPath(),
        PANEL_CLIENT_ID,
        QUEUE_POSITION.PARALLEL_WITH_CURRENT,
        APPEND_MODES.SUB_WORKFLOW
      );

      const written = await readRun(run.workingFilePath);
      assert.ok(written.definitionRevision > 1);
      assert.deepStrictEqual(operations, [
        `identity:${PANEL_CLIENT_ID}`,
        "identity:browser:watcher",
        "snapshot",
      ]);
      for (const identity of identities) {
        assert.strictEqual(
          identity.definitionRevision,
          written.definitionRevision
        );
      }
      // The acting client's next edit, still echoing the revision it saw
      // before the join, is reconciled to the join's revision.
      assert.strictEqual(
        internal.reconcileRunRevisions(
          mutation.address,
          PANEL_CLIENT_ID,
          mutation.expectedDefinitionRevision,
          mutation.expectedDescriptorRevision
        ).expectedDefinitionRevision,
        written.definitionRevision
      );
    });

    test("parallelWithCurrent without a run address uses the bound instance's run", async () => {
      const run = await createRun(workspace);
      await markRunning(run.workingFilePath);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      stubParser(internal, { steps: [{ prompt: "c" }] });
      internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "bound"]]);
      internal.instances = new Map([
        [
          "bound",
          {
            getQueueState: () => ({
              workflowKey: run.workflowKey,
              runRef: run.runRef,
              status: EXECUTION_STATES.RUNNING,
            }),
            getExecutionRoot: () => workspace,
            getPromptFileResolutionInput: idleResolutionInput,
          },
        ],
      ]);

      await orchestrator.appendFromFileForClient(
        undefined,
        childPath(),
        PANEL_CLIENT_ID,
        QUEUE_POSITION.PARALLEL_WITH_CURRENT,
        APPEND_MODES.SUB_WORKFLOW
      );

      assert.strictEqual((await readRun(run.workingFilePath)).steps.length, 2);
    });

    suite("parallelWithCurrent refusals", () => {
      async function assertRefused(
        prepare: (workingFilePath: string) => Promise<void>,
        expected: RegExp,
        options: { parsed?: unknown; appendMode?: string } = {}
      ): Promise<void> {
        const run = await createRun(workspace);
        await prepare(run.workingFilePath);
        const { orchestrator, internal } = createHarness(
          workspace,
          run.workflowKey,
          run.runRef
        );
        stubParser(internal, options.parsed ?? { steps: [{ prompt: "c" }] });
        const before = await fs.readFile(run.workingFilePath, "utf8");

        await assert.rejects(
          orchestrator.appendFromFileForClient(
            await runMutation(run),
            childPath(),
            PANEL_CLIENT_ID,
            QUEUE_POSITION.PARALLEL_WITH_CURRENT,
            (options.appendMode ?? APPEND_MODES.SUB_WORKFLOW) as never
          ),
          expected
        );
        assert.strictEqual(
          await fs.readFile(run.workingFilePath, "utf8"),
          before,
          "a refused join writes nothing"
        );
      }

      test("a run that is not RUNNING", async () => {
        await assertRefused(
          async () => undefined,
          /parallelWithCurrent requires a running queue step; run is in state completed/
        );
      });

      test("a run in its final-step phase", async () => {
        await assertRefused(async (workingFilePath) => {
          await markRunning(workingFilePath);
          await patchRun(workingFilePath, (file) => {
            file._runtime.finalStep = { phase: FINAL_STEP_PHASES.FINAL_STEP };
          });
        }, /The final step cannot run in parallel/);
      });

      test("a parallel width of 1", async () => {
        const original = ConfigurationUtils.getDynamicQueueConfig;
        (ConfigurationUtils as any).getDynamicQueueConfig = () => ({
          ...original.call(ConfigurationUtils),
          maxParallelSteps: 1,
        });
        try {
          await assertRefused(markRunning, /Parallel width is 1/);
        } finally {
          (ConfigurationUtils as any).getDynamicQueueConfig = original;
        }
      });

      test("a file child that merges into the checkout the running prompt step edits", async () => {
        await assertRefused(
          markRunning,
          /parallelWithCurrent was rejected: .*merges into the parent's checkout/,
          {
            parsed: {
              steps: [{ prompt: "c" }],
              worktree: { mode: "managed", merge: true },
            },
          }
        );
      });

      test("steps mode", async () => {
        await assertRefused(
          markRunning,
          /Only a workflow queued as a sub-workflow can run alongside/,
          { appendMode: APPEND_MODES.STEPS }
        );
      });

      test("no run to join", async () => {
        const { orchestrator, internal } = createHarness(
          workspace,
          "wf" as never,
          "run" as never
        );
        stubParser(internal, { steps: [{ prompt: "c" }] });
        await assert.rejects(
          orchestrator.appendFromFileForClient(
            undefined,
            childPath(),
            PANEL_CLIENT_ID,
            QUEUE_POSITION.PARALLEL_WITH_CURRENT,
            APPEND_MODES.SUB_WORKFLOW
          ),
          /needs a running workflow/
        );
      });
    });
  });

  test("run-addressed property update pushes properties to run viewers instead of a full snapshot", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prop-invalidate-")
    );
    try {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let snapshotInvalidations = 0;
      internal.invalidateRunViews = async () => {
        snapshotInvalidations += 1;
      };
      const received: any[] = [];
      internal.viewMessageSinks = new Map([
        [PANEL_CLIENT_ID, (message: unknown) => received.push(message)],
      ]);
      const descriptor = await internal.lineageRepository.readDescriptor(
        workspace,
        run.workflowKey
      );

      const result = await orchestrator.updateWorkingFileProperties(
        {
          address: {
            workflowKey: run.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: descriptor.revision,
        },
        { model: "test-model" },
        {},
        PANEL_CLIENT_ID
      );

      assert.strictEqual(result?.appliedKeys.includes("model"), true);
      // A property-only write must not replay the full run snapshot — the
      // webview treats RUN_VIEW_LOADED as a workflow load and redraws the
      // entire output pane.
      assert.strictEqual(snapshotInvalidations, 0);
      assert.strictEqual(
        received.some(
          (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
        ),
        false
      );
      const propertyPushes = received.filter(
        (message) => message.type === MESSAGE_TYPES.WORKFLOW_PROPERTIES_UPDATE
      );
      assert.strictEqual(propertyPushes.length, 1);
      assert.strictEqual(
        propertyPushes[0].workflowProperties.model,
        "test-model"
      );
      // The push carries properties only, never definition steps.
      assert.strictEqual(propertyPushes[0].workflowProperties.steps, undefined);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("run-addressed rename without a resident instance pushes the new name to lineage viewers", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-rename-static-")
    );
    try {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      const received: any[] = [];
      internal.viewMessageSinks = new Map([
        [PANEL_CLIENT_ID, (message: unknown) => received.push(message)],
      ]);
      const before = await internal.lineageRepository.readDescriptor(
        workspace,
        run.workflowKey
      );

      await orchestrator.updateWorkflowName(
        {
          address: {
            workflowKey: run.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: before.revision,
        },
        "renamed",
        PANEL_CLIENT_ID
      );

      // The name lives on the descriptor, so the properties push cannot carry
      // it — the header only updates if the viewer is told explicitly.
      const namePushes = received.filter(
        (message) => message.type === MESSAGE_TYPES.WORKFLOW_NAME_UPDATED
      );
      assert.strictEqual(namePushes.length, 1);
      assert.strictEqual(namePushes[0].workflowName, "renamed");
      const descriptor = await internal.lineageRepository.readDescriptor(
        workspace,
        run.workflowKey
      );
      assert.strictEqual(descriptor.workflowName, "renamed");
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("run-addressed rename on a resident instance persists the name to the lineage descriptor", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-rename-resident-")
    );
    try {
      const run = await createRun(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      const liveRenames: string[] = [];
      // A just-finished run stays resident (retired but still viewed), which
      // routes the rename through the live branch.
      const resident = {
        id: "retired-run-owner",
        getQueueState: () => ({
          workflowKey: run.workflowKey,
          runRef: run.runRef,
        }),
        ownsRunnerLock: () => false,
        resyncWorkingFileFromDisk: async () => undefined,
        updateWorkflowName: async (name: string) => {
          liveRenames.push(name);
        },
      };
      internal.retiredInstances.set(resident.id, resident);
      const before = await internal.lineageRepository.readDescriptor(
        workspace,
        run.workflowKey
      );

      await orchestrator.updateWorkflowName(
        {
          address: {
            workflowKey: run.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: run.runRef,
          },
          expectedDefinitionRevision: 1,
          expectedDescriptorRevision: before.revision,
        },
        "renamed",
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(liveRenames, ["renamed"]);
      const descriptor = await internal.lineageRepository.readDescriptor(
        workspace,
        run.workflowKey
      );
      assert.strictEqual(descriptor.workflowName, "renamed");
      assert.strictEqual(descriptor.revision, before.revision + 1);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  async function createTwoStepRun(workspace: string): Promise<{
    workflowKey: import("../../types/CtrlYokeTypes").WorkflowKey;
    runRef: import("../../types/CtrlYokeTypes").RunRef;
    workingFilePath: string;
  }> {
    const steps = [{ prompt: "prefix" }, { prompt: "suffix" }];
    const manager = new WorkingFileManager({
      getWorkingFilePath: () => undefined,
      getSteps: () => steps,
      getCurrentIndex: () => 2,
      getStatus: () => EXECUTION_STATES.COMPLETED,
      getDefinitionRevision: () => 1,
      setDefinitionRevision: () => undefined,
      getWorkflowName: () => "Rewind",
      mergeDiskSteps: () => [],
      emitStateChange: () => undefined,
      getFinalStepRuntime: () => undefined,
      updateWorkflowProperty: () => undefined,
    });
    const { workflowKey } = await manager.createWorkingFile(
      "rewind",
      steps,
      workspace,
      "Rewind"
    );
    const promoted = await manager.promoteToNewRun(
      workspace,
      workflowKey,
      Date.now()
    );
    return { workflowKey, ...promoted };
  }

  test("discard invalidation identifies the intentional definition rollback", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-discard-rewind-")
    );
    try {
      const run = await createTwoStepRun(workspace);
      const rewind = await WorkingFileManager.beginPendingRewind(
        workspace,
        run.workflowKey,
        run.runRef,
        1,
        1,
        (
          await new WorkflowLineageRepository().readDescriptor(
            workspace,
            run.workflowKey
          )
        ).revision
      );
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let residentResyncs = 0;
      const resident = {
        id: "resident-run-instance",
        getQueueState: () => ({
          workflowKey: run.workflowKey,
          runRef: run.runRef,
        }),
        resyncWorkingFileFromDisk: async () => {
          residentResyncs += 1;
        },
      };
      internal.instances.set(resident.id, resident);
      let invalidation: unknown[] | undefined;
      internal.invalidateRunViews = async (...args: unknown[]) => {
        invalidation = args;
      };

      const discarded = await orchestrator.discardContinuationAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        rewind.definitionRevision,
        rewind.descriptorRevision,
        false,
        PANEL_CLIENT_ID
      );

      assert.strictEqual(discarded.discarded, true);
      assert.strictEqual(residentResyncs, 1);
      assert.deepStrictEqual(invalidation, [
        run.workflowKey,
        run.runRef,
        {
          fromRevision: rewind.definitionRevision,
          restoredRevision: 1,
          descriptorRevision: rewind.descriptorRevision + 1,
        },
      ]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("continuing a run with a pending rewind commits the rewind instead of rejecting it", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-continue-rewind-")
    );
    try {
      const run = await createTwoStepRun(workspace);
      const rewind = await WorkingFileManager.beginPendingRewind(
        workspace,
        run.workflowKey,
        run.runRef,
        1,
        1,
        (
          await new WorkflowLineageRepository().readDescriptor(
            workspace,
            run.workflowKey
          )
        ).revision
      );
      const pending = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        run.workflowKey
      );
      assert.strictEqual(pending.pendingEdit?.kind, "rewind");

      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let executed: [string, string, number] | undefined;
      internal.buildWorkflowInstance = () => ({
        executeContinuationAtRun: async (...args: [string, string, number]) => {
          executed = args;
        },
      });

      await orchestrator.continueAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        rewind.definitionRevision,
        rewind.descriptorRevision,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(executed?.slice(0, 3), [
        run.workflowKey,
        run.runRef,
        rewind.definitionRevision,
      ]);
      const after = await new WorkflowLineageRepository().readDescriptor(
        workspace,
        run.workflowKey
      );
      assert.strictEqual(
        after.pendingEdit,
        undefined,
        "continuation must clear the pending rewind marker"
      );
      const workingFile = JSON.parse(
        await fs.readFile(run.workingFilePath, "utf8")
      );
      assert.strictEqual(
        workingFile._runtime?.pendingRewind,
        undefined,
        "continuation must strip the runtime rewind marker"
      );
      assert.strictEqual(
        workingFile.definitionRevision,
        rewind.definitionRevision,
        "committing a rewind must not change the definition revision"
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  /** A rewind whose descriptor edit was committed but whose run-file flag was written back. */
  async function createOrphanedRewind(workspace: string) {
    const run = await createTwoStepRun(workspace);
    const lineage = new WorkflowLineageRepository();
    const rewind = await WorkingFileManager.beginPendingRewind(
      workspace,
      run.workflowKey,
      run.runRef,
      1,
      1,
      (await lineage.readDescriptor(workspace, run.workflowKey)).revision
    );
    const committed = await WorkingFileManager.commitPendingRewind(
      workspace,
      run.workflowKey,
      run.runRef,
      rewind.definitionRevision,
      rewind.descriptorRevision
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.workingFilePath, "utf8")
    );
    workingFile._runtime = {
      ...workingFile._runtime,
      pendingRewind: {
        fromStepIndex: 1,
        baseDefinitionRevision: rewind.definitionRevision,
      },
    };
    await fs.writeFile(run.workingFilePath, JSON.stringify(workingFile));
    return { run, committed };
  }

  test("continuing clears a run-file pendingRewind the descriptor no longer backs", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-continue-orphan-rewind-")
    );
    try {
      const { run, committed } = await createOrphanedRewind(workspace);
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef
      );
      let executed = false;
      internal.buildWorkflowInstance = () => ({
        executeContinuationAtRun: async () => {
          executed = true;
        },
      });

      await orchestrator.continueAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        committed.definitionRevision,
        committed.descriptorRevision,
        PANEL_CLIENT_ID
      );

      assert.strictEqual(executed, true);
      const workingFile = JSON.parse(
        await fs.readFile(run.workingFilePath, "utf8")
      );
      assert.strictEqual(
        workingFile._runtime?.pendingRewind,
        undefined,
        "an orphaned flag must not survive a continuation"
      );
      assert.strictEqual(
        workingFile.definitionRevision,
        committed.definitionRevision
      );
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });

  test("continuing drops the in-memory pending rewind from every resident instance bound to the run", async () => {
    const workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-continue-clears-memory-")
    );
    try {
      const run = await createTwoStepRun(workspace);
      const rewind = await WorkingFileManager.beginPendingRewind(
        workspace,
        run.workflowKey,
        run.runRef,
        1,
        1,
        (
          await new WorkflowLineageRepository().readDescriptor(
            workspace,
            run.workflowKey
          )
        ).revision
      );
      const cleared: string[] = [];
      const resident = (id: string, runRef = run.runRef) => ({
        id,
        getQueueState: () => ({
          status: EXECUTION_STATES.IDLE,
          workflowKey: run.workflowKey,
          runRef,
        }),
        getExecutionRunRef: () => undefined,
        clearPendingRewind: () => {
          cleared.push(id);
        },
        executeContinuationAtRun: async () => undefined,
      });
      const { orchestrator, internal } = createHarness(
        workspace,
        run.workflowKey,
        run.runRef,
        resident("live")
      );
      internal.retiredInstances = new Map([
        ["retired", resident("retired")],
        ["other-run", resident("other-run", "run-other" as never)],
      ]);

      await orchestrator.continueAtRun(
        { workflowKey: run.workflowKey, runRef: run.runRef },
        rewind.definitionRevision,
        rewind.descriptorRevision,
        PANEL_CLIENT_ID
      );

      assert.deepStrictEqual(cleared, ["live", "retired"]);
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});

suite("WorkflowOrchestrator client view addressing", () => {
  test("adopts an instance's own lineage for the clients bound to it", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const previousKey = "previous-lineage" as never;
    const newKey = "new-lineage" as never;

    internal.viewerRegistry = new Map([
      ["client-a", "new-instance"],
      ["client-b", "other-instance"],
    ]);
    internal.viewAddressRegistry = new Map([
      [
        "client-a",
        { workflowKey: previousKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      ],
      [
        "client-b",
        { workflowKey: previousKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      ],
    ]);

    internal.workflowInstanceRegistry.adoptInstanceLineageAddress(
      { id: "new-instance" },
      {
        workflowKey: newKey,
      }
    );

    assert.deepStrictEqual(orchestrator.getViewAddress("client-a"), {
      workflowKey: newKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    assert.deepStrictEqual(orchestrator.getViewAddress("client-b"), {
      workflowKey: previousKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
  });

  // Regression: `promoteToNewRun` sets the queue's RunRef and emits *while the
  // queue is still idle*, so this adoption always runs before the RUNNING
  // transition that calls `syncExecutingRunViews`. Silently repointing the
  // draft holder here therefore consumed the only evidence that client had not
  // been shown the run, and the sync — whose guard is `kind === "draft"` —
  // became unreachable: every promotion in nine sessions of logs pushed zero
  // run views, leaving the dashboard offering "Run draft" for a finished run.
  test("leaves a promoted lineage's draft holder addressable for the run-view push", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "promoted-lineage" as never;
    const runRef = "run-2026-07-21T10-00-00-000Z" as never;

    internal.viewerRegistry = new Map([["client-a", "instance"]]);
    internal.viewAddressRegistry = new Map([
      ["client-a", { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }],
    ]);

    internal.workflowInstanceRegistry.adoptInstanceLineageAddress(
      { id: "instance" },
      { workflowKey, runRef }
    );

    assert.deepStrictEqual(
      orchestrator.getViewAddress("client-a"),
      { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      "the draft address must survive adoption so syncExecutingRunViews can recognise this client"
    );
  });

  test("keeps a client reading an older run of the promoted lineage on that run", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "promoted-lineage" as never;
    const olderRun = "run-2026-07-21T09-00-00-000Z" as never;
    const newRun = "run-2026-07-21T10-00-00-000Z" as never;

    internal.viewerRegistry = new Map([["reader", "instance"]]);
    internal.viewAddressRegistry = new Map([
      [
        "reader",
        { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef: olderRun },
      ],
    ]);

    internal.workflowInstanceRegistry.adoptInstanceLineageAddress(
      { id: "instance" },
      { workflowKey, runRef: newRun }
    );

    assert.deepStrictEqual(
      orchestrator.getViewAddress("reader"),
      { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef: olderRun },
      "only the run's initiator follows a promotion; a history reader keeps its view"
    );
  });

  // The whole promotion sequence, in the order the instance emits it: the
  // RunRef lands on an idle queue (adoption), then the queue goes RUNNING
  // (sync). Asserting the two together is what the separate unit tests missed.
  test("publishes the promoted run to the draft holder across the full emit sequence", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "promoted-lineage" as never;
    const runRef = "run-2026-07-21T10-00-00-000Z" as never;
    const instance = {
      id: "instance",
      getQueueState: () => ({ workflowKey, runRef }),
    };

    internal.viewerRegistry = new Map([["client-a", "instance"]]);
    internal.viewAddressRegistry = new Map([
      ["client-a", { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }],
    ]);
    internal.viewMessageSinks = new Map([["client-a", () => undefined]]);
    const loaded: unknown[] = [];
    internal.publishRunViewToClients = async (address: unknown) => {
      loaded.push(address);
    };

    internal.workflowInstanceRegistry.adoptInstanceLineageAddress(instance, {
      workflowKey,
      runRef,
    });
    internal.syncExecutingRunViews(instance);
    // RUNNING is emitted many times per run; only the first may publish.
    internal.syncExecutingRunViews(instance);

    assert.deepStrictEqual(loaded, [
      { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef },
    ]);
    assert.deepStrictEqual(orchestrator.getViewAddress("client-a"), {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef,
    });
  });

  test("moves a sink-less draft holder off the deleted draft even though it cannot be shown the run", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "promoted-lineage" as never;
    const runRef = "run-2026-07-21T10-00-00-000Z" as never;

    internal.viewerRegistry = new Map([["client-a", "instance"]]);
    internal.viewAddressRegistry = new Map([
      ["client-a", { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }],
    ]);
    internal.viewMessageSinks = new Map();
    internal.publishRunViewToClients = async () => {
      assert.fail("a client with no sink cannot be published to");
    };

    internal.syncExecutingRunViews({
      id: "instance",
      getQueueState: () => ({ workflowKey, runRef }),
    });

    assert.deepStrictEqual(orchestrator.getViewAddress("client-a"), {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef,
    });
  });

  // Driven through the instance's real `onDidChangeState` listener, because the
  // defect this guards is in the *wiring*: a run start that throws after its
  // promotion published the run (harness unavailable, lock contention, timeline
  // init) never reaches RUNNING, and the draft those clients address was
  // deleted by that promotion. Syncing only on RUNNING stranded them on a file
  // that no longer exists while their definition sat in the promoted run.
  test("lands a draft holder on the promoted run when the start fails before RUNNING", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    const workflowKey = "failed-start-lineage" as never;
    const runRef = "run-2026-07-30T14-00-00-000Z" as never;

    internal.platform = new MockPlatform(os.tmpdir());
    internal.currentWorkspaceFolderPath = os.tmpdir();
    internal.instances = new Map();
    internal.retiredInstances = new Map();
    internal.viewerRegistry = new Map();
    internal.viewAddressRegistry = new Map();
    internal.viewMessageSinks = new Map();
    internal.externallyCreatedInstanceIds = new Set<string>();
    internal.announcedExternalWorkflowIds = new Set<string>();
    // A real instance broadcasts state through the hub as an IDashboardSink;
    // this test is about view addressing, so every notification is a no-op.
    internal.dashboardBroadcastHub = new Proxy(
      {},
      { get: () => () => undefined }
    );
    internal.resolveDetectorIntegration = () => ({});
    internal.propagateWorkflowNameToIntegrations = () => undefined;
    internal.updateStatusBar = () => undefined;

    const instance = internal.buildWorkflowInstance();
    internal.viewerRegistry.set("client-a", instance.id);
    internal.viewAddressRegistry.set("client-a", {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    internal.viewMessageSinks.set("client-a", () => undefined);
    const loaded: unknown[] = [];
    internal.publishRunViewToClients = async (address: unknown) => {
      loaded.push(address);
    };

    // The promotion published its run, then the start threw: the queue carries
    // the new RunRef and the runtime reports ERROR without ever having run.
    const queue = instance.promptQueue as any;
    queue.state.workflowKey = workflowKey;
    queue.state.runRef = runRef;
    (instance as any).workflowRuntime.fail();
    queue.emitStateChange();

    assert.deepStrictEqual(
      loaded,
      [{ workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef }],
      "the failed start's run must be published to the stranded draft holder"
    );
    assert.deepStrictEqual(orchestrator.getViewAddress("client-a"), {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef,
    });
  });

  // Guards the commit-message-generation background-run fix: an externally
  // created instance (createExternalWorkflowInstance) must still be announced
  // to the dashboard once it starts running — so it shows up in the Running
  // list — without ever being adopted as the panel's viewed workflow, and
  // without disturbing whatever the panel was already viewing.
  test("announces an externally-created instance without adopting it as the panel's view", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    internal.platform = new MockPlatform(os.tmpdir());
    internal.currentWorkspaceFolderPath = os.tmpdir();
    internal.instances = new Map();
    internal.retiredInstances = new Map();
    internal.PANEL_CLIENT_ID = PANEL_CLIENT_ID;
    internal.viewerRegistry = new Map([[PANEL_CLIENT_ID, "panel-instance"]]);
    internal.viewAddressRegistry = new Map();
    internal.viewMessageSinks = new Map();
    internal.externallyCreatedInstanceIds = new Set<string>();
    internal.announcedExternalWorkflowIds = new Set<string>();

    const addedSummaries: unknown[] = [];
    internal.dashboardBroadcastHub = new Proxy(
      {},
      {
        get: (_target: unknown, prop: string) => {
          if (prop === "notifyWorkflowAdded") {
            return (summary: unknown) => addedSummaries.push(summary);
          }
          return () => undefined;
        },
      }
    );
    internal.resolveDetectorIntegration = () => ({});
    internal.propagateWorkflowNameToIntegrations = () => undefined;
    internal.updateStatusBar = () => undefined;

    const instance: any = internal.createExternalWorkflowInstance();
    assert.ok(
      internal.externallyCreatedInstanceIds.has(instance.id),
      "the instance must be marked as externally created"
    );
    assert.strictEqual(
      internal.instances.get(instance.id),
      instance,
      "the instance must already be registered before its prompt loads"
    );

    // Simulate the instance reaching RUNNING, as executeLoadedPromptFile()
    // would after the caller's prompt finishes loading.
    instance.promptQueue.state.workflowKey = "commit-message-generation";
    instance.workflowRuntime.startExecution();
    instance.promptQueue.emitStateChange();

    assert.strictEqual(
      addedSummaries.length,
      1,
      "a background instance must still be announced to the dashboard exactly once"
    );
    assert.strictEqual(
      internal.getViewedWorkflowId(PANEL_CLIENT_ID),
      "panel-instance",
      "the panel's viewed workflow must not change for a background instance"
    );

    // A second RUNNING/PAUSED transition must not re-announce it.
    instance.workflowRuntime.pause();
    instance.promptQueue.emitStateChange();
    assert.strictEqual(
      addedSummaries.length,
      1,
      "the one-shot announce guard must prevent a duplicate notifyWorkflowAdded"
    );
  });

  test("drops the previous lineage's address when a client switches to a blank workflow", () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;

    internal.viewerRegistry = new Map([["client-a", "old-instance"]]);
    internal.viewAddressRegistry = new Map([
      [
        "client-a",
        {
          workflowKey: "old-lineage" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
      ],
    ]);
    internal.instances = new Map([
      ["blank-instance", { getQueueState: () => ({}) }],
    ]);
    internal.retiredInstances = new Map();

    internal.setViewedWorkflowId("client-a", "blank-instance");

    assert.strictEqual(orchestrator.getViewAddress("client-a"), null);
  });

  test("has no identity to publish before a client's workflow has a lineage", async () => {
    const orchestrator = createTestOrchestrator();
    const internal = orchestrator as any;
    internal.currentWorkspaceFolderPath = os.tmpdir();
    internal.viewAddressRegistry = new Map([["client-a", null]]);

    assert.strictEqual(await orchestrator.getViewIdentity("client-a"), null);
  });
});
