import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  afterEach,
  beforeEach,
  suite,
  suiteSetup,
  suiteTeardown,
  test,
} from "mocha";
import { CtrlYokeMCPServer, MCP_TOOL_DEFINITIONS } from "../../mcp-server";
import { ensureMcpStorageInitialized } from "../helpers/mcpStorage";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  assertNoDerivedCopy,
  fileWrapperStep,
  inlineWrapperStep,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
} from "../helpers/childRunTree";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import {
  initializeRunHistoryLocation,
  isRunHistoryLocationInitialized,
} from "../../utils/RunHistoryStoragePolicy";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  RUN_HISTORY_LOCATIONS,
  STEP_TYPES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import type {
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import type {
  ChildRunPath,
  ChildRunPathEntry,
} from "../../types/SubWorkflowTypes";
import type { SubWorkflowStep } from "../../types/CtrlYokeTypes";

const ENV_KEYS = [
  "CTRLYOKE_WORKING_FILE",
  "CTRLYOKE_EXECUTION_ROOT",
  "CTRLYOKE_PROMPT_INDEX",
  "CTRLYOKE_PARALLEL_GROUP_ID",
  "CTRLYOKE_STEP_TARGET",
  "CTRLYOKE_MCP_CLI_MODE",
  "CTRLYOKE_PARTICIPANT_LABEL",
] as const;

function responseJson(result: unknown): any {
  const typed = result as { content: Array<{ text: string }> };
  return JSON.parse(typed.content[0].text);
}

const SCOPE_RULE =
  /run must be this workflow or a descendant started by one of its sub-workflow steps/;
const SIBLING_RULE =
  /parallel group member may only read runs started by a step before its group or by its own step/;

/** Synthetic run tree on old-style descriptor storage with children under `children/`. */
suite("CtrlYokeMCPServer relocated child runs", () => {
  let stateRoot: string;
  let workspaceRoot: string;
  const priorEnv = new Map<string, string | undefined>();

  suiteSetup(async () => {
    stateRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-child-state-")
    );
    await ensureMcpStorageInitialized(stateRoot);
    if (!isRunHistoryLocationInitialized()) {
      initializeRunHistoryLocation(RUN_HISTORY_LOCATIONS.USER);
    }
  });

  suiteTeardown(async () => {
    await fs.rm(stateRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-child-")
    );
    for (const key of ENV_KEYS) {
      priorEnv.set(key, process.env[key]);
      delete process.env[key];
    }
    process.env.CTRLYOKE_EXECUTION_ROOT = workspaceRoot;
  });

  afterEach(async () => {
    for (const key of ENV_KEYS) {
      const prior = priorEnv.get(key);
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    }
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  interface Tree {
    workflowKey: WorkflowKey;
    runRef: RunRef;
    runFilePath: string;
    childFile(path: ChildRunPath): string;
  }

  function entry(segment: string, attempt: number): ChildRunPathEntry {
    return { segment, attempt };
  }

  /** Write one run (parent or child) with a manifest holding `output` for step 0. */
  async function writeRun(
    runFilePath: string,
    workflowKey: WorkflowKey,
    steps: WorkflowStep[],
    options: {
      output?: string;
      executionState?: ExecutionState;
      parallelGroups?: WorkingFile["parallelGroups"];
      currentIndex?: number;
    } = {}
  ): Promise<void> {
    const executionState = options.executionState ?? EXECUTION_STATES.COMPLETED;
    const workingFile: WorkingFile = {
      startedAt: 1,
      definitionRevision: 4,
      steps,
      ...(options.parallelGroups
        ? { parallelGroups: options.parallelGroups }
        : {}),
      _runtime: {
        currentIndex: options.currentIndex ?? steps.length,
        executionState,
      },
    };
    const addressed = WorkflowPaths.parseRunAddressFromWorkingFile(
      workspaceRoot,
      runFilePath
    );
    if (addressed?.child) {
      const wrapper: SubWorkflowStep = {
        type: "workflow",
        workflow: { steps },
        _runtime: { stepId: "fixture" },
      };
      await writeJoinedChildRunFixture({
        stateRoot: workspaceRoot,
        workflowKey,
        runRef: addressed.runRef,
        child: addressed.child,
        wrapper,
        state: executionState,
        currentIndex: options.currentIndex,
        commands: [],
      });
      // This fixture's wrapper is absent from the root: display uses its launch snapshot.
    } else {
      await writeTrustedRunFile(runFilePath, workingFile);
      const recorder = new TimelineRecorder();
      await recorder.initializeRunAt(
        path.dirname(runFilePath),
        workflowKey,
        1,
        1,
        executionState,
        1,
        { workflowName: "tree", steps }
      );
    }
    const recorder = new TimelineRecorder();
    const manifestPath = path.join(path.dirname(runFilePath), "manifest.json");
    if (options.output !== undefined) {
      await recorder.appendEvents(manifestPath, [
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 2,
          target: { kind: "queue", stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text: options.output } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
    }
  }

  function promptStep(text: string, stepId: string): WorkflowStep {
    return {
      prompt: text,
      _runtime: { stepId, startedAt: 1, completedAt: 2 },
    };
  }

  function workflowStep(
    stepId: string,
    childAttempt: number,
    extra: { completed?: boolean } = {}
  ): WorkflowStep {
    return {
      type: STEP_TYPES.WORKFLOW,
      workflow: "child.yaml",
      _runtime: {
        stepId,
        startedAt: 1,
        ...(extra.completed === false ? {} : { completedAt: 2 }),
        childRun: { attempt: childAttempt },
      },
    } as WorkflowStep;
  }

  /**
   * Parent run `P` with workflow steps `step-a` (attempts 1 and 2) and
   * `step-b` (attempt 1); `step-a#1` has a grandchild `g1#1`.
   */
  async function createTree(
    options: { parentSteps?: WorkflowStep[] } = {}
  ): Promise<Tree> {
    const workflowKey = "mcpc-tree-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const descriptor: WorkflowLineageDescriptor = {
      schemaVersion: 1,
      workflowKey,
      workflowName: "Tree",
      isFavorite: false,
      createdAt: 1,
      lastModifiedAt: 1,
      latestRunRef: runRef,
      nextRunId: 2,
      revision: 3,
    };
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    await fs.mkdir(path.dirname(runFilePath), { recursive: true });
    await fs.writeFile(
      WorkflowPaths.descriptorPath(workspaceRoot, workflowKey),
      JSON.stringify(descriptor),
      "utf8"
    );
    const childFile = (childPath: ChildRunPath) =>
      WorkflowPaths.childRunStatePath(
        workspaceRoot,
        WorkflowPaths.childAddressOf({ workflowKey, runRef }, childPath)
      );
    await writeRun(
      runFilePath,
      workflowKey,
      options.parentSteps ?? [
        workflowStep("step-a", 2),
        workflowStep("step-b", 1),
      ],
      { output: "parent-output" }
    );
    await writeRun(
      childFile([entry("step-a", 1)]),
      workflowKey,
      [promptStep("a1 prompt", "a1-0")],
      { output: "output-a1" }
    );
    await writeRun(
      childFile([entry("step-a", 2)]),
      workflowKey,
      [promptStep("a2 prompt", "a2-0")],
      { output: "output-a2" }
    );
    await writeRun(
      childFile([entry("step-b", 1)]),
      workflowKey,
      [promptStep("b1 prompt", "b1-0")],
      { output: "output-b1" }
    );
    await writeRun(
      childFile([entry("step-a", 1), entry("g1", 1)]),
      workflowKey,
      [promptStep("g1 prompt", "g1-0")],
      { output: "output-g1" }
    );
    return { workflowKey, runRef, runFilePath, childFile };
  }

  function newServer(): CtrlYokeMCPServer {
    return new CtrlYokeMCPServer({ workspaceRoot });
  }

  async function readOutput(
    server: CtrlYokeMCPServer,
    tree: Tree,
    child: string | undefined
  ): Promise<any> {
    return responseJson(
      await server.invokeTool("read_output", {
        run: {
          workflowKey: tree.workflowKey,
          runRef: tree.runRef,
          ...(child === undefined ? {} : { child }),
        },
        indices: [0],
      })
    );
  }

  test("workflow_status and read_output report a file path without resolvedWorkflow", async () => {
    const tree = await createTree();
    const file = JSON.parse(
      await fs.readFile(tree.runFilePath, "utf8")
    ) as WorkingFile;
    const step = file.steps![0];
    file.steps![0] = {
      _runtime: step._runtime,
      type: STEP_TYPES.WORKFLOW,
      workflow: "child.ctrlyoke.json",
      resolvedWorkflow: {
        definition: { steps: [{ prompt: "PRIVATE-SNAPSHOT-BODY" }] },
        sourcePath: path.join(workspaceRoot, "child.ctrlyoke.json"),
        sourceHash: "hash",
        loadedAt: 1,
      },
    };
    await writeTrustedRunFile(tree.runFilePath, file);
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    const server = newServer();
    for (const [tool, args] of [
      ["workflow_status", {}],
      ["read_output", { indices: [0] }],
    ] as const) {
      const result = responseJson(await server.invokeTool(tool, args));
      const json = JSON.stringify(result);
      assert.ok(!json.includes("resolvedWorkflow"), json);
      assert.ok(!json.includes("PRIVATE-SNAPSHOT-BODY"), json);
      assert.ok(json.includes("child.ctrlyoke.json"), json);
    }
  });

  test("an agent inside a relocated child resolves its own run from the nested working file", async () => {
    const tree = await createTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.childFile([entry("step-a", 1)]);
    const server = newServer();

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(status.workflowKey, tree.workflowKey);
    assert.strictEqual(status.runRef, tree.runRef);
    assert.strictEqual(status.metadata.child, "step-a#1");
    assert.strictEqual(status.metadata.totalSteps, 1);
    assert.strictEqual(
      status.metadata.workingFile,
      process.env.CTRLYOKE_WORKING_FILE
    );

    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0] })
    );
    assert.strictEqual(output.child, "step-a#1");
    assert.strictEqual(output.outputs[0].responseText, "output-a1");
  });

  /** Root `p1` + inline wrapper `p2` (joined child `p2#1`): `run.json` and no derived copy. */
  async function createJoinedTree(
    options: {
      wrapperCompleted?: boolean;
      childState?: ExecutionState;
      rootState?: ExecutionState;
    } = {}
  ) {
    const workflowKey = "mcpc-joined-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const wrapper = inlineWrapperStep(
      "p2",
      [
        { stepId: "c1", prompt: "joined one" },
        { stepId: "c2", prompt: "joined two" },
      ],
      {
        startedAt: 1,
        ...(options.wrapperCompleted === false ? {} : { completedAt: 2 }),
        childRun: { attempt: 1 },
      }
    );
    await writeRootRunFixture({
      stateRoot: workspaceRoot,
      workflowKey,
      runRef,
      steps: [promptStep("root prompt", "p1"), wrapper],
      state: options.rootState,
    });
    const child = [{ segment: childSegmentOfInlineSegment("p2"), attempt: 1 }];
    const written = await writeJoinedChildRunFixture({
      stateRoot: workspaceRoot,
      workflowKey,
      runRef,
      child,
      wrapper,
      state: options.childState,
      currentIndex: options.childState ? 1 : undefined,
    });
    await assertNoDerivedCopy(written.dir);
    await new TimelineRecorder().appendEvents(written.manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 2,
        target: { kind: "queue", stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "joined output" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
    ]);
    return {
      workflowKey,
      runRef,
      statePath: written.statePath,
      rootFilePath: WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      ),
    };
  }

  test("an agent inside a joined child is attached through its run.json", async () => {
    const tree = await createJoinedTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.statePath;
    const server = newServer();

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(status.workflowKey, tree.workflowKey);
    assert.strictEqual(status.runRef, tree.runRef);
    assert.strictEqual(status.metadata.child, "p2#1");
    assert.strictEqual(status.metadata.totalSteps, 2);
    assert.strictEqual(status.metadata.workingFile, tree.statePath);

    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0] })
    );
    assert.strictEqual(output.child, "p2#1");
    assert.strictEqual(output.outputs[0].responseText, "joined output");
  });

  test("an agent inside a joined child may append, edit, remove and reorder its steps, and no tool rewinds, re-runs or edits settings", async () => {
    const tree = await createJoinedTree({
      wrapperCompleted: false,
      childState: EXECUTION_STATES.RUNNING,
      rootState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = tree.statePath;
    const server = newServer();
    const rootSteps = async () =>
      (
        (
          JSON.parse(
            await fs.readFile(tree.rootFilePath, "utf8")
          ) as WorkingFile
        ).steps![1] as { workflow: { steps: Array<{ prompt: string }> } }
      ).workflow.steps.map((step) => step.prompt);

    const appended = responseJson(
      await server.invokeTool("append_step", {
        steps: [{ prompt: "joined three" }, { prompt: "joined four" }],
        position: "end",
      })
    );
    assert.strictEqual(appended.success, true);
    assert.strictEqual(appended.child, "p2#1");
    assert.deepStrictEqual(await rootSteps(), [
      "joined one",
      "joined two",
      "joined three",
      "joined four",
    ]);
    const edited = responseJson(
      await server.invokeTool("edit_step", {
        index: 2,
        updates: { prompt: "joined three, edited" },
      })
    );
    assert.strictEqual(edited.success, true);
    const reordered = responseJson(
      await server.invokeTool("reorder_steps", { indices: [3, 2] })
    );
    assert.strictEqual(reordered.success, true);
    const removed = responseJson(
      await server.invokeTool("remove_step", { index: 2 })
    );
    assert.strictEqual(removed.success, true);
    assert.deepStrictEqual(await rootSteps(), [
      "joined one",
      "joined two",
      "joined three, edited",
    ]);

    // There are no lifecycle controls on the auto-approved tool surface.
    const mutating = MCP_TOOL_DEFINITIONS.map((tool) => tool.name).filter(
      (name) =>
        /rerun|re_run|rewind|continue|setting|propert|harness|model/i.test(name)
    );
    assert.deepStrictEqual(mutating, ["list_harnesses"]);
  });

  test("a root agent may edit a joined descendant's steps through run.child, never reach outside its definition", async () => {
    const tree = await createJoinedTree({
      wrapperCompleted: false,
      childState: EXECUTION_STATES.RUNNING,
      rootState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = tree.rootFilePath;
    const server = newServer();
    const run = {
      workflowKey: tree.workflowKey,
      runRef: tree.runRef,
      child: "p2",
    };
    const appended = responseJson(
      await server.invokeTool("append_step", {
        run,
        steps: [{ prompt: "from the root agent" }],
        position: "end",
      })
    );
    assert.strictEqual(appended.success, true);
    assert.strictEqual(appended.child, "p2#1");
    const rootFile = JSON.parse(
      await fs.readFile(tree.rootFilePath, "utf8")
    ) as WorkingFile;
    // The parent's own steps are untouched; only the wrapper body grew.
    assert.strictEqual(rootFile.steps!.length, 2);
    assert.strictEqual(
      (rootFile.steps![1] as { workflow: { steps: unknown[] } }).workflow.steps
        .length,
      3
    );
  });

  /** Root `p1` + file wrapper `p2` (joined child `p2#1`) whose body lives in `resolvedWorkflow`. */
  async function createJoinedFileTree() {
    const workflowKey = "mcpc-filejoined-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const sourcePath = path.join(workspaceRoot, "source-child.ctrlyoke.json");
    const sourceBytes = JSON.stringify(
      { steps: [{ prompt: "file one" }, { prompt: "file two" }] },
      null,
      2
    );
    await fs.writeFile(sourcePath, sourceBytes, "utf8");
    const wrapper = fileWrapperStep(
      "p2",
      [
        { stepId: "c1", prompt: "file one" },
        { stepId: "c2", prompt: "file two" },
      ],
      sourcePath
    );
    wrapper._runtime = { ...wrapper._runtime, startedAt: 1 };
    await writeRootRunFixture({
      stateRoot: workspaceRoot,
      workflowKey,
      runRef,
      steps: [promptStep("root prompt", "p1"), wrapper],
      state: EXECUTION_STATES.RUNNING,
    });
    const written = await writeJoinedChildRunFixture({
      stateRoot: workspaceRoot,
      workflowKey,
      runRef,
      child: [{ segment: childSegmentOfInlineSegment("p2"), attempt: 1 }],
      wrapper,
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 1,
    });
    const rootFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const snapshotPrompts = async () =>
      (
        (JSON.parse(await fs.readFile(rootFilePath, "utf8")) as WorkingFile)
          .steps![1] as {
          resolvedWorkflow: {
            definition: { steps: Array<{ prompt: string }> };
          };
        }
      ).resolvedWorkflow.definition.steps.map((step) => step.prompt);
    return {
      workflowKey,
      runRef,
      statePath: written.statePath,
      rootFilePath,
      sourcePath,
      sourceBytes,
      snapshotPrompts,
    };
  }

  test("an agent inside a file child mutates its steps in the root's recorded copy, never the source file", async () => {
    const tree = await createJoinedFileTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.statePath;
    const server = newServer();

    const appended = responseJson(
      await server.invokeTool("append_step", {
        steps: [{ prompt: "file three" }, { prompt: "file four" }],
        position: "end",
      })
    );
    assert.strictEqual(appended.success, true);
    assert.strictEqual(appended.child, "p2#1");
    assert.strictEqual(
      responseJson(
        await server.invokeTool("edit_step", {
          index: 2,
          updates: { prompt: "file three, edited" },
        })
      ).success,
      true
    );
    assert.strictEqual(
      responseJson(
        await server.invokeTool("reorder_steps", { indices: [3, 2] })
      ).success,
      true
    );
    assert.strictEqual(
      responseJson(await server.invokeTool("remove_step", { index: 2 }))
        .success,
      true
    );
    assert.deepStrictEqual(await tree.snapshotPrompts(), [
      "file one",
      "file two",
      "file three, edited",
    ]);
    assert.strictEqual(
      await fs.readFile(tree.sourcePath, "utf8"),
      tree.sourceBytes
    );
  });

  test("a root agent mutates a file descendant through run.child, landing in the recorded copy", async () => {
    const tree = await createJoinedFileTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.rootFilePath;
    const server = newServer();
    const run = {
      workflowKey: tree.workflowKey,
      runRef: tree.runRef,
      child: "p2",
    };
    const settings = responseJson(
      await server.invokeTool("edit_step", {
        run,
        index: "workflow",
        updates: { model: "child-model" },
      })
    );
    assert.strictEqual(settings.success, true);
    assert.strictEqual(settings.child, "p2#1");
    await assert.rejects(
      server.invokeTool("edit_step", {
        run: { workflowKey: run.workflowKey, runRef: run.runRef },
        index: "workflow",
        updates: { model: "root-model" },
      }),
      /run.child/
    );
    await assert.rejects(
      server.invokeTool("edit_step", {
        run,
        index: "workflow",
        updates: { toolPermissions: null },
      }),
      /toolPermissions|additional propert/
    );
    const appended = responseJson(
      await server.invokeTool("append_step", {
        run,
        steps: [{ prompt: "from root one" }, { prompt: "from root two" }],
        position: "end",
      })
    );
    assert.strictEqual(appended.success, true);
    assert.strictEqual(appended.child, "p2#1");
    assert.strictEqual(
      responseJson(
        await server.invokeTool("edit_step", {
          run,
          index: 2,
          updates: { prompt: "from root one, edited" },
        })
      ).success,
      true
    );
    assert.strictEqual(
      responseJson(
        await server.invokeTool("reorder_steps", { run, indices: [3, 2] })
      ).success,
      true
    );
    assert.strictEqual(
      responseJson(await server.invokeTool("remove_step", { run, index: 2 }))
        .success,
      true
    );
    assert.deepStrictEqual(await tree.snapshotPrompts(), [
      "file one",
      "file two",
      "from root one, edited",
    ]);
    const rootFile = JSON.parse(
      await fs.readFile(tree.rootFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(rootFile.steps!.length, 2);
    const wrapper = rootFile.steps![1] as SubWorkflowStep;
    assert.strictEqual(
      wrapper.resolvedWorkflow?.definition.model,
      "child-model"
    );
    assert.strictEqual(
      await fs.readFile(tree.sourcePath, "utf8"),
      tree.sourceBytes
    );
  });

  test("edit_step on a descendant's workflow settings applies a harness edit and refuses locked and unknown keys by name", async () => {
    const tree = await createJoinedFileTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.rootFilePath;
    const server = newServer();
    const run = {
      workflowKey: tree.workflowKey,
      runRef: tree.runRef,
      child: "p2",
    };
    const readBody = async () =>
      (JSON.parse(await fs.readFile(tree.rootFilePath, "utf8")) as WorkingFile)
        .steps![1] as SubWorkflowStep;

    const edited = responseJson(
      await server.invokeTool("edit_step", {
        run,
        index: "workflow",
        updates: { harness: HARNESS_IDS.CODEX_CLI },
      })
    );
    assert.strictEqual(edited.success, true);
    assert.strictEqual(
      (await readBody()).resolvedWorkflow?.definition.harness,
      HARNESS_IDS.CODEX_CLI
    );

    const before = await fs.readFile(tree.rootFilePath, "utf8");
    for (const [key, value] of Object.entries({
      name: "renamed",
      worktree: false,
      trustedExternalRoots: ["../x"],
      notASetting: 1,
    })) {
      await assert.rejects(
        server.invokeTool("edit_step", {
          run,
          index: "workflow",
          updates: { [key]: value },
        }),
        new RegExp(key),
        `${key} is refused by name`
      );
    }
    await assert.rejects(
      server.invokeTool("edit_step", {
        run,
        index: "workflow",
        updates: {},
        clearProperties: ["worktree"],
      }),
      /clearProperties/
    );
    assert.strictEqual(
      await fs.readFile(tree.rootFilePath, "utf8"),
      before,
      "refusals write nothing"
    );
  });

  test("a root agent reads a joined descendant, and its status lists the child's live state", async () => {
    const tree = await createJoinedTree({ wrapperCompleted: false });
    process.env.CTRLYOKE_WORKING_FILE = tree.rootFilePath;
    const server = newServer();

    const output = responseJson(
      await server.invokeTool("read_output", {
        run: {
          workflowKey: tree.workflowKey,
          runRef: tree.runRef,
          child: "p2",
        },
        indices: [0],
      })
    );
    assert.strictEqual(output.child, "p2#1");
    assert.strictEqual(output.outputs[0].responseText, "joined output");

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(status.steps[1].childRun, {
      workflowKey: tree.workflowKey,
      runRef: tree.runRef,
      child: "p2#1",
      executionState: EXECUTION_STATES.COMPLETED,
    });
  });

  test("a joined child's run.json from a newer ctrlyoke is refused, not read", async () => {
    const tree = await createJoinedTree();
    const state = JSON.parse(await fs.readFile(tree.statePath, "utf8"));
    state.schemaVersion = 999;
    await fs.writeFile(tree.statePath, JSON.stringify(state), "utf8");
    process.env.CTRLYOKE_WORKING_FILE = tree.statePath;
    await assert.rejects(
      () => newServer().invokeTool("workflow_status", {}),
      /newer|version|schema/i
    );
  });

  test("a top-level working file still resolves exactly as before", async () => {
    const tree = await createTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    const server = newServer();

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(status.metadata.child, undefined);
    assert.strictEqual(status.metadata.totalSteps, 2);
    assert.strictEqual(
      status.metadata.runDirectory,
      path.dirname(tree.runFilePath)
    );
  });

  test("read_output run.child selects an explicit attempt and defaults to the latest", async () => {
    const tree = await createTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    const server = newServer();

    assert.strictEqual(
      (await readOutput(server, tree, "step-a#1")).outputs[0].responseText,
      "output-a1"
    );
    const latest = await readOutput(server, tree, "step-a");
    assert.strictEqual(latest.outputs[0].responseText, "output-a2");
    assert.strictEqual(latest.child, "step-a#2");
    assert.strictEqual(latest.workflowKey, tree.workflowKey);
    assert.strictEqual(
      (await readOutput(server, tree, "step-a#1/g1")).outputs[0].responseText,
      "output-g1"
    );
    const status = responseJson(
      await server.invokeTool("workflow_status", {
        run: {
          workflowKey: tree.workflowKey,
          runRef: tree.runRef,
          child: "step-b",
        },
      })
    );
    assert.strictEqual(status.metadata.child, "step-b#1");
  });

  test("run.child refuses a malformed selector and a child that does not exist", async () => {
    const tree = await createTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    const server = newServer();

    await assert.rejects(
      () => readOutput(server, tree, "step-a#0"),
      /not a valid child selector/
    );
    await assert.rejects(
      () => readOutput(server, tree, "no-such-step"),
      /has no child run 'no-such-step'/
    );
    await assert.rejects(
      () => readOutput(server, tree, "step-a#9"),
      /has no child run 'step-a#9'/
    );
    // g1 exists only under attempt 1; the latest attempt of step-a is 2.
    await assert.rejects(
      () => readOutput(server, tree, "step-a/g1"),
      /has no child run 'g1'/
    );
  });

  test("the attached child may name itself and its own descendants, nothing outside its path", async () => {
    const tree = await createTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.childFile([entry("step-a", 1)]);
    const server = newServer();

    // Itself, with and without the attempt; a level omitting `#attempt` keeps
    // the attached attempt rather than the latest.
    assert.strictEqual(
      (await readOutput(server, tree, "step-a#1")).outputs[0].responseText,
      "output-a1"
    );
    assert.strictEqual(
      (await readOutput(server, tree, "step-a")).outputs[0].responseText,
      "output-a1"
    );
    assert.strictEqual(
      (await readOutput(server, tree, "step-a/g1")).outputs[0].responseText,
      "output-g1"
    );

    // A sibling step's child, another attempt of its own step, the root run
    // itself and a different lineage are all outside the attached tree.
    await assert.rejects(() => readOutput(server, tree, "step-b"), SCOPE_RULE);
    await assert.rejects(
      () => readOutput(server, tree, "step-a#2"),
      SCOPE_RULE
    );
    await assert.rejects(() => readOutput(server, tree, undefined), SCOPE_RULE);
    await assert.rejects(
      () =>
        server.invokeTool("read_output", {
          run: {
            workflowKey: "other-2026-01-01T00-00-00",
            runRef: tree.runRef,
            child: "step-a#1/g1",
          },
          indices: [0],
        }),
      SCOPE_RULE
    );
  });

  test("a parallel group member reads only its own step's child and children of earlier steps", async () => {
    const stepIds = [
      "lane-0",
      "3f9c2a1b-7d4e-4000-8000-000000000001",
      "lane-2",
      "lane-3",
      "lane-4",
    ];
    const tree = await createTree({
      parentSteps: stepIds.map((id) => ({
        ...workflowStep(id, 1),
        _runtime: {
          stepId: id,
          startedAt: 1,
          completedAt: 2,
          childRun: { attempt: 1 },
        },
      })) as WorkflowStep[],
    });
    const parentFile = JSON.parse(
      await fs.readFile(tree.runFilePath, "utf8")
    ) as WorkingFile;
    parentFile.parallelGroups = [
      { id: "lane-group", startIndex: 2, endIndex: 4, failFast: true },
    ];
    parentFile._runtime = {
      currentIndex: 3,
      executionState: EXECUTION_STATES.RUNNING,
    };
    await writeTrustedRunFile(tree.runFilePath, parentFile);
    for (const id of ["lane-1", "lane-3", "lane-4"]) {
      await writeRun(
        tree.childFile([entry(id === "lane-1" ? "3f9c2a1b7d4e" : id, 1)]),
        tree.workflowKey,
        [promptStep(`${id} prompt`, `${id}-0`)],
        { output: `output-${id}` }
      );
    }
    await writeRun(
      tree.childFile([entry("lane-4", 1), entry("g1", 1)]),
      tree.workflowKey,
      [promptStep("sibling grandchild", "sg-0")],
      { output: "output-sibling-grandchild" }
    );
    await writeRun(
      tree.childFile([entry("lane-3", 1), entry("g1", 1)]),
      tree.workflowKey,
      [promptStep("own grandchild", "og-0")],
      { output: "output-own-grandchild" }
    );
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    process.env.CTRLYOKE_PROMPT_INDEX = "3";
    process.env.CTRLYOKE_PARALLEL_GROUP_ID = "lane-group";
    const server = newServer();

    for (const [selector, expected] of [
      ["3f9c2a1b7d4e", "output-lane-1"],
      ["lane-3", "output-lane-3"],
      ["lane-3/g1", "output-own-grandchild"],
    ]) {
      assert.strictEqual(
        (await readOutput(server, tree, selector)).outputs[0].responseText,
        expected,
        selector
      );
    }
    for (const selector of ["lane-4", "lane-4/g1"]) {
      await assert.rejects(
        () => readOutput(server, tree, selector),
        SIBLING_RULE,
        selector
      );
    }
  });

  test("workflow_status reports a running child with its child selector and the root's key", async () => {
    const tree = await createTree({
      parentSteps: [workflowStep("step-a", 1, { completed: false })],
    });
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    const status = responseJson(
      await newServer().invokeTool("workflow_status", {})
    );
    assert.deepStrictEqual(status.steps[0].childRun, {
      workflowKey: tree.workflowKey,
      runRef: tree.runRef,
      child: "step-a#1",
      executionState: EXECUTION_STATES.COMPLETED,
    });
  });

  test("workflow_status reports a settled child by its settlement's child entry", async () => {
    const tree = await createTree();
    await new TimelineRecorder().appendEvents(
      WorkflowPaths.manifestPath(workspaceRoot, tree.workflowKey, tree.runRef),
      [
        {
          eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
          timestampMs: 3,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          runIndex: 0,
          attemptIndex: 1,
          definitionRevision: 1,
          payload: {
            child: entry("step-b", 1),
            outcome: { status: "completed" },
          },
        },
      ]
    );
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    const status = responseJson(
      await newServer().invokeTool("workflow_status", {})
    );
    assert.deepStrictEqual(status.steps[1].childRun, {
      workflowKey: tree.workflowKey,
      runRef: tree.runRef,
      child: "step-b#1",
      outcome: { status: "completed" },
    });
  });

  test("responses from a top-level attached run carry no child", async () => {
    const tree = await createTree();
    process.env.CTRLYOKE_WORKING_FILE = tree.runFilePath;
    const status = responseJson(
      await newServer().invokeTool("workflow_status", {})
    );
    assert.strictEqual(status.child, undefined);
    assert.strictEqual(status.metadata.child, undefined);
  });
});
