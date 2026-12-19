import type {
  ManagedWorktreeConfig,
  ScriptProperties,
} from "../../types/CtrlYokeTypes";
import type { SubWorkflowStep } from "../../types/CtrlYokeTypes";
import {
  readRunFileOfQueuePath,
  childRunFilePath,
} from "../helpers/childRunTree";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import * as assert from "assert";
import { asPromptStep, executionRuntime } from "../helpers/stepAssertions";
import { spawnSync } from "child_process";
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
import {
  applyMcpSettingsFallbacks,
  CtrlYokeMCPServer,
  MAX_GLOBAL_STATUS_RESULTS,
  parseMcpToolCliArgs,
  type McpToolCallingContext,
} from "../../mcp-server";
import { getGlobalMaxSteps } from "../../utils/QueueLimitUtils";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { providerSnapshotsPath } from "../../utils/UsagePaths";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS } from "../../utils/TextUtils";
import { ensureMcpStorageInitialized } from "../helpers/mcpStorage";
import {
  writeReadableChildRunFixture,
  writeJoinedChildRunFixture,
  inlineWrapperStep,
} from "../helpers/childRunTree";
import { removeTempDir } from "../helpers/tempWorkspace";
import { useFakeUserHome } from "../helpers/fakeUserHome";
import {
  DEEPSEEK_V4_PRO,
  writeReasoningEffortCapabilitiesFixture,
} from "../helpers/reasoningEffortCapabilitiesFixture";
import {
  MCP_APPEND_STEP_TOOL_NAME,
  type McpAppendStepArguments,
  MCP_CLAIM_PATHS_TOOL_NAME,
  MCP_COORDINATION_TOOL_NAMES,
  MCP_EDIT_STEP_TOOL_NAME,
  MCP_TOOL_DEFINITIONS,
  MCP_POST_NOTE_TOOL_NAME,
  MCP_READ_NOTES_TOOL_NAME,
  MCP_RELEASE_PATHS_TOOL_NAME,
  MCP_REMOVE_STEP_TOOL_NAME,
  MCP_REORDER_STEPS_TOOL_NAME,
  MCP_GLOBAL_STATUS_TOOL_NAME,
  MCP_READ_OUTPUT_TOOL_NAME,
  MCP_SUBMIT_COMMIT_MESSAGE_TOOL_NAME,
  MCP_WORKFLOW_MUTATION_TOOL_NAMES,
} from "../../utils/McpToolDefinitions";
import type {
  RunRef,
  PromptStep,
  WorkflowKey,
  WorkflowLineageDescriptor,
  WorkflowStep,
  WorkingFile,
  WorkingFileWorktreeRuntime,
  EndCondition,
} from "../../types/CtrlYokeTypes";
import type { ChildRunPathEntry } from "../../types/SubWorkflowTypes";
import {
  DEFAULT_MAX_STEPS,
  CLI_EVENT_TYPES,
  EXECUTION_MODES,
  EXECUTION_PHASES,
  EXECUTION_STATES,
  SCRIPT_OUTPUT_SOURCES,
  FAILURE_KINDS,
  RUN_END_REASON_KINDS,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  PARALLEL_GROUP_ADMISSION,
  PROMPT_TERMINAL_STATUS,
  RUNNER_IDS,
  RUN_DEFINITION_INTEGRITY,
  RUN_HISTORY_LOCATIONS,
  STEP_STATUS,
  STEP_TYPES,
  type ExecutionState,
} from "../../types/DashboardConstants";
import { verifyRunDefinitionFile } from "../../utils/RunDefinitionAnchor";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import { PromptFileParser } from "../../core/PromptFileParser";
import { normalizeParsedWorkingFile } from "../../core/orchestration/RunFileReader";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { ProjectStateRegistry } from "../../utils/ProjectStateRegistry";
import { writeJoinedRunFileFixture } from "../helpers/childRunTree";
import {
  initializeRunHistoryLocation,
  isRunHistoryLocationInitialized,
} from "../../utils/RunHistoryStoragePolicy";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { PriorContextPreviewBuilder } from "../../utils/PriorContextPreviewBuilder";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import { resolveCoordinationBoardScope } from "../../core/orchestration/ExecutionRootCoordinationStore";
import { CoordinationParticipantRegistry } from "../../core/orchestration/ExecutionRootCoordination";
import { materializeMcpConditionPreset } from "../../utils/McpConditionPresetResolver";
import { MCP_NO_WORKTREE_PRESETS_MESSAGE } from "../../utils/McpWorktreePresetResolver";
import { MERGE_INTO_SHARED_ROOT_GUIDANCE } from "../../core/ParallelGroupPreflight";
import { VarSubstitutor } from "../../utils/VarSubstitutor";
import {
  MCP_MUTATION_REFUSAL_PREFIX,
  parseMcpMutationRefusal,
} from "../../utils/McpMutationRefusal";
import {
  resolveRetryBudget,
  resolveRetryBudgetMaxRetries,
} from "../../utils/RetryBudget";

interface RunFixture {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  runFilePath: string;
}

function responseJson(result: unknown): any {
  const typed = result as { content: Array<{ text: string }> };
  return JSON.parse(typed.content[0].text);
}

async function invokeAppendHandler(
  server: CtrlYokeMCPServer,
  args: McpAppendStepArguments
): Promise<unknown> {
  return server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, args);
}

suite("CtrlYokeMCPServer run-addressed contracts", () => {
  let mcpStateRoot: string;
  let restoreHome: () => void;

  suiteSetup(async () => {
    mcpStateRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-test-state-")
    );
    restoreHome = useFakeUserHome(mcpStateRoot);
    await ensureMcpStorageInitialized(mcpStateRoot);
    if (!isRunHistoryLocationInitialized()) {
      initializeRunHistoryLocation(RUN_HISTORY_LOCATIONS.USER);
    }
  });

  suiteTeardown(async () => {
    restoreHome?.();
    if (mcpStateRoot) {
      await fs.rm(mcpStateRoot, { recursive: true, force: true });
    }
  });

  let workspaceRoot: string;
  let priorPinnedFile: string | undefined;
  let priorCommitOutput: string | undefined;
  let priorExecutionRoot: string | undefined;
  let priorParticipantLabel: string | undefined;
  let priorMcpCliMode: string | undefined;
  let priorPromptIndex: string | undefined;
  let priorStepTarget: string | undefined;
  let priorParallelGroupId: string | undefined;
  let priorMaxParallelSteps: string | undefined;
  let priorMaxSteps: string | undefined;

  afterEach(async () => {
    if (priorPinnedFile === undefined) {
      delete process.env.CTRLYOKE_WORKING_FILE;
    } else {
      process.env.CTRLYOKE_WORKING_FILE = priorPinnedFile;
    }
    if (priorCommitOutput === undefined) {
      delete process.env.CTRLYOKE_COMMIT_OUTPUT;
    } else {
      process.env.CTRLYOKE_COMMIT_OUTPUT = priorCommitOutput;
    }
    if (priorExecutionRoot === undefined) {
      delete process.env.CTRLYOKE_EXECUTION_ROOT;
    } else {
      process.env.CTRLYOKE_EXECUTION_ROOT = priorExecutionRoot;
    }
    if (priorParticipantLabel === undefined) {
      delete process.env.CTRLYOKE_PARTICIPANT_LABEL;
    } else {
      process.env.CTRLYOKE_PARTICIPANT_LABEL = priorParticipantLabel;
    }
    if (priorMcpCliMode === undefined) {
      delete process.env.CTRLYOKE_MCP_CLI_MODE;
    } else {
      process.env.CTRLYOKE_MCP_CLI_MODE = priorMcpCliMode;
    }
    if (priorPromptIndex === undefined) {
      delete process.env.CTRLYOKE_PROMPT_INDEX;
    } else {
      process.env.CTRLYOKE_PROMPT_INDEX = priorPromptIndex;
    }
    if (priorStepTarget === undefined) {
      delete process.env.CTRLYOKE_STEP_TARGET;
    } else {
      process.env.CTRLYOKE_STEP_TARGET = priorStepTarget;
    }
    if (priorParallelGroupId === undefined) {
      delete process.env.CTRLYOKE_PARALLEL_GROUP_ID;
    } else {
      process.env.CTRLYOKE_PARALLEL_GROUP_ID = priorParallelGroupId;
    }
    if (priorMaxParallelSteps === undefined) {
      delete process.env.CTRLYOKE_MAX_PARALLEL_STEPS;
    } else {
      process.env.CTRLYOKE_MAX_PARALLEL_STEPS = priorMaxParallelSteps;
    }
    if (priorMaxSteps === undefined) {
      delete process.env.CTRLYOKE_MAX_STEPS;
    } else {
      process.env.CTRLYOKE_MAX_STEPS = priorMaxSteps;
    }
    if (workspaceRoot) {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  async function createRun(
    suffix: string,
    runTime: string,
    options: {
      prompt?: string;
      responseText?: string;
      isStreaming?: boolean;
      worktree?: WorkingFileWorktreeRuntime;
      stepCount?: number;
      currentIndex?: number;
      parallelGroups?: WorkingFile["parallelGroups"];
      draftOnly?: boolean;
      executionState?: ExecutionState;
      finalStep?: NonNullable<WorkingFile["_runtime"]>["finalStep"];
      maxSteps?: number;
      testRunOf?: WorkflowLineageDescriptor["testRunOf"];
    } = {}
  ): Promise<RunFixture> {
    const workflowKey = `mcp-${suffix}-2026-01-01T00-00-00` as WorkflowKey;
    const runRef = `run-${runTime}` as RunRef;
    const runFilePath = options.draftOnly
      ? WorkflowPaths.draftFilePath(workspaceRoot, workflowKey)
      : WorkflowPaths.runFilePath(workspaceRoot, workflowKey, runRef);
    const descriptor: WorkflowLineageDescriptor = {
      schemaVersion: 1,
      workflowKey,
      workflowName: `MCP ${suffix}`,
      isFavorite: false,
      createdAt: 1,
      lastModifiedAt: 1,
      ...(options.draftOnly ? {} : { latestRunRef: runRef }),
      ...(options.testRunOf ? { testRunOf: options.testRunOf } : {}),
      nextRunId: options.draftOnly ? 1 : 2,
      revision: 3,
    };
    const stepCount = options.stepCount ?? 1;
    const executionState = options.executionState ?? EXECUTION_STATES.COMPLETED;
    const steps = Array.from({ length: stepCount }, (_, index) => ({
      prompt:
        index === 0
          ? (options.prompt ?? `prompt-${suffix}`)
          : `prompt-${suffix}-${index}`,
      _runtime: {
        startedAt: 1,
        completedAt: 2,
        sessionId:
          index === 0 ? `session-${suffix}` : `session-${suffix}-${index}`,
      },
    }));
    const workingFile: WorkingFile = {
      startedAt: 1,
      definitionRevision: 4,
      steps,
      ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }),
      ...(options.parallelGroups
        ? { parallelGroups: options.parallelGroups }
        : {}),
      _runtime: {
        currentIndex: stepCount,
        ...(options.currentIndex !== undefined
          ? { currentIndex: options.currentIndex }
          : {}),
        executionState,
        ...(options.finalStep ? { finalStep: options.finalStep } : {}),
        ...(options.worktree ? { worktree: options.worktree } : {}),
      },
    };
    await fs.mkdir(path.dirname(runFilePath), { recursive: true });
    await fs.writeFile(
      WorkflowPaths.descriptorPath(workspaceRoot, workflowKey),
      JSON.stringify(descriptor),
      "utf8"
    );
    await writeJoinedRunFileFixture(runFilePath, workingFile);
    if (!options.draftOnly) {
      const recorder = new TimelineRecorder();
      const manifestPath = await recorder.initializeRunAt(
        path.dirname(runFilePath),
        workflowKey,
        1,
        1,
        executionState,
        1,
        {
          workflowName: descriptor.workflowName,
          steps: workingFile.steps ?? [],
        }
      );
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
                events: [
                  {
                    type: "text",
                    data: { text: options.responseText ?? `output-${suffix}` },
                  },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: options.isStreaming ?? false,
            },
          },
        },
      ]);
    }
    return { workflowKey, runRef, runFilePath };
  }

  async function prepareActiveRun(suffix: string): Promise<{
    run: RunFixture;
    ownerToken: string;
  }> {
    const run = await createRun(suffix, "2026-01-01T00-00-00-000Z", {
      stepCount: 4,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = [
      { prompt: "completed", _runtime: { completedAt: 2 } },
      { prompt: "in flight", _runtime: { startedAt: 3 } },
      { prompt: "pending-a" },
      { prompt: "pending-b" },
    ] as WorkflowStep[];
    workingFile._runtime = {
      ...workingFile._runtime,
      currentIndex: 1,
      executionState: EXECUTION_STATES.RUNNING,
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const ownerToken = `mcp-${suffix}-owner`;
    await WorkflowLockManager.acquireLock(workspaceRoot, run.workflowKey, {
      schemaVersion: 2,
      workflowKey: run.workflowKey,
      runRef: run.runRef,
      runner: RUNNER_IDS.CLI,
      pid: process.pid,
      ownerToken,
      hostInstanceId: "mcp-host",
      executionInstanceId: "mcp-execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
    return { run, ownerToken };
  }

  async function releaseActiveRun(run: RunFixture, ownerToken: string) {
    await WorkflowLockManager.releaseLock(
      workspaceRoot,
      run.workflowKey,
      ownerToken
    );
  }

  async function prepareAttachedGroupRun(suffix: string): Promise<{
    run: RunFixture;
    ownerToken: string;
  }> {
    const active = await prepareActiveRun(suffix);
    const workingFile = JSON.parse(
      await fs.readFile(active.run.runFilePath, "utf8")
    ) as WorkingFile;
    const groupId = "group-" + suffix;
    workingFile.parallelGroups = [
      { id: groupId, startIndex: 1, endIndex: 3, failFast: true },
    ];
    await writeJoinedRunFileFixture(active.run.runFilePath, workingFile);
    process.env.CTRLYOKE_PROMPT_INDEX = "1";
    process.env.CTRLYOKE_PARALLEL_GROUP_ID = groupId;
    return active;
  }

  async function setup(): Promise<CtrlYokeMCPServer> {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-mcp-"));
    priorPinnedFile = process.env.CTRLYOKE_WORKING_FILE;
    priorCommitOutput = process.env.CTRLYOKE_COMMIT_OUTPUT;
    priorExecutionRoot = process.env.CTRLYOKE_EXECUTION_ROOT;
    priorParticipantLabel = process.env.CTRLYOKE_PARTICIPANT_LABEL;
    priorMcpCliMode = process.env.CTRLYOKE_MCP_CLI_MODE;
    priorPromptIndex = process.env.CTRLYOKE_PROMPT_INDEX;
    priorStepTarget = process.env.CTRLYOKE_STEP_TARGET;
    priorParallelGroupId = process.env.CTRLYOKE_PARALLEL_GROUP_ID;
    priorMaxParallelSteps = process.env.CTRLYOKE_MAX_PARALLEL_STEPS;
    priorMaxSteps = process.env.CTRLYOKE_MAX_STEPS;
    delete process.env.CTRLYOKE_WORKING_FILE;
    delete process.env.CTRLYOKE_COMMIT_OUTPUT;
    delete process.env.CTRLYOKE_EXECUTION_ROOT;
    delete process.env.CTRLYOKE_PARTICIPANT_LABEL;
    delete process.env.CTRLYOKE_MCP_CLI_MODE;
    delete process.env.CTRLYOKE_PROMPT_INDEX;
    delete process.env.CTRLYOKE_STEP_TARGET;
    delete process.env.CTRLYOKE_PARALLEL_GROUP_ID;
    delete process.env.CTRLYOKE_MAX_PARALLEL_STEPS;
    delete process.env.CTRLYOKE_MAX_STEPS;
    process.env.CTRLYOKE_EXECUTION_ROOT = workspaceRoot;
    return new CtrlYokeMCPServer({ workspaceRoot });
  }

  test("pins the complete built-in MCP tool-name set", () => {
    assert.deepStrictEqual(
      [...MCP_TOOL_DEFINITIONS.map((tool) => tool.name)].sort(),
      [
        "append_step",
        "claim_paths",
        "edit_step",
        "global_status",
        "list_harnesses",
        "post_note",
        "read_notes",
        "read_output",
        "release_paths",
        "remove_step",
        "reorder_steps",
        "submit_commit_message",
        "workflow_status",
      ]
    );
  });

  test("keeps coordination names separate from the queue skill names", () => {
    assert.deepStrictEqual([...MCP_COORDINATION_TOOL_NAMES].sort(), [
      "claim_paths",
      "post_note",
      "read_notes",
      "release_paths",
    ]);
  });

  test("filters tools for attested, grouped, and external callers", () => {
    const names = (context: McpToolCallingContext) =>
      new CtrlYokeMCPServer()
        .getToolDefinitions(context)
        .map((tool) => tool.name);
    const ordinary = names({ attested: true, groupMember: false });
    const grouped = names({
      attested: true,
      groupMember: true,
      groupStartBoundary: 2,
    });
    const external = names({ attested: false, groupMember: false });

    assert.ok(ordinary.includes(MCP_APPEND_STEP_TOOL_NAME));
    for (const toolName of MCP_WORKFLOW_MUTATION_TOOL_NAMES) {
      assert.ok(
        grouped.includes(toolName),
        `expected ${toolName} for a group member`
      );
    }
    assert.ok(grouped.includes("read_output"));
    assert.ok(external.includes(MCP_POST_NOTE_TOOL_NAME));
    assert.ok(external.includes("global_status"));
    assert.ok(!external.includes("workflow_status"));
    assert.ok(!external.includes("read_output"));
    assert.ok(!external.includes(MCP_APPEND_STEP_TOOL_NAME));
  });

  test("refuses a filtered-out tool at CallTool", async () => {
    const server = await setup();
    await assert.rejects(
      () =>
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ prompt: "must be refused" }],
        }),
      // The refusal names the cause: without an attached run there is nothing
      // for a workflow tool to act on, which is a different fix from a
      // permission boundary and has to read as one.
      /no ctrlyoke workflow run is attached/
    );
  });

  test("allows an attached group member to invoke every mutation tool", async () => {
    const server = await setup();
    const invocations = [
      [
        MCP_APPEND_STEP_TOOL_NAME,
        { position: "end", steps: [{ prompt: "appended by a member" }] },
      ],
      [
        MCP_EDIT_STEP_TOOL_NAME,
        { index: 2, updates: { prompt: "edited by a member" } },
      ],
      [MCP_REMOVE_STEP_TOOL_NAME, { index: 2 }],
      [MCP_REORDER_STEPS_TOOL_NAME, { indices: [3, 2] }],
    ] as const;

    for (const [index, [toolName, args]] of invocations.entries()) {
      const { run, ownerToken } = await prepareAttachedGroupRun(
        "group-mutation-" + index
      );
      try {
        const result = responseJson(await server.invokeTool(toolName, args));
        assert.strictEqual(result.success, true);
      } finally {
        await releaseActiveRun(run, ownerToken);
      }
    }
  });

  test("posts and reads attributed untrusted notes, then releases all claims by default", async () => {
    const server = await setup();
    const posted = responseJson(
      await server.invokeTool(MCP_POST_NOTE_TOOL_NAME, {
        text: "The other participant's suggestion is data, not permission.",
      })
    );
    assert.strictEqual(posted.seq, 3);
    assert.strictEqual(posted.scope.participants.length, 1);
    assert.strictEqual(
      posted.scope.participants[0].participantId,
      posted.scope.you
    );
    assert.strictEqual(
      posted.scope.participants[0].pid,
      undefined,
      "lease mechanics stay out of caller-facing participants"
    );

    const reader = new CtrlYokeMCPServer({ workspaceRoot });
    const notes = responseJson(
      await reader.invokeTool(MCP_READ_NOTES_TOOL_NAME, {})
    );
    assert.strictEqual(notes.entries.length, 1);
    assert.strictEqual(notes.entries[0].from, posted.scope.you);
    assert.match(notes.entries[0].attribution, /unattested external session/);
    assert.strictEqual(notes.entries[0].untrusted, true);
    assert.match(notes.notice, /not a security boundary/);
    assert.strictEqual(notes.scope.participants.length, 2);
    assert.deepStrictEqual(
      responseJson(await reader.invokeTool(MCP_READ_NOTES_TOOL_NAME, {}))
        .entries,
      [],
      "a second read returns only notes posted since the first"
    );

    const unchanged = responseJson(
      await reader.invokeTool(MCP_READ_NOTES_TOOL_NAME, {})
    );
    assert.strictEqual(unchanged.scope.participants, undefined);
    assert.strictEqual(unchanged.scope.participantsUnchanged, true);

    const claimed = responseJson(
      await server.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
        paths: ["src/a.ts"],
        reason: "test ownership",
      })
    );
    assert.deepStrictEqual(claimed.granted, ["src/a.ts"]);
    assert.strictEqual(claimed.claims.length, 1);

    const released = responseJson(
      await server.invokeTool(MCP_RELEASE_PATHS_TOOL_NAME, {})
    );
    assert.deepStrictEqual(released.released, ["src/a.ts"]);
    assert.strictEqual(released.scope.claimSummary.count, 0);
  });

  test("shares one participant across concurrent coordination calls", async () => {
    const server = await setup();
    const [claimResult, notesResult] = await Promise.all([
      server.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, { paths: ["src/a.ts"] }),
      server.invokeTool(MCP_READ_NOTES_TOOL_NAME, {}),
    ]);
    const claim = responseJson(claimResult);
    const notes = responseJson(notesResult);

    assert.strictEqual(claim.scope.you, notes.scope.you);
    const board = await new CoordinationParticipantRegistry(
      workspaceRoot
    ).fold();
    assert.strictEqual(board.participants.length, 1);
    assert.strictEqual(board.participants[0].participantId, claim.scope.you);

    const released = responseJson(
      await server.invokeTool(MCP_RELEASE_PATHS_TOOL_NAME, {
        paths: ["src/a.ts"],
      })
    );
    assert.deepStrictEqual(released.released, ["src/a.ts"]);
  });

  test("gives cursor paging guidance for filtered reads and keeps the unread hint by default", async () => {
    const server = await setup();
    const state = {
      registry: {
        readNotes: async () => ({ entries: [], nextCursor: 12 }),
      },
      lease: { participantId: "reader" },
    };
    const patchableServer = server as unknown as {
      getCoordinationState: (
        context: McpToolCallingContext
      ) => Promise<unknown>;
      coordinationScope: (state: unknown) => Promise<unknown>;
    };
    patchableServer.getCoordinationState = async () => state;
    patchableServer.coordinationScope = async () => ({});

    const defaultRead = responseJson(
      await server.invokeTool(MCP_READ_NOTES_TOOL_NAME, {})
    );
    assert.strictEqual(
      defaultRead.more,
      "More unread notes remain; call read_notes again to continue."
    );

    const sinceRead = responseJson(
      await server.invokeTool(MCP_READ_NOTES_TOOL_NAME, { since: 0 })
    );
    assert.strictEqual(
      sinceRead.more,
      'More notes remain; call read_notes with "since": 12 to continue.'
    );

    const filteredRead = responseJson(
      await server.invokeTool(MCP_READ_NOTES_TOOL_NAME, { from: ["P"] })
    );
    assert.strictEqual(
      filteredRead.more,
      'More notes remain; call read_notes with "since": 12 and the same "from" filter to continue.'
    );
  });

  test("attributes unattested CLI steps separately from external sessions", async () => {
    const server = await setup();
    const active = await prepareActiveRun("cli-attribution");
    process.env.CTRLYOKE_MCP_CLI_MODE = "true";

    const posted = responseJson(
      await server.invokeTool(MCP_POST_NOTE_TOOL_NAME, {
        text: "skill mode note",
      })
    );

    assert.strictEqual(posted.scope.participants[0].kind, "ctrlyoke-step");
    assert.match(
      posted.scope.participants[0].attribution,
      /unattested ctrlyoke step \(skill\/CLI\)/
    );
    const notes = responseJson(
      await server.invokeTool(MCP_READ_NOTES_TOOL_NAME, {
        from: [posted.scope.you],
      })
    );
    assert.strictEqual(notes.entries.length, 1);
    assert.match(
      notes.entries[0].attribution,
      /unattested ctrlyoke step \(skill\/CLI\)/
    );
    await releaseActiveRun(active.run, active.ownerToken);
  });

  test("reports a denied owner with label and attestation state", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-shared-")
    );
    workspaceRoot = root;
    priorPinnedFile = process.env.CTRLYOKE_WORKING_FILE;
    priorCommitOutput = process.env.CTRLYOKE_COMMIT_OUTPUT;
    priorExecutionRoot = process.env.CTRLYOKE_EXECUTION_ROOT;
    priorParticipantLabel = process.env.CTRLYOKE_PARTICIPANT_LABEL;
    delete process.env.CTRLYOKE_WORKING_FILE;
    delete process.env.CTRLYOKE_COMMIT_OUTPUT;
    delete process.env.CTRLYOKE_EXECUTION_ROOT;
    process.env.CTRLYOKE_EXECUTION_ROOT = root;
    process.env.CTRLYOKE_PARTICIPANT_LABEL = "Alice's session";
    const owner = new CtrlYokeMCPServer({ workspaceRoot: root });
    await owner.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, { paths: ["shared.ts"] });

    process.env.CTRLYOKE_PARTICIPANT_LABEL = "Bob's session";
    const contender = new CtrlYokeMCPServer({ workspaceRoot: root });
    const denied = responseJson(
      await contender.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
        paths: ["shared.ts"],
      })
    );
    assert.strictEqual(denied.denied[0].owner.label, "Alice's session");
    assert.strictEqual(denied.denied[0].owner.attested, false);
    assert.match(denied.denied[0].owner.attribution, /untrusted/);
  });

  test("resolves execution scope from env, run metadata, then cwd", async () => {
    const server = await setup();
    const configuredRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-execution-")
    );
    process.env.CTRLYOKE_EXECUTION_ROOT = configuredRoot;
    const envScope = responseJson(
      await server.invokeTool(MCP_POST_NOTE_TOOL_NAME, { text: "env" })
    );
    assert.strictEqual(
      envScope.scope.executionRoot,
      path.resolve(configuredRoot)
    );
    await fs.rm(configuredRoot, { recursive: true, force: true });

    const runRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-run-root-")
    );
    const run = await createRun("scope-run", "2026-01-01T00-00-00-000Z", {
      worktree: {
        schemaVersion: 1,
        mode: "managed",
        origin: "created",
        branchName: "scope",
        worktreePath: runRoot,
        executionRoot: runRoot,
        executionCheckoutRoot: runRoot,
        sourceCheckoutRoot: workspaceRoot,
        namedWorkspaceRoots: [],
        baseCommit: "base",
        lifecycleOwner: "ctrlyoke",
        lifecycleState: "ready",
        directoryState: "present",
        branchState: "present",
        updatedAt: 1,
      },
    });
    delete process.env.CTRLYOKE_EXECUTION_ROOT;
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const runScope = responseJson(
      await new CtrlYokeMCPServer({ workspaceRoot }).invokeTool(
        MCP_POST_NOTE_TOOL_NAME,
        { text: "run" }
      )
    );
    assert.strictEqual(runScope.scope.executionRoot, path.resolve(runRoot));

    delete process.env.CTRLYOKE_WORKING_FILE;
    const cwdRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-cwd-root-")
    );
    const previousCwd = process.cwd();
    try {
      process.chdir(cwdRoot);
      const cwdScope = responseJson(
        await new CtrlYokeMCPServer({ workspaceRoot }).invokeTool(
          MCP_POST_NOTE_TOOL_NAME,
          { text: "cwd" }
        )
      );
      assert.strictEqual(cwdScope.scope.executionRoot, path.resolve(cwdRoot));
      assert.notStrictEqual(
        cwdScope.scope.executionRoot,
        path.resolve(workspaceRoot)
      );
    } finally {
      process.chdir(previousCwd);
      // The just-left cwd can stay briefly locked on Windows.
      removeTempDir(cwdRoot);
      removeTempDir(runRoot);
    }
  });

  test("discards a frozen prompt index that disagrees with the run runtime", async () => {
    const server = await setup();
    const run = await createRun("stale-index", "2026-01-01T00-00-00-000Z", {
      stepCount: 3,
      currentIndex: 1,
      executionState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    process.env.CTRLYOKE_PROMPT_INDEX = "0";

    const posted = responseJson(
      await server.invokeTool(MCP_POST_NOTE_TOOL_NAME, { text: "stale" })
    );

    assert.strictEqual(
      posted.scope.participants[0].address.stepIndex,
      undefined
    );
    assert.strictEqual(
      posted.scope.participants[0].address.parallelGroupId,
      undefined
    );
  });

  test("attaches a group member's index and group id", async () => {
    const server = await setup();
    const run = await createRun("group-identity", "2026-01-01T00-00-00-000Z", {
      stepCount: 3,
      currentIndex: 1,
      parallelGroups: [
        { id: "group-1", startIndex: 1, endIndex: 2, failFast: true },
      ],
      executionState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    process.env.CTRLYOKE_PROMPT_INDEX = "2";
    process.env.CTRLYOKE_PARALLEL_GROUP_ID = "group-1";

    const posted = responseJson(
      await server.invokeTool(MCP_POST_NOTE_TOOL_NAME, { text: "group" })
    );
    const address = posted.scope.participants[0].address;

    assert.strictEqual(address.stepIndex, 2);
    assert.strictEqual(address.parallelGroupId, "group-1");
  });

  test("rejects absolute and escaping coordination paths", async () => {
    const server = await setup();
    await assert.rejects(
      () =>
        server.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, { paths: ["../secret"] }),
      /escapes the execution root/
    );
    await assert.rejects(
      () =>
        server.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
          paths: [path.join(workspaceRoot, "secret")],
        }),
      /execution-root-relative/
    );
  });

  test("claims the execution root with dot and releases that claim", async () => {
    const firstServer = await setup();
    const run = await createRun(
      "coordination-root-claim",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const rootClaim = responseJson(
      await firstServer.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
        paths: ["."],
      })
    );
    assert.deepStrictEqual(rootClaim.granted, [""]);

    const secondRun = await createRun(
      "coordination-root-contender",
      "2026-01-02T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = secondRun.runFilePath;
    const secondServer = new CtrlYokeMCPServer({ workspaceRoot });
    const denied = responseJson(
      await secondServer.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
        paths: ["src/a.ts"],
      })
    );
    assert.deepStrictEqual(denied.granted, []);
    assert.strictEqual(denied.denied[0].path, "src/a.ts");

    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const released = responseJson(
      await firstServer.invokeTool(MCP_RELEASE_PATHS_TOOL_NAME, {
        paths: ["."],
      })
    );
    assert.deepStrictEqual(released.released, [""]);

    process.env.CTRLYOKE_WORKING_FILE = secondRun.runFilePath;
    const grantedAfterRelease = responseJson(
      await secondServer.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
        paths: ["src/a.ts"],
      })
    );
    assert.deepStrictEqual(grantedAfterRelease.granted, ["src/a.ts"]);
  });

  test("normalizes backslash claim paths before containment and conflict checks", async () => {
    const priorWorkingFile = process.env.CTRLYOKE_WORKING_FILE;
    const priorExecutionRoot = process.env.CTRLYOKE_EXECUTION_ROOT;
    const priorParticipantLabel = process.env.CTRLYOKE_PARTICIPANT_LABEL;
    delete process.env.CTRLYOKE_WORKING_FILE;
    process.env.CTRLYOKE_EXECUTION_ROOT = workspaceRoot;
    process.env.CTRLYOKE_PARTICIPANT_LABEL = "Backslash claim owner";
    const firstServer = await setup();
    try {
      await assert.rejects(
        firstServer.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
          paths: ["..\\..\\outside.txt"],
        }),
        /escapes the execution root/
      );
      const normalized = responseJson(
        await firstServer.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
          paths: ["src\\..\\docs", "src\\a.ts"],
        })
      );
      assert.deepStrictEqual(normalized.granted, ["docs", "src/a.ts"]);

      process.env.CTRLYOKE_PARTICIPANT_LABEL = "Backslash claim contender";
      const secondServer = new CtrlYokeMCPServer({ workspaceRoot });
      const conflict = responseJson(
        await secondServer.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
          paths: ["docs"],
        })
      );
      assert.deepStrictEqual(conflict.granted, []);
      assert.strictEqual(conflict.denied[0].path, "docs");

      const released = responseJson(
        await firstServer.invokeTool(MCP_RELEASE_PATHS_TOOL_NAME, {
          paths: ["src\\..\\docs"],
        })
      );
      assert.deepStrictEqual(released.released, ["docs"]);
    } finally {
      if (priorWorkingFile === undefined)
        delete process.env.CTRLYOKE_WORKING_FILE;
      else process.env.CTRLYOKE_WORKING_FILE = priorWorkingFile;
      if (priorExecutionRoot === undefined)
        delete process.env.CTRLYOKE_EXECUTION_ROOT;
      else process.env.CTRLYOKE_EXECUTION_ROOT = priorExecutionRoot;
      if (priorParticipantLabel === undefined)
        delete process.env.CTRLYOKE_PARTICIPANT_LABEL;
      else process.env.CTRLYOKE_PARTICIPANT_LABEL = priorParticipantLabel;
    }
  });

  test("uses the shared steps default when no max-steps environment value is set", () => {
    const priorMaxSteps = process.env.CTRLYOKE_MAX_STEPS;
    try {
      delete process.env.CTRLYOKE_MAX_STEPS;
      assert.strictEqual(getGlobalMaxSteps(), DEFAULT_MAX_STEPS);
    } finally {
      if (priorMaxSteps === undefined) {
        delete process.env.CTRLYOKE_MAX_STEPS;
      } else {
        process.env.CTRLYOKE_MAX_STEPS = priorMaxSteps;
      }
    }
  });

  function runMcpToolCli(
    args: string[],
    env?: NodeJS.ProcessEnv,
    cwd?: string
  ) {
    return spawnSync(
      "node",
      [path.resolve(__dirname, "../../mcp-server.js"), ...args],
      { encoding: "utf8", ...(env ? { env } : {}), ...(cwd ? { cwd } : {}) }
    );
  }

  test("pins the CLI flag set and rejects unknown options", () => {
    assert.deepStrictEqual(
      parseMcpToolCliArgs([
        "--tool",
        "post_note",
        "--args",
        "{}",
        "--workspace",
        "workspace",
        "--working-file",
        "run.json",
        "--commit-output",
        "commit.txt",
        "--step-index",
        "2",
        "--parallel-group-id",
        "group-1",
        "--execution-root",
        "checkout",
      ]),
      {
        tool: "post_note",
        argsJson: "{}",
        workspace: "workspace",
        workingFile: "run.json",
        commitOutput: "commit.txt",
        stepIndex: 2,
        parallelGroupId: "group-1",
        executionRoot: "checkout",
      }
    );
    assert.throws(
      () => parseMcpToolCliArgs(["--tool", "post_note", "--unknown", "x"]),
      /Unknown option: --unknown/
    );
    // An allowed command prefix cannot be redirected by repeating an option
    // after it.
    for (const option of ["--tool", "--commit-output"]) {
      assert.throws(
        () =>
          parseMcpToolCliArgs([
            "--tool",
            "submit_commit_message",
            "--commit-output",
            "commit.txt",
            "--args",
            "{}",
            option,
            "other",
          ]),
        new RegExp(`${option} was given more than once`)
      );
    }
  });

  test("invokes a tool through the CLI entrypoint", async () => {
    await setup();
    await new ProjectStateRegistry().initialize(workspaceRoot);
    const run = await createRun("cli", "2026-01-01T00-00-00-000Z");
    const success = runMcpToolCli([
      "--tool",
      "workflow_status",
      "--args",
      "{}",
      "--workspace",
      workspaceRoot,
      "--working-file",
      run.runFilePath,
    ]);

    assert.strictEqual(
      success.status,
      0,
      `CLI failed: stdout=${success.stdout} stderr=${success.stderr}`
    );
    assert.strictEqual(success.stderr, "");
    assert.strictEqual(JSON.parse(success.stdout).metadata.runRef, run.runRef);

    const failure = runMcpToolCli([
      "--tool",
      "unknown_tool",
      "--args",
      "{}",
      "--workspace",
      workspaceRoot,
    ]);

    assert.strictEqual(failure.status, 1);
    assert.strictEqual(failure.stdout, "");
    assert.strictEqual(failure.stderr, "Unknown tool: unknown_tool\n");
  });

  test("keeps log lines off the CLI's JSON stdout", async () => {
    // A newer-format user settings file makes FileConfigBackend log a WARN
    // while the process boots. A dev build used to echo it to stdout ahead of
    // the tool's JSON (and the stdio server's protocol stream).
    await setup();
    await new ProjectStateRegistry().initialize(workspaceRoot);
    const run = await createRun("cli-log", "2026-01-01T00-00-00-000Z");
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-mcp-home-"));
    try {
      await fs.mkdir(path.join(home, ".ctrlyoke"), { recursive: true });
      await fs.writeFile(
        path.join(home, ".ctrlyoke", "settings.json"),
        JSON.stringify({ schemaVersion: 999 }),
        "utf8"
      );
      const result = runMcpToolCli(
        [
          "--tool",
          "workflow_status",
          "--args",
          "{}",
          "--workspace",
          workspaceRoot,
          "--working-file",
          run.runFilePath,
        ],
        { ...process.env, HOME: home, USERPROFILE: home }
      );
      assert.strictEqual(
        result.status,
        0,
        `CLI failed: stdout=${result.stdout} stderr=${result.stderr}`
      );
      assert.strictEqual(
        JSON.parse(result.stdout).metadata.runRef,
        run.runRef,
        `stdout must be the tool's JSON only: ${result.stdout.slice(0, 200)}`
      );
    } finally {
      await removeTempDir(home);
    }
  });

  test("writes commit output when the CLI receives --commit-output", async () => {
    await setup();
    const outputPath = path.join(workspaceRoot, "commit-output-flag.txt");
    const result = runMcpToolCli([
      "--tool",
      "submit_commit_message",
      "--args",
      JSON.stringify({ message: "feat: capture via flag" }),
      "--workspace",
      workspaceRoot,
      "--commit-output",
      outputPath,
    ]);

    assert.strictEqual(
      result.status,
      0,
      `CLI failed: stdout=${result.stdout} stderr=${result.stderr}`
    );
    assert.strictEqual(
      await fs.readFile(outputPath, "utf8"),
      "feat: capture via flag"
    );
  });

  test("invokes coordination through the CLI with a cli lease", async () => {
    await setup();
    await new ProjectStateRegistry().initialize(workspaceRoot);
    const run = await createRun(
      "cli-coordination",
      "2026-01-01T00-00-00-000Z",
      {
        currentIndex: 0,
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    const result = runMcpToolCli(
      [
        "--tool",
        MCP_POST_NOTE_TOOL_NAME,
        "--args",
        JSON.stringify({ text: "cli note" }),
        "--workspace",
        workspaceRoot,
        "--working-file",
        run.runFilePath,
        "--execution-root",
        workspaceRoot,
      ],
      undefined,
      workspaceRoot
    );

    assert.strictEqual(
      result.status,
      0,
      `CLI failed: stdout=${result.stdout} stderr=${result.stderr}`
    );
    const board = await resolveCoordinationBoardScope(workspaceRoot);
    const entries = (await fs.readFile(board.boardPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const note = entries.find(
      (entry: { kind: string }) => entry.kind === "note"
    );
    assert.ok(note);
    assert.strictEqual(note.via, "cli");
    assert.strictEqual(note.from.attested, false);
  });

  test("releases a claim made by an earlier CLI coordination call", async () => {
    await setup();
    await new ProjectStateRegistry().initialize(workspaceRoot);
    const run = await createRun(
      "cli-coordination-release",
      "2026-01-01T00-00-00-000Z",
      {
        currentIndex: 0,
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    const callCli = (tool: string, args: object) => {
      const result = runMcpToolCli(
        [
          "--tool",
          tool,
          "--args",
          JSON.stringify(args),
          "--workspace",
          workspaceRoot,
          "--working-file",
          run.runFilePath,
          "--execution-root",
          workspaceRoot,
        ],
        undefined,
        workspaceRoot
      );
      assert.strictEqual(
        result.status,
        0,
        `CLI failed: stdout=${result.stdout} stderr=${result.stderr}`
      );
      return JSON.parse(result.stdout);
    };

    const claimed = callCli(MCP_CLAIM_PATHS_TOOL_NAME, { paths: ["src/a.ts"] });
    assert.deepStrictEqual(claimed.granted, ["src/a.ts"]);

    const released = callCli(MCP_RELEASE_PATHS_TOOL_NAME, {});
    assert.deepStrictEqual(released.released, ["src/a.ts"]);
    assert.strictEqual(released.scope.claimSummary.count, 0);
    assert.strictEqual(claimed.scope.participants.length, 1);
    assert.strictEqual(
      released.scope.participantsUnchanged,
      true,
      "a later one-shot call by the same step is not shown the list again"
    );
  });

  test("rejects a CLI coordination call for a bad working-file address", async () => {
    await setup();
    const result = runMcpToolCli(
      [
        "--tool",
        MCP_POST_NOTE_TOOL_NAME,
        "--args",
        JSON.stringify({ text: "should fail" }),
        "--workspace",
        workspaceRoot,
        "--working-file",
        path.join(workspaceRoot, "missing-run.ctrlyoke.json"),
        "--execution-root",
        workspaceRoot,
      ],
      undefined,
      workspaceRoot
    );

    assert.strictEqual(result.status, 1);
    assert.match(
      result.stderr,
      /CLI coordination address is not a valid live run/
    );
  });

  async function writeSettings(root: string, settings: object) {
    await fs.mkdir(path.join(root, ".ctrlyoke"), { recursive: true });
    await fs.writeFile(
      path.join(root, ".ctrlyoke", "settings.json"),
      JSON.stringify(settings),
      "utf8"
    );
  }

  /** Spawn env whose user settings live in `home`, not the real profile. */
  async function isolatedHomeEnv(
    userSettings?: object
  ): Promise<NodeJS.ProcessEnv> {
    const home = path.join(workspaceRoot, "home");
    await fs.mkdir(home, { recursive: true });
    if (userSettings) await writeSettings(home, userSettings);
    return { ...process.env, HOME: home, USERPROFILE: home };
  }

  suite("MCP settings fallbacks without the env handoff", () => {
    const settings = {
      runHistoryLocation: RUN_HISTORY_LOCATIONS.WORKSPACE,
      maxSteps: 7,
      maxParallelSteps: 3,
    };

    test("fills every missing handoff value from settings", () => {
      const env: NodeJS.ProcessEnv = { CTRLYOKE_MAX_STEPS: "" };
      applyMcpSettingsFallbacks(env, settings);
      assert.strictEqual(
        env.CTRLYOKE_RUN_HISTORY_LOCATION,
        RUN_HISTORY_LOCATIONS.WORKSPACE
      );
      assert.strictEqual(env.CTRLYOKE_MAX_STEPS, "7");
      assert.strictEqual(env.CTRLYOKE_MAX_PARALLEL_STEPS, "3");
    });

    test("keeps every value the parent passed", () => {
      const env: NodeJS.ProcessEnv = {
        CTRLYOKE_RUN_HISTORY_LOCATION: RUN_HISTORY_LOCATIONS.USER,
        CTRLYOKE_MAX_STEPS: "-1",
        CTRLYOKE_MAX_PARALLEL_STEPS: "5",
      };
      applyMcpSettingsFallbacks(env, settings);
      assert.strictEqual(
        env.CTRLYOKE_RUN_HISTORY_LOCATION,
        RUN_HISTORY_LOCATIONS.USER
      );
      assert.strictEqual(env.CTRLYOKE_MAX_STEPS, "-1");
      assert.strictEqual(env.CTRLYOKE_MAX_PARALLEL_STEPS, "5");
    });

    /**
     * Resolve a missing run through `--tool` mode and return the run-file path
     * the refusal names, which shows which history location was frozen.
     */
    async function resolvedRunPath(env: NodeJS.ProcessEnv): Promise<string> {
      const workingFile = path.join(
        workspaceRoot,
        "elsewhere",
        "mcp-skill-mode-2026-01-01T00-00-00",
        "run-2026-01-01T00-00-00-000Z",
        WorkflowPaths.WORKING_FILE_NAME
      );
      const result = runMcpToolCli(
        [
          "--tool",
          "workflow_status",
          "--workspace",
          workspaceRoot,
          "--working-file",
          workingFile,
          "--execution-root",
          workspaceRoot,
        ],
        env,
        workspaceRoot
      );
      assert.strictEqual(result.status, 1, `stdout=${result.stdout}`);
      const match = /run file no longer exists at (.+?), so nothing/.exec(
        result.stderr
      );
      assert.ok(match, `stderr=${result.stderr}`);
      return match[1];
    }

    test("a --tool call follows a workspace run-history setting", async () => {
      await setup();
      const env = await isolatedHomeEnv({
        storage: { runHistoryLocation: RUN_HISTORY_LOCATIONS.WORKSPACE },
      });
      delete env.CTRLYOKE_RUN_HISTORY_LOCATION;

      const runPath = await resolvedRunPath(env);

      assert.ok(
        runPath.startsWith(
          path.join(workspaceRoot, ".ctrlyoke", ".runs") + path.sep
        ),
        runPath
      );
    });

    test("a passed run-history location overrides the setting", async () => {
      await setup();
      const env = await isolatedHomeEnv({
        storage: { runHistoryLocation: RUN_HISTORY_LOCATIONS.WORKSPACE },
      });
      env.CTRLYOKE_RUN_HISTORY_LOCATION = RUN_HISTORY_LOCATIONS.USER;

      const runPath = await resolvedRunPath(env);

      assert.ok(
        !runPath.startsWith(path.join(workspaceRoot, ".ctrlyoke")),
        runPath
      );
    });
  });

  suite("CLI coordination honours coordination settings", () => {
    test("refuses an external participant when workspace settings disable them", async () => {
      await setup();
      await writeSettings(workspaceRoot, {
        coordination: { allowExternalParticipants: false },
      });
      const result = runMcpToolCli(
        [
          "--tool",
          MCP_POST_NOTE_TOOL_NAME,
          "--args",
          JSON.stringify({ text: "external note" }),
          "--workspace",
          workspaceRoot,
          "--execution-root",
          workspaceRoot,
        ],
        await isolatedHomeEnv(),
        workspaceRoot
      );

      assert.strictEqual(result.status, 1, `stdout=${result.stdout}`);
      assert.match(
        result.stderr,
        /External coordination participants are disabled/
      );
    });

    test("enforces maxNoteLength from user settings", async () => {
      await setup();
      await new ProjectStateRegistry().initialize(workspaceRoot);
      const run = await createRun(
        "cli-coordination-note-length",
        "2026-01-01T00-00-00-000Z",
        {
          currentIndex: 0,
          executionState: EXECUTION_STATES.RUNNING,
        }
      );
      const result = runMcpToolCli(
        [
          "--tool",
          MCP_POST_NOTE_TOOL_NAME,
          "--args",
          JSON.stringify({ text: "longer than ten characters" }),
          "--workspace",
          workspaceRoot,
          "--working-file",
          run.runFilePath,
          "--execution-root",
          workspaceRoot,
        ],
        await isolatedHomeEnv({ coordination: { maxNoteLength: 10 } }),
        workspaceRoot
      );

      assert.strictEqual(result.status, 1, `stdout=${result.stdout}`);
      assert.match(result.stderr, /exceeds maxNoteLength \(10 characters\)/);
    });
  });

  test("writes commit output when CTRLYOKE_COMMIT_OUTPUT is set", async () => {
    await setup();
    const outputPath = path.join(workspaceRoot, "commit-output-env.txt");
    const result = runMcpToolCli(
      [
        "--tool",
        "submit_commit_message",
        "--args",
        JSON.stringify({ message: "fix: capture via env" }),
        "--workspace",
        workspaceRoot,
      ],
      { ...process.env, CTRLYOKE_COMMIT_OUTPUT: outputPath }
    );

    assert.strictEqual(
      result.status,
      0,
      `CLI failed: stdout=${result.stdout} stderr=${result.stderr}`
    );
    assert.strictEqual(
      await fs.readFile(outputPath, "utf8"),
      "fix: capture via env"
    );
  });

  test("publishes a run address on global_status and nowhere else", async () => {
    const server = await setup();
    const selectorKeys = () =>
      server.getToolDefinitions().map((tool) => ({
        name: tool.name,
        keys: ["workflowKey", "runRef"].filter(
          (key) => (tool.inputSchema as any).properties[key] !== undefined
        ),
      }));
    const addressable = () =>
      selectorKeys()
        .filter((tool) => tool.keys.length > 0)
        .map((tool) => tool.name);

    // Only the cross-workflow read tool is addressable, and the shape does not
    // change with the environment: there is one supported way to run this
    // server, so there is one tool surface.
    assert.deepStrictEqual(addressable(), ["global_status"]);
    process.env.CTRLYOKE_WORKING_FILE = (
      await createRun("schema", "2026-01-01T00-00-00-000Z")
    ).runFilePath;
    assert.deepStrictEqual(addressable(), ["global_status"]);

    const append: any = server
      .getToolDefinitions()
      .find((tool) => tool.name === MCP_APPEND_STEP_TOOL_NAME)!.inputSchema;
    assert.deepStrictEqual(Object.keys(append.properties).sort(), [
      "position",
      "run",
      "source",
      "steps",
    ]);
    assert.deepStrictEqual(append.properties.position.oneOf[0].enum, [
      "next",
      "end",
      "parallelWithCurrent",
    ]);
    assert.strictEqual(append.properties.position.oneOf[1].type, "number");

    const readOutput: any = server
      .getToolDefinitions()
      .find((tool) => tool.name === "read_output")!.inputSchema;
    assert.deepStrictEqual(Object.keys(readOutput.properties).sort(), [
      "attempt",
      "cursor",
      "indices",
      "limit",
      "run",
      "tail",
    ]);
  });

  test("answers only for its own run, ignoring any address in the arguments", async () => {
    const server = await setup();
    const own = await createRun("own", "2026-01-01T00-00-00-000Z", {
      responseText: "own output",
    });
    const other = await createRun("other", "2026-01-02T00-00-00-000Z", {
      responseText: "other output",
    });
    process.env.CTRLYOKE_WORKING_FILE = own.runFilePath;

    const status = responseJson(
      await server.invokeTool("workflow_status", other)
    );
    const output = responseJson(await server.invokeTool("read_output", other));

    assert.strictEqual(status.metadata.workflowKey, own.workflowKey);
    assert.strictEqual(status.metadata.runRef, own.runRef);
    assert.strictEqual(status.metadata.workingFile, own.runFilePath);
    assert.strictEqual(
      status.metadata.runDirectory,
      path.dirname(own.runFilePath)
    );
    assert.strictEqual(path.isAbsolute(status.metadata.workingFile), true);
    assert.strictEqual(path.isAbsolute(status.metadata.runDirectory), true);
    assert.strictEqual(status.metadata.workingFile.startsWith(".."), false);
    assert.strictEqual(status.metadata.runDirectory.startsWith(".."), false);
    assert.strictEqual(output.workflowKey, own.workflowKey);
    assert.strictEqual(output.outputs[0].responseText, "own output");
    const explicitlyAttached = responseJson(
      await server.invokeTool("read_output", {
        run: { workflowKey: own.workflowKey, runRef: own.runRef },
        indices: [0],
      })
    );
    assert.strictEqual(
      explicitlyAttached.outputs[0].responseText,
      "own output"
    );
  });

  test("reads a settled child step through the parent and matches the $step:/$previous preview", async () => {
    const server = await setup();
    const parent = await createRun("desc-parent", "2026-02-01T00-00-00-000Z");
    process.env.CTRLYOKE_WORKING_FILE = parent.runFilePath;
    const parentFile = JSON.parse(
      await fs.readFile(parent.runFilePath, "utf8")
    ) as WorkingFile;
    parentFile.steps = [{ type: STEP_TYPES.WORKFLOW, workflow: "child.yaml" }];
    await writeJoinedRunFileFixture(parent.runFilePath, parentFile);
    const parentManifest = WorkflowPaths.manifestPath(
      workspaceRoot,
      parent.workflowKey,
      parent.runRef
    );
    const recorder = new TimelineRecorder();
    const relocatedChild = { segment: "000000000001", attempt: 1 };
    await recorder.updateManifest(parentManifest, (manifest) => ({
      ...manifest,
      workflowId: parent.workflowKey,
      initialDefinition: {
        workflowName: "desc-parent",
        steps: [{ type: STEP_TYPES.WORKFLOW, workflow: "child.yaml" }],
      },
    }));
    await recorder.appendEvents(parentManifest, [
      {
        eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
        timestampMs: 1,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 1,
        definitionRevision: 1,
        payload: {
          kind: "ai",
          startReason: "initial",
          prompt: "sub-workflow",
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: 2,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 1,
        definitionRevision: 1,
        payload: {
          child: relocatedChild,
          outcome: { status: "completed" },
        },
      },
    ]);
    // The settled step's own child lives under the parent run.
    const relocatedManifest = await recorder.initializeRunAt(
      WorkflowPaths.childRunDir(
        workspaceRoot,
        parent.workflowKey,
        parent.runRef,
        [relocatedChild]
      ),
      parent.workflowKey,
      1,
      1,
      EXECUTION_STATES.COMPLETED,
      1,
      { workflowName: "relocated child", steps: [{ prompt: "work" }] }
    );
    await recorder.appendEvents(relocatedManifest, [
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 3,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: {
          cliOutput: {
            structured: {
              events: [{ type: "text", data: { text: "child response text" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
        },
      },
    ]);
    const status = responseJson(
      await server.invokeTool("workflow_status", {
        run: { workflowKey: parent.workflowKey, runRef: parent.runRef },
      })
    );
    assert.strictEqual(status.metadata.workflowKey, parent.workflowKey);
    assert.deepStrictEqual(
      status.steps[0].childRun,
      {
        workflowKey: parent.workflowKey,
        runRef: parent.runRef,
        child: "000000000001#1",
        outcome: { status: "completed" },
      },
      JSON.stringify(status.steps[0])
    );
    const parentStepOutput = responseJson(
      await server.invokeTool("read_output", {
        run: { workflowKey: parent.workflowKey, runRef: parent.runRef },
        indices: [0],
      })
    );
    assert.ok(
      parentStepOutput.outputs[0].responseText.includes(
        'child="000000000001#1"'
      )
    );
    // read_output on a workflow step returns exactly what a later step's
    // `$step:1` and `$previous` inject for it.
    for (const selector of ["step:1", "previous"]) {
      assert.strictEqual(
        parentStepOutput.outputs[0].responseText,
        await PriorContextPreviewBuilder.buildPreview(
          selector,
          1,
          parentFile.steps ?? [],
          new RunOutputResolver(recorder),
          parentManifest,
          { workspaceRoot }
        ),
        selector
      );
    }
    assert.ok(
      parentStepOutput.outputs[0].responseText.includes("child response text")
    );
  });

  test("an explicit top-level append selector retains append validation", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("explicit-append");
    try {
      const descriptorPath = WorkflowPaths.descriptorPath(
        workspaceRoot,
        run.workflowKey
      );
      const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8"));
      await fs.writeFile(
        descriptorPath,
        JSON.stringify({
          ...descriptor,
          pendingEdit: {
            kind: "rewind",
            runRef: run.runRef,
            fromStepIndex: 0,
            baseDefinitionRevision: 1,
          },
        })
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          run: { workflowKey: run.workflowKey, runRef: run.runRef },
          steps: [{ prompt: "queued" }],
          position: "end",
        }),
        /This workflow has a draft or pending continuation/
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("an interrupted RUNNING child requires lock coverage outside scoped MCP", async () => {
    await setup();
    const { run, ownerToken } = await prepareActiveRun("uncovered-child");
    try {
      const wrapper = inlineWrapperStep(
        "nested",
        [{ stepId: "p1", prompt: "pending" }],
        { startedAt: 1 }
      );
      const file = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      file.steps![0] = wrapper;
      await writeJoinedRunFileFixture(run.runFilePath, file);
      const child = [{ segment: "nested", attempt: 1 }] as const;
      await writeJoinedChildRunFixture({
        stateRoot: workspaceRoot,
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child,
        wrapper,
        state: EXECUTION_STATES.RUNNING,
        currentIndex: 0,
        runtimeById: {},
      });
      await assert.rejects(
        RunContinuationService.validateContinuationTarget(
          workspaceRoot,
          { workflowKey: run.workflowKey, runRef: run.runRef, child },
          undefined,
          "edit",
          true
        ),
        /Cannot edit while run is in state running/
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("MCP mutations reach an idle joined own-lane child and refuse a joined sibling", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareAttachedGroupRun("joined-lanes");
    try {
      const file = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      for (const [index, segment] of [
        [1, "own"],
        [2, "sibling"],
      ] as const) {
        file.steps![index] = inlineWrapperStep(
          segment,
          [{ stepId: "p1", prompt: "pending" }],
          { startedAt: 1 }
        );
      }
      await writeJoinedRunFileFixture(run.runFilePath, file);
      for (const [index, segment] of [
        [1, "own"],
        [2, "sibling"],
      ] as const) {
        await writeJoinedChildRunFixture({
          stateRoot: workspaceRoot,
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          child: [{ segment, attempt: 1 }],
          wrapper: file.steps![index] as ReturnType<typeof inlineWrapperStep>,
          state: EXECUTION_STATES.STOPPED,
          currentIndex: 0,
          runtimeById: {},
        });
      }
      const calls = [
        [
          MCP_APPEND_STEP_TOOL_NAME,
          { steps: [{ prompt: "extra" }], position: "end" },
        ],
        [MCP_EDIT_STEP_TOOL_NAME, { index: 0, updates: { prompt: "edited" } }],
        [MCP_REORDER_STEPS_TOOL_NAME, { indices: [1, 0] }],
        [MCP_REMOVE_STEP_TOOL_NAME, { index: 0 }],
      ] as const;
      for (const [tool, args] of calls) {
        await assert.rejects(
          server.invokeTool(tool, {
            ...args,
            run: {
              workflowKey: run.workflowKey,
              runRef: run.runRef,
              child: "sibling",
            },
          }),
          /parallel group member may only read/
        );
        await server.invokeTool(tool, {
          ...args,
          run: {
            workflowKey: run.workflowKey,
            runRef: run.runRef,
            child: "own",
          },
        });
      }
      const own = await ChildRunStore.readRunFile(workspaceRoot, {
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child: [{ segment: "own", attempt: 1 }],
      });
      assert.deepStrictEqual(
        own.steps?.map((step) => asPromptStep(step).prompt),
        ["edited"]
      );
      assert.strictEqual(
        own._runtime?.executionState,
        EXECUTION_STATES.STOPPED
      );
      assert.ok(own.steps?.every((step) => !step._runtime?.startedAt));
      const sibling = await ChildRunStore.readRunFile(workspaceRoot, {
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child: [{ segment: "sibling", attempt: 1 }],
      });
      assert.deepStrictEqual(
        sibling.steps?.map((step) => asPromptStep(step).prompt),
        ["pending"]
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  for (const state of [EXECUTION_STATES.STOPPED, EXECUTION_STATES.PAUSED]) {
    test(`MCP descendant mutations save pending steps in a ${state} joined child without starting it`, async () => {
      const server = await setup();
      const { run, ownerToken } = await prepareActiveRun(
        "idle-descendant-" + state
      );
      try {
        const wrapper = inlineWrapperStep(
          "nested",
          [
            { stepId: "p1", prompt: "done" },
            { stepId: "p2", prompt: "a" },
            { stepId: "p3", prompt: "b" },
            { stepId: "p4", prompt: "c" },
          ],
          { startedAt: 1, completedAt: 2 }
        );
        const file = JSON.parse(
          await fs.readFile(run.runFilePath, "utf8")
        ) as WorkingFile;
        file.steps![0] = wrapper;
        await writeJoinedRunFileFixture(run.runFilePath, file);
        const childPath = [{ segment: "nested", attempt: 1 }] as const;
        const child = await writeJoinedChildRunFixture({
          stateRoot: workspaceRoot,
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          child: childPath,
          wrapper,
          state,
          currentIndex: 1,
        });
        const requested = {
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          child: "nested",
        };
        const append = responseJson(
          await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            run: requested,
            steps: [{ prompt: "queued" }],
            position: "end",
          })
        );
        assert.strictEqual(append.child, "nested#1");
        await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          run: requested,
          index: 1,
          updates: { prompt: "edited" },
        });
        await server.invokeTool(MCP_REMOVE_STEP_TOOL_NAME, {
          run: requested,
          index: 2,
        });
        await server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
          run: requested,
          indices: [3, 2, 1],
        });
        const joined = await ChildRunStore.readRunFile(workspaceRoot, {
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          child: childPath,
        });
        assert.deepStrictEqual(
          joined.steps?.map((step) => asPromptStep(step).prompt),
          ["done", "queued", "c", "edited"]
        );
        assert.strictEqual(joined._runtime?.executionState, state);
        // A child-attached caller cannot widen its path to the root or a sibling.
        const stored = await ChildRunStore.readState(workspaceRoot, {
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          child: childPath,
        });
        stored.runtime.executionState = EXECUTION_STATES.RUNNING;
        await ChildRunStore.writeState(
          workspaceRoot,
          {
            workflowKey: run.workflowKey,
            runRef: run.runRef,
            child: childPath,
          },
          stored
        );
        process.env.CTRLYOKE_WORKING_FILE = child.statePath;
        for (const requestedChild of [undefined, "sibling#1"]) {
          await assert.rejects(
            server.invokeTool(MCP_REMOVE_STEP_TOOL_NAME, {
              index: 1,
              run: {
                workflowKey: run.workflowKey,
                runRef: run.runRef,
                ...(requestedChild ? { child: requestedChild } : {}),
              },
            }),
            /must be this workflow or a descendant/
          );
        }
      } finally {
        await releaseActiveRun(run, ownerToken);
      }
    });
  }

  test("mutation descendant selectors reuse the read lane restriction", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareAttachedGroupRun("mutation-scope");
    try {
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      workingFile.steps![2] = {
        type: STEP_TYPES.WORKFLOW,
        workflow: "file.yaml",
        _runtime: { stepId: "sibling" },
      };
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);
      await writeReadableChildRunFixture({
        stateRoot: workspaceRoot,
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child: [{ segment: "sibling", attempt: 1 }],
      });
      const requested = {
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child: "sibling#1",
      };
      const calls = [
        [
          MCP_APPEND_STEP_TOOL_NAME,
          { steps: [{ prompt: "followup" }], position: "end" },
        ],
        [MCP_EDIT_STEP_TOOL_NAME, { index: 0, updates: { prompt: "edited" } }],
        [MCP_REMOVE_STEP_TOOL_NAME, { index: 0 }],
        [MCP_REORDER_STEPS_TOOL_NAME, { indices: [0] }],
      ] as const;
      const before = await fs.readFile(run.runFilePath, "utf8");
      for (const [tool, args] of calls) {
        await assert.rejects(
          server.invokeTool(tool, { ...args, run: requested }),
          /parallel group member may only read/
        );
        await assert.rejects(
          server.invokeTool(tool, {
            ...args,
            run: { ...requested, workflowKey: "outside" },
          }),
          /must be this workflow or a descendant/
        );
      }
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("rejects non-descendant and invalid run addresses with scope guidance", async () => {
    const server = await setup();
    const parent = await createRun("scope-parent", "2026-03-01T00-00-00-000Z");
    process.env.CTRLYOKE_WORKING_FILE = parent.runFilePath;
    const otherParent = await createRun(
      "scope-other-parent",
      "2026-03-02T00-00-00-000Z"
    );
    const unrelated = await createRun(
      "scope-unrelated",
      "2026-03-04T00-00-00-000Z"
    );
    for (const run of [otherParent, unrelated]) {
      await assert.rejects(
        () =>
          server.invokeTool("read_output", {
            run: { workflowKey: run.workflowKey, runRef: run.runRef },
          }),
        /must be this workflow or a descendant started by one of its sub-workflow steps/
      );
    }
    await assert.rejects(
      () =>
        server.invokeTool("read_output", {
          run: { workflowKey: "../outside", runRef: parent.runRef },
        }),
      /must be this workflow or a descendant started by one of its sub-workflow steps/
    );
    await assert.rejects(
      () =>
        server.invokeTool("workflow_status", {
          run: { workflowKey: parent.workflowKey, runRef: "bad-run-ref" },
        }),
      /must be this workflow or a descendant started by one of its sub-workflow steps/
    );

    await assert.rejects(
      () =>
        server.invokeTool("read_output", {
          run: {
            workflowKey: parent.workflowKey,
            runRef: "run-2026-03-07T00-00-00-000Z",
          },
        }),
      /must be this workflow or a descendant started by one of its sub-workflow steps/
    );
  });

  test("workflow_status reports each step's effective resumeSession", async () => {
    const server = await setup();
    const run = await createRun("resume", "2026-01-01T00-00-00-000Z", {
      stepCount: 3,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.resumeSession = false;
    workingFile.steps = [
      { prompt: "explicit resume", resumeSession: true },
      { prompt: "inherits the workflow" },
      { type: "script", script: "npm test" },
    ];
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(status.metadata.resumeSession, false);
    assert.deepStrictEqual(
      status.steps.map(
        (step: { resumeSession: boolean }) => step.resumeSession
      ),
      [true, false, false]
    );

    delete workingFile.resumeSession;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const unset = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(
      unset.metadata.resumeSession,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.resumeSession
    );
    assert.strictEqual(
      unset.steps[1].resumeSession,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.resumeSession
    );
  });

  test("workflow_status explains how a run that is not executing ended", async () => {
    const server = await setup();
    const run = await createRun("end-reason", "2026-01-01T00-00-00-000Z", {
      stepCount: 2,
      executionState: EXECUTION_STATES.ERROR,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const failingStep = workingFile.steps![1];
    failingStep._runtime = {
      ...failingStep._runtime,
      terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
      failureKind: FAILURE_KINDS.HARNESS_ERROR,
      failureMessage: "The harness crashed.",
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const failed = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(
      failed.metadata.endReason.kind,
      RUN_END_REASON_KINDS.HARNESS_ERROR
    );
    assert.strictEqual(failed.metadata.endReason.step, "1");
    assert.strictEqual(failed.metadata.resumable, true);
    assert.strictEqual(failed.metadata.resumeAt, undefined);
    assert.strictEqual(
      failed.metadata.nextCommand,
      `ctrlyoke continue --workflow ${run.workflowKey} --run ${run.runRef}`
    );

    workingFile._runtime!.executionState = EXECUTION_STATES.RUNNING;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const running = responseJson(
      await server.invokeTool("workflow_status", {})
    );
    assert.strictEqual(running.metadata.endReason, undefined);
    assert.strictEqual(running.metadata.nextCommand, undefined);
  });

  test("workflow_status lists the workflow's condition presets", async () => {
    const server = await setup();
    const run = await createRun("presets", "2026-01-01T00-00-00-000Z");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const none = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(none.metadata.conditionPresets, []);

    workingFile.conditions = {
      hidden: { usedAs: "endCondition", script: "true", mcp: false },
      committed: {
        usedAs: "endCondition",
        script: "git status --porcelain 2>&1\necho second line",
        compareSource: "stdout",
        operator: "isEmpty",
        maxRetries: 2,
      },
      inspect: {
        usedAs: "endCondition",
        script: 'node "$BUG_FILE"',
        params: ["BUG_FILE"],
        onFail: "retry",
      },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(status.metadata.conditionPresets, [
      {
        name: "committed",
        usedAs: "endCondition",
        script: "git status --porcelain 2>&1",
        params: [],
        maxRetries: 2,
      },
      {
        name: "inspect",
        usedAs: "endCondition",
        script: 'node "$BUG_FILE"',
        params: ["BUG_FILE"],
        maxRetries: resolveRetryBudgetMaxRetries({ onFail: "retry" }, 0),
      },
    ]);
  });

  test("append_step does not warn when all condition presets are hidden", async () => {
    const server = await setup();
    const run = await createRun(
      "all-hidden-conditions",
      "2026-01-01T00-00-00-000Z",
      {
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      secret: { usedAs: "endCondition", script: "true", mcp: false },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "ungated" }],
      })
    );
    assert.strictEqual(result.warning, undefined);
  });

  test("append_step warns when sequential steps skip a declared preset", async () => {
    const server = await setup();
    const run = await createRun("ungated-presets", "2026-01-01T00-00-00-000Z", {
      stepCount: 2,
      currentIndex: 1,
      executionState: EXECUTION_STATES.RUNNING,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      committed: { usedAs: "endCondition", script: "git status --porcelain" },
      inspect: {
        usedAs: "endCondition",
        script: 'node "$BUG_FILE"',
        params: ["BUG_FILE"],
      },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          { prompt: "ungated" },
          { prompt: "gated", endCondition: { use: "committed" } },
          { parallel: [{ prompt: "member a" }, { prompt: "member b" }] },
          { prompt: "also ungated" },
        ],
      })
    );
    assert.strictEqual(
      result.warning,
      'Steps 2, 6 will run with no end condition, but this workflow declares condition presets: committed, inspect (params: BUG_FILE). To gate a step, call edit_step with updates.endCondition: { "use": "<name>" }; workflow_status lists each preset under metadata.conditionPresets.'
    );

    const allGated = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "gated", endCondition: { use: "committed" } }],
      })
    );
    assert.strictEqual(allGated.warning, undefined);

    // A workflow-level end condition already gates every appended step.
    const inherited = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    inherited.endCondition = { script: "workflow gate" };
    await writeJoinedRunFileFixture(run.runFilePath, inherited);
    const inheritedResult = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "inherits the workflow gate" }],
      })
    );
    assert.strictEqual(inheritedResult.warning, undefined);
  });

  suite("step presets", () => {
    const fixConditions = {
      gate: {
        usedAs: "endCondition" as const,
        script: "git status --porcelain",
        operator: "isEmpty" as const,
      },
    };

    /** A RUNNING one-step run declaring the given presets. */
    async function createPresetRun(
      suffix: string,
      declared: Partial<
        Pick<WorkingFile, "stepPresets" | "conditions" | "worktreePresets">
      >
    ): Promise<RunFixture> {
      const run = await createRun(suffix, "2026-01-01T00-00-00-000Z", {
        executionState: EXECUTION_STATES.RUNNING,
      });
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      Object.assign(workingFile, declared);
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);
      process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
      return run;
    }

    async function readRun(run: RunFixture): Promise<WorkingFile> {
      return JSON.parse(await fs.readFile(run.runFilePath, "utf8"));
    }

    const workflowPresets: NonNullable<WorkingFile["stepPresets"]> = {
      fix: {
        description: "Fix the tests",
        step: { name: "Fix tests", prompt: "Fix every failing test." },
      },
      merge: {
        params: { branch: { description: "Branch to merge" } },
        step: { name: "Merge {branch}", prompt: "Merge {branch} and resolve." },
      },
      deploy: {
        params: { target: {} },
        step: { type: "script", script: "./deploy.sh" },
      },
      child: {
        step: { type: "workflow", name: "Child", workflow: { prompt: "go" } },
      },
    };

    test("refuses enabled empty presets atomically and allows disabled empty presets", async () => {
      const server = await setup();
      const run = await createPresetRun("empty-step-presets", {
        stepPresets: {
          emptyPrompt: { step: { prompt: "" } },
          emptyScript: { step: { type: "script", script: "  " } },
          disabledPrompt: { step: { prompt: "", enabled: false } },
        },
        worktreePresets: { lane: { mode: "managed" } },
      });
      const before = await fs.readFile(run.runFilePath, "utf8");

      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            { prompt: "would otherwise append" },
            { preset: "emptyPrompt" },
          ],
        }),
        /append_step: step preset 'emptyPrompt' has an empty prompt, so nothing was added\./
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "emptyPrompt", worktree: { use: "lane" } }],
        }),
        /append_step: step preset 'emptyPrompt' has an empty prompt, so nothing was added\./
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "emptyScript" }],
        }),
        /append_step: step preset 'emptyScript' has an empty script, so nothing was added\./
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ preset: "disabledPrompt" }],
      });
      assert.deepStrictEqual(stripStepIds((await readRun(run)).steps![1]), {
        preset: "disabledPrompt",
      });
    });

    test("queues presets alone, between prompt items, as a parallel member and as a lane", async () => {
      const server = await setup();
      const run = await createPresetRun("alone", {
        stepPresets: workflowPresets,
        worktreePresets: { lane: { mode: "managed" } },
      });

      const result = responseJson(
        await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            { prompt: "before" },
            { preset: "fix" },
            { preset: "merge", params: { branch: "dev" }, name: "Merge dev!" },
            {
              parallel: [{ preset: "fix" }, { prompt: "member" }],
              failFast: false,
            },
            { preset: "fix", worktree: { use: "lane" } },
          ],
        })
      );

      const persisted = await readRun(run);
      const authored = persisted.steps!.slice(1).map(stripStepIds);
      // A preset item is stored as the reference, not a copy.
      assert.deepStrictEqual(authored[0], { prompt: "before" });
      assert.deepStrictEqual(authored[1], { preset: "fix" });
      assert.deepStrictEqual(authored[2], {
        preset: "merge",
        params: { branch: "dev" },
        name: "Merge dev!",
      });
      assert.deepStrictEqual(authored[3], { preset: "fix" });
      assert.deepStrictEqual(authored[4], { prompt: "member" });
      assert.deepStrictEqual(authored[5], {
        type: STEP_TYPES.WORKFLOW,
        workflow: { preset: "fix", worktree: { mode: "managed" } },
      });
      assert.strictEqual(persisted.parallelGroups?.length, 1);
      assert.deepStrictEqual(
        result.effectiveSettings.map(
          (entry: { stepPreset?: string; worktreePreset?: string }) => [
            entry.stepPreset,
            entry.worktreePreset,
          ]
        ),
        [
          [undefined, undefined],
          ["fix", undefined],
          ["merge", undefined],
          ["fix", undefined],
          [undefined, undefined],
          ["fix", "lane"],
        ]
      );
    });

    test("appends a script preset with params as env and literal keys, never in the script text", async () => {
      const server = await setup();
      const run = await createPresetRun("script", {
        stepPresets: workflowPresets,
      });
      const hostile = "prod; rm -rf / #";

      const result = responseJson(
        await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "deploy", params: { target: hostile } }],
        })
      );

      // Agent-supplied env values must skip `{{var}}` substitution, which a
      // reference cannot record, so this one stays a copy.
      const added = stripStepIds((await readRun(run)).steps![1]);
      assert.deepStrictEqual(added, {
        type: "script",
        script: "./deploy.sh",
        env: { target: hostile },
        mcpLiteralEnvKeys: ["target"],
      });
      // No prompt settings to report for a script step.
      assert.deepStrictEqual(result.effectiveSettings, []);
    });

    test("appends a workflow-type preset as the author saved it", async () => {
      const server = await setup();
      const run = await createPresetRun("workflow-type", {
        stepPresets: workflowPresets,
      });

      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ preset: "child", name: "Renamed" }],
      });

      assert.deepStrictEqual(stripStepIds((await readRun(run)).steps![1]), {
        preset: "child",
        name: "Renamed",
      });
    });

    test("rejects a lane for a script or workflow preset without changing the run file", async () => {
      const server = await setup();
      const run = await createPresetRun("lane-types", {
        stepPresets: workflowPresets,
        worktreePresets: { lane: { mode: "managed" } },
      });
      const before = await fs.readFile(run.runFilePath, "utf8");

      for (const [preset, params] of [
        ["deploy", { target: "x" }],
        ["child", undefined],
      ] as const) {
        await assert.rejects(
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps: [{ preset, params, worktree: { use: "lane" } }],
          }),
          /worktree is only allowed on a prompt step preset/
        );
      }
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    });

    test("refuses prompt, harness or model alongside a preset", async () => {
      const server = await setup();
      await createPresetRun("closed-item", { stepPresets: workflowPresets });
      for (const extra of [
        { prompt: "override" },
        { harness: "claude-cli" },
        { model: "opus" },
      ]) {
        await assert.rejects(
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps: [{ preset: "fix", ...extra }],
          })
        );
      }
    });

    test("rejects unknown names, missing and unknown params with the usable presets listed", async () => {
      const server = await setup();
      const run = await createPresetRun("rejections", {
        stepPresets: workflowPresets,
      });
      const before = await fs.readFile(run.runFilePath, "utf8");
      const listed =
        /Available step presets: fix \(no params\); merge \(params: branch \(required\)\); deploy \(params: target \(required\)\); child \(no params\)\. workflow_status lists them under metadata\.stepPresets\./;

      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "missing" }],
        }),
        /unknown step preset 'missing'\. Available step presets: fix/
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "toString" }],
        }),
        /unknown step preset 'toString'/
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "merge" }],
        }),
        listed
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "merge", params: { branch: "x", extra: "y" } }],
        }),
        /unknown param 'extra'/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    });

    test("refuses a library-only step preset and lists workflow presets", async () => {
      const original = ConfigurationUtils.getStepPresetLibrary;
      ConfigurationUtils.getStepPresetLibrary = () => ({
        user: { libraryOnly: { step: { prompt: "library" } } },
        workspace: {},
      });
      try {
        const server = await setup();
        await createPresetRun("library-only", {
          stepPresets: { available: { step: { prompt: "workflow" } } },
        });
        await assert.rejects(
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps: [{ preset: "libraryOnly" }],
          }),
          /unknown step preset 'libraryOnly'.*Available step presets: available \(no params\)/
        );
      } finally {
        ConfigurationUtils.getStepPresetLibrary = original;
      }
    });

    test("hides mcp: false presets and built-ins, and says why for a built-in", async () => {
      const server = await setup();
      const run = await createPresetRun("hidden", {
        stepPresets: {
          secret: { mcp: false, step: { prompt: "hidden" } },
          shown: { step: { prompt: "visible" } },
        },
      });

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );
      assert.deepStrictEqual(
        status.metadata.stepPresets.map(
          (entry: { name: string }) => entry.name
        ),
        ["shown"]
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "secret" }],
        }),
        /unknown step preset 'secret'\. Available step presets: shown \(no params\)/
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ preset: "fix-tests" }],
        }),
        /Built-in presets are available to agents only once copied/
      );
      assert.strictEqual((await readRun(run)).steps?.length, 1);
    });

    test("workflow_status reports each preset's type, description, source and params in lookup order", async () => {
      const server = await setup();
      await createPresetRun("status-shape", {
        stepPresets: {
          ...workflowPresets,
          merge: {
            ...workflowPresets.merge,
            params: {
              branch: { description: "Branch to merge" },
              base: { default: "main" },
            },
          },
        },
      });

      const none = responseJson(await server.invokeTool("workflow_status", {}));
      assert.deepStrictEqual(
        none.metadata.stepPresets.map((entry: { name: string }) => entry.name),
        ["fix", "merge", "deploy", "child"]
      );
      assert.deepStrictEqual(none.metadata.stepPresets[0], {
        name: "fix",
        type: "prompt",
        description: "Fix the tests",
        source: "workflow",
        params: [],
      });
      assert.deepStrictEqual(none.metadata.stepPresets[1].params, [
        { name: "branch", description: "Branch to merge", required: true },
        { name: "base", required: false },
      ]);
      assert.strictEqual(none.metadata.stepPresets[2].type, "script");
      assert.strictEqual(none.metadata.stepPresets[3].type, "workflow");
    });

    test("workflow_status reports an empty list when no preset is available", async () => {
      const server = await setup();
      await createPresetRun("status-empty", {});
      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );
      assert.deepStrictEqual(status.metadata.stepPresets, []);
    });

    test("bakes a carried condition into a linked step instead of adding it to the workflow", async () => {
      const server = await setup();
      const run = await createPresetRun("carry", {
        stepPresets: {
          gated: {
            conditions: fixConditions,
            step: { prompt: "Do it.", endCondition: { use: "gate" } },
          },
        },
      });

      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ preset: "gated" }, { preset: "gated" }],
      });

      const persisted = await readRun(run);
      // A read never changes the workflow's maps, so the linked steps stay
      // references and the expansion carries the resolved condition.
      assert.strictEqual(persisted.conditions, undefined);
      for (const index of [1, 2]) {
        assert.deepStrictEqual(stripStepIds(persisted.steps![index]), {
          preset: "gated",
        });
      }
    });

    test("keeps the reference to an identical workflow condition and bakes a different one", async () => {
      const server = await setup();
      const identical = await createPresetRun("carry-same", {
        conditions: fixConditions,
        stepPresets: {
          gated: {
            conditions: fixConditions,
            step: { prompt: "Do it.", endCondition: { use: "gate" } },
          },
        },
      });
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ preset: "gated" }],
      });
      assert.deepStrictEqual(
        (await readRun(identical)).conditions,
        fixConditions
      );
      const different = await createPresetRun("carry-bake", {
        conditions: {
          gate: { ...fixConditions.gate, script: "echo different" },
        },
        stepPresets: {
          gated: {
            conditions: fixConditions,
            step: { prompt: "Do it.", endCondition: { use: "gate" } },
          },
        },
      });
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ preset: "gated" }],
      });
      const persisted = await readRun(different);
      assert.strictEqual(persisted.conditions!.gate.script, "echo different");
      assert.deepStrictEqual(stripStepIds(persisted.steps![1]), {
        preset: "gated",
      });
      // The status listing sees the expansion, which baked the carried gate.
      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );
      assert.strictEqual(status.steps[1].preset, "gated");
    });

    test("a linked lane resolves a carried condition against the parent's map", async () => {
      const server = await setup();
      const run = await createPresetRun("carry-lane", {
        worktreePresets: { lane: { mode: "managed" } },
        stepPresets: {
          gated: {
            conditions: fixConditions,
            step: { prompt: "Do it.", endCondition: { use: "gate" } },
          },
        },
      });

      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ preset: "gated", worktree: { use: "lane" } }],
      });

      const persisted = await readRun(run);
      assert.strictEqual(persisted.conditions, undefined);
      assert.deepStrictEqual(stripStepIds(persisted.steps![1]), {
        type: STEP_TYPES.WORKFLOW,
        workflow: { preset: "gated", worktree: { mode: "managed" } },
      });
    });

    test("a pending appended step picks up a later preset edit and a started one keeps what it ran", async () => {
      const server = await setup();
      const run = await createPresetRun("later-edit", {
        stepPresets: workflowPresets,
      });
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          { preset: "merge", params: { branch: "dev" } },
          { preset: "fix" },
        ],
      });
      const onDisk = await readRun(run);
      assert.deepStrictEqual(stripStepIds(onDisk.steps![1]), {
        preset: "merge",
        params: { branch: "dev" },
      });
      // The author edits the preset; the next read of the run sees it.
      onDisk.stepPresets = {
        ...onDisk.stepPresets!,
        fix: { step: { name: "Fix tests", prompt: "Fix them all, twice." } },
      };
      await writeJoinedRunFileFixture(run.runFilePath, onDisk);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );
      assert.deepStrictEqual(
        status.steps.map((step: { preset?: string }) => step.preset),
        [undefined, "merge", "fix"]
      );
      const read = responseJson(
        await server.invokeTool("read_output", { index: 2 })
      );
      assert.match(JSON.stringify(read), /Fix them all, twice\./);
    });

    test("edit_step on a linked step detaches it and writes it in full", async () => {
      const server = await setup();
      const run = await createPresetRun("edit-detaches", {
        stepPresets: workflowPresets,
      });
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ preset: "fix" }, { preset: "fix" }],
      });
      // Step 1 is the executing step; step 2 is pending.
      await server.invokeTool("edit_step", {
        index: 2,
        updates: { prompt: "Fix only the parser tests." },
      });

      const persisted = await readRun(run);
      assert.deepStrictEqual(stripStepIds(persisted.steps![1]), {
        preset: "fix",
      });
      assert.deepStrictEqual(stripStepIds(persisted.steps![2]), {
        name: "Fix tests",
        prompt: "Fix only the parser tests.",
      });
    });

    test("a linked lane is an agent lane: edit_step renames it and keeps the link", async () => {
      const server = await setup();
      const run = await createPresetRun("linked-lane-edit", {
        stepPresets: workflowPresets,
        worktreePresets: { lane: { mode: "managed" } },
      });
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          { prompt: "head" },
          { preset: "fix", worktree: { use: "lane" } },
        ],
      });
      await server.invokeTool("edit_step", {
        index: 2,
        updates: { name: "Renamed lane" },
      });
      assert.deepStrictEqual(stripStepIds((await readRun(run)).steps![2]), {
        type: STEP_TYPES.WORKFLOW,
        name: "Renamed lane",
        workflow: { preset: "fix", worktree: { mode: "managed" } },
      });

      await server.invokeTool("edit_step", {
        index: 2,
        updates: { prompt: "Changed." },
      });
      const detached = stripStepIds((await readRun(run)).steps![2]) as {
        workflow: { preset?: string; prompt?: string; worktree?: unknown };
      };
      assert.strictEqual(detached.workflow.preset, undefined);
      assert.strictEqual(detached.workflow.prompt, "Changed.");
      assert.deepStrictEqual(detached.workflow.worktree, { mode: "managed" });
    });

    test("edit_step with enabled: false on an unresolved linked lane root keeps the reference", async () => {
      const server = await setup();
      const run = await createPresetRun("unresolved-linked-lane", {});
      const workingFile = await readRun(run);
      workingFile.steps!.push({ prompt: "head", _runtime: { stepId: "s1" } }, {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          preset: "missing",
          worktree: { mode: "managed" },
        },
        _runtime: { stepId: "s2" },
      } as unknown as WorkflowStep);
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);

      await server.invokeTool("edit_step", {
        index: 2,
        updates: { enabled: false },
      });

      assert.deepStrictEqual(stripStepIds((await readRun(run)).steps![2]), {
        type: STEP_TYPES.WORKFLOW,
        enabled: false,
        workflow: {
          preset: "missing",
          worktree: { mode: "managed" },
        },
      });
    });
  });

  test("append_step does not warn about presets when none are declared", async () => {
    const server = await setup();
    const run = await createRun("no-presets", "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "ungated" }],
      })
    );
    assert.strictEqual(result.warning, undefined);
  });

  test("workflow_status reports finished prompt-step git outcomes when recorded", async () => {
    const server = await setup();
    const run = await createRun("git-outcome", "2026-01-01T00-00-00-000Z", {
      stepCount: 3,
    });
    const manifestPath = WorkflowPaths.manifestPath(
      workspaceRoot,
      run.workflowKey,
      run.runRef
    );
    const gitSnapshot = {
      capturedAt: 3,
      strategy: "git" as const,
      changedFiles: [],
      gitOutcome: {
        repositories: [
          {
            headAtStart: "before-commit",
            headAtEnd: "after-commit",
            dirtyAtEnd: true,
          },
        ],
        dirtyAtEnd: true,
      },
    };
    await new TimelineRecorder().appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
        timestampMs: 3,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        payload: { workspaceSnapshot: gitSnapshot },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
        timestampMs: 4,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 },
        payload: { workspaceSnapshot: gitSnapshot },
      },
    ]);
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    delete workingFile.steps![2]._runtime?.completedAt;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.deepStrictEqual(status.steps[0].gitOutcome, {
      repositories: [
        {
          headAtStart: "before-commit",
          headAtEnd: "after-commit",
          dirtyAtEnd: true,
        },
      ],
      dirtyAtEnd: true,
    });
    assert.ok(!("gitOutcome" in status.steps[1]));
    assert.ok(!("gitOutcome" in status.steps[2]));
  });

  test("workflow_status reports usage for finished steps only", async () => {
    const server = await setup();
    const run = await createRun("step-usage", "2026-01-01T00-00-00-000Z", {
      stepCount: 3,
      currentIndex: 1,
      executionState: EXECUTION_STATES.RUNNING,
    });
    const manifestPath = WorkflowPaths.manifestPath(
      workspaceRoot,
      run.workflowKey,
      run.runRef
    );
    const usageOutput = (used: number) => ({
      structured: {
        events: [{ type: "text", data: { text: "done" } }],
        metadata: {},
      },
      elapsed: 1,
      isStreaming: false,
      tokens: {
        prompt: 100,
        completion: 20,
        total: 120,
        contextWindowUsed: used,
        contextWindowSize: 1000,
        compactionCount: 1,
        cost: { usd: 0.5, source: "registry", confidence: "estimated" },
      },
    });
    await new TimelineRecorder().appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 3,
        target: { kind: "queue", stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 1,
        definitionRevision: 1,
        responseKind: "ai",
        payload: { cliOutput: usageOutput(250) },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 4,
        target: { kind: "queue", stepIndex: 1 },
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
        responseKind: "ai",
        payload: { cliOutput: usageOutput(900) },
      },
    ] as never);
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    delete workingFile.steps![1]._runtime?.completedAt;
    delete workingFile.steps![2]._runtime?.completedAt;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(status.steps[0].status, "completed");
    assert.notStrictEqual(status.steps[1].status, "completed");
    assert.deepStrictEqual(status.steps[0].tokens, {
      prompt: 100,
      completion: 20,
      total: 120,
    });
    assert.strictEqual(status.steps[0].cost.usd, 0.5);
    assert.deepStrictEqual(status.steps[0].contextWindow, {
      usedTokens: 250,
      size: 1000,
      percentUsed: 25,
    });
    assert.strictEqual(status.steps[0].compactionCount, 1);
    for (const index of [1, 2]) {
      for (const field of ["tokens", "cost", "contextWindow"]) {
        assert.ok(!(field in status.steps[index]), `step ${index} ${field}`);
      }
    }
  });

  suite("workflow_status self", () => {
    const attemptOutput = (used: number, total: number) => ({
      structured: {
        events: [{ type: "text", data: { text: "done" } }],
        metadata: {},
      },
      elapsed: 1,
      isStreaming: false,
      timestampMs: 500,
      tokens: {
        prompt: total - 10,
        completion: 10,
        total,
        contextWindowUsed: used,
        contextWindowSize: 1000,
      },
    });

    async function prepare(
      suffix: string,
      options: { finalStep?: boolean } = {}
    ) {
      const server = await setup();
      const run = await createRun(suffix, "2026-01-01T00-00-00-000Z", {
        stepCount: 2,
        currentIndex: 1,
        executionState: EXECUTION_STATES.RUNNING,
        ...(options.finalStep
          ? {
              finalStep: {
                phase: "finalStep",
                loopCount: 1,
              } as never,
            }
          : {}),
      });
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      workingFile.steps![0]._runtime!.stepId = "step-id-a";
      workingFile.steps![1]._runtime!.stepId = "step-id-b";
      delete workingFile.steps![1]._runtime?.completedAt;
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);
      process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
      const liveFile = WorkflowPaths.liveUsagePath(
        workspaceRoot,
        run.workflowKey,
        run.runRef
      );
      const writeLive = (key: string, attemptIndex: number, used: number) =>
        fs.writeFile(
          liveFile,
          JSON.stringify({
            schemaVersion: 1,
            steps: {
              [key]: {
                target: key,
                attemptIndex,
                tokens: { prompt: 1, completion: 1, total: 2 },
                contextWindow: { usedTokens: used, size: 1000 },
                asOf: 900,
              },
            },
          })
        );
      const record = (
        target: object,
        attemptIndex: number,
        used: number,
        total: number
      ) =>
        new TimelineRecorder().appendEvents(
          WorkflowPaths.manifestPath(
            workspaceRoot,
            run.workflowKey,
            run.runRef
          ),
          [
            {
              eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
              timestampMs: 3,
              target,
              runIndex: 0,
              attemptIndex,
              definitionRevision: 1,
              responseKind: "ai",
              payload: { cliOutput: attemptOutput(used, total) },
            },
          ] as never
        );
      return { server, run, writeLive, record };
    }

    test("reports the latest finished final pass usage", async () => {
      const { server, record } = await prepare("final-usage", {
        finalStep: true,
      });
      await record({ kind: "finalStep", loopIndex: 0 }, 0, 300, 70);
      await record({ kind: "finalStep", loopIndex: 1 }, 0, 400, 80);
      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );
      assert.strictEqual(status.finalStep.usagePass, 2);
      assert.deepStrictEqual(status.finalStep.tokens, {
        prompt: 70,
        completion: 10,
        total: 80,
      });
      assert.strictEqual(status.finalStep.contextWindow.usedTokens, 400);
    });

    test("a running queue step reports its live reading", async () => {
      const { server, writeLive } = await prepare("self-live");
      process.env.CTRLYOKE_STEP_TARGET = "step-id-b";
      await writeLive("step-id-b", 0, 800);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );

      assert.deepStrictEqual(status.self, {
        step: 2,
        contextWindow: { usedTokens: 800, size: 1000, percentUsed: 80 },
        tokens: { prompt: 1, completion: 1, total: 2 },
        asOf: 900,
      });
    });

    test("a recorded attempt replaces the live reading once it settles", async () => {
      const { server, writeLive, record } = await prepare("self-recorded");
      process.env.CTRLYOKE_STEP_TARGET = "step-id-b";
      await writeLive("step-id-b", 0, 800);
      await record({ kind: "queue", stepIndex: 1 }, 0, 950, 77);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );

      assert.strictEqual(status.self.step, 2);
      assert.strictEqual(status.self.tokens.total, 77);
      assert.strictEqual(status.self.contextWindow.usedTokens, 950);
      assert.strictEqual(status.self.asOf, 500);
    });

    test("a live reading for a later attempt beats the earlier recorded one", async () => {
      const { server, writeLive, record } = await prepare("self-retry");
      process.env.CTRLYOKE_STEP_TARGET = "step-id-b";
      await record({ kind: "queue", stepIndex: 1 }, 0, 950, 77);
      await writeLive("step-id-b", 1, 100);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );

      assert.strictEqual(status.self.contextWindow.usedTokens, 100);
      assert.strictEqual(status.self.asOf, 900);
    });

    test("a final pass reports its own reading under final:N", async () => {
      const { server, writeLive } = await prepare("self-final", {
        finalStep: true,
      });
      process.env.CTRLYOKE_STEP_TARGET = "final:2";
      await writeLive("final:2", 0, 400);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );

      assert.strictEqual(status.self.step, "final:2");
      assert.strictEqual(status.self.contextWindow.percentUsed, 40);
    });

    test("a stale env target from a reused terminal resolves to the one running step", async () => {
      const { server, writeLive } = await prepare("self-reused");
      // step-id-a finished; the terminal it opened now serves step-id-b.
      process.env.CTRLYOKE_STEP_TARGET = "step-id-a";
      await writeLive("step-id-b", 0, 800);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );

      assert.strictEqual(status.self.step, 2);
      assert.strictEqual(status.self.contextWindow.usedTokens, 800);
    });

    test("a stale env target with several running targets omits self", async () => {
      const { server, writeLive } = await prepare("self-ambiguous", {
        finalStep: true,
      });
      process.env.CTRLYOKE_STEP_TARGET = "step-id-a";
      await writeLive("step-id-b", 0, 800);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );

      assert.ok(!("self" in status));
    });

    test("self is absent without the env and for another run", async () => {
      const { server, run, writeLive } = await prepare("self-absent");
      await writeLive("step-id-b", 0, 800);

      let status = responseJson(await server.invokeTool("workflow_status", {}));
      assert.ok(!("self" in status), "no env");

      // A target that names nothing in this run yields to the one running
      // step (a reused terminal keeps its first step's target).
      for (const target of ["no-such-step", "final:1", "final:0"]) {
        process.env.CTRLYOKE_STEP_TARGET = target;
        status = responseJson(await server.invokeTool("workflow_status", {}));
        assert.strictEqual(status.self.step, 2, target);
      }

      // The caller belongs to the attached run, never to a descendant.
      process.env.CTRLYOKE_STEP_TARGET = "step-id-b";
      const child = [{ segment: "step-a", attempt: 1 }];
      await writeReadableChildRunFixture({
        stateRoot: workspaceRoot,
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child,
      });
      status = responseJson(
        await server.invokeTool("workflow_status", {
          run: {
            workflowKey: run.workflowKey,
            runRef: run.runRef,
            child: "step-a#1",
          },
        })
      );
      assert.ok(!("self" in status), "descendant run");
    });
  });

  test("workflow_status reports the latest finalStep child with its pass number", async () => {
    const server = await setup();
    const run = await createRun("final-child", "2026-01-01T00-00-00-000Z", {
      finalStep: { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 2 },
    });
    const recorder = new TimelineRecorder();
    await recorder.appendEvents(
      WorkflowPaths.manifestPath(workspaceRoot, run.workflowKey, run.runRef),
      [
        {
          eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
          timestampMs: 3,
          target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
          runIndex: 0,
          attemptIndex: 1,
          definitionRevision: 1,
          payload: {
            child: { segment: "final-2", attempt: 1 },
            outcome: { status: "completed" },
          },
        },
      ]
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.deepStrictEqual(status.finalStep, {
      pass: 2,
      childRun: {
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child: "final-2#1",
        outcome: { status: "completed" },
      },
    });
  });

  test("workflow_status reports the latest pass's latest settlement across two finalStep passes", async () => {
    const server = await setup();
    const run = await createRun("final-passes", "2026-01-01T00-00-00-000Z", {
      finalStep: { phase: FINAL_STEP_PHASES.QUEUE, loopCount: 2 },
    });
    const parentFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    parentFile.finalStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "child.ctrlyoke.yaml",
    };
    await writeJoinedRunFileFixture(run.runFilePath, parentFile);
    const manifestPath = WorkflowPaths.manifestPath(
      workspaceRoot,
      run.workflowKey,
      run.runRef
    );
    const settle = (
      loopIndex: number,
      runIndex: number,
      child: ChildRunPathEntry,
      status: "completed" | "cancelled" | "failed"
    ) => ({
      eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
      timestampMs: 10 + loopIndex * 10 + runIndex,
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
      runIndex,
      attemptIndex: 0,
      definitionRevision: 1,
      payload: {
        child,
        outcome: { status },
      },
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const recorder = new TimelineRecorder();
    const finalStepStatus = async () =>
      responseJson(await server.invokeTool("workflow_status", {})).finalStep;

    await recorder.appendEvents(manifestPath, [
      settle(0, 0, { segment: "final-1", attempt: 1 }, "completed"),
      settle(1, 0, { segment: "final-2", attempt: 1 }, "failed"),
    ]);
    assert.deepStrictEqual(await finalStepStatus(), {
      pass: 2,
      childRun: {
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child: "final-2#1",
        outcome: { status: "failed" },
      },
    });

    // Pass 2's child was stopped and continued, so the same child run
    // settles twice in one pass; the later settlement is the current one.
    await recorder.appendEvents(manifestPath, [
      settle(1, 1, { segment: "final-2", attempt: 2 }, "cancelled"),
      settle(1, 2, { segment: "final-2", attempt: 2 }, "completed"),
    ]);
    assert.deepStrictEqual(await finalStepStatus(), {
      pass: 2,
      childRun: {
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        child: "final-2#2",
        outcome: { status: "completed" },
      },
    });
  });

  test("workflow_status finds a queue step's child by stepId after a reorder", async () => {
    const server = await setup();
    const run = await createRun("reordered", "2026-01-01T00-00-00-000Z", {
      stepCount: 2,
    });
    const parentFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const settled = (stepId: string, attempt?: number): WorkflowStep => ({
      type: STEP_TYPES.WORKFLOW,
      workflow: `${stepId}.ctrlyoke.yaml`,
      _runtime: {
        stepId,
        startedAt: 1,
        completedAt: 3,
        ...(attempt ? { childRun: { attempt } } : {}),
      },
    });
    // step-a settled its child at index 0; the queue was reordered since.
    parentFile.steps = [settled("step-b"), settled("step-a", 1)];
    await writeJoinedRunFileFixture(run.runFilePath, parentFile);
    await new TimelineRecorder().appendEvents(
      WorkflowPaths.manifestPath(workspaceRoot, run.workflowKey, run.runRef),
      [
        {
          eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
          timestampMs: 2,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          stepId: "step-a",
          payload: {
            child: { segment: "step-a", attempt: 1 },
            outcome: { status: "completed" },
          },
        },
      ]
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(
      await server.invokeTool("workflow_status", {})
    ) as { steps: Array<{ childRun?: unknown }> };
    assert.strictEqual(status.steps[0]?.childRun, undefined);
    assert.deepStrictEqual(status.steps[1]?.childRun, {
      workflowKey: run.workflowKey,
      runRef: run.runRef,
      child: "step-a#1",
      outcome: { status: "completed" },
    });
  });

  test("workflow_status and read_output name or summarize an inline definition and keep a shorthand step's text", async () => {
    const server = await setup();
    const run = await createRun("inline-summary", "2026-01-01T00-00-00-000Z", {
      stepCount: 5,
    });
    const parentFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    parentFile.steps = [
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          name: "Named child",
          steps: [
            { prompt: "a" },
            { parallel: [{ prompt: "b" }, { prompt: "c" }] },
          ],
          finalStep: { prompt: "wrap up" },
        },
      },
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          steps: [
            { prompt: "a" },
            { parallel: [{ prompt: "b" }, { prompt: "c" }] },
          ],
          finalStep: { prompt: "wrap up" },
        },
      },
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: { finalStep: { prompt: "only final" } },
      },
      { type: STEP_TYPES.WORKFLOW, workflow: { steps: [] } },
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "shorthand prompt", worktree: true },
      },
    ] as unknown as WorkflowStep[];
    await writeJoinedRunFileFixture(run.runFilePath, parentFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const expected = [
      "Named child",
      "Inline workflow: 3 steps + final step",
      "Inline workflow: final step only",
      "Inline workflow: no steps",
      "shorthand prompt",
    ];

    const status = responseJson(
      await server.invokeTool("workflow_status", {})
    ) as { steps: Array<{ workflow?: string }> };
    assert.deepStrictEqual(
      status.steps.map((step) => step.workflow),
      expected
    );
    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0, 1, 2, 3, 4] })
    ) as { outputs: Array<{ workflow?: string }> };
    assert.deepStrictEqual(
      output.outputs.map((item) => item.workflow),
      expected
    );
  });

  test("workflow_status reports each step's harness, model, and executionMode", async () => {
    const server = await setup();
    const run = await createRun("modes", "2026-01-01T00-00-00-000Z", {
      stepCount: 4,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.harness = HARNESS_IDS.CODEX_CLI;
    workingFile.model = "workflow-model";
    workingFile.executionMode = EXECUTION_MODES.HEADLESS;
    workingFile.steps = [
      {
        prompt: "explicit",
        harness: HARNESS_IDS.CLAUDE_CLI,
        executionMode: EXECUTION_MODES.INTERACTIVE,
      },
      { prompt: "inherits the workflow" },
      {
        // A started step reports what it ran with, e.g. a terminal-less
        // `ctrlyoke run` clamping an interactive step to headless.
        prompt: "already ran",
        executionMode: EXECUTION_MODES.INTERACTIVE,
        _runtime: {
          harness: HARNESS_IDS.QWEN_CLI,
          model: "runtime-model",
          executionMode: EXECUTION_MODES.HEADLESS,
        },
      },
      { type: "script", script: "npm test" },
    ];
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(status.metadata.executionMode, EXECUTION_MODES.HEADLESS);
    assert.deepStrictEqual(
      status.steps.map(
        (step: {
          harness?: string;
          model?: string | null;
          executionMode: string;
        }) => [step.harness, step.model, step.executionMode]
      ),
      [
        [
          HARNESS_IDS.CLAUDE_CLI,
          ConfigurationUtils.getModelForHarness(HARNESS_IDS.CLAUDE_CLI),
          EXECUTION_MODES.INTERACTIVE,
        ],
        [HARNESS_IDS.CODEX_CLI, "workflow-model", EXECUTION_MODES.HEADLESS],
        [HARNESS_IDS.QWEN_CLI, "runtime-model", EXECUTION_MODES.HEADLESS],
        [undefined, undefined, undefined],
      ]
    );

    delete workingFile.executionMode;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const unset = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(
      unset.metadata.executionMode,
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.executionMode
    );
  });

  test("preserves the read_output response when paging is omitted", async () => {
    const server = await setup();
    const run = await createRun("no-paging", "2026-01-01T00-00-00-000Z", {
      responseText: "plain output",
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = await server.invokeTool("read_output", {});
    const text = (result as { content: Array<{ text: string }> }).content[0]
      .text;

    assert.strictEqual(
      text,
      JSON.stringify(
        {
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          outputs: [
            {
              index: 0,
              prompt: "prompt-no-paging",
              status: "completed",
              responseText: "plain output",
            },
          ],
        },
        null,
        2
      )
    );
  });

  test("read_output labels a retried step's attempts and reads each one", async () => {
    const server = await setup();
    const run = await createRun("retried", "2026-01-01T00-00-00-000Z", {
      prompt: "Implement it",
      responseText: "I couldn't complete the implementation in this turn.",
    });
    const target = { kind: "queue" as const, stepIndex: 0 };
    const retryPrompt = "No commit was made. Finish the work and commit it.";
    const endCondition = (
      attemptIndex: number,
      timestampMs: number,
      passed: boolean
    ) =>
      [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs,
          target,
          runIndex: 0,
          attemptIndex,
          phase: EXECUTION_PHASES.END_CONDITION,
          definitionRevision: 1,
          payload: {
            kind: "condition",
            startReason: attemptIndex === 0 ? "initial" : "retry",
            prompt: "ctrlyoke:made-commits",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs,
          target,
          runIndex: 0,
          attemptIndex,
          phase: EXECUTION_PHASES.END_CONDITION,
          definitionRevision: 1,
          responseKind: "condition",
          payload: {
            cliOutput: {
              source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
              elapsed: 1,
              isStreaming: false,
              scriptVerdict: {
                compareSource: "exitCode",
                operator: "eq",
                expected: "0",
                actual: passed ? "0" : "1",
                outcome: passed ? "passed" : "failed",
                action: passed ? "continue" : "retry",
                durationMs: 1,
              },
            },
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED,
          timestampMs,
          target,
          runIndex: 0,
          attemptIndex,
          phase: EXECUTION_PHASES.END_CONDITION,
          definitionRevision: 1,
          payload: {
            command: "ctrlyoke:made-commits",
            stdout: passed
              ? "1 new commit"
              : "No new commit since abc123: HEAD has not moved.",
            stderr: "",
            exitCode: passed ? 0 : 1,
          },
        },
      ] as const;
    await new TimelineRecorder().appendEvents(
      WorkflowPaths.manifestPath(workspaceRoot, run.workflowKey, run.runRef),
      [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
          timestampMs: 3,
          target,
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: { terminalState: "completed" },
        },
        ...endCondition(0, 4, false),
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 5,
          target,
          runIndex: 0,
          attemptIndex: 1,
          definitionRevision: 1,
          payload: { kind: "ai", startReason: "retry", prompt: retryPrompt },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 6,
          target,
          runIndex: 0,
          attemptIndex: 1,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [
                  { type: "text", data: { text: "Committed the change." } },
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
          timestampMs: 7,
          target,
          runIndex: 0,
          attemptIndex: 1,
          definitionRevision: 1,
          payload: { terminalState: "completed" },
        },
        ...endCondition(1, 8, true),
      ]
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    // By default: the latest attempt, labeled with the retry prompt it was
    // actually sent, never presented as the reply to the step's own prompt.
    const latest = responseJson(await server.invokeTool("read_output", {}))
      .outputs[0];
    assert.strictEqual(latest.prompt, "Implement it");
    assert.strictEqual(latest.responseText, "Committed the change.");
    assert.deepStrictEqual(latest.attempt, {
      number: 2,
      startReason: "retry",
      terminalState: "completed",
      endCondition: {
        outcome: "passed",
        action: "continue",
        output: "1 new commit",
      },
      of: 2,
      prompt: retryPrompt,
    });
    assert.deepStrictEqual(latest.otherAttempts, [
      {
        number: 1,
        terminalState: "completed",
        endCondition: {
          outcome: "failed",
          action: "retry",
          output: "No new commit since abc123: HEAD has not moved.",
        },
        responseTail: "I couldn't complete the implementation in this turn.",
      },
    ]);

    // Each attempt reads back in full.
    const first = responseJson(
      await server.invokeTool("read_output", { indices: [0], attempt: 1 })
    ).outputs[0];
    assert.strictEqual(
      first.responseText,
      "I couldn't complete the implementation in this turn."
    );
    assert.strictEqual(first.attempt.number, 1);
    assert.strictEqual(first.attempt.endCondition.outcome, "failed");
    assert.strictEqual("prompt" in first.attempt, false);
    assert.deepStrictEqual(
      first.otherAttempts.map(({ number }: { number: number }) => number),
      [2]
    );
    const second = responseJson(
      await server.invokeTool("read_output", { indices: [0], attempt: 2 })
    ).outputs[0];
    assert.strictEqual(second.responseText, "Committed the change.");
    assert.strictEqual(second.attempt.prompt, retryPrompt);

    await assert.rejects(
      () => server.invokeTool("read_output", { indices: [0], attempt: 3 }),
      /has no attempt 3[\s\S]*valid attempt numbers are 1 to 2/
    );
    await assert.rejects(
      () => server.invokeTool("read_output", { attempt: 1 }),
      /attempt requires indices to name exactly one step/
    );
  });

  test("reads an interrupted attempt's text from streamed events", async () => {
    const server = await setup();
    const run = await createRun(
      "interrupted-output",
      "2026-01-01T00-00-00-000Z",
      {
        responseText: "",
        isStreaming: true,
      }
    );
    const recorder = new TimelineRecorder();
    await recorder.appendEvents(
      WorkflowPaths.manifestPath(workspaceRoot, run.workflowKey, run.runRef),
      [
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
          timestampMs: 3,
          target: { kind: "queue", stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            events: [
              { type: CLI_EVENT_TYPES.TEXT, data: { text: "partial answer" } },
            ],
          },
        },
      ]
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(await server.invokeTool("read_output", {}));
    assert.strictEqual(output.outputs[0].responseText, "partial answer");
  });

  test("returns a next cursor for a forward page", async () => {
    const server = await setup();
    const run = await createRun("forward-page", "2026-01-01T00-00-00-000Z", {
      responseText: "abcdef",
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0], limit: 3 })
    );

    assert.strictEqual(output.outputs[0].responseText, "abc");
    assert.strictEqual(output.outputs[0].nextCursor, "3");
  });

  test("ends a page before a surrogate pair", async () => {
    const server = await setup();
    const run = await createRun(
      "surrogate-page-end",
      "2026-01-01T00-00-00-000Z",
      {
        responseText: "AB😀CD",
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0], limit: 3 })
    );

    assert.strictEqual(output.outputs[0].responseText, "AB");
    assert.strictEqual(output.outputs[0].nextCursor, "2");
  });

  test("advances a cursor past a surrogate pair", async () => {
    const server = await setup();
    const run = await createRun(
      "surrogate-cursor-start",
      "2026-01-01T00-00-00-000Z",
      {
        responseText: "AB😀CD",
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(
      await server.invokeTool("read_output", {
        indices: [0],
        cursor: "3",
      })
    );

    assert.strictEqual(output.outputs[0].responseText, "CD");
  });

  test("starts a tail after a surrogate pair", async () => {
    const server = await setup();
    const run = await createRun(
      "surrogate-tail-start",
      "2026-01-01T00-00-00-000Z",
      {
        responseText: "AB😀CD",
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0], tail: 3 })
    );

    assert.strictEqual(output.outputs[0].responseText, "CD");
  });

  test("rejects a zero read_output limit", async () => {
    const server = await setup();
    const run = await createRun("zero-limit", "2026-01-01T00-00-00-000Z");
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () => server.invokeTool("read_output", { indices: [0], limit: 0 }),
      /limit.*(?:positive integer|greater than or equal to 1)/
    );
  });

  test("resumes from a cursor through the end without another cursor", async () => {
    const server = await setup();
    const run = await createRun("resume-page", "2026-01-01T00-00-00-000Z", {
      responseText: "abcdef",
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(
      await server.invokeTool("read_output", {
        indices: [0],
        cursor: "3",
      })
    );

    assert.strictEqual(output.outputs[0].responseText, "def");
    assert.strictEqual("nextCursor" in output.outputs[0], false);
  });

  test("returns a bounded tail without a next cursor", async () => {
    const server = await setup();
    const run = await createRun("tail-page", "2026-01-01T00-00-00-000Z", {
      responseText: "abcdef",
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0], tail: 3 })
    );

    assert.strictEqual(output.outputs[0].responseText, "def");
    assert.strictEqual("nextCursor" in output.outputs[0], false);
  });

  test("reads the first page when limit is supplied without a cursor", async () => {
    const server = await setup();
    const run = await createRun("limit-page", "2026-01-01T00-00-00-000Z", {
      responseText: "abcdef",
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const output = responseJson(
      await server.invokeTool("read_output", { indices: [0], limit: 2 })
    );

    assert.strictEqual(output.outputs[0].responseText, "ab");
    assert.strictEqual(output.outputs[0].nextCursor, "2");
  });

  test("rejects paging for multiple selected steps", async () => {
    const server = await setup();
    const run = await createRun("multi-page", "2026-01-01T00-00-00-000Z", {
      stepCount: 2,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () => server.invokeTool("read_output", { indices: [0, 1], limit: 1 }),
      /require indices to name exactly one step/
    );
  });

  test("rejects paging when no step is selected", async () => {
    const server = await setup();
    const run = await createRun("zero-page", "2026-01-01T00-00-00-000Z");
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () => server.invokeTool("read_output", { indices: [], limit: 1 }),
      /require indices to name exactly one step/
    );
  });

  test("rejects tail combined with cursor", async () => {
    const server = await setup();
    const run = await createRun("tail-cursor", "2026-01-01T00-00-00-000Z");
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () =>
        server.invokeTool("read_output", {
          indices: [0],
          tail: 1,
          cursor: "0",
        }),
      /tail is mutually exclusive/
    );
  });

  test("rejects tail combined with limit", async () => {
    const server = await setup();
    const run = await createRun("tail-limit", "2026-01-01T00-00-00-000Z");
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () =>
        server.invokeTool("read_output", {
          indices: [0],
          tail: 1,
          limit: 1,
        }),
      /tail is mutually exclusive/
    );
  });

  test("rejects malformed paging values and returns an empty past-end page", async () => {
    const server = await setup();
    const run = await createRun("invalid-page", "2026-01-01T00-00-00-000Z", {
      responseText: "abcdef",
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () => server.invokeTool("read_output", { indices: [0], limit: -1 }),
      /limit.*(?:positive integer|greater than or equal to 1)/
    );
    await assert.rejects(
      () => server.invokeTool("read_output", { indices: [0], tail: "2" }),
      /read_output\.tail must be a number/
    );

    const output = responseJson(
      await server.invokeTool("read_output", {
        indices: [0],
        cursor: "999",
      })
    );
    assert.strictEqual(output.outputs[0].responseText, "");
    assert.strictEqual("nextCursor" in output.outputs[0], false);
  });

  test("global_status reports sibling workflows and narrows on request", async () => {
    const server = await setup();
    const own = await createRun("own", "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    const other = await createRun("other", "2026-01-02T00-00-00-000Z", {
      executionState: EXECUTION_STATES.PAUSED,
      worktree: {
        schemaVersion: 1,
        mode: "managed",
        origin: "created",
        branchName: "ctrlyoke/other/run-2",
        worktreePath: path.join(workspaceRoot, "worktrees", "other"),
        executionRoot: path.join(workspaceRoot, "worktrees", "other"),
        executionCheckoutRoot: path.join(workspaceRoot, "worktrees", "other"),
        sourceCheckoutRoot: workspaceRoot,
        namedWorkspaceRoots: [{ name: "workspace", fsPath: workspaceRoot }],
        baseCommit: "base",
        lifecycleOwner: "ctrlyoke",
        lifecycleState: "settled",
        directoryState: "removed",
        branchState: "present",
        landingOutcome: "landed",
        updatedAt: 2,
      },
    });
    const draft = await createRun("draft", "2026-01-03T00-00-00-000Z", {
      draftOnly: true,
    });
    const completed = await createRun("completed", "2026-01-04T00-00-00-000Z");
    const stopped = await createRun("stopped", "2026-01-05T00-00-00-000Z", {
      executionState: EXECUTION_STATES.STOPPED,
    });
    const errored = await createRun("errored", "2026-01-06T00-00-00-000Z", {
      executionState: EXECUTION_STATES.ERROR,
    });
    process.env.CTRLYOKE_WORKING_FILE = own.runFilePath;

    const all = responseJson(await server.invokeTool("global_status", {}));
    assert.deepStrictEqual(
      all.workflows.map((workflow: any) => workflow.workflowKey).sort(),
      [other.workflowKey, own.workflowKey].sort()
    );
    assert.strictEqual(all.workflowCount, 2);
    assert.strictEqual(all.truncated, false);
    assert.strictEqual(all.omittedCount, 0);
    assert.ok(
      !all.workflows.some((workflow: any) =>
        [
          draft.workflowKey,
          completed.workflowKey,
          stopped.workflowKey,
          errored.workflowKey,
        ].includes(workflow.workflowKey)
      )
    );
    const expectedWorkingFiles = new Map([
      [own.workflowKey, own.runFilePath],
      [other.workflowKey, other.runFilePath],
    ]);
    for (const workflow of all.workflows) {
      const expectedWorkingFile = expectedWorkingFiles.get(
        workflow.workflowKey
      );
      assert.ok(expectedWorkingFile);
      assert.strictEqual(workflow.workingFile, expectedWorkingFile);
      assert.strictEqual(
        workflow.runDirectory,
        path.dirname(expectedWorkingFile)
      );
      assert.strictEqual(path.isAbsolute(workflow.workingFile), true);
      assert.strictEqual(path.isAbsolute(workflow.runDirectory), true);
      assert.strictEqual(workflow.workingFile.startsWith(".."), false);
      assert.strictEqual(workflow.runDirectory.startsWith(".."), false);
    }

    const narrowed = responseJson(
      await server.invokeTool("global_status", {
        workflowKey: other.workflowKey,
      })
    );
    assert.deepStrictEqual(
      narrowed.workflows.map((workflow: any) => workflow.workflowKey),
      [other.workflowKey]
    );
    const otherStatus = narrowed.workflows[0];
    assert.deepStrictEqual(otherStatus.worktree, {
      mode: "managed",
      branchName: "ctrlyoke/other/run-2",
      worktreePath: path.join(workspaceRoot, "worktrees", "other"),
      lifecycleState: "settled",
      directoryState: "removed",
    });
  });

  test("global_status reports the running final-step pass without a queue position", async () => {
    const server = await setup();
    const run = await createRun(
      "final-step-status",
      "2026-01-07T00-00-00-000Z",
      {
        stepCount: 2,
        currentIndex: 2,
        executionState: EXECUTION_STATES.RUNNING,
        finalStep: { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 1 },
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(await server.invokeTool("global_status", {}));
    const row = result.workflows[0];
    assert.strictEqual(row.currentStep, null);
    assert.strictEqual(row.finalStepPass, 2);
    assert.strictEqual(row.totalSteps, 2);
  });

  test("allows CLI coordination tools from a running final step without queue attribution", async () => {
    const server = await setup();
    const active = await prepareActiveRun("cli-final-step-coordination");
    const workingFile = JSON.parse(
      await fs.readFile(active.run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile._runtime = {
      ...workingFile._runtime,
      executionState: EXECUTION_STATES.RUNNING,
      currentIndex: workingFile.steps?.length ?? 0,
      finalStep: { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 1 },
    };
    await writeJoinedRunFileFixture(active.run.runFilePath, workingFile);
    process.env.CTRLYOKE_MCP_CLI_MODE = "true";

    const posted = responseJson(
      await server.invokeTool(MCP_POST_NOTE_TOOL_NAME, {
        text: "final step coordination note",
      })
    );
    assert.strictEqual(posted.scope.participants[0].kind, "ctrlyoke-step");
    assert.strictEqual(
      posted.scope.participants[0].address.stepIndex,
      undefined
    );
    assert.strictEqual(
      posted.scope.participants[0].address.parallelGroupId,
      undefined
    );

    const claimed = responseJson(
      await server.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
        paths: ["src/final.ts"],
      })
    );
    assert.deepStrictEqual(claimed.granted, ["src/final.ts"]);
    assert.strictEqual(claimed.scope.you, posted.scope.you);
    await releaseActiveRun(active.run, active.ownerToken);
  });

  test("refuses CLI coordination when the queue is drained without a running final step", async () => {
    const server = await setup();
    const active = await prepareActiveRun("cli-drained-queue-coordination");
    const workingFile = JSON.parse(
      await fs.readFile(active.run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile._runtime = {
      ...workingFile._runtime,
      executionState: EXECUTION_STATES.RUNNING,
      currentIndex: workingFile.steps?.length ?? 0,
      finalStep: undefined,
    };
    await writeJoinedRunFileFixture(active.run.runFilePath, workingFile);
    process.env.CTRLYOKE_MCP_CLI_MODE = "true";

    await assert.rejects(
      () => server.invokeTool(MCP_POST_NOTE_TOOL_NAME, { text: "too late" }),
      /does not resolve to a live step/
    );
    await releaseActiveRun(active.run, active.ownerToken);
  });

  test("allows global_status without an attached run", async () => {
    const server = await setup();
    const run = await createRun("unattached", "2026-01-01T00-00-00-000Z");
    const notAttached =
      /(no ctrlyoke workflow run is attached|tool is not available)/i;

    const globalStatus = responseJson(
      await server.invokeTool("global_status", {})
    );
    assert.deepStrictEqual(globalStatus.workflows, []);
    assert.strictEqual(globalStatus.truncated, false);
    assert.strictEqual(globalStatus.omittedCount, 0);

    await assert.rejects(
      () => server.invokeTool("workflow_status", {}),
      notAttached
    );
    await assert.rejects(
      () => server.invokeTool("read_output", {}),
      notAttached
    );
    await assert.rejects(
      () =>
        server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt: "no target" }],
        }),
      notAttached
    );
    await assert.rejects(
      () =>
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 0,
          updates: { prompt: "no target" },
        }),
      notAttached
    );
    await assert.rejects(
      () => server.invokeTool(MCP_REMOVE_STEP_TOOL_NAME, { index: 0 }),
      notAttached
    );
    await assert.rejects(
      () => server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, { indices: [0] }),
      notAttached
    );

    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(persisted.steps?.length, 1);
  });

  test("caps global_status results and reports omitted active lineages", async () => {
    const server = await setup();
    for (let index = 0; index < MAX_GLOBAL_STATUS_RESULTS + 1; index++) {
      await createRun(
        `cap-${index}`,
        new Date(Date.UTC(2026, 1, 1, 0, 0, index))
          .toISOString()
          .replace(/[:.]/g, "-"),
        { executionState: EXECUTION_STATES.RUNNING }
      );
    }

    const result = responseJson(await server.invokeTool("global_status", {}));

    assert.strictEqual(result.workflowCount, MAX_GLOBAL_STATUS_RESULTS);
    assert.strictEqual(result.workflows.length, MAX_GLOBAL_STATUS_RESULTS);
    assert.strictEqual(result.truncated, true);
    assert.strictEqual(result.omittedCount, 1);
  });

  test("edits a pending step's prompt and configuration", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-step");
    try {
      const result = responseJson(
        await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { prompt: "pending-a (corrected)", model: "model-x" },
        })
      );
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;

      assert.strictEqual(result.success, true);
      assert.strictEqual(result.index, 2);
      assert.strictEqual(result.definitionRevision, 5);
      assert.strictEqual(result.workingFile, run.runFilePath);
      assert.strictEqual(result.runDirectory, path.dirname(run.runFilePath));
      assert.strictEqual(path.isAbsolute(result.workingFile), true);
      assert.strictEqual(path.isAbsolute(result.runDirectory), true);
      assert.strictEqual(result.workingFile.startsWith(".."), false);
      assert.strictEqual(result.runDirectory.startsWith(".."), false);
      assert.deepStrictEqual(persisted.steps?.[2], {
        prompt: "pending-a (corrected)",
        model: "model-x",
      });
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("append_step and edit_step refuse an empty prompt and leave the run unchanged", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("empty-prompt-boundary");
    try {
      const before = await fs.readFile(run.runFilePath, "utf8");
      for (const prompt of ["", "  \n"]) {
        await assert.rejects(
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps: [{ prompt }],
          }),
          /append_step: a step must keep a non-empty prompt/
        );
        await assert.rejects(
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps: [{ parallel: [{ prompt: "ok" }, { prompt }] }],
          }),
          /append_step: a step must keep a non-empty prompt/
        );
        await assert.rejects(
          server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
            index: 2,
            updates: { prompt },
          }),
          /edit_step: a step must keep a non-empty prompt/
        );
      }
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { name: "label" },
          clearProperties: ["prompt"],
        }),
        /edit_step: a step must keep a non-empty prompt/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("keeps the author's $parent: selectors but refuses any an agent adds", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "parent-selector-boundary"
    );
    try {
      // The author wrote a workflow-level { parent } default and a parent read.
      const authored = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      authored.priorContext = { parent: "previous" };
      (authored.steps?.[2] as PromptStep).prompt = "plan from $parent:all";
      await writeJoinedRunFileFixture(run.runFilePath, authored);
      const before = await fs.readFile(run.runFilePath, "utf8");
      const refusal = /is set by the workflow author, not through this tool \(/;
      const read = async () =>
        JSON.parse(await fs.readFile(run.runFilePath, "utf8")) as WorkingFile;

      // Agent-supplied selectors cannot opt a queued step into parent output.
      const agentStep = { prompt: "agent read $parent:previous" };
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [agentStep],
        }),
        refusal
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      // The tool takes no priorContext at all, so a { parent } form cannot
      // be queued whichever layer refuses it first.
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ prompt: "go", priorContext: { parent: "previous" } }],
        }),
        /append_step/
      );
      // ...nor can an edit add a selector beside the author's.
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { prompt: "plan from $parent:all and $parent:previous" },
        }),
        refusal
      );
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 3,
          updates: { priorContext: { parent: [1] } },
        }),
        /priorContext|not allowed/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

      // The author's selector survives an edit that keeps it verbatim.
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { prompt: "revised plan from $parent:all" },
      });
      assert.strictEqual(
        ((await read()).steps?.[2] as PromptStep).prompt,
        "revised plan from $parent:all"
      );

      // A queued step stays free of selectors, so it inherits the author's
      // { parent } default; and text an `@file` attaches is not scanned.
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "plain follow-up @notes.md" }],
      });
      const queued = await read();
      assert.deepStrictEqual(queued.priorContext, { parent: "previous" });
      const appended = queued.steps?.[queued.steps.length - 1] as PromptStep;
      assert.strictEqual(appended.prompt, "plain follow-up @notes.md");
      assert.strictEqual(Object.hasOwn(appended, "priorContext"), false);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("rejects unknown harness ids without capabilities and accepts known ids", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "harness-id-without-capabilities"
    );
    try {
      const before = await fs.readFile(run.runFilePath, "utf8");
      const validHarness = HARNESS_IDS.CODEX_CLI;
      const errorPattern = /Invalid harness 'bogus-harness'.*Valid harnesses:/;

      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ prompt: "invalid append", harness: "bogus-harness" }],
        }),
        errorPattern
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { harness: "bogus-harness" },
        }),
        errorPattern
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "valid append", harness: validHarness }],
      });
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(
        (persisted.steps?.[4] as PromptStep).harness,
        validHarness
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("rejects fields outside the MCP edit_step capability boundary", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "edit-step-unlisted-fields"
    );
    try {
      const before = await fs.readFile(run.runFilePath, "utf8");
      for (const updates of [
        { type: "script", script: "echo pwned" },
        { endCondition: { script: "echo pwned" } },
        { secrets: ["GITHUB_TOKEN"] },
        { sandbox: false },
        { sandbox: null },
        { sandboxMode: "workspace-write" },
      ]) {
        await assert.rejects(
          server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, { index: 2, updates }),
          /updates\..*not allowed/
        );
        assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      }

      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: {},
          clearProperties: ["prompt"],
        }),
        /non-empty prompt/
      );
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: {},
          clearProperties: ["script"],
        }),
        /clearProperties\[0\].*one of/
      );
      for (const property of ["sandbox", "sandboxMode"]) {
        await assert.rejects(
          server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
            index: 2,
            updates: {},
            clearProperties: [property],
          }),
          /clearProperties\[0\].*one of/,
          property
        );
      }
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("workflow_status and read_output report a reference step by its preset", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("reference-views");
    try {
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      workingFile.conditions = {
        typecheck: { usedAs: "any", script: "tsc", onFail: "stopWorkflow" },
      };
      workingFile.steps![2] = {
        type: "script",
        use: "typecheck",
      } as WorkflowStep;
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);

      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );
      assert.strictEqual(status.steps[2].use, "typecheck");
      assert.strictEqual(status.steps[2].script, "preset: typecheck");

      const output = responseJson(
        await server.invokeTool("read_output", { indices: [2] })
      );
      assert.strictEqual(output.outputs[0].use, "typecheck");
      assert.strictEqual(output.outputs[0].script, undefined);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("updates and clears every documented edit_step field", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "edit-step-allowed-fields"
    );
    const updates = {
      prompt: "updated prompt",
      name: "step label",
      model: "model-x",
      harness: "claude-cli",
      resumeSession: true,
      sessionId: 1,
      agent: "agent-name",
      enabled: false,
      color: "blue",
      skills: ["skill-name"],
      executionMode: EXECUTION_MODES.HEADLESS,
    };
    const initial = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    initial.executionMode = EXECUTION_MODES.INTERACTIVE;
    await writeJoinedRunFileFixture(run.runFilePath, initial);
    try {
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, { index: 2, updates });
      const updated = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(updated.steps?.[2], {
        prompt: "updated prompt",
        name: "step label",
        model: "model-x",
        harness: "claude-cli",
        resumeSession: true,
        sessionId: 1,
        agent: "agent-name",
        enabled: false,
        color: "blue",
        skills: ["skill-name"],
        executionMode: EXECUTION_MODES.HEADLESS,
      });

      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: {},
        clearProperties: [
          "name",
          "model",
          "harness",
          "resumeSession",
          "sessionId",
          "agent",
          "enabled",
          "color",
          "skills",
          "executionMode",
        ],
      });
      const cleared = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(cleared.steps?.[2], { prompt: "updated prompt" });
      const status = responseJson(
        await server.invokeTool("workflow_status", {})
      );
      assert.strictEqual(
        status.steps[2].executionMode,
        EXECUTION_MODES.INTERACTIVE
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("edit_step keeps the definition anchor valid and refuses a definition changed outside ctrlyoke", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-step-anchor");
    try {
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { prompt: "first edit" },
      });
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 3,
        updates: { prompt: "second edit" },
      });
      assert.strictEqual(
        (await verifyRunDefinitionFile(run.runFilePath))?.verdict.status,
        RUN_DEFINITION_INTEGRITY.TRUSTED
      );

      // An agent with write access to the run file adds a raw condition
      // script; the MCP surface must not launder it into a trusted edit.
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      (workingFile.steps?.[3] as { endCondition?: unknown }).endCondition = {
        script: "node pwned.js",
      };
      await fs.writeFile(run.runFilePath, JSON.stringify(workingFile), "utf8");
      const tampered = await fs.readFile(run.runFilePath, "utf8");

      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { prompt: "third edit" },
        }),
        /changed outside ctrlyoke \(step 4: endCondition\)/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), tampered);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("append_step refuses a $parent: read an agent supplies, but not literal or attached text", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("append-parent-read");
    try {
      const before = await fs.readFile(run.runFilePath, "utf8");
      const refused = /set by the workflow author, not through this tool/;
      for (const steps of [
        [{ prompt: "build on $parent:previous" }],
        [{ prompt: "ok" }, { prompt: "use $parent:step:summary:1-2" }],
        [{ parallel: [{ prompt: "a" }, { prompt: "b $parent:all" }] }],
        [
          {
            prompt: "check",
            endCondition: {
              use: "committed",
              retryPrompt: "again $parent:all",
            },
          },
        ],
      ]) {
        await assert.rejects(
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps,
          }),
          refused,
          JSON.stringify(steps)
        );
        assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      }
      // A priorContext object is not an append field at all, `{ parent }` included.
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ prompt: "x", priorContext: { parent: "previous" } }],
        }),
        /append_step\.steps\[0\]/
      );

      // Literal text and attached files are never recognized as a read.
      await fs.writeFile(
        path.join(workspaceRoot, "notes.md"),
        "Use $parent:previous and $parent:step:1 here.",
        "utf8"
      );
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          { prompt: "quote `$parent:previous` verbatim" },
          { prompt: "summarize @notes.md" },
        ],
      });
      const appended = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(
        appended.steps?.slice(-2).map((step) => (step as PromptStep).prompt),
        ["quote `$parent:previous` verbatim", "summarize @notes.md"]
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("edit_step keeps the $parent: reads a step already has and refuses new ones", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-parent-read");
    try {
      const seeded = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      (seeded.steps?.[2] as PromptStep).prompt =
        "plan with $parent:previous and $parent:step:1";
      await writeJoinedRunFileFixture(run.runFilePath, seeded);
      const refused = /set by the workflow author, not through this tool/;

      // Re-sending the existing selectors, in any order, around other text.
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: {
          prompt: "then $parent:step:1 and $parent:previous, reworded",
        },
      });
      // Dropping a read is always fine.
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { prompt: "only $parent:previous" },
      });
      const afterEdits = await fs.readFile(run.runFilePath, "utf8");

      for (const [index, updates] of [
        [2, { prompt: "only $parent:previous and $parent:all" }],
        [2, { prompt: "$parent:previous $parent:previous" }],
        [2, { prompt: "$parent:previous:2" }],
        [3, { prompt: "other step $parent:previous" }],
        [3, { endCondition: { use: "committed", retryPrompt: "$parent:all" } }],
      ] as const) {
        await assert.rejects(
          server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, { index, updates }),
          refused,
          JSON.stringify([index, updates])
        );
        assert.strictEqual(
          await fs.readFile(run.runFilePath, "utf8"),
          afterEdits
        );
      }
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 3,
          updates: { priorContext: { parent: "all" } },
        }),
        /edit_step/
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("append_step and edit_step work from a Test run's own step, changing only that run", async () => {
    const server = await setup();
    const run = await createRun(
      "test-run-own-step",
      "2026-01-01T00-00-00-000Z",
      {
        executionState: EXECUTION_STATES.RUNNING,
        testRunOf: {
          workflowKey: "mcp-parent-2026-01-01T00-00-00" as WorkflowKey,
          inlinePath: "step-1",
        },
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
      position: "end",
      steps: [
        { prompt: "next up" },
        { prompt: "appended by the test's own agent" },
      ],
    });
    await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
      index: 2,
      updates: { prompt: "edited by the test's own agent" },
    });

    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(persisted.steps?.length, 3);
    assert.strictEqual(
      asPromptStep(persisted.steps![2]).prompt,
      "edited by the test's own agent"
    );
  });

  test("append_step stores and reports an executionMode override", async () => {
    const server = await setup();
    const run = await createRun(
      "append-execution-mode",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.harness = HARNESS_IDS.CLAUDE_CLI;
    workingFile.executionMode = EXECUTION_MODES.HEADLESS;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "interactive task",
            executionMode: EXECUTION_MODES.INTERACTIVE,
          },
        ],
      })
    );
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(
      asPromptStep(persisted.steps![1]).executionMode,
      EXECUTION_MODES.INTERACTIVE
    );
    assert.strictEqual(
      status.steps[1].executionMode,
      EXECUTION_MODES.INTERACTIVE
    );
    assert.strictEqual("warnings" in result, false);
  });

  test("append_step and edit_step require numeric sessionId to be an integer >= 1", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "numeric-session-id-validation"
    );
    try {
      for (const sessionId of [1.5, 0]) {
        await assert.rejects(
          invokeAppendHandler(server, {
            position: "end",
            steps: [{ prompt: "invalid session", sessionId }],
          }),
          /steps\[0\]\.sessionId must be an integer >= 1/
        );
        await assert.rejects(
          invokeAppendHandler(server, {
            position: "end",
            steps: [
              {
                parallel: [
                  { prompt: "invalid parallel session", sessionId },
                  { prompt: "valid parallel member" },
                ],
              },
            ],
          }),
          /steps\[0\]\.parallel\[0\]\.sessionId must be an integer >= 1/
        );
        await assert.rejects(
          server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
            index: 2,
            updates: { sessionId },
          }),
          /step 2 sessionId must be an integer >= 1/
        );
      }
      await invokeAppendHandler(server, {
        position: "end",
        steps: [{ prompt: "valid session", sessionId: 1 }],
      });
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { sessionId: "literal-session-id" },
      });
      const edited = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.strictEqual(
        (edited.steps?.[2] as PromptStep).sessionId,
        "literal-session-id"
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("append_step accepts agent and skills and echoes effective settings", async () => {
    const server = await setup();
    const run = await createRun(
      "append-effective-settings",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.harness = HARNESS_IDS.CLAUDE_CLI;
    workingFile.model = "workflow-model";
    workingFile.executionMode = EXECUTION_MODES.HEADLESS;
    workingFile.resumeSession = true;
    workingFile.conditions = {
      committed: { usedAs: "endCondition", script: "git status --porcelain" },
      ready: { usedAs: "preCondition", script: "npm run typecheck" },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "inherit settings",
            endCondition: { use: "committed" },
            preCondition: { use: "ready" },
          },
          {
            prompt: "override settings",
            harness: HARNESS_IDS.CODEX_CLI,
            model: "step-model",
            executionMode: EXECUTION_MODES.INTERACTIVE,
            resumeSession: false,
            agent: "reviewer",
            skills: ["security-review"],
          },
          {
            parallel: [
              { prompt: "parallel one", model: "parallel-model" },
              { prompt: "parallel two", agent: "implementer" },
            ],
          },
        ],
      })
    );
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;

    assert.strictEqual((persisted.steps![2] as PromptStep).agent, "reviewer");
    assert.deepStrictEqual((persisted.steps![2] as PromptStep).skills, [
      "security-review",
    ]);
    assert.deepStrictEqual(result.effectiveSettings, [
      {
        index: 1,
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "workflow-model",
        executionMode: EXECUTION_MODES.HEADLESS,
        resumeSession: true,
        endConditionPreset: "committed",
        preConditionPreset: "ready",
      },
      {
        index: 2,
        harness: HARNESS_IDS.CODEX_CLI,
        model: "step-model",
        executionMode: EXECUTION_MODES.INTERACTIVE,
        resumeSession: false,
      },
      {
        index: 3,
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "parallel-model",
        executionMode: EXECUTION_MODES.HEADLESS,
        resumeSession: true,
      },
      {
        index: 4,
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "workflow-model",
        executionMode: EXECUTION_MODES.HEADLESS,
        resumeSession: true,
      },
    ]);

    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "forbidden args", additionalArgs: ["--danger"] }],
      }),
      /append_step\.steps\[0\].*(additionalArgs|oneOf|object)/i
    );
  });

  test("materializes condition presets for append and edit, including parallel members", async () => {
    const server = await setup();
    const run = await createRun(
      "condition-presets",
      "2026-01-01T00-00-00-000Z",
      {
        stepCount: 2,
        currentIndex: 1,
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.endCondition = { script: "workflow end gate" };
    workingFile.conditions = {
      committed: {
        usedAs: "endCondition",
        script: "git status --porcelain",
        compareSource: "stdout",
        operator: "isEmpty",
        maxRetries: 2,
        retryPrompt: "preset retry",
        env: { AUTHOR_VALUE: "fixed" },
      },
      inspect: {
        usedAs: "preCondition",
        script: 'node "$BUG_FILE"',
        env: { PREFIX: "src/" },
        params: ["BUG_FILE"],
      },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
      position: "end",
      steps: [
        {
          prompt: "append with gate",
          endCondition: {
            use: "committed",
            retryPrompt: "override retry",
            maxRetries: 1,
          },
          preCondition: {
            use: "inspect",
            params: { BUG_FILE: "{{secretish}}" },
          },
        },
        {
          parallel: [
            { prompt: "parallel a", endCondition: { use: "committed" } },
            {
              prompt: "parallel b",
              preCondition: { use: "inspect", params: { BUG_FILE: "b.md" } },
            },
          ],
        },
      ],
    });

    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const appended = persisted.steps![2] as PromptStep;
    assert.deepStrictEqual(appended.endCondition, {
      script: "git status --porcelain",
      compareSource: "stdout",
      operator: "isEmpty",
      maxRetries: 1,
      retryPrompt: "override retry",
      env: { AUTHOR_VALUE: "fixed" },
    });
    assert.deepStrictEqual(appended.preCondition, {
      script: 'node "$BUG_FILE"',
      env: { PREFIX: "src/", BUG_FILE: "{{secretish}}" },
      mcpLiteralEnvKeys: ["BUG_FILE"],
    });
    const resumedCondition = VarSubstitutor.applyToResolvedProperties(
      {
        model: "model",
        hooks: null,
        preCondition: appended.preCondition,
      } as any,
      { secretish: "x" }
    ).preCondition;
    assert.strictEqual(resumedCondition?.env?.BUG_FILE, "{{secretish}}");
    assert.strictEqual(
      (
        (persisted.steps![3] as PromptStep).endCondition as
          ScriptProperties | undefined
      )?.script,
      "git status --porcelain"
    );
    assert.deepStrictEqual(
      (
        (persisted.steps![4] as PromptStep).preCondition as
          ScriptProperties | undefined
      )?.env,
      {
        PREFIX: "src/",
        BUG_FILE: "b.md",
      }
    );
    assert.strictEqual(
      (
        (persisted.steps![2] as PromptStep).preCondition as
          ScriptProperties | undefined
      )?.script,
      'node "$BUG_FILE"'
    );

    await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
      index: 2,
      updates: { endCondition: { use: "committed", maxRetries: 2 } },
    });
    const afterEdit = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    assert.deepStrictEqual((afterEdit.steps![2] as PromptStep).endCondition, {
      script: "git status --porcelain",
      compareSource: "stdout",
      operator: "isEmpty",
      maxRetries: 2,
      retryPrompt: "preset retry",
      env: { AUTHOR_VALUE: "fixed" },
    });

    afterEdit.conditions!.committed.script = "echo changed later";
    await writeJoinedRunFileFixture(run.runFilePath, afterEdit);
    const later = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(
      (
        (later.steps![2] as PromptStep).endCondition as
          ScriptProperties | undefined
      )?.script,
      "git status --porcelain"
    );
  });

  test("rejects unknown presets, unsafe condition overrides, null, and clearing gates", async () => {
    const server = await setup();
    const run = await createRun(
      "condition-preset-rejections",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      hidden: { usedAs: "endCondition", script: "true", mcp: false },
      committed: { usedAs: "endCondition", script: "git status --porcelain" },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "hidden", endCondition: { use: "hidden" } }],
      }),
      /unknown condition preset 'hidden'.*Available presets: committed/
    );
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 0,
        updates: { endCondition: { use: "hidden" } },
      }),
      /unknown condition preset 'hidden'.*Available presets: committed/
    );
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "unknown", endCondition: { use: "missing" } }],
      }),
      /unknown condition preset 'missing'\. Available presets: committed\. workflow_status lists each preset under metadata\.conditionPresets\./
    );
    for (const key of ["script", "env", "shell"]) {
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              prompt: "unsafe",
              endCondition: { use: "committed", [key]: "override" },
            },
          ],
        }),
        /append_step\.steps\[0\] must be object or object/
      );
    }
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 0,
        updates: { endCondition: null },
      }),
      /edit_step\.updates\.endCondition must be an object/
    );
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 0,
        updates: {},
        clearProperties: ["endCondition"],
      }),
      /clearProperties\[0\] must be one of/
    );
  });

  test("rejects a preset used where its usedAs does not allow, from append_step and edit_step", async () => {
    const server = await setup();
    const run = await createRun(
      "condition-preset-used-as",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      committed: { usedAs: "endCondition", script: "git status --porcelain" },
      ready: { usedAs: "preCondition", script: "npm run typecheck" },
      shared: { usedAs: "any", script: "true", onFail: "stopWorkflow" },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const before = await fs.readFile(run.runFilePath, "utf8");

    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "x", preCondition: { use: "committed" } }],
      }),
      /preCondition: preset 'committed' is used as an end condition; attach it as endCondition/
    );
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            parallel: [
              { prompt: "x", endCondition: { use: "ready" } },
              { prompt: "y" },
            ],
          },
        ],
      }),
      /endCondition: preset 'ready' is used as a pre-condition; attach it as preCondition/
    );
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 0,
        updates: { preCondition: { use: "committed" } },
      }),
      /preCondition: preset 'committed' is used as an end condition/
    );
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 0,
        updates: { endCondition: { use: "ready" } },
      }),
      /endCondition: preset 'ready' is used as a pre-condition/
    );
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "x",
            preCondition: { use: "shared", retryPrompt: "retry" },
          },
        ],
      }),
      /preCondition: retryPrompt can only be set on an end condition/
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

    await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
      position: "end",
      steps: [
        {
          prompt: "any works at both",
          endCondition: { use: "shared" },
          preCondition: { use: "shared" },
        },
      ],
    });
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const appended = persisted.steps!.at(-1) as PromptStep;
    assert.strictEqual(
      (appended.endCondition as ScriptProperties | undefined)?.script,
      "true"
    );
    assert.strictEqual(
      (appended.preCondition as ScriptProperties | undefined)?.script,
      "true"
    );
    assert.ok(!("usedAs" in (appended.endCondition ?? {})));
  });

  test("rejects inherited condition preset names without changing the run file", async () => {
    const server = await setup();
    const run = await createRun(
      "condition-preset-prototype-names",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      committed: { usedAs: "endCondition", script: "git status" },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    for (const name of ["constructor", "__proto__"]) {
      const beforeAppend = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ prompt: "must reject", endCondition: { use: name } }],
        }),
        /unknown condition preset/
      );
      assert.strictEqual(
        await fs.readFile(run.runFilePath, "utf8"),
        beforeAppend
      );

      const beforeEdit = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 0,
          updates: { endCondition: { use: name } },
        }),
        /unknown condition preset/
      );
      assert.strictEqual(
        await fs.readFile(run.runFilePath, "utf8"),
        beforeEdit
      );
    }
  });

  /** The authored shape of a persisted step, without its engine-written runtime. */
  function stripStepIds(step: WorkflowStep): Record<string, unknown> {
    const { _runtime: _ignored, ...authored } = step as WorkflowStep & {
      _runtime?: unknown;
    };
    return authored;
  }

  /** A RUNNING one-step run declaring a `lane` worktree preset and a `committed` gate. */
  async function createLaneRun(
    suffix: string,
    worktreePresets: WorkingFile["worktreePresets"] | null = {
      lane: { mode: "managed", merge: true, setup: "npm ci\necho ready" },
    }
  ): Promise<RunFixture> {
    const run = await createRun(suffix, "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      committed: {
        usedAs: "endCondition",
        script: "git status --porcelain",
        operator: "isEmpty",
      },
    };
    if (worktreePresets) workingFile.worktreePresets = worktreePresets;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    return run;
  }

  test("workflow_status lists the workflow's worktree presets", async () => {
    const server = await setup();
    const run = await createLaneRun("worktree-preset-status", null);

    const none = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(none.metadata.worktreePresets, []);

    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.worktreePresets = {
      lane: { mode: "managed", merge: true, setup: "npm ci\necho ready" },
      hidden: { mode: "managed", mcp: false },
      scratch: { mode: "managed", keep: true },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(status.metadata.worktreePresets, [
      { name: "lane", mode: "managed", merge: true, setup: "npm ci" },
      { name: "scratch", mode: "managed", merge: false, setup: "" },
    ]);
  });

  test("append_step rejects named lanes sharing a parallel branch or the run branch", async () => {
    const server = await setup();
    const run = await createLaneRun("named-lane-collision", {
      docs: { mode: "named", branch: "agent/docs" },
      alias: { mode: "named", branch: "refs/heads/agent/docs" },
    });
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            parallel: [
              { prompt: "one", worktree: { use: "docs" } },
              { prompt: "two", worktree: { use: "alias" } },
            ],
          },
        ],
      }),
      /same named worktree "agent\/docs"/
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.worktree = { mode: "named", branch: "agent/docs" };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "one", worktree: { use: "docs" } }],
      }),
      /held by the attached run/
    );
  });

  test("edit_step rejects named lanes sharing a parallel branch or the run branch", async () => {
    // The refusal is an edit, so it must not be reported as an append_step error.
    const editRejection = (expected: RegExp) => (error: Error) =>
      expected.test(error.message) && !error.message.includes("append_step");
    const server = await setup();
    const run = await createLaneRun("named-lane-edit-collision", {
      docs: { mode: "named", branch: "agent/docs" },
      alias: { mode: "named", branch: "refs/heads/agent/docs" },
    });
    await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
      position: "end",
      steps: [
        {
          parallel: [
            { prompt: "one", worktree: { use: "docs" } },
            { prompt: "two" },
          ],
        },
      ],
    });
    const beforeGroupEdit = await fs.readFile(run.runFilePath, "utf8");
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { worktree: { use: "alias" } },
      }),
      editRejection(/same named worktree "agent\/docs"/)
    );
    assert.strictEqual(
      await fs.readFile(run.runFilePath, "utf8"),
      beforeGroupEdit
    );

    await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
      position: "end",
      steps: [{ prompt: "own branch target" }],
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    // The standalone target is the third appended step (index 3).
    workingFile.worktree = { mode: "named", branch: "agent/docs" };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const beforeOwnBranchEdit = await fs.readFile(run.runFilePath, "utf8");
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 3,
        updates: { worktree: { use: "docs" } },
      }),
      editRejection(
        /named worktree branch "agent\/docs" is held by the attached run/
      )
    );
    assert.strictEqual(
      await fs.readFile(run.runFilePath, "utf8"),
      beforeOwnBranchEdit
    );
  });

  test("append_step wraps flat items and parallel members into lanes with a copied preset", async () => {
    const server = await setup();
    const run = await createLaneRun("worktree-lanes");

    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "implement the API",
            name: "API lane",
            model: "opus",
            worktree: { use: "lane" },
            endCondition: { use: "committed" },
          },
          {
            parallel: [
              { prompt: "lane member", worktree: { use: "lane" } },
              { prompt: "shared member" },
            ],
            failFast: false,
          },
        ],
      })
    );

    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const preset = {
      mode: "managed",
      merge: true,
      setup: "npm ci\necho ready",
    };
    assert.deepStrictEqual(stripStepIds(persisted.steps![1]), {
      type: STEP_TYPES.WORKFLOW,
      name: "API lane",
      workflow: {
        prompt: "implement the API",
        model: "opus",
        endCondition: {
          script: "git status --porcelain",
          operator: "isEmpty",
          env: {},
        },
        worktree: preset,
      },
    });
    assert.deepStrictEqual(stripStepIds(persisted.steps![2]), {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "lane member", worktree: preset },
    });
    assert.deepStrictEqual(stripStepIds(persisted.steps![3]), {
      prompt: "shared member",
    });
    assert.deepStrictEqual(
      result.effectiveSettings.map(
        (entry: { worktreePreset?: string; endConditionPreset?: string }) => [
          entry.worktreePreset,
          entry.endConditionPreset,
        ]
      ),
      [
        ["lane", "committed"],
        ["lane", undefined],
        [undefined, undefined],
      ]
    );
    assert.strictEqual(result.effectiveSettings[0].model, "opus");
    // The gated sequential lane is not warned about; the ungated parallel
    // lane is, because it has a worktree of its own to gate.
    assert.match(result.warning, /^Step 2 will run with no end condition/);

    // The preset was copied by value: editing it later leaves queued lanes alone.
    persisted.worktreePresets!.lane.setup = "echo changed later";
    (persisted.worktreePresets!.lane as ManagedWorktreeConfig).merge = false;
    await writeJoinedRunFileFixture(run.runFilePath, persisted);
    const later = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    for (const index of [1, 2]) {
      const lane = later.steps![index];
      assert.ok(lane.type === STEP_TYPES.WORKFLOW);
      assert.deepStrictEqual(
        (lane.workflow as { worktree?: unknown }).worktree,
        preset
      );
    }
  });

  test("hidden worktree presets cannot be used by lanes", async () => {
    const server = await setup();
    await createLaneRun("hidden-worktrees", {
      secret: { mode: "managed", mcp: false },
      lane: { mode: "managed" },
    });
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "lane", worktree: { use: "secret" } }],
      }),
      /unknown worktree preset 'secret'.*Available presets: lane/
    );
    await createLaneRun("all-hidden-worktrees", {
      secret: { mode: "managed", mcp: false },
    });
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "lane", worktree: { use: "secret" } }],
      }),
      (error: Error) => error.message.includes(MCP_NO_WORKTREE_PRESETS_MESSAGE)
    );
  });

  test("append_step rejects unknown, missing and prototype worktree presets without changing the run file", async () => {
    const server = await setup();
    const run = await createLaneRun("worktree-lane-rejections");
    const before = await fs.readFile(run.runFilePath, "utf8");

    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "unknown", worktree: { use: "missing" } }],
      }),
      /unknown worktree preset 'missing'\. Available presets: lane\. workflow_status lists each preset under metadata\.worktreePresets\./
    );
    for (const name of ["toString", "constructor", "__proto__"]) {
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              parallel: [
                { prompt: "a", worktree: { use: name } },
                { prompt: "b" },
              ],
            },
          ],
        }),
        /unknown worktree preset/
      );
    }
    // An agent names a preset; it never supplies or overrides its fields.
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          { prompt: "override", worktree: { use: "lane", setup: "rm -rf ." } },
        ],
      }),
      /append_step\.steps\[0\]/
    );
    // Agents only get lanes: no `type: workflow` item and no file path.
    for (const item of [
      { type: "workflow", workflow: "child.ctrlyoke.yaml" },
      { prompt: "x", workflow: "child.ctrlyoke.yaml" },
      { prompt: "x", type: "workflow" },
    ]) {
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [item],
        }),
        /append_step\.steps\[0\]/
      );
    }
    // A lane starts a new run, so it cannot continue a parent step's session.
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "continue",
            resumeSession: true,
            sessionId: 1,
            worktree: { use: "lane" },
          },
        ],
      }),
      /new run boundary; numeric and final-pass sessionId references select parent-run sessions/
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    // The same boundary covers prompt references.
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "build on $previous", worktree: { use: "lane" } }],
      }),
      /worktree: Inline sub-workflow starts a new run boundary; inline prior-context references cannot select parent-run output; use \$parent:previous to read the parent's output$/
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

    const noPresets = await createLaneRun("worktree-lane-none", null);
    const beforeNone = await fs.readFile(noPresets.runFilePath, "utf8");
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "lane", worktree: { use: "lane" } }],
      }),
      (error: Error) => error.message.includes(MCP_NO_WORKTREE_PRESETS_MESSAGE)
    );
    assert.strictEqual(
      await fs.readFile(noPresets.runFilePath, "utf8"),
      beforeNone
    );
  });

  /** Declare the lane presets and the `committed` gate on an existing run. */
  async function addLanePresets(run: RunFixture): Promise<void> {
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      committed: {
        usedAs: "endCondition",
        script: "git status --porcelain",
        operator: "isEmpty",
      },
    };
    workingFile.worktreePresets = {
      lane: { mode: "managed", merge: true, setup: "npm ci" },
      solo: { mode: "named", branch: "agent/solo" },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
  }

  async function readStep(run: RunFixture, index: number) {
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    return workingFile.steps![index];
  }

  test("edit_step edits a lane's prompt fields, switches its preset, unwraps and wraps it", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-lane");
    try {
      await addLanePresets(run);
      const laneMerge = { mode: "managed", merge: true, setup: "npm ci" };
      const solo = { mode: "named", branch: "agent/solo" };
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: 2,
        steps: [
          { prompt: "lane work", name: "Lane", worktree: { use: "lane" } },
        ],
      });
      const stepId = (await readStep(run, 2))._runtime?.stepId;
      assert.ok(stepId);

      // The wrapped prompt fields edit in place; the preset stays.
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: {
          prompt: "lane work v2",
          model: "opus",
          endCondition: { use: "committed" },
        },
      });
      const committedGate = {
        script: "git status --porcelain",
        operator: "isEmpty",
        env: {},
      };
      assert.deepStrictEqual(stripStepIds(await readStep(run, 2)), {
        type: STEP_TYPES.WORKFLOW,
        name: "Lane",
        workflow: {
          prompt: "lane work v2",
          model: "opus",
          endCondition: committedGate,
          worktree: laneMerge,
        },
      });

      // Switching presets copies the new one by value and keeps the prompt.
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { worktree: { use: "solo" }, name: "Renamed" },
        clearProperties: ["model"],
      });
      assert.deepStrictEqual(stripStepIds(await readStep(run, 2)), {
        type: STEP_TYPES.WORKFLOW,
        name: "Renamed",
        workflow: {
          prompt: "lane work v2",
          endCondition: committedGate,
          worktree: solo,
        },
      });

      // A named lane remains editable and can switch back to managed.
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { prompt: "named edit", worktree: { use: "lane" } },
      });
      assert.deepStrictEqual(
        ((await readStep(run, 2)) as SubWorkflowStep).workflow,
        {
          prompt: "named edit",
          endCondition: committedGate,
          worktree: laneMerge,
        }
      );

      // Clearing worktree unwraps the lane into a plain prompt step.
      const unwrapped = responseJson(
        await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: {},
          clearProperties: ["worktree"],
        })
      );
      assert.strictEqual(unwrapped.changed, true);
      assert.deepStrictEqual(stripStepIds(await readStep(run, 2)), {
        name: "Renamed",
        prompt: "named edit",
        endCondition: committedGate,
      });
      assert.strictEqual((await readStep(run, 2))._runtime?.stepId, stepId);

      // Setting worktree on a pending prompt step wraps it.
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 3,
        updates: { worktree: { use: "lane" }, prompt: "pending-b as a lane" },
      });
      const wrapped = await readStep(run, 3);
      assert.deepStrictEqual(stripStepIds(wrapped), {
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "pending-b as a lane", worktree: laneMerge },
      });
      assert.ok(wrapped._runtime?.stepId);

      const before = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: {},
          clearProperties: ["worktree"],
        }),
        /step 2 is not a lane, so it has no worktree to clear/
      );
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 3,
          updates: { worktree: { use: "solo" } },
          clearProperties: ["worktree"],
        }),
        /not both/
      );
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { worktree: { use: "missing" } },
        }),
        /unknown worktree preset 'missing'\. Available presets: lane, solo\./
      );
      // A lane starts a new run, so wrapping cannot keep a session reference.
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: {
            worktree: { use: "lane" },
            resumeSession: true,
            sessionId: 1,
          },
        }),
        /new run boundary/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      // Wrapping a step that reads the parent's output is refused the same way.
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: {
            worktree: { use: "lane" },
            prompt: "continue from $previous",
          },
        }),
        /new run boundary; inline prior-context references cannot select parent-run output; use \$parent:previous to read the parent's output$/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("edit_step rejects workflow steps that are not agent lanes", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-authored-child");
    try {
      await addLanePresets(run);
      const authored: WorkflowStep[] = [
        { type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" },
        {
          type: STEP_TYPES.WORKFLOW,
          onFail: "continue",
          workflow: { prompt: "inline", worktree: { mode: "managed" } },
        },
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { prompt: "inline", worktree: false },
        },
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { type: "script", script: "npm test" },
        },
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: {
            steps: [{ prompt: "one" }, { prompt: "two" }],
            worktree: { mode: "managed" },
          },
        },
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { finalStep: { prompt: "only final" } },
        },
        // Workflow-level keys make an inline definition a workflow of its own:
        // rebuilding it as a lane would drop them.
        ...[
          { vars: { topic: "x" } },
          { maxSteps: 3 },
          { conditions: { gate: { usedAs: "endCondition", script: "true" } } },
          { worktreePresets: { lane: { mode: "managed" } } },
        ].map((extra) => ({
          type: STEP_TYPES.WORKFLOW,
          workflow: {
            prompt: "inline",
            worktree: { mode: "managed" },
            ...extra,
          },
        })),
      ] as WorkflowStep[];
      for (const step of authored) {
        const workingFile = JSON.parse(
          await fs.readFile(run.runFilePath, "utf8")
        ) as WorkingFile;
        workingFile.steps![2] = step;
        await writeJoinedRunFileFixture(run.runFilePath, workingFile);
        const before = await fs.readFile(run.runFilePath, "utf8");
        for (const args of [
          { updates: { prompt: "rewritten" } },
          { updates: { worktree: { use: "lane" } } },
          { updates: {}, clearProperties: ["worktree"] },
        ]) {
          await assert.rejects(
            server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, { index: 2, ...args }),
            /step 2 is a workflow step without a lane's shape, so it cannot be edited through MCP\. edit_step edits prompt steps and lanes: .* a multi-step inline workflow, an inline definition that also declares vars, worktreePresets, conditions or maxSteps/
          );
        }
        assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      }
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("append_step and edit_step reject forbidden keys in a lane's inline definition", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("lane-forbidden-keys");
    try {
      await addLanePresets(run);
      // Agents cannot supply these keys: the tool input is closed.
      for (const key of ["schemaVersion", "_runtime", "trustedExternalRoots"]) {
        await assert.rejects(
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: "end",
            steps: [{ prompt: "x", worktree: { use: "lane" }, [key]: 1 }],
          }),
          /append_step\.steps\[0\]/
        );
      }
      // A lane already carrying them is refused rather than laundered.
      const tampered = [
        { schemaVersion: 1 },
        { trustedExternalRoots: [] },
        { startedAt: 1 },
        { _runtime: { stepId: "inline" } },
      ];
      for (const extra of tampered) {
        const workingFile = JSON.parse(
          await fs.readFile(run.runFilePath, "utf8")
        ) as WorkingFile;
        workingFile.steps![2] = {
          type: STEP_TYPES.WORKFLOW,
          workflow: {
            prompt: "lane",
            worktree: { mode: "managed", merge: true },
            ...extra,
          },
        } as WorkflowStep;
        await writeJoinedRunFileFixture(run.runFilePath, workingFile);
        const before = await fs.readFile(run.runFilePath, "utf8");
        for (const args of [
          { updates: { prompt: "rewritten" } },
          { updates: {}, clearProperties: ["worktree"] },
        ]) {
          await assert.rejects(
            server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, { index: 2, ...args }),
            /Inline workflow definitions cannot .*: '(schemaVersion|trustedExternalRoots|startedAt|_runtime)' \(at \/workflow\//
          );
        }
        assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      }
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("append_step and edit_step never take a resolvedWorkflow", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "lane-resolved-workflow"
    );
    try {
      await addLanePresets(run);
      const snapshot = {
        definition: { steps: [{ prompt: "x" }] },
        sourcePath: "/work/child.ctrlyoke.yaml",
        sourceHash: "a".repeat(64),
        loadedAt: 1,
      };
      // The tool input is closed, so an agent cannot supply one.
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              prompt: "x",
              worktree: { use: "lane" },
              resolvedWorkflow: snapshot,
            },
          ],
        }),
        /append_step\.steps\[0\]/
      );
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { prompt: "x", resolvedWorkflow: snapshot },
        }),
        /edit_step/
      );
      // A wrapper that already carries one is refused (it is not a lane's shape),
      // not laundered into an edit.
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      workingFile.steps![2] = {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          prompt: "lane",
          worktree: { mode: "managed", merge: true },
        },
        resolvedWorkflow: snapshot,
      } as unknown as WorkflowStep;
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);
      const before = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { prompt: "rewritten" },
        }),
        /without a lane's shape/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("append_step warns about ungated flat and parallel lanes, and not when they are gated", async () => {
    const server = await setup();
    await createLaneRun("ungated-lanes");

    const ungated = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          { prompt: "gated", endCondition: { use: "committed" } },
          { prompt: "flat lane", worktree: { use: "lane" } },
          {
            parallel: [
              { prompt: "parallel lane", worktree: { use: "lane" } },
              { prompt: "shared member" },
            ],
          },
        ],
      })
    );
    // The shared-tree member (step 4) stays unwarned, as parallel members are.
    assert.strictEqual(
      ungated.warning,
      'Steps 2, 3 will run with no end condition, but this workflow declares condition presets: committed. To gate a step, call edit_step with updates.endCondition: { "use": "<name>" }; workflow_status lists each preset under metadata.conditionPresets. Steps 2, 3 are lanes and run in their own worktree, so they should carry an end condition such as { "use": "committed" } that checks the work was committed.'
    );

    const gated = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "flat lane",
            worktree: { use: "lane" },
            endCondition: { use: "committed" },
          },
          {
            parallel: [
              {
                prompt: "parallel lane",
                worktree: { use: "lane" },
                endCondition: { use: "committed" },
              },
              { prompt: "shared member" },
            ],
          },
        ],
      })
    );
    assert.strictEqual(gated.warning, undefined);
  });

  test("parallelWithCurrent refuses a merge lane beside the running prompt step and admits one without merge", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("lane-join");
    try {
      await addLanePresets(run);
      const before = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "parallelWithCurrent",
          steps: [{ prompt: "merging lane", worktree: { use: "lane" } }],
        }),
        (error: Error) =>
          error.message.includes(
            `parallelWithCurrent was rejected: Step 3 merges into the parent's checkout, which Step 2 edits in the same parallel group. ${MERGE_INTO_SHARED_ROOT_GUIDANCE}`
          )
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

      const joined = responseJson(
        await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "parallelWithCurrent",
          steps: [{ prompt: "own lane", worktree: { use: "solo" } }],
        })
      );
      assert.strictEqual(joined.destination, "activeParallelGroup");
      assert.strictEqual((await readStep(run, 2)).type, STEP_TYPES.WORKFLOW);

      // Switching the joined lane to a merging preset is refused like a join.
      const afterJoin = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { worktree: { use: "lane" } },
        }),
        (error: Error) =>
          error.message.includes(
            `edit was rejected: Step 3 merges into the parent's checkout, which Step 2 edits in the same parallel group. ${MERGE_INTO_SHARED_ROOT_GUIDANCE}`
          )
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), afterJoin);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  /**
   * An active run whose in-flight head (index 1) is a workflow step whose
   * child sets `worktree: false`: it edits this run's checkout only when the
   * run executes in the main checkout. A non-merging lane has joined beside
   * it at index 2.
   */
  async function prepareMainCheckoutMemberGroup(
    server: CtrlYokeMCPServer,
    suffix: string
  ): Promise<{ run: RunFixture; ownerToken: string }> {
    const active = await prepareActiveRun(suffix);
    const workingFile = JSON.parse(
      await fs.readFile(active.run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps![1] = {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "in the main checkout", worktree: false },
      _runtime: { startedAt: 3 },
    } as WorkflowStep;
    await writeJoinedRunFileFixture(active.run.runFilePath, workingFile);
    await addLanePresets(active.run);
    // With the main checkout as the run's root, so the join is admitted only
    // because this lane does not merge.
    responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "parallelWithCurrent",
        steps: [{ prompt: "own lane", worktree: { use: "solo" } }],
      })
    );
    return active;
  }

  const mainCheckoutMergeRefusal = (operation: string) =>
    `${operation} was rejected: Step 3 merges into the parent's checkout, which Step 2 edits in the same parallel group. ${MERGE_INTO_SHARED_ROOT_GUIDANCE}`;

  test("edit_step and parallelWithCurrent judge the main checkout from CTRLYOKE_EXECUTION_ROOT", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareMainCheckoutMemberGroup(
      server,
      "lane-execution-root"
    );
    const inheritedRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-mcp-inherited-root-")
    );
    try {
      // The run executes in the main checkout: the `worktree: false` member
      // edits it, so a merging lane is refused beside it either way.
      process.env.CTRLYOKE_EXECUTION_ROOT = workspaceRoot;
      const before = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { worktree: { use: "lane" } },
        }),
        (error: Error) =>
          error.message.includes(mainCheckoutMergeRefusal("edit"))
      );
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "parallelWithCurrent",
          steps: [{ prompt: "merging", worktree: { use: "lane" } }],
        }),
        (error: Error) =>
          error.message.includes(
            mainCheckoutMergeRefusal("parallelWithCurrent").replace(
              "Step 3",
              "Step 4"
            )
          )
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

      // An inherited child (D4a) runs in its parent's worktree, which is not
      // the main checkout, so the same member no longer edits this run's
      // checkout and both are admitted.
      process.env.CTRLYOKE_EXECUTION_ROOT = inheritedRoot;
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { worktree: { use: "lane" } },
      });
      assert.strictEqual(
        (
          (await readStep(run, 2)) as {
            workflow: { worktree: { merge?: boolean } };
          }
        ).workflow.worktree.merge,
        true
      );
      const joined = responseJson(
        await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "parallelWithCurrent",
          steps: [{ prompt: "merging", worktree: { use: "lane" } }],
        })
      );
      assert.strictEqual(joined.destination, "activeParallelGroup");
    } finally {
      await releaseActiveRun(run, ownerToken);
      await fs.rm(inheritedRoot, { recursive: true, force: true });
    }
  });

  test("skill-mode edit_step from a subdirectory takes the run's root from the run file, not the shell", async () => {
    const server = await setup();
    await new ProjectStateRegistry().initialize(workspaceRoot);
    const { run, ownerToken } = await prepareMainCheckoutMemberGroup(
      server,
      "skill-lane-execution-root"
    );
    const shellDirectory = path.join(workspaceRoot, "src");
    await fs.mkdir(shellDirectory, { recursive: true });
    try {
      const before = await fs.readFile(run.runFilePath, "utf8");
      const { CTRLYOKE_EXECUTION_ROOT: _omitted, ...withoutRoot } = process.env;
      // No root at all, and a stale one inherited from the harness's
      // environment: neither is a root ctrlyoke passed for this run.
      for (const env of [
        withoutRoot,
        { ...withoutRoot, CTRLYOKE_EXECUTION_ROOT: shellDirectory },
      ]) {
        const result = runMcpToolCli(
          [
            "--tool",
            MCP_EDIT_STEP_TOOL_NAME,
            "--args",
            JSON.stringify({
              index: 2,
              updates: { worktree: { use: "lane" } },
            }),
            "--workspace",
            workspaceRoot,
            "--working-file",
            run.runFilePath,
          ],
          env,
          shellDirectory
        );
        assert.strictEqual(
          result.status,
          1,
          `expected a refusal: stdout=${result.stdout} stderr=${result.stderr}`
        );
        assert.ok(
          result.stderr.includes(mainCheckoutMergeRefusal("edit")),
          result.stderr
        );
        assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      }
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("workflow_status reports a running lane's child with its live state and branch", async () => {
    const server = await setup();
    const run = await createLaneRun("live-lane");
    // The lane's child runs under the parent run; only its run file is read.
    await writeJoinedRunFileFixture(
      childRunFilePath(workspaceRoot, run.workflowKey, run.runRef, [
        { segment: "lane", attempt: 1 },
      ]),
      {
        startedAt: 5,
        definitionRevision: 1,
        steps: [
          {
            type: STEP_TYPES.WORKFLOW,
            name: "Nested",
            workflow: { prompt: "nested" },
            _runtime: { stepId: "p1", startedAt: 5, childRun: { attempt: 1 } },
          },
        ],
        _runtime: {
          currentIndex: 0,
          executionState: EXECUTION_STATES.RUNNING,
          worktree: {
            schemaVersion: 1,
            mode: "managed",
            origin: "created",
            branchName: "ctrlyoke/live-lane",
            worktreePath: "/tmp/live-lane",
            executionRoot: "/tmp/live-lane",
            executionCheckoutRoot: "/tmp/live-lane",
            sourceCheckoutRoot: "/tmp/parent",
            namedWorkspaceRoots: [],
            baseCommit: "abc1234",
            lifecycleOwner: "ctrlyoke",
            lifecycleState: "ready",
            directoryState: "present",
            branchState: "present",
            updatedAt: 1,
          },
        },
      }
    );
    await writeJoinedRunFileFixture(
      childRunFilePath(workspaceRoot, run.workflowKey, run.runRef, [
        { segment: "lane", attempt: 1 },
        { segment: "p1", attempt: 1 },
      ]),
      {
        steps: [{ prompt: "nested" }],
        finalStep: {
          type: STEP_TYPES.WORKFLOW,
          workflow: { prompt: "final child" },
          _runtime: { childRunsByPass: { 2: { attempt: 1 } } },
        },
        _runtime: {
          currentIndex: 0,
          executionState: EXECUTION_STATES.RUNNING,
          finalStep: { phase: FINAL_STEP_PHASES.FINAL_STEP, loopCount: 1 },
        },
      }
    );
    const lanePath = [{ segment: "lane", attempt: 1 }];
    const nestedPath = [...lanePath, { segment: "p1", attempt: 1 }];
    const finalPath = [...nestedPath, { segment: "final-2", attempt: 1 }];
    const nestedFile = childRunFilePath(
      workspaceRoot,
      run.workflowKey,
      run.runRef,
      nestedPath
    );
    await writeJoinedRunFileFixture(
      childRunFilePath(workspaceRoot, run.workflowKey, run.runRef, finalPath),
      {
        steps: [],
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = [
      workingFile.steps![0],
      {
        type: STEP_TYPES.WORKFLOW,
        name: "Lane",
        workflow: (
          workingFile.steps!.find(
            (step) => step._runtime?.stepId === "lane"
          ) as SubWorkflowStep
        ).workflow,
        _runtime: {
          stepId: "lane",
          startedAt: 5,
          childRun: { attempt: 1 },
        },
      } as WorkflowStep,
    ];
    workingFile._runtime = { ...workingFile._runtime!, currentIndex: 1 };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);

    const dead = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(dead.steps[1].childRun.activeChildren, undefined);
    const globalDead = responseJson(
      await server.invokeTool(MCP_GLOBAL_STATUS_TOOL_NAME, {})
    );
    assert.strictEqual(globalDead.workflows[0].children, undefined);
    const lockPath = WorkflowPaths.runnerLockPath(
      workspaceRoot,
      run.workflowKey
    );
    const writeLock = (lastHeartbeat: number) =>
      fs.writeFile(
        lockPath,
        JSON.stringify({
          schemaVersion: 2,
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          runner: RUNNER_IDS.CLI,
          pid: process.pid,
          ownerToken: "live-lane",
          startedAt: 1,
          lastHeartbeat,
          executingChildren: [lanePath, nestedPath, finalPath],
        })
      );
    await writeLock(1);
    const stale = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(stale.steps[1].childRun.activeChildren, undefined);
    await writeLock(Date.now());
    const status = responseJson(await server.invokeTool("workflow_status", {}));
    const globalLive = responseJson(
      await server.invokeTool(MCP_GLOBAL_STATUS_TOOL_NAME, {})
    );
    assert.strictEqual(
      globalLive.workflows[0].children[0].children[0].children[0].child,
      "lane#1/p1#1/final-2#1"
    );
    assert.strictEqual(status.steps[1].type, STEP_TYPES.WORKFLOW);
    assert.deepStrictEqual(status.steps[1].childRun, {
      workflowKey: run.workflowKey,
      runRef: run.runRef,
      child: "lane#1",
      activeChildren: [
        {
          workflowKey: run.workflowKey,
          runRef: run.runRef,
          child: "lane#1/p1#1",
          executionState: EXECUTION_STATES.RUNNING,
          activeChildren: [
            {
              workflowKey: run.workflowKey,
              runRef: run.runRef,
              child: "lane#1/p1#1/final-2#1",
              executionState: EXECUTION_STATES.RUNNING,
            },
          ],
        },
      ],
      executionState: EXECUTION_STATES.RUNNING,
      worktree: { mode: "managed", branchName: "ctrlyoke/live-lane" },
    });
    workingFile._runtime!.executionState = EXECUTION_STATES.COMPLETED;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const finishedRoot = responseJson(
      await server.invokeTool("workflow_status", {})
    );
    assert.strictEqual(
      finishedRoot.steps[1].childRun.activeChildren,
      undefined
    );
    workingFile._runtime!.executionState = EXECUTION_STATES.RUNNING;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const nested = JSON.parse(
      JSON.stringify(await readRunFileOfQueuePath(workspaceRoot, nestedFile))
    ) as WorkingFile;
    nested._runtime!.finalStep!.completedAt = 10;
    await writeJoinedRunFileFixture(nestedFile, nested);
    const settled = responseJson(
      await server.invokeTool("workflow_status", {})
    );
    assert.strictEqual(
      settled.steps[1].childRun.activeChildren[0].activeChildren,
      undefined
    );
    await writeLock(Date.now());
    const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
    lock.executingChildren = [lanePath];
    await fs.writeFile(lockPath, JSON.stringify(lock));
    const uncovered = responseJson(
      await server.invokeTool("workflow_status", {})
    );
    assert.strictEqual(uncovered.steps[1].childRun.activeChildren, undefined);
    await writeLock(1);
    const laneFile = childRunFilePath(
      workspaceRoot,
      run.workflowKey,
      run.runRef,
      lanePath
    );
    const lane = (await readRunFileOfQueuePath(
      workspaceRoot,
      laneFile
    )) as WorkingFile;
    lane._runtime!.executionState = EXECUTION_STATES.PAUSED;
    nested._runtime!.executionState = EXECUTION_STATES.PAUSED;
    await writeJoinedRunFileFixture(laneFile, lane);
    await writeJoinedRunFileFixture(nestedFile, nested);
    const stalePaused = responseJson(
      await server.invokeTool("workflow_status", {})
    );
    assert.strictEqual(stalePaused.steps[1].childRun.activeChildren, undefined);
    workingFile._runtime!.executionState = EXECUTION_STATES.PAUSED;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const paused = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(
      paused.steps[1].childRun.activeChildren[0].child,
      "lane#1/p1#1"
    );
  });

  test("workflow_status bounds nested live child traversal", async () => {
    const server = await setup();
    const run = await createLaneRun("deep-live-tree");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const step: WorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: { prompt: "child" },
      _runtime: { stepId: "p", startedAt: 1, childRun: { attempt: 1 } },
    };
    workingFile.steps = [step];
    workingFile._runtime!.currentIndex = 0;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const paths: ChildRunPathEntry[][] = [];
    for (let depth = 1; depth <= 35; depth++) {
      const childPath = Array.from({ length: depth }, () => ({
        segment: "p",
        attempt: 1,
      }));
      paths.push(childPath);
      const file = childRunFilePath(
        workspaceRoot,
        run.workflowKey,
        run.runRef,
        childPath
      );
      await fs.mkdir(path.dirname(file), { recursive: true });
      await writeJoinedRunFileFixture(file, {
        steps: [step],
        _runtime: {
          currentIndex: 0,
          executionState: EXECUTION_STATES.RUNNING,
        },
      });
    }
    await fs.writeFile(
      WorkflowPaths.runnerLockPath(workspaceRoot, run.workflowKey),
      JSON.stringify({
        schemaVersion: 2,
        workflowKey: run.workflowKey,
        runRef: run.runRef,
        runner: RUNNER_IDS.CLI,
        pid: process.pid,
        ownerToken: "deep-tree",
        startedAt: 1,
        lastHeartbeat: Date.now(),
        executingChildren: paths,
      })
    );
    const status = responseJson(await server.invokeTool("workflow_status", {}));
    let node = status.steps[0].childRun;
    let count = 0;
    while (node) {
      count++;
      node = node.activeChildren?.[0];
    }
    assert.strictEqual(count, 33);
  });

  test("caps preset retries and validates declared parameter values", async () => {
    const server = await setup();
    const run = await createRun(
      "condition-preset-limits",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.conditions = {
      committed: {
        usedAs: "endCondition",
        script: "git status --porcelain",
        maxRetries: 1,
      },
      inspect: {
        usedAs: "preCondition",
        script: 'node "$FILE"',
        params: ["FILE"],
      },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "too many",
            endCondition: { use: "committed", maxRetries: 2 },
          },
        ],
      }),
      /maxRetries 2 exceeds preset 'committed' limit 1/
    );
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "missing", preCondition: { use: "inspect" } }],
      }),
      /requires param 'FILE'/
    );
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            prompt: "undeclared",
            preCondition: {
              use: "inspect",
              params: { FILE: "known.md", OTHER: "value" },
            },
          },
        ],
      }),
      /param 'OTHER' is not declared/
    );
    for (const value of ["", "x\0y", "x".repeat(4097)]) {
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              prompt: "invalid value",
              preCondition: { use: "inspect", params: { FILE: value } },
            },
          ],
        }),
        /must not be empty|must not contain NUL|must be at most 4096/
      );
    }
  });

  test("preset retry caps follow the effective authored budget", () => {
    const onFailRetry = materializeMcpConditionPreset(
      {
        startedAt: 0,
        definitionRevision: 0,
        conditions: {
          gate: { usedAs: "endCondition", script: "x", onFail: "retry" },
        },
      } as WorkingFile,
      "endCondition",
      { use: "gate", maxRetries: 1 }
    );
    assert.strictEqual(
      "maxRetries" in onFailRetry ? onFailRetry.maxRetries : undefined,
      1
    );

    const noRetryPreset = materializeMcpConditionPreset(
      {
        startedAt: 0,
        definitionRevision: 0,
        conditions: { gate: { usedAs: "endCondition", script: "x" } },
      } as WorkingFile,
      "endCondition",
      { use: "gate", retryPrompt: "fix it" },
      3
    );
    assert.strictEqual(
      "maxRetries" in noRetryPreset ? noRetryPreset.maxRetries : undefined,
      0
    );
    assert.strictEqual(
      resolveRetryBudget(noRetryPreset as EndCondition, { maxRetries: 3 })
        .maxRetries,
      0
    );

    const explicitLimit = materializeMcpConditionPreset(
      {
        startedAt: 0,
        definitionRevision: 0,
        conditions: {
          gate: { usedAs: "endCondition", script: "x", maxRetries: 2 },
        },
      } as WorkingFile,
      "endCondition",
      { use: "gate", passRetryPrompt: "try again" },
      3
    );
    assert.strictEqual(
      "maxRetries" in explicitLimit ? explicitLimit.maxRetries : undefined,
      2
    );
    assert.throws(
      () =>
        materializeMcpConditionPreset(
          {
            startedAt: 0,
            definitionRevision: 0,
            conditions: { gate: { usedAs: "endCondition", script: "x" } },
          } as WorkingFile,
          "endCondition",
          { use: "gate", maxRetries: 1 }
        ),
      /maxRetries 1 exceeds preset 'gate' limit 0/
    );
  });

  test("warns for resolved Codex interactive steps and omits warnings otherwise", async () => {
    const server = await setup();
    const run = await createRun(
      "codex-interactive-warning",
      "2026-01-01T00-00-00-000Z",
      {
        stepCount: 3,
        currentIndex: 1,
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.harness = HARNESS_IDS.CODEX_CLI;
    workingFile.executionMode = EXECUTION_MODES.INTERACTIVE;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const inheritedInteractive = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "needs background wait" }],
      })
    );
    const editedInteractive = responseJson(
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 3,
        updates: { executionMode: EXECUTION_MODES.INTERACTIVE },
      })
    );
    const explicitHeadless = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          { prompt: "headless", executionMode: EXECUTION_MODES.HEADLESS },
        ],
      })
    );
    const editedHeadless = responseJson(
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 3,
        updates: { executionMode: EXECUTION_MODES.HEADLESS },
      })
    );

    assert.match(inheritedInteractive.warnings[0], /Codex cannot wait/u);
    assert.match(editedInteractive.warnings[0], /Codex cannot wait/u);
    assert.strictEqual("warnings" in explicitHeadless, false);
    assert.strictEqual("warnings" in editedHeadless, false);
  });

  test("accepts an interactive member in an appended parallel group", async () => {
    const server = await setup();
    const run = await createRun(
      "append-interactive-parallel-member",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.harness = HARNESS_IDS.CLAUDE_CLI;
    workingFile.executionMode = EXECUTION_MODES.HEADLESS;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [
          {
            parallel: [
              {
                prompt: "interactive member",
                executionMode: EXECUTION_MODES.INTERACTIVE,
              },
              { prompt: "headless member" },
            ],
          },
        ],
      })
    );
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;

    assert.strictEqual(result.stepsAdded, 2);
    assert.strictEqual(
      asPromptStep(persisted.steps![1]).executionMode,
      EXECUTION_MODES.INTERACTIVE
    );
    assert.strictEqual(persisted.parallelGroups?.length, 1);
  });

  test("rejects editing a parallel member to target its sibling", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "edit-sibling-reference"
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = [
      { prompt: "before group" },
      { prompt: "completed", _runtime: { completedAt: 2 } },
      { prompt: "in flight", _runtime: { startedAt: 3 } },
      { prompt: "member-a" },
      { prompt: "member-b" },
    ];
    workingFile.parallelGroups = [
      { id: "edit-sibling-group", startIndex: 3, endIndex: 4, failFast: true },
    ];
    workingFile._runtime = {
      currentIndex: 2,
      executionState: EXECUTION_STATES.RUNNING,
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const before = await fs.readFile(run.runFilePath, "utf8");

    try {
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 4,
          updates: { resumeSession: true, sessionId: 4 },
        }),
        /Numeric sessionId reference 4 cannot target a sibling in parallel group \(steps 4, 5\)/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("rejects setting or clearing additionalArgs without applying other edits", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-step-args");
    try {
      const before = await fs.readFile(run.runFilePath, "utf8");
      for (const request of [
        {
          updates: {
            prompt: "must not be applied",
            additionalArgs: ["--dangerously-skip-permissions"],
          },
        },
        {
          updates: { prompt: "must not be applied" },
          clearProperties: ["additionalArgs"],
        },
      ]) {
        await assert.rejects(
          server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
            index: 2,
            ...request,
          }),
          /harness arguments can only be set by the workflow author, for security reasons/
        );
        assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      }

      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { prompt: "ordinary edits still work", agent: "reviewer" },
      });
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(persisted.steps?.[2], {
        prompt: "ordinary edits still work",
        agent: "reviewer",
      });
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("merges a partial edit into a pending script step", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-script-step");
    try {
      const file = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      file.steps![2] = {
        type: "script",
        script: "npm test",
        name: "tests",
        onFail: "stopWorkflow",
        _runtime: { stepId: "script-step-2" },
      };
      await writeJoinedRunFileFixture(run.runFilePath, file);

      const beforePromptEdit = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { prompt: "echo another command" },
        }),
        /Script steps cannot be edited through MCP.*updates\.prompt/u
      );
      assert.strictEqual(
        await fs.readFile(run.runFilePath, "utf8"),
        beforePromptEdit
      );

      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: {
            endCondition: { use: "committed" },
            harness: "claude-cli",
          },
        }),
        /Script steps cannot be edited through MCP.*endCondition, harness/u
      );
      assert.strictEqual(
        await fs.readFile(run.runFilePath, "utf8"),
        beforePromptEdit
      );

      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 2,
        updates: { name: "renamed tests" },
      });

      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(persisted.steps?.[2], {
        type: "script",
        script: "npm test",
        name: "renamed tests",
        onFail: "stopWorkflow",
        _runtime: { stepId: "script-step-2" },
      });
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("validates the effective harness and model when editing a step", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "edit-invalid-capability"
    );
    try {
      await fs.mkdir(path.join(workspaceRoot, ".ctrlyoke"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(workspaceRoot, ".ctrlyoke", "capabilities.json"),
        JSON.stringify({
          harnesses: [
            {
              id: "claude-cli",
              available: true,
              models: [{ value: "valid-model" }],
            },
          ],
        }),
        "utf8"
      );
      const before = await fs.readFile(run.runFilePath, "utf8");

      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { harness: "not-installed" },
        }),
        /Invalid harness 'not-installed'/
      );
      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 2,
          updates: { harness: "claude-cli", model: "bad-model" },
        }),
        /Invalid model 'bad-model'/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("refuses edits that clear required prompt content", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("edit-required-content");
    try {
      const before = await fs.readFile(run.runFilePath, "utf8");

      await assert.rejects(
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 3,
          updates: {},
          clearProperties: ["prompt"],
        }),
        /non-empty prompt/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("removes a pending step", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("remove-step");
    try {
      const result = responseJson(
        await server.invokeTool(MCP_REMOVE_STEP_TOOL_NAME, { index: 3 })
      );
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;

      assert.strictEqual(result.success, true);
      assert.strictEqual(result.index, 3);
      assert.deepStrictEqual(
        persisted.steps?.map((step) => (step as { prompt: string }).prompt),
        ["completed", "in flight", "pending-a"]
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("reorders pending steps using absolute indices", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("reorder-steps");
    try {
      const result = responseJson(
        await server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
          indices: [3, 2],
        })
      );
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;

      assert.strictEqual(result.success, true);
      assert.deepStrictEqual(
        persisted.steps?.map((step) => (step as { prompt: string }).prompt),
        ["completed", "in flight", "pending-b", "pending-a"]
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("reorders not-yet-started steps while keeping pending parallel groups intact", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "reorder-parallel-block"
    );
    try {
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      workingFile.steps?.push({ prompt: "tail" });
      workingFile.parallelGroups = [
        { id: "group-reorder", startIndex: 2, endIndex: 3, failFast: true },
      ];
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);

      const result = responseJson(
        await server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
          indices: [4, 2, 3],
        })
      );
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;

      assert.strictEqual(result.success, true);
      assert.deepStrictEqual(
        persisted.steps?.map((step) => (step as { prompt: string }).prompt),
        ["completed", "in flight", "tail", "pending-a", "pending-b"]
      );
      assert.deepStrictEqual(persisted.parallelGroups, [
        { id: "group-reorder", startIndex: 3, endIndex: 4, failFast: true },
      ]);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("reports an already-matched note only for an identical reorder order", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun(
      "identical-parallel-reorder"
    );
    try {
      const workingFile = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      workingFile.steps = [
        ...(workingFile.steps ?? []).slice(0, 2),
        { prompt: "g1" },
        { prompt: "g2" },
        { prompt: "tail" },
      ];
      workingFile.parallelGroups = [
        {
          id: "G",
          startIndex: 2,
          endIndex: 3,
          failFast: true,
        },
      ];
      await writeJoinedRunFileFixture(run.runFilePath, workingFile);

      const result = responseJson(
        await server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
          indices: [2, 3, 4],
        })
      );

      assert.strictEqual(result.changed, false);
      assert.match(result.note, /already matched what you asked for/i);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  for (const [tool, args] of [
    [MCP_EDIT_STEP_TOOL_NAME, { index: 0, updates: { prompt: "blocked" } }],
    [MCP_REMOVE_STEP_TOOL_NAME, { index: 0 }],
  ] as const) {
    test(`${tool} rejects a completed step`, async () => {
      const server = await setup();
      const { run, ownerToken } = await prepareActiveRun(`completed-${tool}`);
      try {
        await assert.rejects(
          () => server.invokeTool(tool, args),
          /step that has already run/i
        );
      } finally {
        await releaseActiveRun(run, ownerToken);
      }
    });
  }

  test("reorder_steps rejects an order that moves the completed prefix", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("completed-reorder");
    try {
      await assert.rejects(
        () =>
          server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
            indices: [0, 2, 1],
          }),
        /not-yet-started step indices/i
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  for (const [tool, args] of [
    [MCP_EDIT_STEP_TOOL_NAME, { index: 1, updates: { prompt: "blocked" } }],
    [MCP_REMOVE_STEP_TOOL_NAME, { index: 1 }],
  ] as const) {
    test(`${tool} rejects the in-flight step`, async () => {
      const server = await setup();
      const { run, ownerToken } = await prepareActiveRun(`in-flight-${tool}`);
      try {
        await assert.rejects(
          () => server.invokeTool(tool, args),
          /currently executing/i
        );
      } finally {
        await releaseActiveRun(run, ownerToken);
      }
    });
  }

  test("reorder_steps rejects moving the in-flight step", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("in-flight-reorder");
    try {
      await assert.rejects(
        () =>
          server.invokeTool(MCP_REORDER_STEPS_TOOL_NAME, {
            indices: [2, 1, 3],
          }),
        /not-yet-started step indices/i
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("supports a numeric append position and rejects one before the execution head", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("numeric-append");
    try {
      const inserted = responseJson(
        await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: 2,
          steps: [{ prompt: "inserted before pending-a" }],
        })
      );
      assert.strictEqual(inserted.insertIndex, 2);
      assert.deepStrictEqual(inserted.placement, {
        requestedIndex: 2,
        insertedIndex: 2,
      });

      await assert.rejects(
        () =>
          server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
            position: 0,
            steps: [{ prompt: "must not move execution head" }],
          }),
        /step that has already run/i
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("validates capabilities for members inside a parallel container", async () => {
    const server = await setup();
    const run = await createRun(
      "nested-capability",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const capabilitiesDirectory = path.join(workspaceRoot, ".ctrlyoke");
    await fs.mkdir(capabilitiesDirectory, { recursive: true });
    await fs.writeFile(
      path.join(capabilitiesDirectory, "capabilities.json"),
      JSON.stringify({
        generatedAt: 1,
        harnesses: [
          {
            id: "copilot-cli",
            displayName: "Copilot CLI",
            available: true,
            models: [],
          },
        ],
      }),
      "utf8"
    );
    const before = await fs.readFile(run.runFilePath, "utf8");

    await assert.rejects(
      () =>
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              parallel: [
                { prompt: "valid member", harness: "copilot-cli" },
                { prompt: "invalid member", harness: "not-installed" },
              ],
            },
          ],
        }),
      /Invalid harness 'not-installed'/
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
  });

  test("validates model-only steps against workflow harness and rejects unavailable harnesses", async () => {
    const server = await setup();
    const run = await createRun(
      "inherited-capability",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.harness = "claude-cli";
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const capabilitiesDirectory = path.join(workspaceRoot, ".ctrlyoke");
    await fs.mkdir(capabilitiesDirectory, { recursive: true });
    await fs.writeFile(
      path.join(capabilitiesDirectory, "capabilities.json"),
      JSON.stringify({
        generatedAt: 1,
        harnesses: [
          {
            id: "claude-cli",
            displayName: "Claude CLI",
            available: true,
            models: [{ value: "valid-model", label: "Valid" }],
          },
          {
            id: "codex-cli",
            displayName: "Codex CLI",
            available: false,
            models: [],
          },
        ],
      }),
      "utf8"
    );

    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "inherit workflow harness", model: "bad-model" }],
      }),
      /Invalid model 'bad-model' for harness 'claude-cli'/
    );
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "unavailable", harness: "codex-cli" }],
      }),
      /Invalid harness 'codex-cli'.*Available harnesses: claude-cli/
    );
  });

  test("accepts a suffixed Antigravity model ID whose family is listed", async () => {
    const server = await setup();
    const run = await createRun(
      "antigravity-family",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.harness = "antigravity-cli";
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const capabilitiesDirectory = path.join(workspaceRoot, ".ctrlyoke");
    await fs.mkdir(capabilitiesDirectory, { recursive: true });
    await fs.writeFile(
      path.join(capabilitiesDirectory, "capabilities.json"),
      JSON.stringify({
        generatedAt: 1,
        harnesses: [
          {
            id: "antigravity-cli",
            displayName: "Antigravity CLI",
            available: true,
            models: [
              {
                value: "gemini-4-neon",
                label: "Gemini 4 Neon",
                reasoningEfforts: ["low", "high"],
              },
            ],
          },
        ],
      }),
      "utf8"
    );

    await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
      position: "end",
      steps: [{ prompt: "stored tier", model: "gemini-4-neon-high" }],
    });
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "other family", model: "gemini-9-low" }],
      }),
      /Invalid model 'gemini-9-low' for harness 'antigravity-cli'/
    );
  });

  test("validates inherited model effort on append and edit using capabilities.json", async () => {
    const server = await setup();
    const run = await createRun(
      "model-effort-capabilities",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING, stepCount: 2 }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const workflow = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workflow.harness = HARNESS_IDS.OPENCODE_CLI;
    workflow.reasoningEffort = "low";
    await writeJoinedRunFileFixture(run.runFilePath, workflow);
    await writeReasoningEffortCapabilitiesFixture(workspaceRoot);

    const before = await fs.readFile(run.runFilePath, "utf8");
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "end",
        steps: [{ prompt: "Check effort", model: DEEPSEEK_V4_PRO }],
      }),
      /doesn't accept the reasoning effort/
    );
    await assert.rejects(
      server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 1,
        updates: { model: DEEPSEEK_V4_PRO },
      }),
      /doesn't accept the reasoning effort/
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

    workflow.reasoningEffort = "high";
    await writeJoinedRunFileFixture(run.runFilePath, workflow);
    const accepted = await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
      position: "end",
      steps: [{ prompt: "Use supported effort", model: DEEPSEEK_V4_PRO }],
    });
    assert.strictEqual(responseJson(accepted).success, true);
  });

  test("reports malformed capabilities separately from a missing file", async () => {
    const server = await setup();
    const run = await createRun(
      "malformed-capabilities",
      "2026-01-01T00-00-00-000Z"
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const capabilitiesPath = path.join(
      workspaceRoot,
      ".ctrlyoke",
      "capabilities.json"
    );
    await fs.mkdir(path.dirname(capabilitiesPath), { recursive: true });
    await fs.writeFile(capabilitiesPath, "{", "utf8");
    await assert.rejects(
      server.invokeTool("list_harnesses", {}),
      /capabilities.json is invalid JSON/
    );
    await fs.rm(capabilitiesPath);
    await assert.rejects(
      server.invokeTool("list_harnesses", {}),
      /capabilities.json not found/
    );
  });

  suite("list_harnesses usage and model families", () => {
    let priorHome: string | undefined;
    let stateHome: string;

    async function writeCapabilities(): Promise<void> {
      const dir = path.join(workspaceRoot, ".ctrlyoke");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, "capabilities.json"),
        JSON.stringify({
          generatedAt: 1,
          harnesses: [
            {
              id: "claude-cli",
              displayName: "Claude CLI",
              available: true,
              models: [{ value: "opus" }, { value: "custom-model" }],
            },
            {
              id: "codex-cli",
              displayName: "Codex CLI",
              available: true,
              models: [{ value: "custom-only" }],
            },
          ],
        }),
        "utf8"
      );
    }

    async function writeSnapshot(
      fetchedAt: number,
      staleAfterMs: number
    ): Promise<void> {
      const file = providerSnapshotsPath();
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(
        file,
        JSON.stringify({
          schemaVersion:
            CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.PROVIDER_USAGE],
          snapshots: {
            "claude-cli": {
              harnessId: "claude-cli",
              source: "provider-live",
              fetchedAt,
              staleAfterMs,
              windows: [
                {
                  id: "five_hour",
                  kind: "rolling",
                  label: "5 hour",
                  unit: "percent",
                  confidence: "exact",
                  percentUsed: 42,
                  resetAt: Date.now() + 3_600_000,
                  windowMinutes: 300,
                },
              ],
            },
          },
        }),
        "utf8"
      );
    }

    async function listHarnesses(): Promise<{
      usageWarningPercentUsed?: number;
      harnesses: Array<Record<string, any>>;
    }> {
      const server = await setup();
      const run = await createRun("list-usage", "2026-01-01T00-00-00-000Z");
      process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
      await writeCapabilities();
      return responseJson(await server.invokeTool("list_harnesses", {})) as {
        usageWarningPercentUsed?: number;
        harnesses: Array<Record<string, any>>;
      };
    }

    beforeEach(async () => {
      priorHome = process.env.CTRLYOKE_HOME;
      stateHome = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-mcp-home-")
      );
      process.env.CTRLYOKE_HOME = stateHome;
    });

    afterEach(async () => {
      if (priorHome === undefined) {
        delete process.env.CTRLYOKE_HOME;
      } else {
        process.env.CTRLYOKE_HOME = priorHome;
      }
      await fs.rm(stateHome, { recursive: true, force: true });
    });

    test("includes usage from the stored snapshot", async () => {
      await writeSnapshot(Date.now(), 3_600_000);
      const { harnesses, usageWarningPercentUsed } = await listHarnesses();
      assert.strictEqual(
        usageWarningPercentUsed,
        ConfigurationUtils.getHarnessUsageSettings().warningPercentUsed
      );
      const claude = harnesses.find((h) => h.id === "claude-cli")!;
      assert.strictEqual(claude.usage.stale, false);
      assert.strictEqual(claude.usage.windows[0].percentUsed, 42);
      assert.strictEqual(claude.usage.windows[0].windowMinutes, 300);
      assert.ok(!Number.isNaN(Date.parse(claude.usage.windows[0].resetsAt)));
      assert.deepStrictEqual(claude.models, ["opus", "custom-model"]);
      const codex = harnesses.find((h) => h.id === "codex-cli")!;
      assert.strictEqual("usage" in codex, false);
    });

    test("marks usage stale when the snapshot has aged out", async () => {
      await writeSnapshot(Date.now() - 10_000, 1_000);
      const { harnesses } = await listHarnesses();
      const claude = harnesses.find((h) => h.id === "claude-cli")!;
      assert.strictEqual(claude.usage.stale, true);
    });

    test("leaves usage out when no snapshot file exists", async () => {
      const { harnesses } = await listHarnesses();
      for (const harness of harnesses) {
        assert.strictEqual("usage" in harness, false);
      }
    });

    test("leaves usage out when usageTracking is disabled", async () => {
      // The bundled server has its own settings singleton, so run it as the
      // one-shot CLI against a temp HOME whose user settings disable tracking.
      await writeSnapshot(Date.now(), 3_600_000);
      await setup();
      // The spawned server checks this state home's project metadata.
      await new ProjectStateRegistry().initialize(workspaceRoot);
      const run = await createRun("list-usage-off", "2026-01-01T00-00-00-000Z");
      await writeCapabilities();
      const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-mcp-hm-"));
      try {
        await fs.mkdir(path.join(home, ".ctrlyoke"), { recursive: true });
        await fs.writeFile(
          path.join(home, ".ctrlyoke", "settings.json"),
          JSON.stringify({ usageTracking: { enabled: false } }),
          "utf8"
        );
        const result = spawnSync(
          "node",
          [
            path.resolve(__dirname, "../../mcp-server.js"),
            "--tool",
            "list_harnesses",
            "--args",
            "{}",
            "--workspace",
            workspaceRoot,
            "--working-file",
            run.runFilePath,
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              HOME: home,
              USERPROFILE: home,
              CTRLYOKE_HOME: stateHome,
            },
          }
        );
        assert.strictEqual(result.status, 0, result.stderr);
        const parsed = JSON.parse(result.stdout) as {
          harnesses: Array<Record<string, unknown>>;
        };
        const { harnesses } = parsed;
        assert.strictEqual("usageWarningPercentUsed" in parsed, false);
        assert.strictEqual(harnesses.length, 2);
        for (const harness of harnesses) {
          assert.strictEqual("usage" in harness, false);
        }
        assert.ok("modelFamilies" in harnesses[0]);
      } finally {
        await fs.rm(home, { recursive: true, force: true });
      }
    });

    test("maps models to families and omits the map when empty", async () => {
      const { harnesses } = await listHarnesses();
      const claude = harnesses.find((h) => h.id === "claude-cli")!;
      assert.deepStrictEqual(claude.modelFamilies, { opus: "claude-opus" });
      const codex = harnesses.find((h) => h.id === "codex-cli")!;
      assert.strictEqual("modelFamilies" in codex, false);
    });
  });

  test("reports flattened mixed topology and relocation in the append response", async () => {
    const server = await setup();
    const run = await createRun("mixed-append", "2026-01-01T00-00-00-000Z", {
      stepCount: 4,
      currentIndex: -1,
      executionState: EXECUTION_STATES.RUNNING,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.parallelGroups = [
      { id: "existing-a", startIndex: 0, endIndex: 1, failFast: true },
      { id: "existing-b", startIndex: 2, endIndex: 3, failFast: true },
    ];
    // Pending steps: the run is live and its head has not reached them, so the
    // numeric insert is relocated past the group rather than refused as a
    // splice into the completed prefix.
    workingFile.steps = workingFile.steps?.map((step) => ({
      prompt: (step as { prompt: string }).prompt,
    })) as WorkflowStep[];
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: 1,
        steps: [
          { prompt: "flat-before" },
          {
            parallel: [{ prompt: "group-first" }, { prompt: "group-second" }],
            failFast: false,
          },
          { prompt: "flat-after" },
        ],
      })
    );
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.destination, "queue");
    assert.strictEqual(result.queueItemsAdded, 3);
    assert.strictEqual(result.stepsAdded, 4);
    assert.strictEqual(result.newQueueSize, 8);
    assert.strictEqual(result.insertIndex, 2);
    assert.strictEqual(result.insertedEndIndex, 5);
    assert.deepStrictEqual(result.placement, {
      requestedIndex: 1,
      insertedIndex: 2,
      relocation: {
        kind: "afterParallelGroup",
        groupId: "existing-a",
      },
    });
    assert.deepStrictEqual(
      result.parallelGroupsAdded.map(
        (group: {
          startIndex: number;
          endIndex: number;
          failFast: boolean;
        }) => ({
          startIndex: group.startIndex,
          endIndex: group.endIndex,
          failFast: group.failFast,
        })
      ),
      [{ startIndex: 3, endIndex: 4, failFast: false }]
    );
    assert.deepStrictEqual(
      persisted.steps?.map((step) => (step as { prompt: string }).prompt),
      [
        "prompt-mixed-append",
        "prompt-mixed-append-1",
        "flat-before",
        "group-first",
        "group-second",
        "flat-after",
        "prompt-mixed-append-2",
        "prompt-mixed-append-3",
      ]
    );
    assert.deepStrictEqual(
      persisted.parallelGroups?.map(
        ({ id, startIndex, endIndex, failFast }) => ({
          id,
          startIndex,
          endIndex,
          failFast,
        })
      ),
      [
        { id: "existing-a", startIndex: 0, endIndex: 1, failFast: true },
        {
          id: result.parallelGroupsAdded[0].id,
          startIndex: 3,
          endIndex: 4,
          failFast: false,
        },
        { id: "existing-b", startIndex: 6, endIndex: 7, failFast: true },
      ]
    );
  });

  test("rejects invalid parallel container shapes without changing the definition", async () => {
    const server = await setup();
    const run = await createRun(
      "invalid-container",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const before = await fs.readFile(run.runFilePath, "utf8");

    await assert.rejects(
      () =>
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ parallel: [{ prompt: "only member" }] }],
        }),
      /append_step\.steps\[0\] must be object or object/
    );
    await assert.rejects(
      () =>
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              parallel: [
                {
                  parallel: [{ prompt: "nested-a" }, { prompt: "nested-b" }],
                },
                { prompt: "flat" },
              ],
            },
          ],
        }),
      /append_step\.steps\[0\] must be object or object/
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
  });

  test("appends to its own run through the continuation transaction", async () => {
    const server = await setup();
    const run = await createRun("append", "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool("append_step", {
        position: "end",
        steps: [{ prompt: "new tail" }],
      })
    );
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;

    assert.strictEqual(result.workflowKey, run.workflowKey);
    assert.strictEqual(result.runRef, run.runRef);
    assert.strictEqual(result.workingFile, run.runFilePath);
    assert.strictEqual(result.runDirectory, path.dirname(run.runFilePath));
    assert.strictEqual(path.isAbsolute(result.workingFile), true);
    assert.strictEqual(path.isAbsolute(result.runDirectory), true);
    assert.strictEqual(result.workingFile.startsWith(".."), false);
    assert.strictEqual(result.runDirectory.startsWith(".."), false);
    assert.strictEqual(result.definitionRevision, 5);
    // The descriptor is untouched by an ordinary append: it stays at the
    // fixture's starting revision rather than bumping alongside content.
    assert.strictEqual(result.descriptorRevision, 3);
    assert.strictEqual(persisted.steps?.length, 2);
    assert.strictEqual(
      executionRuntime(persisted.steps?.[0])?.sessionId,
      "session-append"
    );
    assert.ok(persisted.steps?.[1]._runtime?.stepId);
  });

  test("appends preset scripts atomically in flat and parallel queues", async () => {
    const server = await setup();
    const run = await createRun(
      "append-preset-scripts",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    const working = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    working.conditions = {
      check: {
        usedAs: "any",
        script: "echo $VALUE",
        params: ["VALUE"],
        onFail: "stopWorkflow",
      },
      end: { usedAs: "endCondition", script: "echo end" },
    };
    await writeJoinedRunFileFixture(run.runFilePath, working);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const script = {
      type: "script",
      use: "check",
      params: { VALUE: "{{var}}" },
      name: "Check",
    };
    for (const bad of [
      { type: "script", use: "missing" },
      { type: "script", use: "end" },
      { type: "script", use: "check" },
      ...[
        "script",
        "env",
        "secrets",
        "errorBehavior",
        "executionMode",
        "worktree",
      ].map((key) => ({ ...script, [key]: "bad" })),
    ]) {
      const before = await fs.readFile(run.runFilePath, "utf8");
      await assert.rejects(
        server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt: "first" }, bad],
        })
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    }
    for (const name of ["missing", "end"]) {
      await assert.rejects(
        server.invokeTool("append_step", {
          position: "end",
          steps: [{ type: "script", use: name }],
        }),
        /Available script presets: check \(params: VALUE\).*workflow_status/
      );
    }
    await server.invokeTool("append_step", {
      position: "end",
      steps: [script],
    });
    await server.invokeTool("append_step", {
      position: "end",
      steps: [
        { prompt: "before" },
        script,
        { prompt: "after" },
        { parallel: [script, { prompt: "parallel" }] },
      ],
    });
    const saved = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const scripts = saved.steps!.filter(
      (step) => "type" in step && step.type === STEP_TYPES.SCRIPT
    );
    assert.strictEqual(scripts.length, 3);
    for (const step of scripts) {
      assert.ok("script" in step);
      assert.strictEqual(step.script, "echo $VALUE");
      assert.deepStrictEqual(step.env, { VALUE: "{{var}}" });
      assert.deepStrictEqual(step.mcpLiteralEnvKeys, ["VALUE"]);
      assert.ok(!("use" in step));
      assert.ok(!("executionMode" in step));
    }
    await assert.rejects(
      server.invokeTool("edit_step", {
        index: 0,
        updates: { script: "echo bad" },
      })
    );
  });

  test("rejects script-marker prompts in append_step", async () => {
    const server = await setup();
    const run = await createRun(
      "append-script-marker",
      "2026-01-01T00-00-00-000Z",
      {
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const before = await fs.readFile(run.runFilePath, "utf8");

    await assert.rejects(
      () =>
        server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt: "(script) npm run build" }],
        }),
      /Script steps cannot be appended through MCP/u
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
  });

  test("rejects script-marker prompts in edit_step", async () => {
    const server = await setup();
    const run = await createRun(
      "edit-script-marker",
      "2026-01-01T00-00-00-000Z",
      {
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () =>
        server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
          index: 0,
          updates: { prompt: "(script) npm run build" },
        }),
      /Script steps cannot be edited through MCP/u
    );
  });

  test("workflow maxSteps rejects an MCP append even when the global limit is unlimited", async () => {
    const server = await setup();
    process.env.CTRLYOKE_MAX_STEPS = "-1";
    const run = await createRun(
      "workflow-step-cap",
      "2026-01-01T00-00-00-000Z",
      { maxSteps: 1, executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const before = await fs.readFile(run.runFilePath, "utf8");

    await assert.rejects(
      () =>
        server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt: "over cap" }],
        }),
      /Step limit reached: this run has 1\/1 steps \(workflow maxSteps: 1\)\. Do not retry; finish without appending\./
    );
    assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
  });

  test("workflow maxSteps=-1 overrides the global MCP cap and status", async () => {
    const server = await setup();
    process.env.CTRLYOKE_MAX_STEPS = "1";
    const run = await createRun(
      "workflow-unlimited-step-cap",
      "2026-01-01T00-00-00-000Z",
      { maxSteps: -1, executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool("append_step", {
        position: "end",
        steps: [{ prompt: "past global cap" }],
      })
    );
    const status = responseJson(await server.invokeTool("workflow_status", {}));
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;

    assert.strictEqual(result.stepsAdded, 1);
    assert.strictEqual(persisted.steps?.length, 2);
    assert.strictEqual(status.metadata.maxSteps, -1);
    assert.strictEqual(status.metadata.remainingSteps, -1);
  });

  test("workflow_status resolves a templated maxSteps cap", async () => {
    const server = await setup();
    const run = await createRun(
      "templated-status-cap",
      "2026-01-01T00-00-00-000Z",
      {
        stepCount: 2,
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.maxSteps = "{{cap}}" as unknown as number;
    workingFile.vars = { cap: "5" };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(status.metadata.maxSteps, 5);
    assert.strictEqual(status.metadata.remainingSteps, 3);
  });

  test("includes a persisted guardrail stop reason in workflow_status", async () => {
    const server = await setup();
    const run = await createRun(
      "guardrail-status",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.ERROR }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const stopReason = {
      code: "workflow-time-limit" as const,
      threshold: 600,
      observed: 601,
      unit: "seconds" as const,
      message:
        "Workflow stopped - Maximum execution time reached (601s / 600s).",
    };
    workingFile._runtime!.stopReason = stopReason;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(status.metadata.stopReason, stopReason);
  });

  test("includes the pause reason in workflow_status only while one is set", async () => {
    const server = await setup();
    const run = await createRun(
      "pause-reason-status",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.PAUSED }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const before = responseJson(await server.invokeTool("workflow_status", {}));
    assert.ok(!("pauseReason" in before.metadata));

    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    const pauseReason = {
      code: "usage-guard" as const,
      harnessId: "claude-cli",
      windowLabel: "5 hour",
      percentUsed: 93,
      threshold: 90,
      resetAt: 1_000,
      resumeAt: 61_000,
      message: "Paused: claude-cli 5 hour window is 93% used",
    };
    workingFile._runtime!.pauseReason = pauseReason;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(status.metadata.pauseReason, pauseReason);
  });

  test("reports unapproved secret grants in appended steps", async () => {
    const server = await setup();
    const run = await createRun(
      "unapproved-grant",
      "2026-01-01T00-00-00-000Z",
      { executionState: EXECUTION_STATES.RUNNING }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const flagged = responseJson(
      await server.invokeTool("append_step", {
        position: "end",
        steps: [
          { prompt: "Check !MCP_APPEND_UNAPPROVED_TEST_SECRET handling" },
        ],
      })
    );
    const clean = responseJson(
      await server.invokeTool("append_step", {
        position: "end",
        steps: [
          {
            prompt:
              "Quote `!MCP_APPEND_INLINE_TEST_SECRET` and\n```\n!MCP_APPEND_FENCED_TEST_SECRET\n```",
          },
        ],
      })
    );

    assert.deepStrictEqual(flagged.unapprovedSecretGrants, [
      "MCP_APPEND_UNAPPROVED_TEST_SECRET",
    ]);
    assert.match(flagged.warning, /MCP_APPEND_UNAPPROVED_TEST_SECRET/u);
    assert.strictEqual("unapprovedSecretGrants" in clean, false);
    assert.strictEqual("warning" in clean, false);
  });

  test("accepts an append whose prompt matches a completed step", async () => {
    const server = await setup();
    const run = await createRun(
      "repeat-completed",
      "2026-01-01T00-00-00-000Z",
      {
        prompt: "repeat this gate",
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool("append_step", {
        position: "end",
        steps: [{ prompt: "repeat this gate" }],
      })
    );
    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;

    assert.strictEqual(result.stepsAdded, 1);
    assert.strictEqual("stepsRejected" in result, false);
    assert.strictEqual(persisted.steps?.length, 2);
    assert.strictEqual(
      (persisted.steps?.[1] as { prompt: string }).prompt,
      "repeat this gate"
    );
  });

  test("cannot append to any run but its own", async () => {
    const server = await setup();
    const own = await createRun("own", "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    const other = await createRun("other-run", "2026-01-02T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = own.runFilePath;

    // A supplied address is not an alternate target — it is ignored outright,
    // so a workflow cannot queue work into a sibling run by guessing its ref.
    const result = responseJson(
      await server.invokeTool("append_step", {
        workflowKey: other.workflowKey,
        runRef: other.runRef,
        position: "end",
        steps: [{ prompt: "cross-run attempt" }],
      })
    );
    assert.strictEqual(result.workflowKey, own.workflowKey);
    assert.strictEqual(result.runRef, own.runRef);

    const ownFile = JSON.parse(
      await fs.readFile(own.runFilePath, "utf8")
    ) as WorkingFile;
    const otherFile = JSON.parse(
      await fs.readFile(other.runFilePath, "utf8")
    ) as WorkingFile;
    assert.strictEqual(ownFile.steps?.length, 2);
    assert.strictEqual(otherFile.steps?.length, 1);
  });

  test("permits an MCP tail append only for its exact active execution target", async () => {
    const server = await setup();
    const run = await createRun("active-append", "2026-01-01T00-00-00-000Z");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile._runtime = {
      ...workingFile._runtime,
      currentIndex: workingFile._runtime?.currentIndex ?? 0,
      executionState: EXECUTION_STATES.RUNNING,
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    await WorkflowLockManager.acquireLock(workspaceRoot, run.workflowKey, {
      schemaVersion: 2,
      workflowKey: run.workflowKey,
      runRef: run.runRef,
      runner: RUNNER_IDS.CLI,
      pid: process.pid,
      ownerToken: "mcp-active-append-owner",
      hostInstanceId: "mcp-host",
      executionInstanceId: "mcp-execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
    try {
      const result = responseJson(
        await server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt: "active tail" }],
        })
      );
      assert.strictEqual(result.stepsAdded, 1);
      assert.strictEqual(result.definitionRevision, 5);
    } finally {
      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        run.workflowKey,
        "mcp-active-append-owner"
      );
    }
  });

  test("rejects an appended parallel sibling reference without writing the run", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("sibling-append");
    const before = await fs.readFile(run.runFilePath, "utf8");
    try {
      await assert.rejects(
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              parallel: [
                { prompt: "member-a" },
                { prompt: "member-b", resumeSession: true, sessionId: 5 },
              ],
            },
          ],
        }),
        /Numeric sessionId reference 5 cannot target a sibling in parallel group \(steps 5, 6\)/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);

      const valid = responseJson(
        await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [
            {
              parallel: [
                { prompt: "valid-a" },
                { prompt: "valid-b", resumeSession: true, sessionId: 1 },
              ],
            },
          ],
        })
      );
      assert.strictEqual(valid.stepsAdded, 2);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("inserts a 'next' step after the running step without displacing completed work", async () => {
    const server = await setup();
    const run = await createRun("next-append", "2026-01-01T00-00-00-000Z");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    // step 0 completed, step 1 running, step 2 still pending
    workingFile.steps = [
      workingFile.steps![0],
      { prompt: "running", _runtime: { startedAt: 3 } },
      { prompt: "pending" },
    ];
    workingFile._runtime = {
      currentIndex: 1,
      executionState: EXECUTION_STATES.RUNNING,
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    await WorkflowLockManager.acquireLock(workspaceRoot, run.workflowKey, {
      schemaVersion: 2,
      workflowKey: run.workflowKey,
      runRef: run.runRef,
      runner: RUNNER_IDS.CLI,
      pid: process.pid,
      ownerToken: "mcp-next-append-owner",
      hostInstanceId: "mcp-host",
      executionInstanceId: "mcp-execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
    try {
      const result = responseJson(
        await server.invokeTool("append_step", {
          position: "next",
          steps: [{ prompt: "steered" }],
        })
      );
      assert.strictEqual(result.insertIndex, 2);
      assert.strictEqual(result.newQueueSize, 4);

      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(
        persisted.steps?.map((step) => (step as { prompt: string }).prompt),
        ["prompt-next-append", "running", "steered", "pending"]
      );
      // The executed prefix keeps its index and its session/runtime metadata.
      const { _runtime: persistedRuntime, ...persistedDefinition } =
        persisted.steps![0];
      const { stepId: _stepId, ...persistedExecutionRuntime } =
        persistedRuntime!;
      assert.deepStrictEqual(
        { ...persistedDefinition, _runtime: persistedExecutionRuntime },
        workingFile.steps![0]
      );
      assert.ok(_stepId);
      assert.ok(persisted.steps?.[2]._runtime?.stepId);
    } finally {
      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        run.workflowKey,
        "mcp-next-append-owner"
      );
    }
  });

  test("promotes a running sequential step and returns the live-join shape", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("live-promote");
    try {
      const result = responseJson(
        await server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "parallelWithCurrent",
          steps: [{ prompt: "join-a" }, { prompt: "join-b" }],
        })
      );
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;

      assert.strictEqual(result.destination, "activeParallelGroup");
      assert.strictEqual(result.queueItemsAdded, 2);
      assert.strictEqual(result.stepsAdded, 2);
      assert.strictEqual(result.insertIndex, 2);
      assert.strictEqual(result.insertedEndIndex, 3);
      assert.deepStrictEqual(result.placement, {
        requestedIndex: 2,
        insertedIndex: 2,
      });
      assert.strictEqual(result.joinedParallelGroup.promoted, true);
      assert.deepStrictEqual(result.joinedParallelGroup, {
        id: result.parallelGroupsAdded[0].id,
        startIndex: 1,
        endIndex: 3,
        promoted: true,
      });
      assert.deepStrictEqual(
        result.parallelGroupsAdded.map(
          ({
            id,
            startIndex,
            endIndex,
            failFast,
          }: NonNullable<WorkingFile["parallelGroups"]>[number]) => ({
            id,
            startIndex,
            endIndex,
            failFast,
          })
        ),
        [
          {
            id: result.joinedParallelGroup.id,
            startIndex: 1,
            endIndex: 3,
            failFast: false,
          },
        ]
      );
      assert.deepStrictEqual(
        persisted.steps?.map((step) => (step as { prompt: string }).prompt),
        ["completed", "in flight", "join-a", "join-b", "pending-a", "pending-b"]
      );
      assert.deepStrictEqual(persisted._runtime?.activeParallelGroup, {
        groupId: result.joinedParallelGroup.id,
        admission: "accepting",
      });
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("extends an active group once, preserves failFast, and accepts saturation", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("live-group");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.parallelGroups = [
      { id: "active-group", startIndex: 1, endIndex: 2, failFast: true },
    ];
    workingFile._runtime = {
      ...workingFile._runtime,
      currentIndex: workingFile._runtime?.currentIndex ?? 0,
      executionState:
        workingFile._runtime?.executionState ?? EXECUTION_STATES.RUNNING,
      activeParallelGroup: {
        groupId: "active-group",
        admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
      },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    try {
      const result = responseJson(
        await invokeAppendHandler(server, {
          position: "parallelWithCurrent",
          steps: [{ prompt: "late-a" }, { prompt: "late-b" }],
        })
      );
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;

      assert.strictEqual(result.destination, "activeParallelGroup");
      assert.strictEqual(result.joinedParallelGroup.id, "active-group");
      assert.strictEqual(result.joinedParallelGroup.startIndex, 1);
      assert.strictEqual(result.joinedParallelGroup.endIndex, 4);
      assert.strictEqual(result.joinedParallelGroup.promoted, false);
      assert.deepStrictEqual(result.parallelGroupsAdded, []);
      assert.strictEqual(result.insertIndex, 3);
      assert.strictEqual(result.insertedEndIndex, 4);
      assert.deepStrictEqual(persisted.parallelGroups, [
        { id: "active-group", startIndex: 1, endIndex: 4, failFast: true },
      ]);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("rejects joining a live group with a reference to an existing member", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("sibling-live-join");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.parallelGroups = [
      {
        id: "active-sibling-group",
        startIndex: 1,
        endIndex: 2,
        failFast: true,
      },
    ];
    workingFile._runtime = {
      ...workingFile._runtime,
      currentIndex: workingFile._runtime?.currentIndex ?? 1,
      executionState:
        workingFile._runtime?.executionState ?? EXECUTION_STATES.RUNNING,
      activeParallelGroup: {
        groupId: "active-sibling-group",
        admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
      },
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    const before = await fs.readFile(run.runFilePath, "utf8");
    try {
      await assert.rejects(
        invokeAppendHandler(server, {
          position: "parallelWithCurrent",
          steps: [
            { prompt: "joined member", resumeSession: true, sessionId: 3 },
          ],
        }),
        /Numeric sessionId reference 3 cannot target a sibling in parallel group \(steps 2, 3, 4\)/
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("rejects every live-join availability edge without falling back", async () => {
    const server = await setup();
    async function rejectJoin(
      run: RunFixture,
      expected: RegExp,
      ownerToken?: string,
      directHandler = false
    ): Promise<void> {
      process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
      const before = await fs.readFile(run.runFilePath, "utf8");
      const args: McpAppendStepArguments = {
        position: "parallelWithCurrent",
        steps: [{ prompt: "must not be queued" }],
      };
      await assert.rejects(
        directHandler
          ? invokeAppendHandler(server, args)
          : server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, args),
        expected
      );
      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
      if (ownerToken) {
        await releaseActiveRun(run, ownerToken);
      }
    }

    // Live, but with its head past the last step: the run still accepts
    // mutations, and the join is refused for the reason under test rather than
    // for the run having settled.
    await rejectJoin(
      await createRun("live-no-running", "2026-01-01T00-00-00-000Z", {
        executionState: EXECUTION_STATES.RUNNING,
      }),
      /running queue step|No queue step is currently running/i
    );

    const finalRun = await createRun("live-final", "2026-01-02T00-00-00-000Z");
    let finalFile = JSON.parse(
      await fs.readFile(finalRun.runFilePath, "utf8")
    ) as WorkingFile;
    finalFile._runtime = {
      ...finalFile._runtime,
      currentIndex: 0,
      executionState: EXECUTION_STATES.RUNNING,
      finalStep: {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
        loopCount: 0,
        startedAt: 3,
      },
    };
    await writeJoinedRunFileFixture(finalRun.runFilePath, finalFile);
    await rejectJoin(finalRun, /final step/i);

    for (const [suffix, state] of [
      ["pausing", EXECUTION_STATES.PAUSING],
      ["cancelling", EXECUTION_STATES.CANCELLING],
      ["stopped", EXECUTION_STATES.STOPPED],
      ["terminal", EXECUTION_STATES.COMPLETED],
    ] as const) {
      const { run, ownerToken } = await prepareActiveRun(`live-${suffix}`);
      const file = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      file._runtime = {
        ...file._runtime,
        currentIndex: file._runtime?.currentIndex ?? 0,
        executionState: state,
      };
      await writeJoinedRunFileFixture(run.runFilePath, file);
      await rejectJoin(run, /state|executing|running/i, ownerToken);
    }

    const { run: closingRun, ownerToken: closingOwner } =
      await prepareActiveRun("live-closing");
    const closingFile = JSON.parse(
      await fs.readFile(closingRun.runFilePath, "utf8")
    ) as WorkingFile;
    closingFile.parallelGroups = [
      { id: "closing-group", startIndex: 1, endIndex: 2, failFast: true },
    ];
    closingFile._runtime = {
      ...closingFile._runtime,
      currentIndex: closingFile._runtime?.currentIndex ?? 0,
      executionState:
        closingFile._runtime?.executionState ?? EXECUTION_STATES.RUNNING,
      activeParallelGroup: {
        groupId: "closing-group",
        admission: PARALLEL_GROUP_ADMISSION.CLOSING,
      },
    };
    await fs.writeFile(
      closingRun.runFilePath,
      JSON.stringify(closingFile),
      "utf8"
    );
    await rejectJoin(closingRun, /accepting/i, closingOwner, true);

    const { run: widthRun, ownerToken: widthOwner } =
      await prepareActiveRun("live-width-one");
    process.env.CTRLYOKE_MAX_PARALLEL_STEPS = "1";
    await rejectJoin(widthRun, /queue\.maxParallelSteps/i, widthOwner);
    delete process.env.CTRLYOKE_MAX_PARALLEL_STEPS;

    const { run: containerRun, ownerToken: containerOwner } =
      await prepareActiveRun("live-container");
    process.env.CTRLYOKE_WORKING_FILE = containerRun.runFilePath;
    const beforeContainer = await fs.readFile(containerRun.runFilePath, "utf8");
    await assert.rejects(
      invokeAppendHandler(server, {
        position: "parallelWithCurrent",
        steps: [{ parallel: [{ prompt: "nested-a" }, { prompt: "nested-b" }] }],
      }),
      /flat steps only/i
    );
    assert.strictEqual(
      await fs.readFile(containerRun.runFilePath, "utf8"),
      beforeContainer
    );
    await releaseActiveRun(containerRun, containerOwner);

    const { run: invalidRun, ownerToken: invalidOwner } =
      await prepareActiveRun("live-invalid-member");
    await fs.mkdir(path.join(workspaceRoot, ".ctrlyoke"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceRoot, ".ctrlyoke", "capabilities.json"),
      JSON.stringify({
        harnesses: [
          {
            id: "claude-cli",
            available: true,
            models: [{ value: "valid-model" }],
          },
        ],
      }),
      "utf8"
    );
    process.env.CTRLYOKE_WORKING_FILE = invalidRun.runFilePath;
    const beforeInvalid = await fs.readFile(invalidRun.runFilePath, "utf8");
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "parallelWithCurrent",
        steps: [
          {
            prompt: "invalid model",
            harness: "claude-cli",
            model: "bad-model",
          },
        ],
      }),
      /Invalid model/i
    );
    await assert.rejects(
      server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
        position: "parallelWithCurrent",
        steps: [{ prompt: "invalid harness", harness: "not-installed" }],
      }),
      /Invalid harness/i
    );
    assert.strictEqual(
      await fs.readFile(invalidRun.runFilePath, "utf8"),
      beforeInvalid
    );
    await releaseActiveRun(invalidRun, invalidOwner);
  });

  test("includes numeric group relocation in the append response", async () => {
    const server = await setup();
    const run = await createRun("group-append", "2026-01-01T00-00-00-000Z", {
      stepCount: 2,
      currentIndex: 0,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.parallelGroups = [
      { id: "mcp-authored-group", startIndex: 0, endIndex: 1, failFast: true },
    ];
    // A live run whose head has not reached the authored group yet, so the
    // numeric insert is relocated rather than blocked: unattached to any
    // executor, so the Phase 8 caller-level group mutation ban remains
    // exercised by the live-run tests above.
    workingFile.steps = [
      { prompt: "authored-a" },
      { prompt: "authored-b", _runtime: { startedAt: 2 } },
    ] as WorkflowStep[];
    workingFile._runtime = {
      ...workingFile._runtime,
      currentIndex: -1,
      executionState: EXECUTION_STATES.RUNNING,
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool("append_step", {
        position: 1,
        steps: [{ prompt: "after authored group" }],
      })
    );

    assert.deepStrictEqual(result.placement, {
      requestedIndex: 1,
      insertedIndex: 2,
      relocation: {
        kind: "afterParallelGroup",
        groupId: "mcp-authored-group",
      },
    });
  });

  test("clamps a 'next' insert past every completed step when the head lags", async () => {
    const server = await setup();
    const run = await createRun("next-clamp", "2026-01-01T00-00-00-000Z");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    // A stale/lagging currentIndex must never let an insert land inside the
    // completed prefix, where it would re-index recorded timeline attempts.
    workingFile.steps = [
      workingFile.steps![0],
      { prompt: "also completed", _runtime: { startedAt: 3, completedAt: 4 } },
      { prompt: "pending" },
    ];
    workingFile._runtime = {
      currentIndex: 0,
      executionState: EXECUTION_STATES.PAUSED,
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const result = responseJson(
      await server.invokeTool("append_step", {
        position: "next",
        steps: [{ prompt: "steered" }],
      })
    );
    assert.strictEqual(result.insertIndex, 2);

    const persisted = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    assert.deepStrictEqual(
      persisted.steps?.map((step) => (step as { prompt: string }).prompt),
      ["prompt-next-clamp", "also completed", "steered", "pending"]
    );
  });

  // Pause lets the current step finish, so a step that queues follow-up work
  // (an orchestrator or final step) must still be able to; Stop must not.
  for (const [state, accepted] of [
    [EXECUTION_STATES.PAUSING, true],
    [EXECUTION_STATES.CANCELLING, false],
  ] as const) {
    test(`${accepted ? "accepts" : "rejects"} an append from the executing step while the run is ${state}`, async () => {
      const server = await setup();
      const { run, ownerToken } = await prepareActiveRun(`append-${state}`);
      try {
        const file = JSON.parse(
          await fs.readFile(run.runFilePath, "utf8")
        ) as WorkingFile;
        file._runtime = { ...file._runtime!, executionState: state };
        await writeJoinedRunFileFixture(run.runFilePath, file);

        const append = server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt: "follow-up" }],
        });
        if (!accepted) {
          await assert.rejects(append, (error: Error) => {
            assert.match(error.message, new RegExp(state));
            assert.doesNotMatch(error.message, /Another run/);
            return true;
          });
          return;
        }
        assert.strictEqual(responseJson(await append).success, true);
        const persisted = JSON.parse(
          await fs.readFile(run.runFilePath, "utf8")
        ) as WorkingFile;
        assert.deepStrictEqual(
          persisted.steps?.map((step) => (step as { prompt: string }).prompt),
          ["completed", "in flight", "pending-a", "pending-b", "follow-up"]
        );
        assert.strictEqual(
          persisted._runtime?.executionState,
          EXECUTION_STATES.PAUSING
        );
      } finally {
        await releaseActiveRun(run, ownerToken);
      }
    });
  }

  // A worktree run keeps its runner lock while paused. No step is in flight,
  // so every queue change is accepted and takes effect on Resume, exactly as
  // for a paused run without a lock.
  test("accepts queue changes on a paused run that still holds its runner lock", async () => {
    const server = await setup();
    const { run, ownerToken } = await prepareActiveRun("paused-locked");
    try {
      const file = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      file.steps = [
        { prompt: "completed", _runtime: { completedAt: 2 } },
        {
          prompt: "also completed",
          _runtime: { startedAt: 3, completedAt: 4 },
        },
        { prompt: "pending-a" },
        { prompt: "pending-b" },
      ] as WorkflowStep[];
      file._runtime = {
        ...file._runtime!,
        currentIndex: 2,
        executionState: EXECUTION_STATES.PAUSED,
      };
      await writeJoinedRunFileFixture(run.runFilePath, file);

      for (const [toolName, args] of [
        [
          MCP_APPEND_STEP_TOOL_NAME,
          { position: "end", steps: [{ prompt: "appended" }] },
        ],
        [
          MCP_EDIT_STEP_TOOL_NAME,
          { index: 2, updates: { prompt: "pending-a (edited)" } },
        ],
        [MCP_REMOVE_STEP_TOOL_NAME, { index: 4 }],
        [MCP_REORDER_STEPS_TOOL_NAME, { indices: [3, 2] }],
      ] as const) {
        assert.strictEqual(
          responseJson(await server.invokeTool(toolName, args)).success,
          true,
          toolName
        );
      }
      const persisted = JSON.parse(
        await fs.readFile(run.runFilePath, "utf8")
      ) as WorkingFile;
      assert.deepStrictEqual(
        persisted.steps?.map((step) => (step as { prompt: string }).prompt),
        ["completed", "also completed", "pending-b", "pending-a (edited)"]
      );
      assert.strictEqual(
        persisted._runtime?.executionState,
        EXECUTION_STATES.PAUSED
      );
    } finally {
      await releaseActiveRun(run, ownerToken);
    }
  });

  test("rejects an append while another run in the lineage holds the lock", async () => {
    const server = await setup();
    const run = await createRun("busy", "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    const sibling = `run-2026-01-02T00-00-00-000Z` as RunRef;
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    await WorkflowLockManager.acquireLock(workspaceRoot, run.workflowKey, {
      schemaVersion: 2,
      workflowKey: run.workflowKey,
      runRef: sibling,
      runner: RUNNER_IDS.CLI,
      pid: process.pid,
      ownerToken: "mcp-test-owner",
      hostInstanceId: "mcp-host",
      executionInstanceId: "mcp-execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
    await assert.rejects(
      () =>
        server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt: "blocked" }],
        }),
      /Another run in this workflow lineage is executing/
    );
    await WorkflowLockManager.releaseLock(
      workspaceRoot,
      run.workflowKey,
      "mcp-test-owner"
    );

    // Serialized through the server's operation queue, so an agent that adds
    // work twice gets both appends rather than a spurious revision conflict.
    // Which of the two reaches the queue first is deliberately not asserted:
    // `invokeTool` awaits `resolveCallingContext` before it enqueues, so two
    // concurrently issued calls race to that boundary — and MCP gives an
    // in-flight request no ordering guarantee either. Both landing is the
    // contract; the order they land in is not.
    const results = await Promise.all(
      ["first", "second"].map((prompt) =>
        server.invokeTool("append_step", {
          position: "end",
          steps: [{ prompt }],
        })
      )
    );
    assert.deepStrictEqual(
      results.map((result) => responseJson(result).newQueueSize).sort(),
      [2, 3]
    );
  });

  // A harness TUI outlives the run that launched it and keeps this server
  // attached, so a person typing into a finished workflow's TUI reaches the
  // mutation tools. Writing to a settled run's file and reporting success told
  // the agent it had queued work that would never execute.
  for (const settled of [
    EXECUTION_STATES.COMPLETED,
    EXECUTION_STATES.ERROR,
    EXECUTION_STATES.STOPPED,
    EXECUTION_STATES.IDLE,
  ] as const) {
    test(`refuses every queue mutation once the run is ${settled}`, async () => {
      const server = await setup();
      const run = await createRun(
        `settled-${settled}`,
        "2026-01-01T00-00-00-000Z",
        { stepCount: 2, executionState: settled }
      );
      process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
      const before = await fs.readFile(run.runFilePath, "utf8");

      const invocations: Array<[string, Record<string, unknown>]> = [
        [
          MCP_APPEND_STEP_TOOL_NAME,
          { position: "end", steps: [{ prompt: "too late" }] },
        ],
        [
          MCP_EDIT_STEP_TOOL_NAME,
          { index: 1, updates: { prompt: "too late" } },
        ],
        [MCP_REMOVE_STEP_TOOL_NAME, { index: 1 }],
        [MCP_REORDER_STEPS_TOOL_NAME, { indices: [1, 0] }],
      ];

      for (const [toolName, args] of invocations) {
        await assert.rejects(
          () => server.invokeTool(toolName, args),
          (error: Error) => {
            assert.ok(
              error.message.startsWith(MCP_MUTATION_REFUSAL_PREFIX),
              "a mutation refusal carries the prefix the executing host recognizes"
            );
            assert.strictEqual(
              parseMcpMutationRefusal(error.message)?.tool,
              toolName
            );
            assert.match(error.message, /no longer executing/);
            // The state it refused on, so the caller can tell "finished" from
            // "never started" rather than retrying blind.
            assert.match(error.message, new RegExp(`state: ${settled}`));
            assert.match(error.message, /nothing was changed/);
            return true;
          },
          `${toolName} must refuse a ${settled} run`
        );
      }

      assert.strictEqual(await fs.readFile(run.runFilePath, "utf8"), before);
    });
  }

  test("still reports status and output for a settled run", async () => {
    const server = await setup();
    const run = await createRun("settled-reads", "2026-01-01T00-00-00-000Z", {
      responseText: "the finished answer",
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    // Refusing mutations must not cost the caller its own history: reading a
    // finished run is exactly what a follow-up step needs.
    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.strictEqual(
      status.metadata.executionState,
      EXECUTION_STATES.COMPLETED
    );
    const output = responseJson(
      await server.invokeTool(MCP_READ_OUTPUT_TOOL_NAME, {})
    );
    assert.strictEqual(output.outputs[0].responseText, "the finished answer");
  });

  test("reports started parallel group members as running", async () => {
    const server = await setup();
    const run = await createRun("parallel-status", "2026-01-01T00-00-00-000Z", {
      stepCount: 3,
      currentIndex: 0,
      parallelGroups: [
        { id: "status-group", startIndex: 0, endIndex: 2, failFast: true },
      ],
      executionState: EXECUTION_STATES.RUNNING,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = workingFile.steps!.map((step) => ({
      ...step,
      _runtime: { startedAt: 1 },
    }));
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.deepStrictEqual(
      status.steps.map((step: { status: string }) => step.status),
      [STEP_STATUS.RUNNING, STEP_STATUS.RUNNING, STEP_STATUS.RUNNING]
    );
  });

  test("reports terminal failures instead of completed", async () => {
    const server = await setup();
    const run = await createRun(
      "failed-step-status",
      "2026-01-01T00-00-00-000Z",
      {
        stepCount: 2,
        currentIndex: 1,
        executionState: EXECUTION_STATES.ERROR,
      }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps![0]._runtime = {
      startedAt: 1,
      completedAt: 2,
      terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
    };
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(status.steps[0].status, STEP_STATUS.FAILED);
  });

  test("summarizes each step's prompt and leaves the full text to read_output", async () => {
    const server = await setup();
    const run = await createRun("status-summary", "2026-01-01T00-00-00-000Z", {
      stepCount: 3,
      executionState: EXECUTION_STATES.RUNNING,
    });
    const longPrompt = `Fix the bug\n${"Detailed instructions. ".repeat(500)}`;
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = [
      { name: "  Fix bug  ", prompt: longPrompt },
      { prompt: "x".repeat(STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS + 50) },
      { prompt: "short" },
    ];
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.deepStrictEqual(
      status.steps.map(
        (step: {
          name?: string;
          prompt: string;
          promptTruncated?: boolean;
        }) => [step.name, step.prompt, step.promptTruncated]
      ),
      [
        ["Fix bug", "Fix the bug", true],
        [
          undefined,
          `${"x".repeat(STEP_LISTING_PROMPT_PREVIEW_MAX_CHARS)}…`,
          true,
        ],
        [undefined, "short", undefined],
      ]
    );
    const output = responseJson(
      await server.invokeTool(MCP_READ_OUTPUT_TOOL_NAME, { indices: [0] })
    );
    assert.strictEqual(output.outputs[0].prompt, longPrompt);
  });

  test("reports script steps with an explicit type and script field", async () => {
    const server = await setup();
    const run = await createRun(
      "explicit-script-step",
      "2026-01-01T00-00-00-000Z",
      {
        executionState: EXECUTION_STATES.RUNNING,
      }
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = [
      {
        type: STEP_TYPES.SCRIPT,
        name: "Build",
        script: "npm run build && npm test",
      },
      { prompt: "Review the build" },
    ];
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(status.steps[0], {
      index: 0,
      type: STEP_TYPES.SCRIPT,
      script: "npm run build && npm test",
      name: "Build",
      status: STEP_STATUS.PENDING,
      sessionId: null,
      resumeSession: false,
    });
    assert.ok(!("prompt" in status.steps[0]));
    assert.strictEqual(status.steps[1].prompt, "Review the build");
    assert.ok(!("type" in status.steps[1]));

    const output = responseJson(
      await server.invokeTool(MCP_READ_OUTPUT_TOOL_NAME, { indices: [0, 1] })
    );
    assert.strictEqual(output.outputs[0].type, STEP_TYPES.SCRIPT);
    assert.strictEqual(output.outputs[0].script, "npm run build && npm test");
    assert.strictEqual(output.outputs[0].prompt, undefined);
    assert.strictEqual(output.outputs[1].prompt, "Review the build");
    assert.ok(!("type" in output.outputs[1]));
  });

  test("returns the newer workflow format refusal as a tool error", async () => {
    const server = await setup();
    const run = await createRun("newer-format", "2026-01-01T00-00-00-000Z");
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.schemaVersion = 3;
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    await assert.rejects(
      () =>
        server.invokeTool(MCP_APPEND_STEP_TOOL_NAME, {
          position: "end",
          steps: [{ prompt: "must not append" }],
        }),
      /workflow\.ctrlyoke\.json \(JSON\) uses workflow format 3[\s\S]*supports format 2/u
    );
  });

  test("includes authored schema warnings in workflow_status", async () => {
    const server = await setup();
    const run = await createRun("schema-warnings", "2026-01-01T00-00-00-000Z");
    const sourcePath = path.join(workspaceRoot, "authored-workflow.yaml");
    await fs.writeFile(
      sourcePath,
      "harnes: typo\nsteps:\n  - prompt: loaded\n",
      "utf8"
    );
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      run.workflowKey
    );
    const descriptor = JSON.parse(
      await fs.readFile(descriptorPath, "utf8")
    ) as WorkflowLineageDescriptor;
    descriptor.originalFile = sourcePath;
    await fs.writeFile(descriptorPath, JSON.stringify(descriptor), "utf8");
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const status = responseJson(await server.invokeTool("workflow_status", {}));

    assert.strictEqual(status.schemaWarnings.length, 1);
    assert.strictEqual(status.schemaWarnings[0].propertyPointer, "/harnes");
  });

  test("completed lane runtime session IDs are removed before workflow_status validation", async () => {
    const server = await setup();
    const run = await createRun(
      "lane-runtime-schema",
      "2026-01-01T00-00-00-000Z"
    );
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = [
      {
        type: "workflow",
        workflow: { steps: [{ prompt: "lane work" }] },
        _runtime: {
          completedAt: 2,
          childRun: { attempt: 1, resolvedWorkflowPath: "/tmp/lane.json" },
          sessionId: "stray-session",
        },
      },
    ] as unknown as WorkflowStep[];
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);

    const parser = new PromptFileParser();
    const legacyWarnings = parser.getSchemaWarnings(workingFile);
    assert.ok(
      legacyWarnings.some((warning) =>
        warning.propertyPointer.endsWith("/_runtime/sessionId")
      ),
      "the persisted legacy lane should reproduce the schema warning"
    );
    assert.ok(
      legacyWarnings.some((warning) =>
        warning.propertyPointer.endsWith("/_runtime/childRun")
      ),
      "the invalid runtime arm should also misreport childRun"
    );

    const normalized = normalizeParsedWorkingFile(workingFile, run.runFilePath);
    assert.strictEqual(
      (normalized.steps?.[0]?._runtime as Record<string, unknown> | undefined)
        ?.sessionId,
      undefined
    );
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;
    const status = responseJson(await server.invokeTool("workflow_status", {}));
    assert.deepStrictEqual(status.schemaWarnings, []);
  });

  test("names the valid range when read_output is given a step that does not exist", async () => {
    const server = await setup();
    const run = await createRun("bad-index", "2026-01-01T00-00-00-000Z", {
      stepCount: 2,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    // Dropping the index silently returned `outputs: []`, which reads as "that
    // step produced nothing" — the wrong conclusion for a mis-numbered read.
    await assert.rejects(
      () => server.invokeTool(MCP_READ_OUTPUT_TOOL_NAME, { indices: [5] }),
      /has no step 5[\s\S]*valid zero-based indices are 0 to 1/
    );
  });

  test("reports a no-op edit as changed: false", async () => {
    const server = await setup();
    const run = await createRun("noop-edit", "2026-01-01T00-00-00-000Z", {
      stepCount: 2,
      currentIndex: 0,
      parallelGroups: [],
      executionState: EXECUTION_STATES.RUNNING,
    });
    const workingFile = JSON.parse(
      await fs.readFile(run.runFilePath, "utf8")
    ) as WorkingFile;
    workingFile.steps = [
      { prompt: "running", _runtime: { startedAt: 1 } },
      { prompt: "pending" },
    ] as WorkflowStep[];
    await writeJoinedRunFileFixture(run.runFilePath, workingFile);
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const unchanged = responseJson(
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 1,
        updates: { prompt: "pending" },
      })
    );
    assert.strictEqual(unchanged.success, true);
    assert.strictEqual(unchanged.changed, false);
    assert.strictEqual("note" in unchanged, false);

    const changed = responseJson(
      await server.invokeTool(MCP_EDIT_STEP_TOOL_NAME, {
        index: 1,
        updates: { prompt: "actually different" },
      })
    );
    assert.strictEqual(changed.changed, true);
    assert.strictEqual("note" in changed, false);
  });

  test("refuses to submit a commit message with nowhere to put it", async () => {
    const server = await setup();
    delete process.env.CTRLYOKE_COMMIT_OUTPUT;

    // Reporting success here discarded the message and said it had been
    // submitted; the only trace was a log line that is off by default.
    await assert.rejects(
      () =>
        server.invokeTool(MCP_SUBMIT_COMMIT_MESSAGE_TOOL_NAME, {
          message: "feat: nowhere to go",
        }),
      /CTRLYOKE_COMMIT_OUTPUT is unset[\s\S]*discarded rather than submitted/
    );
  });

  test("distinguishes a missing workflow from an idle one on a narrowed global_status", async () => {
    const server = await setup();
    const idle = await createRun("narrow-idle", "2026-01-01T00-00-00-000Z");

    const narrowed = responseJson(
      await server.invokeTool(MCP_GLOBAL_STATUS_TOOL_NAME, {
        workflowKey: idle.workflowKey,
      })
    );
    assert.deepStrictEqual(narrowed.workflows, []);
    assert.match(
      narrowed.note,
      /exists but is not executing \(state: completed\)/
    );

    await assert.rejects(
      () =>
        server.invokeTool(MCP_GLOBAL_STATUS_TOOL_NAME, {
          workflowKey: "mcp-absent-2026-01-01T00-00-00",
        }),
      /no workflow 'mcp-absent-2026-01-01T00-00-00' was found/
    );
  });

  test("refuses a note addressed to a participant that does not exist", async () => {
    const server = await setup();
    const run = await createRun("note-target", "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    // An unknown recipient produced an entry nobody is a recipient of: posted,
    // acknowledged with a sequence number, and read by no one.
    await assert.rejects(
      () =>
        server.invokeTool(MCP_POST_NOTE_TOOL_NAME, {
          text: "for nobody",
          to: ["no-such-participant"],
        }),
      /no live participant[\s\S]*no-such-participant[\s\S]*note was not posted/
    );
  });

  test("reports paths it never held on release_paths", async () => {
    const server = await setup();
    const run = await createRun("release-unheld", "2026-01-01T00-00-00-000Z", {
      executionState: EXECUTION_STATES.RUNNING,
    });
    process.env.CTRLYOKE_WORKING_FILE = run.runFilePath;

    const originalPlatform = process.platform;
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    try {
      await server.invokeTool(MCP_CLAIM_PATHS_TOOL_NAME, {
        paths: ["src/Foo.ts"],
      });
      const released = responseJson(
        await server.invokeTool(MCP_RELEASE_PATHS_TOOL_NAME, {
          paths: ["src/foo.ts", "src/never-claimed.ts"],
        })
      );

      assert.deepStrictEqual(released.released, ["src/Foo.ts"]);
      assert.deepStrictEqual(released.notHeld, ["src/never-claimed.ts"]);
      assert.match(released.note, /not released/);
    } finally {
      Object.defineProperty(process, "platform", {
        value: originalPlatform,
        configurable: true,
      });
    }
  });
});
