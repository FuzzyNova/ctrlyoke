import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, test } from "mocha";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  recordedRanWith,
  SubWorkflowLauncher,
} from "../../core/orchestration/SubWorkflowLauncher";
import { TypedEmitter } from "../../utils/TypedEmitter";
import type {
  ChildDefinitionSeed,
  ChildRunLaunchContext,
  RunAddress,
  SubWorkflowInstance,
  SubWorkflowInstanceOptions,
  SubWorkflowLaunchRequest,
} from "../../types/SubWorkflowTypes";
import {
  readSubWorkflowRanWith,
  SUB_WORKFLOW_SOURCE_KINDS,
} from "../../types/SubWorkflowTypes";
import type {
  PromptFile,
  PromptStep,
  QueueState,
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  PROMPT_TERMINAL_STATUS,
  STEP_TYPES,
  STEP_STATUS,
  SUB_WORKFLOW_CANCELLATION_SOURCES,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";

/** A settled child's run file holding `steps`. */
function settledRunFile(steps: WorkflowStep[]): WorkingFile {
  return {
    steps,
    startedAt: 1,
    definitionRevision: 1,
    _runtime: {
      currentIndex: steps.length,
      executionState: EXECUTION_STATES.COMPLETED,
    },
  };
}

type Scenario =
  | "completed"
  | "mid-run-error"
  | "paused"
  | "startup-error"
  | "stopped"
  | "throw";

class FakeChild implements SubWorkflowInstance {
  readonly id = "child-instance";
  loadResult = true;
  loadError?: Error;
  executeCalls = 0;
  stopCalls = 0;
  status: QueueState["status"] = EXECUTION_STATES.IDLE;
  steps: QueueState["steps"] = [
    { prompt: "child", _runtime: {} } as QueueState["steps"][number],
  ];
  results: QueueState["results"] = [
    {
      prompt: "child",
      status: STEP_STATUS.PENDING,
      timestamp: new Date(0),
    },
  ];
  worktree?: PromptFile & {
    _runtime?: {
      worktree?: {
        schemaVersion: 1;
        mode: typeof WORKTREE_MODES.MANAGED;
        origin: "created";
        branchName: string;
        worktreePath: string;
        executionRoot: string;
        executionCheckoutRoot: string;
        sourceCheckoutRoot: string;
        namedWorkspaceRoots: [];
        baseCommit: string;
        lifecycleOwner: "workflow";
        lifecycleState: "active";
        directoryState: "present";
        branchState: "present";
      };
    };
  };

  private readonly stateEmitter = new TypedEmitter<QueueState>();
  private readonly disposeEmitter = new TypedEmitter<void>();
  private readonly cycleStartEmitter = new TypedEmitter<void>();
  /** Live `onDidChangeState`/`onDidDispose` subscriptions. */
  stateListeners = 0;
  disposeListeners = 0;
  /** Awaited before an execution cycle reports that it started. */
  cycleStartGate?: Promise<void>;
  /** The execution never reaches the point where its cycle starts. */
  skipCycleStart = false;

  private async startCycle(): Promise<void> {
    if (this.skipCycleStart) return;
    if (this.cycleStartGate) await this.cycleStartGate;
    this.cycleStartEmitter.fire();
  }

  onDidStartExecutionCycle(listener: () => void): { dispose(): void } {
    return this.cycleStartEmitter.event(listener);
  }

  setStatus(status: QueueState["status"]): void {
    this.status = status;
    this.stateEmitter.fire(this.promptQueue.getState());
  }

  /** Extra `_runtime` the step records when a completed scenario runs it. */
  completedRuntime: { harness?: string; model?: string } = {};

  /** The child's run file, when a test puts one on disk. */
  workingFilePath?: string;

  readonly promptQueue = {
    getState: (): QueueState => ({
      status: this.status,
      stopped: false,
      totalPausedDuration: 0,
      currentIndex: 0,
      parallelGroups: [],
      completedIndices: new Set(),
      totalExecutionTime: 0,
      queueExtensions: 0,
      definitionRevision: 0,
      workflowKey: "child-key" as WorkflowKey,
      runRef: "run-child" as RunRef,
      ...(this.workingFilePath !== undefined
        ? { workingFilePath: this.workingFilePath }
        : {}),
      results: this.results,
      steps: this.steps,
    }),
    onDidChangeState: (listener: (state: QueueState) => void) => {
      this.stateListeners += 1;
      const subscription = this.stateEmitter.event(listener);
      return {
        dispose: () => {
          this.stateListeners -= 1;
          subscription.dispose();
        },
      };
    },
    getWorkflowFile: () =>
      this.worktree ?? ({ steps: [{ prompt: "child" }] } as PromptFile),
  };

  fileLoadArgs?: Parameters<SubWorkflowInstance["loadPromptFile"]>;
  async loadPromptFile(
    ...args: Parameters<SubWorkflowInstance["loadPromptFile"]>
  ): Promise<boolean> {
    this.fileLoadArgs = args;
    if (this.loadError) throw this.loadError;
    return this.loadResult;
  }

  memoryLoadArgs?: Parameters<SubWorkflowInstance["loadFromMemoryOrThrow"]>;
  memoryLoadOptions?: Parameters<
    SubWorkflowInstance["loadFromMemoryOrThrow"]
  >[2];
  async loadFromMemoryOrThrow(
    ...args: Parameters<SubWorkflowInstance["loadFromMemoryOrThrow"]>
  ): Promise<string | undefined> {
    this.memoryLoadArgs = args;
    this.memoryLoadOptions = args[2];
    if (this.loadError) throw this.loadError;
    return this.loadResult ? "memory" : undefined;
  }

  async executeLoadedPromptFile(): Promise<void> {
    this.executeCalls += 1;
    await this.startCycle();
    if (this.executionGate) await this.executionGate;
    await Promise.resolve();
    if (this.status === EXECUTION_STATES.STOPPED) return;
    if (this.nextScenario === "completed") {
      this.steps[0]._runtime = { startedAt: 1, ...this.completedRuntime };
      this.status = EXECUTION_STATES.COMPLETED;
      this.results[0].status = STEP_STATUS.COMPLETED;
    } else if (this.nextScenario === "mid-run-error") {
      this.steps[0]._runtime = { startedAt: 1 };
      this.status = EXECUTION_STATES.ERROR;
      this.results[0].status = STEP_STATUS.FAILED;
    } else if (this.nextScenario === "paused") {
      this.steps[0]._runtime = { startedAt: 1 };
      this.status = EXECUTION_STATES.PAUSED;
    } else if (this.nextScenario === "startup-error") {
      this.status = EXECUTION_STATES.ERROR;
    } else if (this.nextScenario === "throw") {
      throw new Error("unexpected execution failure");
    }
  }

  continuationError?: Error;
  continuationOptions?: Parameters<
    SubWorkflowInstance["executeContinuationAtAddress"]
  >[3];
  continuationAddress?: RunAddress;
  async executeContinuationAtAddress(
    ...args: Parameters<SubWorkflowInstance["executeContinuationAtAddress"]>
  ): Promise<void> {
    this.continuationAddress = args[0];
    this.continuationOptions = args[3];
    this.executeCalls += 1;
    this.status = EXECUTION_STATES.RUNNING;
    await this.startCycle();
    await Promise.resolve();
    if (this.continuationError) throw this.continuationError;
  }

  nextScenario: Scenario = "completed";
  executionGate?: Promise<void>;
  releaseExecution?: () => void;
  pauseCalls = 0;
  cancelPauseCalls = 0;
  async pause(): Promise<void> {
    this.pauseCalls += 1;
  }
  async cancelPause(): Promise<void> {
    this.cancelPauseCalls += 1;
  }
  resumeCalls = 0;
  /** Holds a resumed run open, as a real resume awaits the remaining run. */
  resumeGate?: Promise<void>;
  resumeError?: Error;
  async resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.resumeError) {
      await Promise.resolve();
      throw this.resumeError;
    }
    this.setStatus(EXECUTION_STATES.RUNNING);
    await this.resumeGate;
    this.results[0].status = STEP_STATUS.COMPLETED;
    this.setStatus(EXECUTION_STATES.COMPLETED);
  }
  async whenExecutionSettled(): Promise<void> {}
  onDidDispose(listener: () => void): { dispose(): void } {
    this.disposeListeners += 1;
    const subscription = this.disposeEmitter.event(listener);
    return {
      dispose: () => {
        this.disposeListeners -= 1;
        subscription.dispose();
      },
    };
  }
  dispose(): void {
    this.disposeEmitter.fire();
  }
  async stop(): Promise<void> {
    this.stopCalls += 1;
    this.status = EXECUTION_STATES.STOPPED;
  }
}

class FakeFactory {
  readonly child = new FakeChild();
  options?: SubWorkflowInstanceOptions;
  create = (options: SubWorkflowInstanceOptions): SubWorkflowInstance => {
    this.options = options;
    return this.child;
  };
}

const FILE_SEED: ChildDefinitionSeed = {
  wrapper: {
    type: STEP_TYPES.WORKFLOW,
    workflow: "child.ctrlyoke.yaml",
    resolvedWorkflow: {
      definition: { steps: [{ prompt: "child" }] },
      sourcePath: "/tmp/child.ctrlyoke.yaml",
      sourceHash: "hash",
      loadedAt: 1,
    },
  },
  source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
  displayName: "child",
};

function request(): SubWorkflowLaunchRequest {
  return {
    source: {
      kind: SUB_WORKFLOW_SOURCE_KINDS.FILE,
      displayName: "child",
      definitionSeed: FILE_SEED,
      referenceBase: {
        sourceDefinitionPath: "/tmp/child.ctrlyoke.yaml",
        trustIdentityPath: "/tmp/child.ctrlyoke.yaml",
        sourceCheckoutRoot: "/tmp",
      },
    },
    ancestorPaths: ["/tmp/root.ctrlyoke.yaml", "/tmp/child.ctrlyoke.yaml"],
    parent: {
      workflowKey: "parent-key" as WorkflowKey,
      runRef: "run-parent" as RunRef,
      phase: "queue",
      stepId: "step-1",
    },
    parentExecution: { executionRoot: "/tmp", executionCheckoutRoot: "/tmp" },
    delegationChain: [],
    stateRoot: "/tmp/state",
    concurrent: false,
  };
}

suite("SubWorkflowLauncher", () => {
  test("loads a file child through the one load call, from its seed, and forwards concurrent", async () => {
    const factory = new FakeFactory();
    const launcher = new SubWorkflowLauncher(factory.create);
    const base = request();
    const handle = await launcher.launch({
      ...base,
      launchContext: { executionRoot: "/tmp" } as ChildRunLaunchContext,
      concurrent: true,
    });
    await handle.done;
    assert.equal(factory.options?.concurrent, true);
    assert.strictEqual(factory.child.fileLoadArgs, undefined);
    assert.strictEqual(factory.child.memoryLoadArgs?.[1], "child");
    assert.strictEqual(
      factory.child.memoryLoadOptions?.definitionSeed,
      FILE_SEED
    );
    assert.deepStrictEqual(
      factory.child.memoryLoadOptions?.parentDefinition,
      base.source.referenceBase
    );
  });

  test("hands the request's delegation chain to the child only through its load and continuation options", async () => {
    const chain = ["root-token", "child-token"];
    const fileFactory = new FakeFactory();
    await (
      await new SubWorkflowLauncher(fileFactory.create).launch({
        ...request(),
        delegationChain: chain,
      })
    ).done;
    assert.deepStrictEqual(
      fileFactory.child.memoryLoadOptions?.delegationChain,
      chain
    );
    assert.ok(
      !("delegationChain" in (fileFactory.options ?? {})),
      "the instance factory must not carry the chain"
    );

    const inlineFactory = new FakeFactory();
    await (
      await new SubWorkflowLauncher(inlineFactory.create).launch({
        ...request(),
        source: {
          kind: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
          definitionSeed: FILE_SEED,
          definition: { steps: [{ prompt: "child" }] },
          displayName: "inline child",
          referenceBase: {},
        },
        delegationChain: chain,
      })
    ).done;
    assert.deepStrictEqual(
      inlineFactory.child.memoryLoadOptions?.delegationChain,
      chain
    );
  });

  test("runs parent dirty-check only for a fresh child with worktree enabled", async () => {
    const factory = new FakeFactory();
    let checks = 0;
    factory.child.worktree = {
      steps: [{ prompt: "child" }],
      worktree: true,
    } as PromptFile;
    const launchRequest = request();
    launchRequest.parentExecution.prepareWorktreeChild = async () => {
      checks += 1;
    };
    await new SubWorkflowLauncher(factory.create).launch(launchRequest);
    assert.strictEqual(checks, 1);

    factory.child.worktree = {
      steps: [{ prompt: "child" }],
      worktree: false,
    } as PromptFile;
    await new SubWorkflowLauncher(factory.create).launch(launchRequest);
    assert.strictEqual(checks, 1);
  });

  test("reports a parent dirty-check rejection as failedToStart", async () => {
    const factory = new FakeFactory();
    factory.child.worktree = {
      steps: [{ prompt: "child" }],
      worktree: true,
    } as PromptFile;
    const launchRequest = request();
    launchRequest.parentExecution.prepareWorktreeChild = async () => {
      throw new Error("dirty parent");
    };
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      launchRequest
    );
    assert.deepStrictEqual(await handle.done, {
      status: PROMPT_TERMINAL_STATUS.FAILED,
      failedToStart: true,
      failureMessage: "dirty parent",
      worktree: undefined,
    });
    assert.strictEqual(factory.child.executeCalls, 0);
  });

  test("maps a completed child and projects its worktree", async () => {
    const factory = new FakeFactory();
    factory.child.worktree = {
      steps: [{ prompt: "child" }],
      _runtime: {
        worktree: {
          schemaVersion: 1,
          mode: WORKTREE_MODES.MANAGED,
          origin: "created",
          branchName: "child-branch",
          worktreePath: "/tmp/worktree",
          executionRoot: "/tmp/worktree",
          executionCheckoutRoot: "/tmp/worktree",
          sourceCheckoutRoot: "/tmp/source",
          namedWorkspaceRoots: [],
          baseCommit: "abc",
          lifecycleOwner: "workflow",
          lifecycleState: "active",
          directoryState: "present",
          branchState: "present",
        },
      },
    };
    const launcher = new SubWorkflowLauncher(factory.create);
    const handle = await launcher.launch(request());
    assert.equal(handle.address.workflowKey, "child-key");
    assert.deepEqual(await handle.done, {
      status: PROMPT_TERMINAL_STATUS.COMPLETED,
      worktree: {
        mode: WORKTREE_MODES.MANAGED,
        branchName: "child-branch",
        baseCommit: "abc",
        finalBranchTip: undefined,
        changedFileCount: undefined,
        landingOutcome: undefined,
        mergeOutcome: undefined,
        conflictFiles: undefined,
      },
    });
    assert.equal(factory.options?.concurrent, false);
    assert.deepEqual(factory.options?.ancestorPaths, [
      "/tmp/root.ctrlyoke.yaml",
      "/tmp/child.ctrlyoke.yaml",
    ]);
  });

  test("projects the worktree from the child's run file, which the queue never holds in memory", async () => {
    const directory = makeTempDir("ctrlyoke-launcher-worktree-");
    try {
      const factory = new FakeFactory();
      factory.child.workingFilePath = path.join(
        directory,
        "workflow.ctrlyoke.json"
      );
      await fs.writeFile(
        factory.child.workingFilePath,
        JSON.stringify({
          steps: [{ type: "script", script: "true" }],
          _runtime: {
            currentIndex: 1,
            executionState: EXECUTION_STATES.COMPLETED,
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
              changedFileCount: 1,
              landingOutcome: "landed",
              lifecycleOwner: "ctrlyoke",
              lifecycleState: "settled",
              directoryState: "removed",
              branchState: "present",
              updatedAt: 1,
            },
          },
        })
      );
      const launcher = new SubWorkflowLauncher(factory.create);

      const result = await (await launcher.launch(request())).done;

      assert.deepStrictEqual(result.worktree, {
        mode: WORKTREE_MODES.MANAGED,
        branchName: "ctrlyoke/lane/run-1",
        baseCommit: "abc",
        finalBranchTip: "def",
        changedFileCount: 1,
        landingOutcome: "landed",
        mergeOutcome: undefined,
        conflictFiles: undefined,
      });
    } finally {
      removeTempDir(directory);
    }
  });

  test("records what the child's last started prompt step ran with, from its run file", async () => {
    const directory = makeTempDir("ctrlyoke-launcher-ran-with-");
    try {
      const factory = new FakeFactory();
      factory.child.workingFilePath = path.join(
        directory,
        "workflow.ctrlyoke.json"
      );
      await fs.writeFile(
        factory.child.workingFilePath,
        JSON.stringify({
          steps: [
            {
              prompt: "plan",
              _runtime: { harness: "codex-cli", model: "gpt-early" },
            },
            {
              prompt: "build",
              _runtime: { harness: "claude-cli", model: "opus" },
            },
            { type: "script", script: "true", _runtime: {} },
            // Never started: not what the child ran with.
            { prompt: "skipped", _runtime: {} },
          ],
          _runtime: {
            currentIndex: 4,
            executionState: EXECUTION_STATES.COMPLETED,
          },
        })
      );

      const result = await (
        await new SubWorkflowLauncher(factory.create).launch(request())
      ).done;

      assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.COMPLETED);
      assert.deepStrictEqual(result.ranWith, {
        harness: "claude-cli",
        model: "opus",
      });
    } finally {
      removeTempDir(directory);
    }
  });

  test("falls back to the in-memory steps for what the child ran with when its run file cannot be read", async () => {
    const factory = new FakeFactory();
    factory.child.workingFilePath = "/tmp/missing/workflow.ctrlyoke.json";
    factory.child.completedRuntime = { harness: "claude-cli" };
    const launcher = new SubWorkflowLauncher(
      factory.create,
      undefined,
      async () => {
        throw new Error("ENOENT");
      }
    );

    const result = await (await launcher.launch(request())).done;

    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.COMPLETED);
    assert.deepStrictEqual(result.ranWith, { harness: "claude-cli" });
  });

  test("falls back to the in-memory steps when the run file records no started prompt step", async () => {
    const factory = new FakeFactory();
    factory.child.workingFilePath = "/tmp/unstarted/workflow.ctrlyoke.json";
    factory.child.completedRuntime = { harness: "claude-cli" };
    const launcher = new SubWorkflowLauncher(
      factory.create,
      undefined,
      async () => settledRunFile([{ prompt: "lane", _runtime: {} }])
    );

    const result = await (await launcher.launch(request())).done;

    assert.deepStrictEqual(result.ranWith, { harness: "claude-cli" });
  });

  test("reports only the latest started step's model when its recorded harness is unknown", async () => {
    // Written as JSON: a tampered harness id is not a HarnessId to build.
    const directory = makeTempDir("ctrlyoke-launcher-tampered-");
    try {
      const factory = new FakeFactory();
      factory.child.workingFilePath = path.join(
        directory,
        "workflow.ctrlyoke.json"
      );
      await fs.writeFile(
        factory.child.workingFilePath,
        JSON.stringify({
          steps: [
            {
              prompt: "earlier",
              _runtime: { harness: "codex-cli", model: "gpt" },
            },
            {
              prompt: "tampered",
              _runtime: { harness: "not-a-harness", model: "opus" },
            },
          ],
          _runtime: {
            currentIndex: 2,
            executionState: EXECUTION_STATES.COMPLETED,
          },
        })
      );

      const result = await (
        await new SubWorkflowLauncher(factory.create).launch(request())
      ).done;

      // Never the earlier step's harness: the child did not end on it.
      assert.deepStrictEqual(result.ranWith, { model: "opus" });
    } finally {
      removeTempDir(directory);
    }
  });

  test("recordedRanWith answers from the latest started prompt step alone", () => {
    const earlier: PromptStep = {
      prompt: "earlier",
      _runtime: { harness: HARNESS_IDS.CODEX_CLI, model: "gpt" },
    };
    // Started, with no harness recorded: its model alone, or nothing.
    assert.deepStrictEqual(
      recordedRanWith([
        earlier,
        { prompt: "latest", _runtime: { startedAt: 2, model: "opus" } },
      ]),
      { model: "opus" }
    );
    assert.strictEqual(
      recordedRanWith([
        earlier,
        { prompt: "latest", _runtime: { startedAt: 2 } },
      ]),
      undefined
    );
    // A later step that never started, and any script step, are passed over.
    assert.deepStrictEqual(
      recordedRanWith([
        earlier,
        { type: STEP_TYPES.SCRIPT, script: "true", _runtime: { startedAt: 3 } },
        { prompt: "pending", _runtime: {} },
      ]),
      { harness: HARNESS_IDS.CODEX_CLI, model: "gpt" }
    );
  });

  test("a reattached COMPLETED child whose run path cannot be built settles COMPLETED", async () => {
    const stateRoot = makeTempDir("ctrlyoke-launcher-bad-ref-");
    try {
      const launcher = new SubWorkflowLauncher(new FakeFactory().create);

      assert.deepStrictEqual(
        await launcher.readCompletedChild({
          stateRoot,
          address: {
            workflowKey: "child-key" as WorkflowKey,
            runRef: "../escape" as RunRef,
          },
        }),
        { status: PROMPT_TERMINAL_STATUS.COMPLETED }
      );
    } finally {
      removeTempDir(stateRoot);
    }
  });

  test("readSubWorkflowRanWith keeps only a known harness id and a string model", () => {
    assert.deepStrictEqual(
      readSubWorkflowRanWith({ harness: "claude-cli", model: "opus" }),
      { harness: "claude-cli", model: "opus" }
    );
    assert.deepStrictEqual(
      readSubWorkflowRanWith({ harness: "rogue-cli", model: "opus" }),
      { model: "opus" }
    );
    assert.strictEqual(
      readSubWorkflowRanWith({ harness: "rogue-cli", model: 3 }),
      undefined
    );
    assert.strictEqual(readSubWorkflowRanWith("claude-cli"), undefined);
    assert.strictEqual(readSubWorkflowRanWith(null), undefined);
  });

  test("reads a reattached COMPLETED child's worktree and ran-with from its run file", async () => {
    const stateRoot = makeTempDir("ctrlyoke-launcher-completed-");
    try {
      const workflowKey = "parent-key" as WorkflowKey;
      const runRef = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 27, 12));
      const segment = "0123456789ab";
      const address = WorkflowPaths.childAddressOf({ workflowKey, runRef }, [
        { segment, attempt: 1 },
      ]);
      const runFile = WorkflowPaths.runAddressFilePath(stateRoot, address);
      await fs.mkdir(path.dirname(runFile), { recursive: true });
      await fs.writeFile(
        runFile,
        JSON.stringify({
          steps: [
            {
              prompt: "lane",
              _runtime: { harness: "claude-cli", model: "opus" },
            },
          ],
          _runtime: {
            currentIndex: 1,
            executionState: EXECUTION_STATES.COMPLETED,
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
        })
      );
      const factory = new FakeFactory();
      const launcher = new SubWorkflowLauncher(factory.create);

      const result = await launcher.readCompletedChild({ stateRoot, address });

      assert.deepStrictEqual(result, {
        status: PROMPT_TERMINAL_STATUS.COMPLETED,
        worktree: {
          mode: WORKTREE_MODES.MANAGED,
          branchName: "ctrlyoke/lane/run-1",
          baseCommit: "abc",
          finalBranchTip: "def",
          changedFileCount: undefined,
          landingOutcome: undefined,
          mergeOutcome: "merged",
          conflictFiles: undefined,
        },
        ranWith: { harness: "claude-cli", model: "opus" },
      });
      // Reading a settled child creates no instance.
      assert.strictEqual(factory.options, undefined);

      // An unreadable run file still settles the step COMPLETED.
      assert.deepStrictEqual(
        await launcher.readCompletedChild({
          stateRoot,
          address: WorkflowPaths.childAddressOf({ workflowKey, runRef }, [
            { segment, attempt: 2 },
          ]),
        }),
        { status: PROMPT_TERMINAL_STATUS.COMPLETED }
      );
    } finally {
      removeTempDir(stateRoot);
    }
  });

  test("a stop while the settled child's run file is read does not stop the finished child", async () => {
    const factory = new FakeFactory();
    factory.child.workingFilePath = "/tmp/held/workflow.ctrlyoke.json";
    let signalReading!: () => void;
    const reading = new Promise<void>((resolve) => (signalReading = resolve));
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => (releaseRead = resolve));
    const launcher = new SubWorkflowLauncher(
      factory.create,
      undefined,
      async () => {
        signalReading();
        await readGate;
        return { steps: [], startedAt: 0, definitionRevision: 1 };
      }
    );
    const handle = await launcher.launch(request());

    await reading;
    await handle.stop();
    await handle.pause();
    await handle.cancelPause();
    releaseRead();

    assert.strictEqual(
      (await handle.done).status,
      PROMPT_TERMINAL_STATUS.COMPLETED
    );
    assert.strictEqual(factory.child.stopCalls, 0);
    assert.strictEqual(factory.child.pauseCalls, 0);
    assert.strictEqual(factory.child.cancelPauseCalls, 0);
    assert.strictEqual(factory.child.status, EXECUTION_STATES.COMPLETED);
  });

  test("falls back to the in-memory worktree when the child's run file is missing or corrupt", async () => {
    const directory = makeTempDir("ctrlyoke-launcher-fallback-");
    try {
      const runFiles = {
        missing: path.join(directory, "missing", "workflow.ctrlyoke.json"),
        corrupt: path.join(directory, "workflow.ctrlyoke.json"),
      };
      await fs.writeFile(runFiles.corrupt, "{ not json");
      for (const workingFilePath of Object.values(runFiles)) {
        const factory = new FakeFactory();
        factory.child.workingFilePath = workingFilePath;
        factory.child.worktree = {
          steps: [{ prompt: "child" }],
          _runtime: {
            worktree: {
              schemaVersion: 1,
              mode: WORKTREE_MODES.MANAGED,
              origin: "created",
              branchName: "in-memory-branch",
              worktreePath: "/tmp/worktree",
              executionRoot: "/tmp/worktree",
              executionCheckoutRoot: "/tmp/worktree",
              sourceCheckoutRoot: "/tmp/source",
              namedWorkspaceRoots: [],
              baseCommit: "abc",
              lifecycleOwner: "workflow",
              lifecycleState: "active",
              directoryState: "present",
              branchState: "present",
            },
          },
        };

        const result = await (
          await new SubWorkflowLauncher(factory.create).launch(request())
        ).done;

        assert.deepStrictEqual(
          result,
          {
            status: PROMPT_TERMINAL_STATUS.COMPLETED,
            worktree: {
              mode: WORKTREE_MODES.MANAGED,
              branchName: "in-memory-branch",
              baseCommit: "abc",
              finalBranchTip: undefined,
              changedFileCount: undefined,
              landingOutcome: undefined,
              mergeOutcome: undefined,
              conflictFiles: undefined,
            },
          },
          workingFilePath
        );
      }
    } finally {
      removeTempDir(directory);
    }
  });

  test("marks a child that fails mid-run as started", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "mid-run-error";
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    const result = await handle.done;
    assert.equal(result.status, PROMPT_TERMINAL_STATUS.FAILED);
    assert.equal(result.failedToStart, false);
  });

  test("marks startup failure as failed to start", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "startup-error";
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    const result = await handle.done;
    assert.equal(result.status, PROMPT_TERMINAL_STATUS.FAILED);
    assert.equal(result.failedToStart, true);
  });

  test("launches an inline child containing only a final step", async () => {
    const factory = new FakeFactory();
    factory.child.worktree = { steps: [], finalStep: { prompt: "finish" } };
    const handle = await new SubWorkflowLauncher(factory.create).launch({
      ...request(),
      source: {
        kind: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        definitionSeed: FILE_SEED,
        definition: { steps: [], finalStep: { prompt: "finish" } },
        displayName: "inline child",
        referenceBase: {},
      },
    });
    await handle.done;
    assert.equal(factory.child.executeCalls, 1);
  });

  test("settles a thrown load error without executing", async () => {
    const factory = new FakeFactory();
    factory.child.loadError = new Error("invalid child document");
    const launchRequest = request();
    launchRequest.source = {
      kind: "inline",
      definitionSeed: FILE_SEED,
      definition: { steps: [] },
      displayName: "inline child",
      referenceBase: {},
    };
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      launchRequest
    );
    const result = await handle.done;
    assert.equal(result.failedToStart, true);
    assert.equal(result.failureMessage, "invalid child document");
    assert.equal(factory.child.executeCalls, 0);
  });

  test("hands an inline child its parent definition on launch and on reattach", async () => {
    const parentDefinition = {
      sourceDefinitionPath: "/repo/flows/parent.ctrlyoke.yaml",
      sourceCheckoutRoot: "/repo",
    };
    const inlineSource = {
      kind: "inline" as const,
      definitionSeed: FILE_SEED,
      definition: { steps: [{ prompt: "child" }] },
      displayName: "inline child",
      referenceBase: parentDefinition,
    };
    const factory = new FakeFactory();
    await (
      await new SubWorkflowLauncher(factory.create).launch({
        ...request(),
        source: inlineSource,
      })
    ).done;
    assert.deepStrictEqual(
      factory.child.memoryLoadOptions?.parentDefinition,
      parentDefinition
    );

    const stateRoot = makeTempDir("ctrlyoke-launcher-inline-resume-");
    try {
      const lineageChildRun = WorkflowPaths.formatRunRef(
        Date.UTC(2026, 10, 27)
      );
      const launchRequest = { ...request(), stateRoot, source: inlineSource };
      const childRunDir = WorkflowPaths.runDir(
        stateRoot,
        "child-key" as WorkflowKey,
        lineageChildRun
      );
      await fs.mkdir(childRunDir, { recursive: true });
      await new TimelineRecorder().initializeRunAt(
        childRunDir,
        "child-key",
        1,
        Date.now(),
        EXECUTION_STATES.STOPPED,
        1
      );
      const resumeFactory = new FakeFactory();
      resumeFactory.child.continuationError = new Error("stop here");
      await (
        await new SubWorkflowLauncher(resumeFactory.create).launch({
          ...launchRequest,
          resumeChildRun: {
            workflowKey: "child-key" as WorkflowKey,
            runRef: lineageChildRun,
          },
        })
      ).done;
      assert.deepStrictEqual(
        resumeFactory.child.continuationOptions?.parentDefinition,
        parentDefinition
      );
      assert.deepStrictEqual(
        resumeFactory.child.continuationOptions?.delegationChain,
        launchRequest.delegationChain
      );
    } finally {
      await fs.rm(path.dirname(WorkflowPaths.runsRoot(stateRoot)), {
        recursive: true,
        force: true,
      });
      removeTempDir(stateRoot);
    }
  });

  test("a continued child keeps the ancestor chain its own launch recorded", async () => {
    const stateRoot = makeTempDir("ctrlyoke-launcher-resume-ancestors-");
    try {
      const key = "child-key" as WorkflowKey;
      const withContext = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 27));
      const withoutContext = WorkflowPaths.formatRunRef(Date.UTC(2026, 10, 28));
      const launchRequest = { ...request(), stateRoot };
      for (const [index, runRef] of [withContext, withoutContext].entries()) {
        await new TimelineRecorder().initializeRunAt(
          WorkflowPaths.runDir(stateRoot, key, runRef),
          key,
          index + 1,
          Date.now(),
          EXECUTION_STATES.STOPPED,
          1,
          undefined,
          runRef === withContext
            ? { ancestorPaths: ["/tmp/recorded-root.ctrlyoke.yaml"] }
            : undefined
        );
        await writeTrustedRunFile(
          WorkflowPaths.runFilePath(stateRoot, key, runRef),
          { steps: [] },
          runRef === withContext
            ? {
                launchContext: {
                  ancestorPaths: ["/tmp/recorded-root.ctrlyoke.yaml"],
                },
              }
            : {}
        );
      }
      const resume = async (runRef: RunRef) => {
        const factory = new FakeFactory();
        factory.child.continuationError = new Error("stop here");
        await (
          await new SubWorkflowLauncher(factory.create).launch({
            ...launchRequest,
            resumeChildRun: { workflowKey: key, runRef },
          })
        ).done;
        return factory.options?.ancestorPaths;
      };
      assert.deepStrictEqual(await resume(withContext), [
        "/tmp/recorded-root.ctrlyoke.yaml",
      ]);
      // No recorded context: the chain the parent computed now, as before.
      assert.deepStrictEqual(
        await resume(withoutContext),
        launchRequest.ancestorPaths
      );
    } finally {
      await fs.rm(path.dirname(WorkflowPaths.runsRoot(stateRoot)), {
        recursive: true,
        force: true,
      });
      removeTempDir(stateRoot);
    }
  });

  test("classifies stop through the handle as parent cancellation", async () => {
    const factory = new FakeFactory();
    factory.child.executionGate = new Promise<void>((resolve) => {
      factory.child.releaseExecution = resolve;
    });
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    await handle.stop();
    factory.child.releaseExecution?.();
    const result = await handle.done;
    assert.equal(result.status, PROMPT_TERMINAL_STATUS.CANCELLED);
    assert.equal(result.cancelledBy, SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT);
    assert.equal(factory.child.stopCalls, 1);
  });

  test("classifies a child initiated stop as child cancellation", async () => {
    const factory = new FakeFactory();
    factory.child.status = EXECUTION_STATES.STOPPED;
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    const result = await handle.done;
    assert.equal(result.cancelledBy, SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD);
  });

  test("settles a continuation whose execution rejects as FAILED with the error", async () => {
    const stateRoot = makeTempDir("ctrlyoke-launcher-resume-");
    try {
      const lineageChildRun = WorkflowPaths.formatRunRef(
        Date.UTC(2026, 10, 26)
      );
      const launchRequest = { ...request(), stateRoot };
      const childRunDir = WorkflowPaths.runDir(
        stateRoot,
        "child-key" as WorkflowKey,
        lineageChildRun
      );
      await fs.mkdir(childRunDir, { recursive: true });
      await new TimelineRecorder().initializeRunAt(
        childRunDir,
        "child-key",
        1,
        Date.now(),
        EXECUTION_STATES.STOPPED,
        1
      );
      const factory = new FakeFactory();
      factory.child.continuationError = new Error("continuation exploded");
      const handle = await new SubWorkflowLauncher(factory.create).launch({
        ...launchRequest,
        resumeChildRun: {
          workflowKey: "child-key" as WorkflowKey,
          runRef: lineageChildRun,
        },
      });
      const result = await handle.done;
      assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.FAILED);
      assert.strictEqual(result.failureMessage, "continuation exploded");
      assert.strictEqual(factory.child.executeCalls, 1);
    } finally {
      await fs.rm(path.dirname(WorkflowPaths.runsRoot(stateRoot)), {
        recursive: true,
        force: true,
      });
      removeTempDir(stateRoot);
    }
  });

  /** Resolves true when `promise` settles before a macrotask runs. */
  async function settlesPromptly(promise: Promise<unknown>): Promise<boolean> {
    return Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
    ]);
  }

  test("resuming a PAUSED child returns without awaiting its remaining run", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "paused";
    let releaseResume!: () => void;
    factory.child.resumeGate = new Promise<void>((resolve) => {
      releaseResume = resolve;
    });
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    assert.strictEqual(
      await settlesPromptly(handle.cancelPause()),
      true,
      "cancelPause returned before the child's run ended"
    );
    assert.strictEqual(factory.child.resumeCalls, 1);
    assert.strictEqual(factory.child.status, EXECUTION_STATES.RUNNING);
    assert.strictEqual(await settlesPromptly(handle.done), false);

    releaseResume();
    const result = await handle.done;
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.COMPLETED);
    assert.strictEqual(factory.child.stateListeners, 0);
    assert.strictEqual(factory.child.disposeListeners, 0);
  });

  test("a PAUSED child whose resume rejects settles done FAILED with the error", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "paused";
    factory.child.resumeError = new Error("resume exploded");
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    await handle.cancelPause();
    const result = await handle.done;
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.FAILED);
    assert.strictEqual(result.failureMessage, "resume exploded");
    assert.strictEqual(factory.child.stateListeners, 0);
  });

  test("a PAUSED child that is disposed settles done CANCELLED and unsubscribes", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "paused";
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    assert.strictEqual(await settlesPromptly(handle.done), false);
    assert.strictEqual(factory.child.stateListeners, 1);

    factory.child.dispose();
    const result = await handle.done;
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.CANCELLED);
    assert.strictEqual(
      result.cancelledBy,
      SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD
    );
    assert.strictEqual(factory.child.stateListeners, 0);
    assert.strictEqual(factory.child.disposeListeners, 0);
  });

  test("a resume racing the settle check waits for the resumed run", async () => {
    const factory = new FakeFactory();
    let releaseResume!: () => void;
    factory.child.resumeGate = new Promise<void>((resolve) => {
      releaseResume = resolve;
    });
    // The first cycle ends paused, and a resume lands before the launcher
    // inspects the state: it reads RUNNING, never PAUSED.
    factory.child.executeLoadedPromptFile = async () => {
      factory.child.executeCalls += 1;
      factory.child.steps[0]._runtime = { startedAt: 1 };
      factory.child.status = EXECUTION_STATES.PAUSED;
      void factory.child.resume();
    };
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    assert.strictEqual(await settlesPromptly(handle.done), false);
    releaseResume();
    const result = await handle.done;
    assert.strictEqual(
      result.status,
      PROMPT_TERMINAL_STATUS.COMPLETED,
      JSON.stringify(result)
    );
  });

  test("a child disposed before its paused cycle is collected settles done CANCELLED", async () => {
    const factory = new FakeFactory();
    // The dispose lands before the launcher sees the cycle end paused, so a
    // listener subscribed only for the settle wait would never hear it.
    factory.child.executeLoadedPromptFile = async () => {
      factory.child.executeCalls += 1;
      factory.child.steps[0]._runtime = { startedAt: 1 };
      factory.child.status = EXECUTION_STATES.PAUSED;
      factory.child.dispose();
    };
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    assert.strictEqual(await settlesPromptly(handle.done), true);
    const result = await handle.done;
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.CANCELLED);
    assert.strictEqual(factory.child.stateListeners, 0);
    assert.strictEqual(factory.child.disposeListeners, 0);
  });

  test("a running child that is disposed is stopped, and done settles CANCELLED once its run ends", async () => {
    const factory = new FakeFactory();
    factory.child.executionGate = new Promise<void>((resolve) => {
      factory.child.releaseExecution = resolve;
    });
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    factory.child.setStatus(EXECUTION_STATES.RUNNING);
    factory.child.dispose();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(factory.child.stopCalls, 1);
    // No executor outlives its instance: `done` waits for the run to end.
    assert.strictEqual(await settlesPromptly(handle.done), false);
    factory.child.releaseExecution?.();
    assert.deepStrictEqual(await handle.done, {
      status: PROMPT_TERMINAL_STATUS.CANCELLED,
      cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
      worktree: undefined,
    });
    assert.strictEqual(factory.child.disposeListeners, 0);
  });

  test("a child disposed before its cycle starts is stopped when it starts", async () => {
    const factory = new FakeFactory();
    let startCycle!: () => void;
    factory.child.cycleStartGate = new Promise<void>((resolve) => {
      startCycle = resolve;
    });
    // A D6 continuation shows its restored STOPPED state while it loads.
    factory.child.status = EXECUTION_STATES.STOPPED;
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    await handle.pause();
    factory.child.dispose();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(factory.child.stopCalls, 0, "not before it starts");
    assert.strictEqual(await settlesPromptly(handle.done), false);
    startCycle();
    const result = await handle.done;
    assert.strictEqual(factory.child.stopCalls, 1);
    assert.strictEqual(factory.child.pauseCalls, 0, "the stop supersedes");
    assert.deepStrictEqual(result, {
      status: PROMPT_TERMINAL_STATUS.CANCELLED,
      cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD,
      worktree: undefined,
    });
  });

  test("a paused child that is disposed is not stopped", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "paused";
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    factory.child.dispose();
    const result = await handle.done;
    assert.strictEqual(factory.child.stopCalls, 0);
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.CANCELLED);
    assert.strictEqual(factory.child.status, EXECUTION_STATES.PAUSED);
  });

  test("releases its child to the host once done settles, or when its launch fails", async () => {
    const released: SubWorkflowInstance[] = [];
    const factory = new FakeFactory();
    factory.child.executionGate = new Promise<void>((resolve) => {
      factory.child.releaseExecution = resolve;
    });
    const launcher = new SubWorkflowLauncher(factory.create, (child) =>
      released.push(child)
    );
    const handle = await launcher.launch(request());
    assert.deepStrictEqual(released, []);
    factory.child.releaseExecution?.();
    await handle.done;
    assert.deepStrictEqual(released, [factory.child]);

    const failing = new FakeFactory();
    failing.child.loadResult = false;
    const failedReleases: SubWorkflowInstance[] = [];
    const failed = await new SubWorkflowLauncher(failing.create, (child) =>
      failedReleases.push(child)
    ).launch(request());
    assert.strictEqual((await failed.done).failedToStart, true);
    assert.deepStrictEqual(failedReleases, [failing.child]);
  });

  test("a child that completes and is then disposed still settles COMPLETED", async () => {
    const factory = new FakeFactory();
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    const result = await handle.done;
    factory.child.dispose();
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.COMPLETED);
  });

  test("holds stop, pause and cancelPause until the child's execution cycle starts", async () => {
    const factory = new FakeFactory();
    let startCycle!: () => void;
    factory.child.cycleStartGate = new Promise<void>((resolve) => {
      startCycle = resolve;
    });
    factory.child.status = EXECUTION_STATES.STOPPED;
    factory.child.nextScenario = "paused";
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );

    await handle.pause();
    await handle.cancelPause();
    await handle.pause();
    assert.strictEqual(factory.child.pauseCalls, 0);
    assert.strictEqual(factory.child.cancelPauseCalls, 0);
    assert.strictEqual(factory.child.resumeCalls, 0);

    factory.child.status = EXECUTION_STATES.RUNNING;
    startCycle();
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(factory.child.pauseCalls, 1, "held pause forwarded");
    assert.strictEqual(factory.child.cancelPauseCalls, 0);
    assert.strictEqual(factory.child.resumeCalls, 0);
    factory.child.dispose();
    await handle.done;
  });

  test("a stop held before the cycle starts is the only control replayed", async () => {
    const factory = new FakeFactory();
    let startCycle!: () => void;
    factory.child.cycleStartGate = new Promise<void>((resolve) => {
      startCycle = resolve;
    });
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    await handle.pause();
    await handle.stop();
    assert.strictEqual(factory.child.stopCalls, 0);
    startCycle();
    const result = await handle.done;
    assert.strictEqual(factory.child.stopCalls, 1);
    assert.strictEqual(factory.child.pauseCalls, 0);
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.CANCELLED);
    assert.strictEqual(
      result.cancelledBy,
      SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT
    );
  });

  test("a stop held for a cycle that never starts settles done CANCELLED by the parent", async () => {
    const factory = new FakeFactory();
    factory.child.skipCycleStart = true;
    factory.child.nextScenario = "startup-error";
    factory.child.executionGate = new Promise<void>((resolve) => {
      factory.child.releaseExecution = resolve;
    });
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    await handle.stop();
    factory.child.releaseExecution?.();
    const result = await handle.done;
    assert.strictEqual(factory.child.stopCalls, 0);
    assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.CANCELLED);
    assert.strictEqual(
      result.cancelledBy,
      SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT
    );
  });

  test("ignores controls once the child has settled", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "stopped";
    factory.child.status = EXECUTION_STATES.STOPPED;
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    await handle.done;
    // The parent's own stop, which follows the CANCELLED step it settles.
    await handle.stop();
    await handle.pause();
    await handle.cancelPause();
    assert.strictEqual(factory.child.stopCalls, 0);
    assert.strictEqual(factory.child.pauseCalls, 0);
    assert.strictEqual(factory.child.cancelPauseCalls, 0);
  });

  test("never rejects done when execution unexpectedly throws", async () => {
    const factory = new FakeFactory();
    factory.child.nextScenario = "throw";
    const handle = await new SubWorkflowLauncher(factory.create).launch(
      request()
    );
    const result = await handle.done;
    assert.equal(result.status, PROMPT_TERMINAL_STATUS.FAILED);
    assert.equal(result.failureMessage, "unexpected execution failure");
  });
});
