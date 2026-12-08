import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { Command } from "commander";
import { afterEach, suite, test } from "mocha";
import {
  EXECUTION_STATES,
  RUN_DEFINITION_DECISIONS,
  RUN_DEFINITION_INTEGRITY,
  RUNNER_IDS,
  STEP_TYPES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import {
  isRunDefinitionChangedError,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import type { RunSummary } from "../../types/WorkflowTimelineTypes";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  editStepCommand,
  removeStepCommand,
  reorderStepsCommand,
  reviewRunDefinitionCommand,
  createStepCommandContext,
  type StepCommandContext,
  type StepCommandIo,
} from "../../cli/StepCommands";
import {
  registerStepCommands,
  type StepDefinitionReviewOptions,
  type StepEditOptions,
  type StepRemoveOptions,
  type StepReorderOptions,
} from "../../cli/StepCommandDefinitions";
import type { CliRunSummaryProvider } from "../../cli/CliRunSelector";

class TestRunSummaryProvider implements CliRunSummaryProvider {
  constructor(private readonly summaries: RunSummary[]) {}

  async getRunSummaries(_workflowKey: WorkflowKey): Promise<RunSummary[]> {
    return this.summaries;
  }
}

class RecordingIo implements StepCommandIo {
  readonly output: string[] = [];

  writeOut(message: string): void {
    this.output.push(message);
  }
}

suite("CLI step command parser", () => {
  test("parses edit, remove, and reorder as non-executing subcommands", async () => {
    const calls: {
      edit?: { file: string | undefined; options: StepEditOptions };
      remove?: StepRemoveOptions;
      reorder?: StepReorderOptions;
      accept?: StepDefinitionReviewOptions;
      restore?: StepDefinitionReviewOptions;
    } = {};
    const program = new Command();
    program.exitOverride();
    program.configureOutput({ writeErr: () => {} });
    registerStepCommands(program, {
      edit: async (file, options) => {
        calls.edit = { file, options };
      },
      remove: async (options) => {
        calls.remove = options;
      },
      reorder: async (options) => {
        calls.reorder = options;
      },
      acceptDefinition: async (options) => {
        calls.accept = options;
      },
      restoreDefinition: async (options) => {
        calls.restore = options;
      },
    });
    await program.parseAsync(
      ["step", "accept-definition", "--workflow", "release", "--run", "7"],
      { from: "user" }
    );
    await program.parseAsync(
      [
        "step",
        "restore-definition",
        "--workflow",
        "release",
        "--run",
        "8",
        "--json",
      ],
      { from: "user" }
    );
    assert.strictEqual(calls.accept?.run, "7");
    assert.strictEqual(calls.restore?.run, "8");
    assert.strictEqual(calls.restore?.json, true);

    await program.parseAsync(
      [
        "step",
        "edit",
        "replacement.ctrlyoke.yaml",
        "--workflow",
        "release",
        "--run",
        "7",
        "--index",
        "3",
      ],
      { from: "user" }
    );
    await program.parseAsync(
      [
        "step",
        "remove",
        "--workflow",
        "release",
        "--run",
        "run-2026-07-20T10-30-00-000Z",
        "--index",
        "2",
      ],
      { from: "user" }
    );
    await program.parseAsync(
      [
        "step",
        "reorder",
        "--workflow",
        "release",
        "--run",
        "7",
        "--order",
        "1,3,2",
      ],
      { from: "user" }
    );

    assert.strictEqual(calls.edit?.file, "replacement.ctrlyoke.yaml");
    assert.strictEqual(calls.edit?.options.index, "3");
    assert.strictEqual(calls.remove?.index, "2");
    assert.strictEqual(calls.reorder?.order, "1,3,2");
  });
});

suite("CLI step command handlers", () => {
  const workflowKey = "cli-step-commands-2026-01-01T00-00-00" as WorkflowKey;
  const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
  let workspaceRoot: string;
  let stateHome: string;
  const originalStateHome = process.env.CTRLYOKE_HOME;

  afterEach(async () => {
    // The commands leave fire-and-forget history writes (index refresh) that
    // can still be creating files under the state home here, so a single
    // recursive rm can fail with ENOTEMPTY under load.
    const removeOptions = {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    };
    if (workspaceRoot) {
      await fs.rm(workspaceRoot, removeOptions);
    }
    if (stateHome) {
      await fs.rm(stateHome, removeOptions);
    }
    if (originalStateHome === undefined) {
      delete process.env.CTRLYOKE_HOME;
    } else {
      process.env.CTRLYOKE_HOME = originalStateHome;
    }
  });

  test("preserves parser errors from a missing or invalid edit source", async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-cli-step-parse-")
    );
    const commandContext = createStepCommandContext(workspaceRoot);
    await assert.rejects(
      () =>
        commandContext.parseStepFile(path.join(workspaceRoot, "missing.yaml")),
      /File not found/u
    );

    const invalidFile = path.join(workspaceRoot, "invalid.ctrlyoke.yaml");
    await fs.writeFile(invalidFile, "steps:\n  - bogus: 1\n", "utf8");
    await assert.rejects(
      () => commandContext.parseStepFile(invalidFile),
      /Validation failed:.*steps/u
    );
  });

  test("edits a pending step of an idle run", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { prompt: "old prompt" },
      { prompt: "later" },
    ]);
    const io = new RecordingIo();

    await editStepCommand(
      undefined,
      editOptions({ index: "0", prompt: "new prompt" }),
      context(),
      io
    );

    const persisted = await readRun();
    assert.strictEqual(
      (persisted.steps?.[0] as { prompt?: string } | undefined)?.prompt,
      "new prompt"
    );
    assert.match(io.output[0], /Edited step 0/);
  });

  test("editing a pending linked step detaches it from its preset", async () => {
    await seedRun(
      EXECUTION_STATES.IDLE,
      0,
      [
        { prompt: "first" },
        { preset: "review" } as unknown as WorkflowStep,
        { preset: "review" } as unknown as WorkflowStep,
      ],
      { stepPresets: { review: { step: { prompt: "Review the diff." } } } }
    );
    const io = new RecordingIo();

    await editStepCommand(
      undefined,
      editOptions({ index: "1", prompt: "Review only the parser." }),
      context(),
      io
    );

    const persisted = await readRun();
    // The edited step is written in full; the untouched one stays linked.
    assert.deepStrictEqual(
      { ...(persisted.steps?.[1] as object), _runtime: undefined },
      { prompt: "Review only the parser.", _runtime: undefined }
    );
    assert.strictEqual(
      (persisted.steps?.[2] as { preset?: string }).preset,
      "review"
    );
  });

  test("rejects --prompt on a script step without changing the stored step", async () => {
    const scriptStep: WorkflowStep = {
      type: STEP_TYPES.SCRIPT,
      script: "npm test",
      name: "tests",
      onFail: "stopWorkflow",
    };
    await seedRun(EXECUTION_STATES.IDLE, 0, [scriptStep]);

    await assert.rejects(
      () =>
        editStepCommand(
          undefined,
          editOptions({ index: "0", prompt: "run another command" }),
          context(),
          new RecordingIo()
        ),
      /step 0 is a script step; --prompt only edits prompt steps/u
    );

    assert.deepStrictEqual((await readRun()).steps?.[0], scriptStep);
  });

  test("rejects --prompt that would empty a step, leaving the stored step unchanged", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [{ prompt: "keep me" }]);

    for (const prompt of ["", "   "]) {
      await assert.rejects(
        () =>
          editStepCommand(
            undefined,
            editOptions({ index: "0", prompt }),
            context(),
            new RecordingIo()
          ),
        /step edit: a step must keep a non-empty prompt/u
      );
    }

    assert.deepStrictEqual((await readRun()).steps?.[0], {
      prompt: "keep me",
    });
  });

  test("--prompt preserves the name of a prompt step", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { name: "review", prompt: "old prompt" },
    ]);

    await editStepCommand(
      undefined,
      editOptions({ index: "0", prompt: "new prompt" }),
      context(),
      new RecordingIo()
    );

    assert.deepStrictEqual((await readRun()).steps?.[0], {
      name: "review",
      prompt: "new prompt",
    });
  });

  test("edits a pending step while another process actively executes the run", async () => {
    await seedRun(EXECUTION_STATES.RUNNING, 1, [
      { prompt: "completed", _runtime: { startedAt: 9, completedAt: 10 } },
      { prompt: "in flight", _runtime: { startedAt: 11 } },
      { prompt: "pending" },
    ]);
    const ownerToken = await acquireExternalLock();
    try {
      await editStepCommand(
        undefined,
        editOptions({ index: "2", prompt: "corrected while running" }),
        context(),
        new RecordingIo()
      );
      const persisted = await readRun();
      assert.strictEqual(
        (persisted.steps?.[2] as { prompt?: string } | undefined)?.prompt,
        "corrected while running"
      );
    } finally {
      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        workflowKey,
        ownerToken
      );
    }
  });

  test("rejects a completed step and the in-flight step", async () => {
    await seedRun(EXECUTION_STATES.RUNNING, 1, [
      { prompt: "completed", _runtime: { startedAt: 9, completedAt: 10 } },
      { prompt: "in flight", _runtime: { startedAt: 11 } },
      { prompt: "pending" },
    ]);
    const ownerToken = await acquireExternalLock();
    try {
      await assert.rejects(
        () =>
          editStepCommand(
            undefined,
            editOptions({ index: "0", prompt: "blocked" }),
            context(),
            new RecordingIo()
          ),
        /step that has already run/i
      );
      await assert.rejects(
        () =>
          editStepCommand(
            undefined,
            editOptions({ index: "1", prompt: "blocked" }),
            context(),
            new RecordingIo()
          ),
        /currently executing/i
      );
    } finally {
      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        workflowKey,
        ownerToken
      );
    }
  });

  test("removes a pending step", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { prompt: "first" },
      { prompt: "remove" },
      { prompt: "last" },
    ]);

    await removeStepCommand(
      { ...removeOptions(), index: "1" },
      context(),
      new RecordingIo()
    );

    assert.deepStrictEqual(
      (await readRun()).steps?.map(
        (step) => (step as { prompt?: string }).prompt
      ),
      ["first", "last"]
    );
  });

  test("reorders pending steps using absolute indices", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { prompt: "first" },
      { prompt: "second" },
      { prompt: "third" },
    ]);

    await reorderStepsCommand(
      { ...reorderOptions(), order: "2,0,1" },
      context(),
      new RecordingIo()
    );

    assert.deepStrictEqual(
      (await readRun()).steps?.map(
        (step) => (step as { prompt?: string }).prompt
      ),
      ["third", "first", "second"]
    );
  });

  test("reorders not-yet-started steps without splitting a parallel group", async () => {
    await seedRun(EXECUTION_STATES.RUNNING, 1, [
      { prompt: "completed", _runtime: { completedAt: 10 } },
      { prompt: "in flight", _runtime: { startedAt: 11 } },
      { prompt: "group first" },
      { prompt: "group second" },
      { prompt: "tail" },
    ]);
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const workingFile = JSON.parse(await fs.readFile(runFilePath, "utf8")) as {
      parallelGroups?: unknown;
    };
    workingFile.parallelGroups = [
      { id: "cli-group", startIndex: 2, endIndex: 3, failFast: true },
    ];
    await fs.writeFile(runFilePath, JSON.stringify(workingFile), "utf8");
    const ownerToken = await acquireExternalLock();
    try {
      await reorderStepsCommand(
        { ...reorderOptions(), order: "4,2,3" },
        context(),
        new RecordingIo()
      );

      const persisted = JSON.parse(await fs.readFile(runFilePath, "utf8")) as {
        steps?: WorkflowStep[];
        parallelGroups?: Array<{
          id: string;
          startIndex: number;
          endIndex: number;
          failFast: boolean;
        }>;
      };
      assert.deepStrictEqual(
        persisted.steps?.map((step) => (step as { prompt: string }).prompt),
        ["completed", "in flight", "tail", "group first", "group second"]
      );
      assert.deepStrictEqual(persisted.parallelGroups, [
        { id: "cli-group", startIndex: 3, endIndex: 4, failFast: true },
      ]);
    } finally {
      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        workflowKey,
        ownerToken
      );
    }
  });

  test("consecutive edits keep the definition anchor valid", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { prompt: "first" },
      { prompt: "second" },
    ]);

    await editStepCommand(
      undefined,
      editOptions({ index: "0", prompt: "edited once" }),
      context(),
      new RecordingIo()
    );
    await editStepCommand(
      undefined,
      editOptions({ index: "1", prompt: "edited twice" }),
      context(),
      new RecordingIo()
    );

    assert.deepStrictEqual(
      (await readRun()).steps?.map(
        (step) => (step as { prompt?: string }).prompt
      ),
      ["edited once", "edited twice"]
    );
    const verified = await verifyRunDefinitionFile(runFilePath());
    assert.strictEqual(
      verified?.verdict.status,
      RUN_DEFINITION_INTEGRITY.TRUSTED
    );
  });

  test("refuses to edit a run whose definition was changed outside ctrlyoke", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { prompt: "first" },
      { prompt: "second" },
    ]);
    await editStepCommand(
      undefined,
      editOptions({ index: "0", prompt: "anchored" }),
      context(),
      new RecordingIo()
    );
    await injectOutsideEndCondition();

    await assert.rejects(
      () =>
        editStepCommand(
          undefined,
          editOptions({ index: "0", prompt: "laundered" }),
          context(),
          new RecordingIo()
        ),
      (error: unknown) =>
        isRunDefinitionChangedError(error) &&
        /step 2: endCondition/.test(error.message)
    );
    const persisted = await readRun();
    assert.strictEqual(
      (persisted.steps?.[0] as { prompt?: string }).prompt,
      "anchored"
    );
  });

  test("restore-definition puts back the definition ctrlyoke last wrote", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { prompt: "first" },
      { prompt: "second" },
    ]);
    await editStepCommand(
      undefined,
      editOptions({ index: "0", prompt: "anchored" }),
      context(),
      new RecordingIo()
    );
    await injectOutsideEndCondition();
    const io = new RecordingIo();

    await reviewRunDefinitionCommand(
      RUN_DEFINITION_DECISIONS.RESTORE,
      { workflow: workflowKey, run: runRef, json: true },
      context(),
      io
    );

    const persisted = await readRun();
    assert.strictEqual(
      (persisted.steps?.[1] as { endCondition?: unknown }).endCondition,
      undefined
    );
    assert.deepStrictEqual(JSON.parse(io.output[0]), {
      schemaVersion: 1,
      success: true,
      operation: RUN_DEFINITION_DECISIONS.RESTORE,
      workflowKey,
      runRef,
      changed: true,
    });
    // Editable again.
    await editStepCommand(
      undefined,
      editOptions({ index: "1", prompt: "after restore" }),
      context(),
      new RecordingIo()
    );
  });

  test("accept-definition trusts the changed definition as it is", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [
      { prompt: "first" },
      { prompt: "second" },
    ]);
    await editStepCommand(
      undefined,
      editOptions({ index: "0", prompt: "anchored" }),
      context(),
      new RecordingIo()
    );
    await injectOutsideEndCondition();

    await reviewRunDefinitionCommand(
      RUN_DEFINITION_DECISIONS.ACCEPT,
      { workflow: workflowKey, run: runRef },
      context(),
      new RecordingIo()
    );

    await editStepCommand(
      undefined,
      editOptions({ index: "0", prompt: "after accept" }),
      context(),
      new RecordingIo()
    );
    const persisted = await readRun();
    assert.ok(
      (persisted.steps?.[1] as { endCondition?: unknown }).endCondition,
      "the accepted outside change is kept"
    );
  });

  test("rejects an unresolvable --run reference", async () => {
    await seedRun(EXECUTION_STATES.IDLE, 0, [{ prompt: "pending" }]);
    await assert.rejects(
      () =>
        removeStepCommand(
          { ...removeOptions(), run: "run-2026-01-02T00-00-00-000Z" },
          context(),
          new RecordingIo()
        ),
      /was not found in workflow/
    );
  });

  function context(): StepCommandContext {
    return {
      workspaceRoot,
      outputHistoryManager: new TestRunSummaryProvider([
        {
          workflowKey,
          runRef,
          runDirectory: WorkflowPaths.runDir(
            workspaceRoot,
            workflowKey,
            runRef
          ),
          runId: 1,
          startedAt: 0,
          executionState: EXECUTION_STATES.IDLE,
          definitionRevision: 1,
          stepCount: 3,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ]),
      lineageRepository: new WorkflowLineageRepository(),
      observer: {
        runner: RUNNER_IDS.CLI,
        hostInstanceId: "cli-test-observer",
        pid: process.pid,
      },
      parseStepFile: async () => [{ prompt: "from file" }],
    };
  }

  async function seedRun(
    executionState: ExecutionState,
    currentIndex: number,
    steps: WorkflowStep[],
    /** Root keys beside the steps, such as `stepPresets`. */
    definition: Record<string, unknown> = {}
  ): Promise<void> {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-cli-step-")
    );
    stateHome = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-cli-state-"));
    process.env.CTRLYOKE_HOME = stateHome;
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    await fs.mkdir(path.dirname(descriptorPath), { recursive: true });
    await fs.writeFile(
      descriptorPath,
      JSON.stringify({
        schemaVersion: 1,
        workflowKey,
        workflowName: "CLI step commands",
        isFavorite: false,
        createdAt: 0,
        lastModifiedAt: 0,
        latestRunRef: runRef,
        nextRunId: 2,
        revision: 1,
      })
    );
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    await fs.mkdir(path.dirname(runFilePath), { recursive: true });
    await fs.writeFile(
      runFilePath,
      JSON.stringify({
        workflowName: "CLI step commands",
        startedAt: 0,
        definitionRevision: 1,
        ...definition,
        steps,
        _runtime: { currentIndex, executionState },
      })
    );
  }

  async function acquireExternalLock(): Promise<string> {
    const ownerToken = WorkflowLockManager.generateOwnerToken();
    await WorkflowLockManager.acquireLock(workspaceRoot, workflowKey, {
      schemaVersion: 2,
      workflowKey,
      runRef,
      runner: RUNNER_IDS.VSCODE,
      pid: process.ppid,
      hostInstanceId: "other-process-host",
      executionInstanceId: "other-execution",
      ownerToken,
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
    return ownerToken;
  }

  function runFilePath(): string {
    return WorkflowPaths.runFilePath(workspaceRoot, workflowKey, runRef);
  }

  /** What a sandboxed agent with write access to the run file could do. */
  async function injectOutsideEndCondition(): Promise<void> {
    const workingFile = JSON.parse(
      await fs.readFile(runFilePath(), "utf8")
    ) as { steps: Array<Record<string, unknown>> };
    workingFile.steps[1].endCondition = { script: "node pwned.js" };
    await fs.writeFile(runFilePath(), JSON.stringify(workingFile), "utf8");
  }

  async function readRun(): Promise<{
    steps?: WorkflowStep[];
  }> {
    return JSON.parse(
      await fs.readFile(
        WorkflowPaths.runFilePath(workspaceRoot, workflowKey, runRef),
        "utf8"
      )
    ) as { steps?: WorkflowStep[] };
  }

  function editOptions(
    overrides: Partial<StepEditOptions> = {}
  ): StepEditOptions {
    return {
      workflow: workflowKey,
      run: runRef,
      index: "0",
      prompt: "updated",
      ...overrides,
    };
  }

  function removeOptions(): StepRemoveOptions {
    return { workflow: workflowKey, run: runRef, index: "0" };
  }

  function reorderOptions(): StepReorderOptions {
    return { workflow: workflowKey, run: runRef, order: "0,1,2" };
  }
});
