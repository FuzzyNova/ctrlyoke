import * as assert from "assert";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { makeTempDir, removeTempDir } from "../../helpers/tempWorkspace";
import { useFakeUserHome } from "../../helpers/fakeUserHome";
import {
  ClaudeLogParser,
  normalizeClaudeWorkspacePath,
} from "../../../core/harness/claude/ClaudeLogParser";
import { ClaudeHarnessAdapter } from "../../../core/harness/claude/ClaudeHarnessAdapter";
import { CLAUDE_EVENT_TYPES } from "../../../core/harness/claude/ClaudeProtocolConstants";
import { CopilotLogParser } from "../../../core/harness/copilot/CopilotLogParser";
import { CopilotHarnessAdapter } from "../../../core/harness/copilot/CopilotHarnessAdapter";
import { CodexLogParser } from "../../../core/harness/codex/CodexLogParser";
import { OpenCodeLogParser } from "../../../core/harness/opencode/OpenCodeLogParser";
import { mergeSubagentOutput } from "../../../core/harness/shared/mergeSubagentOutput";
import { calculateAttemptCost } from "../../../utils/ModelPricing";
import { QwenHarnessAdapter } from "../../../core/harness/qwen/QwenHarnessAdapter";
import {
  QwenLogParser,
  sanitizeQwenProjectPath,
} from "../../../core/harness/qwen/QwenLogParser";
import { AntigravityLogParser } from "../../../core/harness/antigravity/AntigravityLogParser";
import {
  AntigravityToolEventBuilder,
  readAntigravitySubagentDescriptors,
} from "../../../core/harness/antigravity/AntigravityToolEventBuilder";
import {
  UniversalCliOutput,
  CliEvent,
  ToolCall,
  ThinkingBlock,
  TextData,
  FileWriteData,
  FileReadData,
  AskUserQuestionData,
  BashCommandData,
  McpToolCallData,
  WebSearchData,
} from "../../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  CLI_OUTPUT_METADATA_KEYS,
  HARNESS_IDS,
  OPERATION_STATUS,
  SUBAGENT_SPAWN_STATES,
  TOKEN_TOTAL_CONFIDENCE,
  WEB_SEARCH_ACTIONS,
} from "../../../types/DashboardConstants";
import {
  BaseCliEvent,
  ILogParser,
  UserEventClassification,
} from "../../../core/harness/shared/interfaces/ILogParser";
import { CliParseUtils } from "../../../core/harness/shared/CliParseUtils";
import { CliEventMapper } from "../../../core/harness/shared/CliEventMapper";
import { normalizeCliEvents } from "../../../utils/CliEventNormalizer";
import { OPENCODE_EVENT_TYPES } from "../../../core/harness/opencode/OpenCodeProtocolConstants";
import {
  QWEN_CONTENT_PART_TYPES,
  QWEN_EVENT_TYPES,
  QWEN_USER_RECORD_SUBTYPES,
} from "../../../core/harness/qwen/QwenProtocolConstants";
import {
  CODEX_PAYLOAD_TYPES,
  CODEX_TOOL_NAMES,
} from "../../../core/harness/codex/CodexProtocolConstants";

function assertDispatchedPromptEchoClassifications(
  classify: (
    loggedText: string,
    dispatchedPromptText?: string
  ) => UserEventClassification,
  leadingAndTrailingExtraExpected: UserEventClassification
): void {
  const dispatchedPromptText = "Please inspect the workflow parser";
  const cases: {
    name: string;
    loggedText: string;
    dispatchedPromptText?: string;
    expected: UserEventClassification;
  }[] = [
    {
      name: "exact echo",
      loggedText: dispatchedPromptText,
      dispatchedPromptText,
      expected: "injected-prompt",
    },
    {
      name: "trailing extra text",
      loggedText: `${dispatchedPromptText} [attachment metadata]`,
      dispatchedPromptText,
      expected: leadingAndTrailingExtraExpected,
    },
    {
      name: "leading extra text",
      loggedText: `Copied from a previous turn: ${dispatchedPromptText}`,
      dispatchedPromptText,
      expected: leadingAndTrailingExtraExpected,
    },
    {
      name: "different message",
      loggedText: "Please inspect another workflow",
      dispatchedPromptText,
      expected: "human-steer",
    },
    {
      name: "no dispatched prompt",
      loggedText: dispatchedPromptText,
      expected: "human-steer",
    },
  ];

  for (const testCase of cases) {
    assert.strictEqual(
      classify(testCase.loggedText, testCase.dispatchedPromptText),
      testCase.expected,
      testCase.name
    );
  }
}

/**
 * Comprehensive unit tests for CLI log parser implementations
 *
 * Tests all three harness log parsers:
 * - ClaudeLogParser (JSONL format from ~/.claude/projects/)
 * - CopilotLogParser (Old flat file + new subdirectory formats)
 * - CodexLogParser (Nested payload structure in date-based directories)
 *
 * Test Coverage:
 * - Response extraction from various event types
 * - Completion detection
 * - Session ID extraction
 * - Session discovery (prompt matching)
 * - Error handling (missing fields, malformed JSON, empty responses)
 * - Format-specific features (multi-event responses, nested payloads, etc.)
 */

// ============================================================================
// Test Data Helpers
// ============================================================================

/**
 * Creates a temporary JSONL file for testing
 * @param events - Array of events to write (one per line)
 * @returns Absolute path to temp file
 */
function createTempJsonlFile(events: any[]): string {
  const tempDir = makeTempDir("ctrlyoke-test-");
  const filePath = path.join(tempDir, "test.jsonl");
  const content = events.map((e) => JSON.stringify(e)).join("\n");
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

/**
 * Cleans up temporary test files
 */
function cleanupTempFile(filePath: string) {
  removeTempDir(path.dirname(filePath));
}

/**
 * Extract text content from events array
 */
function extractText(output: UniversalCliOutput): string {
  const textParts: string[] = [];
  for (const event of output.events) {
    if (
      event.type === CLI_EVENT_TYPES.TEXT &&
      event.data &&
      "text" in event.data
    ) {
      textParts.push((event.data as TextData).text);
    }
  }
  return textParts.join("");
}

/**
 * Extract tool calls from events array
 */
function extractToolCalls(output: UniversalCliOutput): ToolCall[] {
  const toolCalls: ToolCall[] = [];
  for (const event of output.events) {
    if (event.type === CLI_EVENT_TYPES.TOOL_CALL && event.data) {
      toolCalls.push(event.data as ToolCall);
    }
  }
  return toolCalls;
}

/**
 * Extract thinking blocks from events array
 */
function extractThinkingBlocks(output: UniversalCliOutput): ThinkingBlock[] {
  const blocks: ThinkingBlock[] = [];
  for (const event of output.events) {
    if (event.type === CLI_EVENT_TYPES.THINKING && event.data) {
      blocks.push(event.data as ThinkingBlock);
    }
  }
  return blocks;
}

// ============================================================================
// ClaudeLogParser Tests
// ============================================================================

suite("ClaudeLogParser", () => {
  let parser: ClaudeLogParser;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  let testHome: string | undefined;

  setup(() => {
    parser = new ClaudeLogParser();
  });

  teardown(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    if (testHome) {
      removeTempDir(testHome);
      testHome = undefined;
    }
  });

  test("attributes parallel headless subagent calls and results by parent tool id", () => {
    const output = parser.extractResponse([
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: "tool_use",
              id: "spawn-a",
              name: "Agent",
              input: {
                description: "A",
                subagent_type: "general-purpose",
                prompt: "do A",
              },
            },
            {
              type: "tool_use",
              id: "spawn-b",
              name: "Agent",
              input: {
                description: "B",
                subagent_type: "general-purpose",
                prompt: "do B",
              },
            },
            { type: "text", text: "parent" },
          ],
        },
      },
      {
        type: "assistant",
        parent_tool_use_id: "spawn-a",
        message: {
          content: [
            {
              type: "tool_use",
              id: "child-tool-a",
              name: "Bash",
              input: { command: "echo A" },
              caller: { type: "direct" },
            },
          ],
        },
      },
      {
        type: "user",
        parent_tool_use_id: "spawn-a",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "child-tool-a", content: "A" },
          ],
        },
      },
      {
        type: "assistant",
        parent_tool_use_id: "spawn-b",
        message: {
          content: [
            {
              type: "tool_use",
              id: "child-tool-b",
              name: "Bash",
              input: { command: "echo B" },
              caller: { type: "direct" },
            },
          ],
        },
      },
      {
        type: "user",
        parent_tool_use_id: "spawn-b",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "child-tool-b", content: "B" },
          ],
        },
      },
    ] as BaseCliEvent[]);

    const childA = output.events.filter(
      (event) => event.subagent?.parentToolCallId === "spawn-a"
    );
    const childB = output.events.filter(
      (event) => event.subagent?.parentToolCallId === "spawn-b"
    );
    assert.ok(
      childA.some((event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND)
    );
    assert.ok(
      childA.some((event) => event.type === CLI_EVENT_TYPES.TOOL_RESULT)
    );
    assert.ok(
      childB.some((event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND)
    );
    assert.ok(
      childB.some((event) => event.type === CLI_EVENT_TYPES.TOOL_RESULT)
    );
    assert.ok(
      output.events.some(
        (event) => event.type === CLI_EVENT_TYPES.TEXT && !event.subagent
      )
    );
    const spawns = output.events.filter(
      (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
    );
    assert.deepStrictEqual((spawns[0].data as any).subagentSpawn, {
      description: "A",
      agentType: "general-purpose",
      prompt: "do A",
      state: "running",
    });

    const streamedCall = parser.extractStructuredEventsFromEvent({
      type: "assistant",
      parent_tool_use_id: "spawn-stream",
      message: {
        content: [
          {
            type: "tool_use",
            id: "stream-child-tool",
            name: "Bash",
            input: { command: "echo stream" },
            caller: { type: "direct" },
          },
        ],
      },
    } as BaseCliEvent);
    const streamedResult = parser.extractStructuredEventsFromEvent({
      type: "user",
      parent_tool_use_id: "spawn-stream",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "stream-child-tool",
            content: "stream",
          },
        ],
      },
    } as BaseCliEvent);
    assert.strictEqual(
      streamedCall[0].subagent?.parentToolCallId,
      "spawn-stream"
    );
    assert.strictEqual(
      streamedResult[0].subagent?.parentToolCallId,
      "spawn-stream"
    );
  });

  test("follows interactive foreground transcripts once and keeps parent context", async () => {
    const workspace = makeTempDir("claude-subagent-");
    testHome = makeTempDir("claude-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;
    const normalizedWorkspace = normalizeClaudeWorkspacePath(workspace);
    const sessionId = `claude-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const subagentsDirectory = path.join(
      os.homedir(),
      ".claude",
      "projects",
      normalizedWorkspace,
      sessionId,
      "subagents"
    );
    fs.mkdirSync(subagentsDirectory, { recursive: true });
    parser.setWorkspaceRoot(workspace);
    try {
      const parentSpawnEvents = parser.extractStructuredEventsFromEvent({
        type: "assistant",
        sessionId,
        message: {
          content: [
            {
              type: "tool_use",
              id: "interactive-agent-call",
              name: "Agent",
              input: {
                description: "Inspect with Haiku",
                subagent_type: "Explore",
                prompt: "Inspect the code",
              },
            },
          ],
        },
      } as BaseCliEvent);
      const spawnCall = parentSpawnEvents.find(
        (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
      );
      assert.strictEqual(
        (spawnCall?.data as ToolCall).subagentSpawn?.description,
        "Inspect with Haiku"
      );
      fs.writeFileSync(
        path.join(subagentsDirectory, "agent-foreground.meta.json"),
        JSON.stringify({
          toolUseId: "interactive-agent-call",
          requestShape: "foreground",
        })
      );
      fs.writeFileSync(
        path.join(subagentsDirectory, "agent-background.meta.json"),
        JSON.stringify({
          toolUseId: "unrelated-background-call",
          requestShape: "background",
        })
      );
      fs.writeFileSync(
        path.join(subagentsDirectory, "agent-background.jsonl"),
        JSON.stringify({
          type: "assistant",
          message: { content: [{ type: "text", text: "background child" }] },
        }) + "\n"
      );
      const childRecords = [
        {
          type: "assistant",
          isSidechain: true,
          message: {
            id: "child-usage-1",
            model: "claude-haiku-child",
            usage: {
              input_tokens: 11,
              output_tokens: 7,
              cache_read_input_tokens: 5,
              cache_creation_input_tokens: 13,
              cache_creation: { ephemeral_1h_input_tokens: 9 },
            },
            content: [
              {
                type: "tool_use",
                id: "child-tool-call",
                name: "Bash",
                input: { command: "echo child" },
                caller: { type: "direct" },
              },
            ],
          },
        },
        {
          type: "assistant",
          isSidechain: true,
          message: {
            id: "child-usage-1",
            model: "claude-haiku-child",
            usage: { input_tokens: 999, output_tokens: 999 },
            content: [{ type: "text", text: "duplicate usage" }],
          },
        },
        {
          type: "user",
          isSidechain: true,
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "child-tool-call",
                content: "child output",
              },
            ],
          },
        },
        {
          type: "assistant",
          isSidechain: true,
          message: {
            id: "child-final",
            model: "claude-haiku-child",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "child done" }],
          },
        },
      ];
      fs.writeFileSync(
        path.join(subagentsDirectory, "agent-foreground.jsonl"),
        childRecords.map((record) => JSON.stringify(record)).join("\n") + "\n"
      );

      const drain = await parser.getSubagentFollower().drainToEof(500);
      const output = mergeSubagentOutput(
        {
          events: [],
          metadata: {
            usage: {
              inputTokens: 20,
              outputTokens: 3,
              totalTokens: 23,
              contextWindowUsedTokens: 18,
              modelUsage: {
                "claude-opus-parent": { inputTokens: 20, outputTokens: 3 },
              },
            },
          },
        },
        drain
      );
      const childTool = output.events.find(
        (event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND
      );
      assert.strictEqual(
        childTool?.subagent?.parentToolCallId,
        "interactive-agent-call"
      );
      assert.strictEqual(
        output.metadata.usage?.modelUsage?.["claude-haiku-child"]?.inputTokens,
        11
      );
      assert.strictEqual(
        output.metadata.usage?.modelUsage?.["claude-haiku-child"]?.outputTokens,
        7
      );
      assert.strictEqual(
        output.metadata.usage?.modelUsage?.["claude-haiku-child"]
          ?.cacheCreationLongTtlInputTokens,
        9
      );
      assert.strictEqual(output.metadata.usage?.inputTokens, 31);
      assert.strictEqual(output.metadata.usage?.contextWindowUsedTokens, 18);
      assert.ok(
        !output.events.some(
          (event) =>
            event.type === CLI_EVENT_TYPES.TEXT &&
            (event.data as TextData).text === "background child"
        )
      );
    } finally {
      await removeTempDir(workspace);
      fs.rmSync(
        path.join(testHome, ".claude", "projects", normalizedWorkspace),
        {
          recursive: true,
          force: true,
        }
      );
    }
  });

  test("follows a Workflow run's agent transcripts through its journal", async () => {
    const workspace = makeTempDir("claude-workflow-");
    testHome = makeTempDir("claude-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;
    const normalizedWorkspace = normalizeClaudeWorkspacePath(workspace);
    const sessionId = `claude-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const runDirectory = path.join(
      os.homedir(),
      ".claude",
      "projects",
      normalizedWorkspace,
      sessionId,
      "subagents",
      "workflows",
      "wf_57a5fed4-5cd"
    );
    fs.mkdirSync(runDirectory, { recursive: true });
    parser.setWorkspaceRoot(workspace);
    const writeJsonl = (file: string, records: object[]) =>
      fs.writeFileSync(
        path.join(runDirectory, file),
        records.map((record) => JSON.stringify(record)).join("\n") + "\n"
      );
    try {
      const parentEvents = [
        ...parser.extractStructuredEventsFromEvent({
          type: "assistant",
          sessionId,
          message: {
            content: [
              {
                type: "tool_use",
                id: "workflow-call",
                name: "Workflow",
                input: { script: "export const meta = { name: 'sweep' }" },
              },
            ],
          },
        } as BaseCliEvent),
        // Shape captured from Claude Code 2.1.310's Workflow tool.
        ...parser.extractStructuredEventsFromEvent({
          type: "user",
          sessionId,
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "workflow-call",
                content: "Workflow launched in background. Task ID: whovzfsh4",
              },
            ],
          },
          toolUseResult: {
            status: "async_launched",
            taskId: "whovzfsh4",
            taskType: "local_workflow",
            workflowName: "sweep",
            runId: "wf_57a5fed4-5cd",
            summary: "Sweep src/ for arbitrary timeouts",
          },
        } as BaseCliEvent),
      ];
      const spawnCall = parentEvents.find(
        (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
      );
      assert.strictEqual(
        (spawnCall?.data as ToolCall).subagentSpawn?.agentType,
        "workflow"
      );

      writeJsonl("journal.jsonl", [
        { type: "launched" },
        { type: "started", agentId: "afind", label: "find:ui", phase: "Find" },
        { type: "result", agentId: "afind", result: { findings: [] } },
        {
          type: "started",
          agentId: "averify",
          label: "verify:ui",
          phase: "Verify",
        },
        { type: "result", agentId: "averify", result: { filed: [] } },
      ]);
      writeJsonl("agent-afind.jsonl", [
        {
          type: "assistant",
          isSidechain: true,
          agentId: "afind",
          message: {
            id: "find-msg",
            model: "claude-haiku-child",
            usage: { input_tokens: 40, output_tokens: 5 },
            // A workflow agent ends on its structured-output tool call.
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "find-bash",
                name: "Bash",
                input: { command: "echo find" },
              },
            ],
          },
        },
      ]);
      writeJsonl("agent-averify.jsonl", [
        {
          type: "assistant",
          isSidechain: true,
          agentId: "averify",
          message: {
            id: "verify-msg",
            model: "claude-haiku-child",
            usage: { input_tokens: 2, output_tokens: 1 },
            content: [{ type: "text", text: "verified" }],
          },
        },
      ]);

      const follower = parser.getSubagentFollower();
      const live: CliEvent[] = [];
      follower.start((events) => live.push(...events), 10);
      await new Promise((resolve) => setTimeout(resolve, 60));
      // Both agents are done, but the workflow is not until its notification.
      assert.ok(
        !live.some(
          (event) =>
            (event.data as ToolCall).subagentSpawn?.state ===
            SUBAGENT_SPAWN_STATES.COMPLETED
        )
      );
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content:
            "<task-notification>\n<task-id>whovzfsh4</task-id>\n" +
            "<tool-use-id>workflow-call</tool-use-id>\n" +
            "<status>completed</status>\n</task-notification>",
        },
      });

      const drain = await follower.drainToEof(500);
      const output = mergeSubagentOutput(
        { events: parentEvents, metadata: {} },
        drain
      );
      const childCommand = output.events.find(
        (event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND
      );
      assert.deepStrictEqual(childCommand?.subagent, {
        parentToolCallId: "workflow-call",
        agentId: "afind",
      });
      const childText = output.events.find(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          (event.data as TextData).text === "verified"
      );
      assert.strictEqual(childText?.subagent?.agentId, "averify");
      const spawn = output.events
        .map((event) => event.data as ToolCall)
        .find((data) => data.id === "workflow-call" && data.subagentSpawn);
      assert.strictEqual(spawn?.name, "Workflow");
      assert.deepStrictEqual(spawn?.subagentSpawn?.children, [
        { agentId: "afind", label: "find:ui" },
        { agentId: "averify", label: "verify:ui" },
      ]);
      assert.strictEqual(
        spawn?.subagentSpawn?.state,
        SUBAGENT_SPAWN_STATES.COMPLETED
      );
      assert.strictEqual(drain.partial, false);
      assert.strictEqual(
        drain.usageByModel["claude-haiku-child"]?.inputTokens,
        42
      );
    } finally {
      await removeTempDir(workspace);
      fs.rmSync(
        path.join(testHome, ".claude", "projects", normalizedWorkspace),
        {
          recursive: true,
          force: true,
        }
      );
    }
  });

  test("follows interactive background-shaped transcripts without run_in_background input", async () => {
    const workspace = makeTempDir("claude-subagent-bg-");
    testHome = makeTempDir("claude-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;
    const normalizedWorkspace = normalizeClaudeWorkspacePath(workspace);
    const sessionId = `claude-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const subagentsDirectory = path.join(
      os.homedir(),
      ".claude",
      "projects",
      normalizedWorkspace,
      sessionId,
      "subagents"
    );
    fs.mkdirSync(subagentsDirectory, { recursive: true });
    parser.setWorkspaceRoot(workspace);
    try {
      // Claude Code launches parallel Agent calls as background by default:
      // the tool input never carries run_in_background, only the meta does.
      parser.extractStructuredEventsFromEvent({
        type: "assistant",
        sessionId,
        message: {
          content: [
            {
              type: "tool_use",
              id: "bg-agent-call",
              name: "Agent",
              input: { description: "Bug hunt", prompt: "Hunt" },
            },
          ],
        },
      } as BaseCliEvent);
      fs.writeFileSync(
        path.join(subagentsDirectory, "agent-bg.meta.json"),
        JSON.stringify({
          toolUseId: "bg-agent-call",
          requestShape: "background",
          finished: true,
        })
      );
      fs.writeFileSync(
        path.join(subagentsDirectory, "agent-bg.jsonl"),
        JSON.stringify({
          type: "assistant",
          isSidechain: true,
          message: {
            id: "bg-child-final",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "background child done" }],
          },
        }) + "\n"
      );

      const drain = await parser.getSubagentFollower().drainToEof(500);
      const output = mergeSubagentOutput({ events: [], metadata: {} }, drain);
      const childText = output.events.find(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          (event.data as TextData).text === "background child done"
      );
      assert.strictEqual(
        childText?.subagent?.parentToolCallId,
        "bg-agent-call"
      );
    } finally {
      await removeTempDir(workspace);
      fs.rmSync(
        path.join(testHome, ".claude", "projects", normalizedWorkspace),
        { recursive: true, force: true }
      );
    }
  });

  /** Streams the Agent tool_use that Claude's task lifecycle records refer to. */
  const streamClaudeToolUse = (id: string, name = "Agent") =>
    parser.extractStructuredEventsFromEvent({
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [{ type: "tool_use", id, name, input: { description: id } }],
      },
    } as BaseCliEvent);

  test("streams Claude task progress and completion as spawn updates", () => {
    streamClaudeToolUse("spawn-a");
    const progress = parser.extractStructuredEventsFromEvent({
      type: "system",
      subtype: "task_progress",
      tool_use_id: "spawn-a",
      description: "Reading alpha.txt",
    } as BaseCliEvent);
    const complete = parser.extractStructuredEventsFromEvent({
      type: "system",
      subtype: "task_notification",
      tool_use_id: "spawn-a",
      status: "completed",
    } as BaseCliEvent);

    assert.strictEqual((progress[0].data as any).id, "spawn-a");
    assert.strictEqual(
      (progress[0].data as any).subagentSpawn.statusLine,
      "Reading alpha.txt"
    );
    assert.strictEqual((complete[0].data as any).id, "spawn-a");
    assert.strictEqual(
      (complete[0].data as any).subagentSpawn.state,
      "completed"
    );

    const finalOutput = parser.extractResponse([
      {
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          content: [
            {
              type: "tool_use",
              id: "spawn-final",
              name: "Agent",
              input: { description: "final" },
            },
          ],
        },
      },
      {
        type: "system",
        subtype: "task_progress",
        tool_use_id: "spawn-final",
        description: "Reading",
      },
      {
        type: "system",
        subtype: "task_notification",
        tool_use_id: "spawn-final",
        status: "completed",
      },
    ] as BaseCliEvent[]);
    const finalUpdates = finalOutput.events.filter(
      (event) => (event.data as any).id === "spawn-final"
    );
    assert.strictEqual(finalUpdates[1].type, CLI_EVENT_TYPES.TOOL_CALL);
    assert.strictEqual(
      (finalUpdates[1].data as any).subagentSpawn.statusLine,
      "Reading"
    );
    assert.strictEqual(
      (finalUpdates[2].data as any).subagentSpawn.state,
      "completed"
    );
  });

  test("attributes nested spawn updates so they merge into the child card", () => {
    const headless = parser.extractResponse([
      {
        type: "assistant",
        parent_tool_use_id: "parent-spawn",
        message: {
          content: [
            {
              type: "tool_use",
              id: "nested-headless-spawn",
              name: "Agent",
              input: { description: "Grandchild work", prompt: "Do it" },
            },
          ],
        },
      },
      {
        type: "system",
        subtype: "task_notification",
        tool_use_id: "nested-headless-spawn",
        status: "completed",
      },
    ] as BaseCliEvent[]);
    const normalizedHeadless = normalizeCliEvents(headless.events);
    const headlessCard = normalizedHeadless.filter(
      (event) => (event.data as ToolCall).id === "nested-headless-spawn"
    );
    assert.strictEqual(headlessCard.length, 1);
    assert.strictEqual(
      headlessCard[0].subagent?.parentToolCallId,
      "parent-spawn"
    );
    assert.strictEqual(
      (headlessCard[0].data as ToolCall).subagentSpawn?.state,
      "completed"
    );
    assert.strictEqual(
      (headlessCard[0].data as ToolCall).subagentSpawn?.description,
      "Grandchild work"
    );

    const interactiveAssistant = parser.extractStructuredEventsFromEvent({
      type: "assistant",
      parent_tool_use_id: "interactive-parent-spawn",
      message: {
        content: [
          {
            type: "tool_use",
            id: "nested-interactive-spawn",
            name: "Agent",
            input: { description: "Interactive grandchild", prompt: "Do it" },
          },
        ],
      },
    } as BaseCliEvent);
    const interactiveNotification = parser.extractStructuredEventsFromEvent({
      type: "system",
      subtype: "task_notification",
      tool_use_id: "nested-interactive-spawn",
      status: "completed",
    } as BaseCliEvent);
    const normalizedInteractive = normalizeCliEvents([
      ...interactiveAssistant,
      ...interactiveNotification,
    ]);
    const interactiveCard = normalizedInteractive.filter(
      (event) => (event.data as ToolCall).id === "nested-interactive-spawn"
    );
    assert.strictEqual(interactiveCard.length, 1);
    assert.strictEqual(
      interactiveCard[0].subagent?.parentToolCallId,
      "interactive-parent-spawn"
    );
    assert.strictEqual(
      (interactiveCard[0].data as ToolCall).subagentSpawn?.state,
      "completed"
    );
  });

  test("normalizes Claude background Agent tasks as spawn updates too", () => {
    streamClaudeToolUse("background-agent");
    const events = parser.extractStructuredEventsFromEvent({
      type: "system",
      subtype: "task_started",
      tool_use_id: "background-agent",
      is_backgrounded: true,
    } as BaseCliEvent);
    assert.strictEqual(events.length, 1);
    assert.strictEqual((events[0].data as any).id, "background-agent");
    assert.strictEqual((events[0].data as any).subagentSpawn.state, "running");
  });

  test("marks a Claude background Agent launch so its card hides the launch result", () => {
    const launchResult = {
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "bg-agent",
            content: "Async agent launched successfully.\nagentId: abc",
          },
        ],
      },
    } as BaseCliEvent;
    const assistant = {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [
          {
            type: "tool_use",
            id: "bg-agent",
            name: "Agent",
            input: { description: "Weather", prompt: "Find it" },
          },
        ],
      },
    } as BaseCliEvent;

    const streamed = normalizeCliEvents([
      ...parser.extractStructuredEventsFromEvent(assistant),
      ...parser.extractStructuredEventsFromEvent(launchResult),
    ]);
    const final = normalizeCliEvents(
      parser.extractResponse([assistant, launchResult]).events
    );

    for (const events of [streamed, final]) {
      assert.strictEqual(events.length, 1);
      const card = events[0].data as ToolCall;
      assert.strictEqual(card.name, "Agent");
      assert.strictEqual(card.subagentSpawn?.background, true);
      assert.strictEqual(card.subagentSpawn?.prompt, "Find it");
    }
  });

  test("keeps Claude task records for a long-running Bash call off the Agent card", () => {
    const bashTask = (subtype: string, extra: Record<string, unknown>) =>
      ({
        type: "system",
        subtype,
        task_id: "b1",
        tool_use_id: "long-bash",
        ...extra,
      }) as BaseCliEvent;
    const streamed = [
      ...streamClaudeToolUse("long-bash", "Bash"),
      ...parser.extractStructuredEventsFromEvent(
        bashTask("task_started", { task_type: "local_bash" })
      ),
      ...parser.extractStructuredEventsFromEvent(
        bashTask("task_notification", { status: "completed" })
      ),
      ...parser.extractStructuredEventsFromEvent({
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "long-bash", content: "ok" },
          ],
        },
      } as BaseCliEvent),
    ];

    assert.ok(
      streamed.every((event) => event.type !== CLI_EVENT_TYPES.TOOL_CALL),
      "a Bash task must not produce an Agent spawn update"
    );
    const normalized = normalizeCliEvents(streamed);
    assert.strictEqual(normalized.length, 1);
    assert.strictEqual(normalized[0].type, CLI_EVENT_TYPES.BASH_COMMAND);
    assert.strictEqual((normalized[0].data as any).status, "completed");
  });

  test("counts assistant usage once when content blocks share a message id", () => {
    const fixturePath = path.resolve(
      __dirname,
      "../../../../src/test/fixtures/claude/multi-block-usage.session.jsonl"
    );
    const events = fs
      .readFileSync(fixturePath, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as BaseCliEvent);

    const output = parser.extractResponse(events);

    assert.deepStrictEqual(
      {
        inputTokens: output.metadata.usage?.inputTokens,
        outputTokens: output.metadata.usage?.outputTokens,
        cachedInputTokens: output.metadata.usage?.cachedInputTokens,
        cacheCreatedTokens: output.metadata.usage?.cacheCreatedTokens,
      },
      {
        inputTokens: 2,
        outputTokens: 224,
        cachedInputTokens: 31621,
        cacheCreatedTokens: 500,
      }
    );
  });

  test("records 1-hour cache writes from the TTL split", () => {
    const assistant = (id: string, oneHour: number, fiveMinute: number) =>
      ({
        type: "assistant",
        timestamp: 1_792_756_800_000,
        message: {
          id,
          role: "assistant",
          content: [{ type: "text", text: "ok" }],
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: oneHour + fiveMinute,
            cache_creation: {
              ephemeral_5m_input_tokens: fiveMinute,
              ephemeral_1h_input_tokens: oneHour,
            },
          },
        },
      }) as BaseCliEvent;

    const fromLog = parser.extractResponse([
      assistant("msg_1", 300, 0),
      assistant("msg_2", 200, 50),
    ]);
    assert.strictEqual(fromLog.metadata.usage?.cacheCreatedTokens, 550);
    assert.strictEqual(fromLog.metadata.usage?.cacheCreatedLongTtlTokens, 500);

    const fromResult = parser.extractResponse([
      assistant("msg_1", 300, 0),
      {
        type: "result",
        timestamp: 1_792_756_801_000,
        usage: {
          input_tokens: 2,
          output_tokens: 2,
          cache_creation_input_tokens: 900,
          cache_creation: {
            ephemeral_5m_input_tokens: 100,
            ephemeral_1h_input_tokens: 800,
          },
        },
      } as BaseCliEvent,
    ]);
    assert.strictEqual(
      fromResult.metadata.usage?.cacheCreatedLongTtlTokens,
      800
    );
  });

  suite("headless golden output", () => {
    test("surfaces Claude result errors in output metadata", () => {
      const provider = new ClaudeHarnessAdapter();
      const output = provider.logParser.extractResponse(
        provider.parseHeadlessStdout(
          [
            {
              type: "system",
              subtype: "init",
              session_id: "claude-api-error-session",
            },
            {
              type: "result",
              is_error: true,
              error: { message: "API rejected the request" },
            },
          ]
            .map((event) => JSON.stringify(event))
            .join("\n")
        )
      );

      assert.strictEqual(output.metadata.error, "API rejected the request");
    });

    test("maps Claude stdout and session-log events to equivalent universal output", () => {
      const fixtureRoot = path.resolve(
        __dirname,
        "../../../../src/test/fixtures/claude"
      );
      const provider = new ClaudeHarnessAdapter();
      provider.logParser.setCurrentModel("claude-sonnet-4-6");
      const stdout = fs.readFileSync(
        path.join(fixtureRoot, "headless-golden.stdout.jsonl"),
        "utf8"
      );
      const sessionLog = fs
        .readFileSync(
          path.join(fixtureRoot, "headless-golden.session.jsonl"),
          "utf8"
        )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as BaseCliEvent);

      const stdoutOutput = provider.logParser.extractResponse(
        provider.parseHeadlessStdout(stdout)
      );
      const logOutput = parser.extractResponse(sessionLog);
      const normalize = (output: UniversalCliOutput) =>
        JSON.parse(
          JSON.stringify(output, (key, value) =>
            key === CLI_OUTPUT_METADATA_KEYS.TIMESTAMP ||
            key === CLI_OUTPUT_METADATA_KEYS.TOTAL_CONFIDENCE
              ? undefined
              : value
          )
        );

      assert.deepStrictEqual(normalize(stdoutOutput), normalize(logOutput));
      assert.strictEqual(
        stdoutOutput.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.PROVIDER
      );
      assert.strictEqual(
        logOutput.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
      );
      assert.strictEqual(
        provider.extractSessionIdFromStdout(stdout),
        "claude-session-golden"
      );
      assert.ok(
        stdoutOutput.events.some(
          (event) => event.type === CLI_EVENT_TYPES.THINKING
        ),
        "stdout path should preserve thinking blocks"
      );
      assert.ok(
        stdoutOutput.events.some(
          (event) => event.type === CLI_EVENT_TYPES.FILE_EDIT
        ),
        "stdout path should preserve file edits"
      );
      assert.strictEqual(stdoutOutput.metadata.usage?.inputTokens, 240);
      assert.strictEqual(stdoutOutput.metadata.usage?.outputTokens, 30);
      assert.strictEqual(stdoutOutput.metadata.usage?.cachedInputTokens, 40);
      assert.strictEqual(
        stdoutOutput.metadata.usage?.contextWindowUsedTokens,
        155
      );
    });

    test("pushes headless rate_limit_event quota as Claude stdout streams", () => {
      const pushed: Array<{
        harnessId: string;
        fetchedAt?: number;
        windows: Array<[string, number | undefined, number | undefined]>;
      }> = [];
      const provider = new ClaudeHarnessAdapter((quota) =>
        pushed.push({
          harnessId: quota.harnessId,
          fetchedAt: quota.fetchedAt,
          windows: quota.windows.map((window) => [
            window.id,
            window.percentUsed,
            window.resetAt,
          ]),
        })
      );
      const stdout = fs.readFileSync(
        path.resolve(
          __dirname,
          "../../../../src/test/fixtures/claude/headless-golden.stdout.jsonl"
        ),
        "utf8"
      );

      const rateLimitEvents: CliEvent[] = [];
      const before = Date.now();
      for (const event of provider.parseHeadlessStdout(stdout)) {
        const structured =
          provider.logParser.extractStructuredEventsFromEvent(event);
        if (event.type === CLAUDE_EVENT_TYPES.RATE_LIMIT_EVENT) {
          rateLimitEvents.push(...structured);
        }
      }

      assert.deepStrictEqual(rateLimitEvents, []);
      assert.strictEqual(pushed.length, 1);
      assert.strictEqual(pushed[0].harnessId, HARNESS_IDS.CLAUDE_CLI);
      assert.ok((pushed[0].fetchedAt ?? 0) >= before);
      assert.deepStrictEqual(pushed[0].windows, [
        ["five-hour", 59, 1785081600 * 1000],
        ["seven-day", 19, 1785427200 * 1000],
      ]);
    });

    test("feeds stdout aliases into Claude background-work tracking", () => {
      const provider = new ClaudeHarnessAdapter();
      const events = provider.parseHeadlessStdout(
        [
          {
            type: "assistant",
            message: {
              content: [
                {
                  type: "tool_use",
                  id: "toolu_stdout_background",
                  name: "Bash",
                  input: { command: "sleep 60", run_in_background: true },
                },
              ],
            },
          },
          {
            type: "user",
            message: {
              content:
                "<task-notification><tool-use-id>toolu_stdout_background</tool-use-id></task-notification>",
            },
          },
          {
            type: "assistant",
            message: { content: [], stop_reason: "end_turn" },
          },
        ]
          .map((event) => JSON.stringify(event))
          .join("")
      );

      for (const event of events) {
        provider.logParser.trackBackgroundWorkState?.(event);
      }

      assert.strictEqual(
        provider.logParser.hasPendingBackgroundWork?.(),
        false
      );
    });
  });

  suite("extractResponse", () => {
    test("should parse complete response from JSONL events", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              { type: "text", text: "Here is the analysis of your code.\n\n" },
            ],
            stop_reason: null,
          },
          sessionId: "abc-123-def-456",
        },
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "It looks good overall." }],
            stop_reason: "end_turn",
            usage: { input_tokens: 100, output_tokens: 50 },
            model: "claude-sonnet-4.5",
          },
          sessionId: "abc-123-def-456",
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(
        extractText(response),
        "Here is the analysis of your code.\n\nIt looks good overall."
      );
      assert.strictEqual(extractToolCalls(response).length, 0);
      assert.strictEqual(response.metadata.sessionId, "abc-123-def-456");
      assert.strictEqual(response.metadata.model, "claude-sonnet-4.5");
      assert.strictEqual(response.metadata.usage!.inputTokens, 100);
      assert.strictEqual(response.metadata.usage!.outputTokens, 50);
      assert.strictEqual(response.metadata.usage!.totalTokens, 150);
    });

    test("maps WebSearch to a web search row carrying its result text", () => {
      const resultText =
        'Web search results for query: "vitest version"\n\nLinks: [{"title":"vitest - npm","url":"https://www.npmjs.com/package/vitest"}]\n\nThe latest version is 5.0.5.';
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_ws",
                name: "WebSearch",
                input: { query: "vitest version" },
              },
            ],
          },
        },
        {
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_ws",
                content: resultText,
              },
            ],
          },
        },
      ];

      const normalized = normalizeCliEvents(
        parser.extractResponse(events).events
      );

      assert.deepStrictEqual(
        normalized.map((event) => event.type),
        [CLI_EVENT_TYPES.WEB_SEARCH]
      );
      assert.deepStrictEqual(normalized[0].data, {
        query: "vitest version",
        toolCallId: "toolu_ws",
        output: resultText,
        success: true,
        error: undefined,
      });
    });

    test("should handle multiple content blocks (text, thinking, tool calls)", () => {
      // Note: In Claude logs, thinking blocks use 'thinking' field, NOT 'text'
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "thinking",
                thinking: "I need to analyze this carefully...",
                signature: "test-signature",
              },
              { type: "text", text: "Based on my analysis, " },
              {
                type: "tool_use",
                name: "write_file",
                input: { path: "test.ts", content: "console.log('test');" },
                id: "tool-1",
              },
              { type: "text", text: "the file has been updated." },
            ],
            stop_reason: "end_turn",
            usage: { input_tokens: 200, output_tokens: 75 },
          },
          sessionId: "session-xyz",
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(
        extractText(response),
        "Based on my analysis, the file has been updated."
      );
      // write_file is now classified as FILE_WRITE semantic event (not generic TOOL_CALL)
      const fileWriteEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.FILE_WRITE
      );
      assert.strictEqual(fileWriteEvents.length, 1);
      assert.strictEqual(
        (fileWriteEvents[0].data as FileWriteData).path,
        "test.ts"
      );
      assert.strictEqual(
        (fileWriteEvents[0].data as FileWriteData).content,
        "console.log('test');"
      );
      assert.ok(extractThinkingBlocks(response));
      assert.strictEqual(extractThinkingBlocks(response).length, 1);
      assert.strictEqual(
        extractThinkingBlocks(response)[0].text,
        "I need to analyze this carefully..."
      );
    });

    test("should aggregate usage stats from multiple events", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Part 1" }],
            usage: { input_tokens: 50, output_tokens: 20 },
          },
        },
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Part 2" }],
            usage: { input_tokens: 30, output_tokens: 15 },
            stop_reason: "end_turn",
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(response.metadata.usage!.inputTokens, 80);
      assert.strictEqual(response.metadata.usage!.outputTokens, 35);
      assert.strictEqual(response.metadata.usage!.totalTokens, 115);
      assert.strictEqual(response.metadata.usage!.contextWindowUsedTokens, 30);
      assert.strictEqual(
        response.metadata.usage!.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
      );
    });

    test("should extract cache tokens from usage stats", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Response with cache" }],
            usage: {
              input_tokens: 100,
              output_tokens: 50,
              cache_creation_input_tokens: 1000,
              cache_read_input_tokens: 500,
              cache_creation: {
                ephemeral_5m_input_tokens: 1000,
                ephemeral_1h_input_tokens: 0,
              },
              service_tier: "standard",
            },
            stop_reason: "end_turn",
          },
          sessionId: "cache-session",
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(response.metadata.usage!.inputTokens, 100);
      assert.strictEqual(response.metadata.usage!.outputTokens, 50);
      // Cache tokens should be in metadata
      assert.ok(
        (response.metadata as any).cacheTokens,
        "Should have cacheTokens in metadata"
      );
      assert.strictEqual((response.metadata as any).cacheTokens.created, 1000);
      assert.strictEqual((response.metadata as any).cacheTokens.read, 500);
    });

    test("preserves Claude result dollars and the modelUsage breakdown", () => {
      const response = parser.extractResponse([
        {
          type: "result",
          sessionId: "result-session",
          usage: { input_tokens: 100, output_tokens: 20 },
          total_cost_usd: 0.42,
          modelUsage: {
            "claude-sonnet-4-5-20250929": {
              inputTokens: 100,
              outputTokens: 20,
              cacheReadInputTokens: 10,
              cacheCreationInputTokens: 5,
              costUSD: 0.42,
            },
          },
        },
      ] as any);

      assert.strictEqual(response.metadata.harnessReportedCostUsd, 0.42);
      assert.strictEqual(
        response.metadata.modelUsage?.["claude-sonnet-4-5-20250929"]?.costUSD,
        0.42
      );
      assert.strictEqual(response.metadata.model, "claude-sonnet-4-5-20250929");
    });

    test("uses result modelUsage totals while retaining parent context usage", () => {
      const response = parser.extractResponse([
        {
          type: "assistant",
          parent_tool_use_id: null,
          message: {
            model: "claude-opus-4-6",
            usage: {
              input_tokens: 12,
              output_tokens: 3,
              cache_read_input_tokens: 5,
            },
            content: [{ type: "text", text: "parent" }],
          },
        },
        {
          type: "assistant",
          parent_tool_use_id: "spawn",
          message: {
            model: "claude-haiku-4-5",
            usage: {
              input_tokens: 500,
              output_tokens: 20,
              cache_read_input_tokens: 100,
            },
            content: [{ type: "text", text: "child" }],
          },
        },
        {
          type: "result",
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 12,
            output_tokens: 3,
            cache_read_input_tokens: 5,
          },
          modelUsage: {
            "claude-opus-4-6": {
              inputTokens: 12,
              outputTokens: 3,
              cacheReadInputTokens: 5,
            },
            "claude-haiku-4-5": {
              inputTokens: 500,
              outputTokens: 20,
              cacheReadInputTokens: 100,
            },
          },
        },
      ] as any);
      assert.strictEqual(response.metadata.usage?.inputTokens, 512);
      assert.strictEqual(response.metadata.usage?.outputTokens, 23);
      assert.strictEqual(response.metadata.usage?.cachedInputTokens, 105);
      assert.strictEqual(response.metadata.usage?.contextWindowUsedTokens, 17);
      assert.strictEqual(
        Object.keys(response.metadata.usage?.modelUsage ?? {}).length,
        2
      );
    });

    test("should extract tool results from user events", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              { type: "text", text: "Let me search for that..." },
              {
                type: "tool_use",
                name: "Grep",
                input: {
                  pattern: "newChatSessionPerPrompt",
                  output_mode: "files_with_matches",
                },
                id: "toolu_01Q3NwTz2ifw5qBLKtrZ4zta",
              },
            ],
            stop_reason: "tool_use",
          },
          sessionId: "tool-result-session",
        },
        {
          type: "user",
          message: {
            role: "user",
            content: [
              {
                tool_use_id: "toolu_01Q3NwTz2ifw5qBLKtrZ4zta",
                type: "tool_result",
                content: "Found 13 files\nschemas/workflow-schema.yaml\n...",
              },
            ],
          },
          sessionId: "tool-result-session",
          toolUseResult: {
            mode: "files_with_matches",
            filenames: [
              "schemas/workflow-schema.yaml",
              "schemas/workflow-schema.json",
            ],
            numFiles: 13,
          },
        },
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "I found the files." }],
            stop_reason: "end_turn",
            usage: { input_tokens: 200, output_tokens: 100 },
          },
          sessionId: "tool-result-session",
        },
      ];

      const response = parser.extractResponse(events);

      // Should have text, tool call, tool result, and final text
      assert.ok(response.events.length >= 3, "Should have multiple events");

      // Find tool result event
      const toolResults = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.TOOL_RESULT
      );
      assert.strictEqual(toolResults.length, 1, "Should have one tool result");
      const toolResult = toolResults[0].data as any;
      assert.strictEqual(
        toolResult.toolCallId,
        "toolu_01Q3NwTz2ifw5qBLKtrZ4zta"
      );
      assert.strictEqual(toolResult.result.success, true);
      assert.ok(toolResult.result.output.includes("Found 13 files"));
    });

    test("should handle tool result errors from user events", () => {
      const events = [
        {
          type: "user",
          message: {
            role: "user",
            content: [
              {
                tool_use_id: "toolu_error_test",
                type: "tool_result",
                content: "Command failed with exit code 1",
                is_error: true,
              },
            ],
          },
          sessionId: "error-session",
        },
      ];

      const response = parser.extractResponse(events);

      const toolResults = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.TOOL_RESULT
      );
      assert.strictEqual(toolResults.length, 1);
      const toolResult = toolResults[0].data as any;
      assert.strictEqual(toolResult.result.success, false);
      assert.ok(toolResult.result.error);
    });

    test("should extract turn duration from system events", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Response" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 100, output_tokens: 50 },
          },
          sessionId: "duration-session",
        },
        {
          type: "system",
          subtype: "turn_duration",
          durationMs: 2500,
          timestamp: "2026-01-25T20:16:43.098Z",
          uuid: "duration-uuid",
        },
      ];

      const response = parser.extractResponse(events as BaseCliEvent[]);

      assert.strictEqual(
        response.metadata.elapsed,
        2500,
        "Should extract turn duration"
      );
    });

    test("should handle missing/corrupted data gracefully", () => {
      const events = [
        { type: "assistant" }, // Missing message
        { type: "assistant", message: {} }, // Missing content
        { type: "assistant", message: { content: null } }, // Null content
        { type: "assistant", message: { content: [{ type: "text" }] } }, // Missing text field
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Valid content" }],
            stop_reason: "end_turn",
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(extractText(response), "Valid content");
      assert.strictEqual(extractToolCalls(response).length, 0);
      assert.ok(response.metadata);
    });

    test("should return empty response for empty events array", () => {
      const response = parser.extractResponse([]);

      assert.strictEqual(extractText(response), "");
      assert.strictEqual(extractToolCalls(response).length, 0);
      assert.strictEqual(response.metadata.sessionId, undefined);
      assert.strictEqual(response.metadata.usage, undefined);
    });

    test("should extract session ID from first event with sessionId field", () => {
      const events = [
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "Response" }] },
          sessionId: "first-session",
        },
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "More" }],
            stop_reason: "end_turn",
          },
          sessionId: "second-session", // Should be ignored
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(response.metadata.sessionId, "first-session");
    });

    test("should build a rich ASK_USER_QUESTION event when AskUserQuestion is answered", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_1",
                name: "AskUserQuestion",
                input: {
                  questions: [
                    {
                      question: "Favorite animal?",
                      header: "Animal",
                      multiSelect: false,
                      options: [
                        {
                          label: "Cat",
                          description: "Feline",
                          preview: "/\\_/\\",
                        },
                        { label: "Dog", description: "Canine" },
                        {
                          label: "Bird",
                          description: 42,
                          preview: false,
                        },
                      ],
                    },
                  ],
                },
              },
            ],
            stop_reason: "tool_use",
          },
          sessionId: "s1",
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_1",
                content:
                  'Your questions have been answered: "Favorite animal?"="Cat". You can now continue with these answers in mind.',
              },
            ],
          },
          toolUseResult: {
            questions: [
              {
                question: "Favorite animal?",
                header: "Animal",
                multiSelect: false,
                options: [
                  { label: "Cat", description: "Feline", preview: "/\\_/\\" },
                  { label: "Dog", description: "Canine" },
                ],
              },
            ],
            answers: { "Favorite animal?": "Cat" },
            annotations: { "Favorite animal?": { preview: "/\\_/\\" } },
          },
        },
        {
          type: "assistant",
          message: {
            content: [{ type: "text", text: "Cat it is." }],
            stop_reason: "end_turn",
          },
        },
      ];

      const response = parser.extractResponse(events);
      const askEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.ASK_USER_QUESTION
      );
      assert.strictEqual(askEvents.length, 2, "initiated + completed events");

      const initiated = askEvents[0].data as AskUserQuestionData;
      assert.strictEqual(initiated.status, "initiated");
      assert.strictEqual(initiated.questions.length, 1);
      assert.deepStrictEqual(initiated.questions[0].options, [
        {
          label: "Cat",
          description: "Feline",
          preview: "/\\_/\\",
        },
        { label: "Dog", description: "Canine", preview: undefined },
        { label: "Bird", description: undefined, preview: undefined },
      ]);

      const completed = askEvents[1].data as AskUserQuestionData;
      assert.strictEqual(completed.status, "completed");
      assert.strictEqual(completed.questions[0].answer, "Cat");
      assert.strictEqual(completed.questions[0].answerPreview, "/\\_/\\");

      // No redundant generic TOOL_RESULT should be emitted for this block.
      assert.strictEqual(
        response.events.filter((e) => e.type === CLI_EVENT_TYPES.TOOL_RESULT)
          .length,
        0
      );
    });

    test("should keep a freeform typed reply as the answer when it doesn't match an option label", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_free",
                name: "AskUserQuestion",
                input: {
                  questions: [
                    {
                      question: "Ship it?",
                      options: [{ label: "Yes" }, { label: "No" }],
                    },
                  ],
                },
              },
            ],
            stop_reason: "tool_use",
          },
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_free",
                content: "...",
              },
            ],
          },
          toolUseResult: {
            questions: [
              {
                question: "Ship it?",
                options: [{ label: "Yes" }, { label: "No" }],
              },
            ],
            answers: { "Ship it?": "Not yet, let's wait for QA" },
          },
        },
      ];

      const response = parser.extractResponse(events);
      const completed = response.events.find(
        (e) =>
          e.type === CLI_EVENT_TYPES.ASK_USER_QUESTION &&
          (e.data as AskUserQuestionData).status === OPERATION_STATUS.COMPLETED
      )!.data as AskUserQuestionData;

      assert.strictEqual(
        completed.questions[0].answer,
        "Not yet, let's wait for QA"
      );
      assert.ok(
        !completed.questions[0].options.some(
          (o) => o.label === completed.questions[0].answer
        )
      );
    });

    test("should mark a declined AskUserQuestion as 'clarify' when the user asks to discuss it", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_2",
                name: "AskUserQuestion",
                input: {
                  questions: [
                    {
                      question: "Pick a color",
                      options: [{ label: "Red" }, { label: "Blue" }],
                    },
                  ],
                },
              },
            ],
            stop_reason: "tool_use",
          },
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_2",
                is_error: true,
                content: "The user doesn't want to proceed with this tool use.",
              },
            ],
          },
          toolUseResult:
            "Error: The user doesn't want to proceed with this tool use.",
          userFeedback:
            "The user wants to clarify these questions.\n    This means they may have additional information, context or questions for you.",
        },
      ];

      const response = parser.extractResponse(events);
      const askEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.ASK_USER_QUESTION
      );
      assert.strictEqual(askEvents.length, 2);

      const declined = askEvents[1].data as AskUserQuestionData;
      assert.strictEqual(declined.status, OPERATION_STATUS.FAILED);
      assert.strictEqual(declined.declined?.reason, "clarify");
      // The decline carries no structured questions of its own — the shared
      // normalizer backfills them from the INITIATED event at render time.
      assert.strictEqual(declined.questions.length, 0);
    });

    test("should mark a plain AskUserQuestion decline as 'rejected'", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_3",
                name: "AskUserQuestion",
                input: {
                  questions: [{ question: "Continue?", options: [] }],
                },
              },
            ],
            stop_reason: "tool_use",
          },
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_3",
                is_error: true,
                content: "The user doesn't want to proceed with this tool use.",
              },
            ],
          },
          toolUseResult: "User rejected tool use",
        },
      ];

      const response = parser.extractResponse(events);
      const declined = response.events.find(
        (e) =>
          e.type === CLI_EVENT_TYPES.ASK_USER_QUESTION &&
          (e.data as AskUserQuestionData).status === OPERATION_STATUS.FAILED
      )?.data as AskUserQuestionData | undefined;

      assert.ok(declined);
      assert.strictEqual(declined!.declined?.reason, "rejected");
    });

    test("should not attribute a rejected non-AskUserQuestion tool call to ASK_USER_QUESTION", () => {
      const events = [
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "toolu_edit",
                name: "edit",
                input: {
                  file_path: "a.ts",
                  old_string: "x",
                  new_string: "y",
                },
              },
            ],
            stop_reason: "tool_use",
          },
        },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_edit",
                is_error: true,
                content: "The user doesn't want to proceed with this tool use.",
              },
            ],
          },
          toolUseResult: "User rejected tool use",
        },
      ];

      const response = parser.extractResponse(events);
      assert.strictEqual(
        response.events.filter(
          (e) => e.type === CLI_EVENT_TYPES.ASK_USER_QUESTION
        ).length,
        0
      );
      assert.strictEqual(
        response.events.filter((e) => e.type === CLI_EVENT_TYPES.TOOL_RESULT)
          .length,
        1
      );
    });
  });

  suite("extractStructuredEventsFromEvent", () => {
    test("should correct FILE_EDIT line numbers from toolUseResult.structuredPatch during live streaming", () => {
      // Regression test: the INITIATED FILE_EDIT built from the tool_use block
      // only has the bare old_string/new_string snippet (no line numbers), so
      // DiffView diffs the snippet against itself and every hunk starts at
      // line 1. The paired `user` tool_result event carries the CLI's
      // toolUseResult.structuredPatch with the real file offset — streaming
      // must surface a COMPLETED FILE_EDIT event carrying it, the same way
      // extractResponse() does for the final history, or the live diff never
      // corrects itself mid-run.
      const initiatedEvents = parser.extractStructuredEventsFromEvent({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_edit_golden",
              name: "Edit",
              input: {
                file_path: "golden.txt",
                old_string: "before",
                new_string: "after",
              },
            },
          ],
        },
        timestamp: "2026-07-26T12:00:01.000Z",
      } as unknown as BaseCliEvent);

      assert.strictEqual(initiatedEvents.length, 1);
      assert.strictEqual(initiatedEvents[0].type, CLI_EVENT_TYPES.FILE_EDIT);
      assert.strictEqual(
        (initiatedEvents[0].data as any).structuredPatch,
        undefined
      );

      const completedEvents = parser.extractStructuredEventsFromEvent({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_edit_golden",
              content: "Updated golden.txt",
            },
          ],
        },
        toolUseResult: {
          type: "edit",
          filePath: "golden.txt",
          oldString: "before",
          newString: "after",
          structuredPatch: [
            {
              oldStart: 482,
              oldLines: 1,
              newStart: 482,
              newLines: 1,
              lines: ["-before", "+after"],
            },
          ],
        },
        timestamp: "2026-07-26T12:00:02.000Z",
      } as unknown as BaseCliEvent);

      const fileEditEvents = completedEvents.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_EDIT
      );
      assert.strictEqual(fileEditEvents.length, 1);
      const hunks = (fileEditEvents[0].data as any).structuredPatch as
        Array<{ oldStart: number; newStart: number }> | undefined;
      assert.ok(hunks && hunks.length > 0, "expected structuredPatch hunks");
      assert.strictEqual(hunks[0].oldStart, 482);
      assert.strictEqual(hunks[0].newStart, 482);
    });

    test("should preserve Claude read ranges from offset/limit and confirm them from toolUseResult.file", () => {
      const initiatedEvents = parser.extractStructuredEventsFromEvent({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_read_segment",
              name: "Read",
              input: {
                file_path: "src/example.ts",
                offset: 12,
                limit: 13,
              },
            },
          ],
        },
        timestamp: "2026-07-26T12:00:01.000Z",
      } as unknown as BaseCliEvent);

      assert.strictEqual(initiatedEvents.length, 1);
      assert.strictEqual(initiatedEvents[0].type, CLI_EVENT_TYPES.FILE_READ);
      assert.strictEqual((initiatedEvents[0].data as any).lineStart, 12);
      assert.strictEqual((initiatedEvents[0].data as any).lineEnd, 24);

      const completedEvents = parser.extractStructuredEventsFromEvent({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_read_segment",
              content: "file contents",
            },
          ],
        },
        toolUseResult: {
          type: "text",
          file: {
            filePath: "src/example.ts",
            content: "file contents",
            startLine: 12,
            numLines: 13,
            totalLines: 400,
          },
        },
        timestamp: "2026-07-26T12:00:02.000Z",
      } as unknown as BaseCliEvent);

      const fileReadEvents = completedEvents.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_READ
      );
      assert.strictEqual(fileReadEvents.length, 1);
      assert.strictEqual((fileReadEvents[0].data as any).lineStart, 12);
      assert.strictEqual((fileReadEvents[0].data as any).lineEnd, 24);
    });

    test("should tag the completed FILE_READ with the originating tool_use id so it merges with its INITIATED event instead of duplicating", () => {
      const initiatedEvents = parser.extractStructuredEventsFromEvent({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_read_dedup",
              name: "Read",
              input: { file_path: "src/example.ts" },
            },
          ],
        },
        timestamp: "2026-07-26T12:00:01.000Z",
      } as unknown as BaseCliEvent);

      const completedEvents = parser.extractStructuredEventsFromEvent({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_read_dedup",
              content: '1\timport React from "react";\n',
            },
          ],
        },
        toolUseResult: {
          type: "text",
          file: {
            filePath: "src/example.ts",
            content: 'import React from "react";\n',
            startLine: 1,
            numLines: 1,
            totalLines: 1,
          },
        },
        timestamp: "2026-07-26T12:00:02.000Z",
      } as unknown as BaseCliEvent);

      const completedFileRead = completedEvents.find(
        (event) => event.type === CLI_EVENT_TYPES.FILE_READ
      );
      assert.strictEqual(
        (completedFileRead?.data as any).toolCallId,
        "toolu_read_dedup"
      );

      const normalized = normalizeCliEvents([
        ...initiatedEvents,
        ...completedEvents,
      ]);
      const fileReadRows = normalized.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_READ
      );
      assert.strictEqual(
        fileReadRows.length,
        1,
        "expected the initiated and completed reads to merge into a single row"
      );
    });

    test("should not surface a line range for a whole-file read", () => {
      const completedEvents = parser.extractStructuredEventsFromEvent({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_read_whole",
              content: "file contents",
            },
          ],
        },
        toolUseResult: {
          type: "text",
          file: {
            filePath: "src/example.ts",
            content: "file contents",
            startLine: 1,
            numLines: 89,
            totalLines: 89,
          },
        },
        timestamp: "2026-07-26T12:00:02.000Z",
      } as unknown as BaseCliEvent);

      const fileReadEvents = completedEvents.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_READ
      );
      assert.strictEqual(fileReadEvents.length, 1);
      assert.strictEqual((fileReadEvents[0].data as any).lineStart, undefined);
      assert.strictEqual((fileReadEvents[0].data as any).lineEnd, undefined);
    });
  });

  suite("isComplete", () => {
    test("should detect completion via stop_reason", () => {
      const completeEvents = [
        { type: "assistant", message: { stop_reason: "end_turn" } },
        { type: "assistant", message: { stop_reason: "max_tokens" } },
        { type: "assistant", message: { stop_reason: "stop_sequence" } },
      ];

      for (const event of completeEvents) {
        assert.strictEqual(
          parser.isComplete(event),
          true,
          `Should detect completion for stop_reason: ${event.message.stop_reason}`
        );
      }
    });

    test("should not detect completion when stop_reason is null", () => {
      const incompleteEvent = {
        type: "assistant",
        message: { stop_reason: null },
      };

      assert.strictEqual(parser.isComplete(incompleteEvent), false);
    });

    test("should not detect completion when stop_reason is tool_use (intermediate state)", () => {
      // tool_use means Claude paused to execute a tool and will continue after
      const intermediateEvent = {
        type: "assistant",
        message: { stop_reason: "tool_use" },
      };

      assert.strictEqual(
        parser.isComplete(intermediateEvent),
        false,
        "tool_use is an intermediate state, not final completion"
      );
    });

    test("should not detect completion when stop_reason is undefined", () => {
      const incompleteEvent = {
        type: "assistant",
        message: {},
      };

      assert.strictEqual(parser.isComplete(incompleteEvent), false);
    });

    test("should not detect completion for non-assistant events", () => {
      const nonAssistantEvents = [
        { type: "user", message: { stop_reason: "end_turn" } },
        { type: "queue-operation", message: { stop_reason: "end_turn" } },
      ];

      for (const event of nonAssistantEvents) {
        assert.strictEqual(
          parser.isComplete(event),
          false,
          `Should not detect completion for type: ${event.type}`
        );
      }
    });

    test("should handle missing message field", () => {
      const event = { type: "assistant" };
      assert.strictEqual(parser.isComplete(event), false);
    });
  });
  suite("extractSessionId", () => {
    test("should extract session ID from events", () => {
      const events = [
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "Response" }] },
          sessionId: "extracted-session-id",
        },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, "extracted-session-id");
    });

    test("should return null when no sessionId in events", () => {
      const events = [
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "Response" }] },
        },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, null);
    });

    test("should return null for empty events array", () => {
      const sessionId = parser.extractSessionId([]);
      assert.strictEqual(sessionId, null);
    });
  });

  suite("background work tracking", () => {
    test("should track confirmed asynchronous Agent launches until notification", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_async_agent",
              name: "Agent",
              input: {
                description: "Research the implementation",
                subagent_type: "Explore",
              },
            },
          ],
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_async_agent",
              content: [
                {
                  type: "text",
                  text: "Async agent launched successfully.\nThe agent is working in the background.",
                },
              ],
            },
          ],
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content:
            "<task-notification><tool-use-id>toolu_async_agent</tool-use-id></task-notification>",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should ignore synchronous and failed Agent launches", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_sync_agent",
              name: "Agent",
              input: {
                description: "Run synchronously",
                run_in_background: false,
              },
            },
          ],
        },
      });

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_sync_agent",
              content: "Synchronous agent result",
            },
          ],
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_failed_agent",
              name: "Agent",
              input: {
                description: "Attempt an async launch",
              },
            },
          ],
        },
      });

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_failed_agent",
              is_error: true,
              content: "Agent launch failed",
            },
          ],
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should clear pending background work from string task notifications", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_background_1",
              name: "Bash",
              input: {
                command: "sleep 60",
                run_in_background: true,
              },
            },
          ],
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content:
            "<task-notification>\n" +
            "<task-id>abc123</task-id>\n" +
            "<tool-use-id>toolu_background_1</tool-use-id>\n" +
            "<status>completed</status>\n" +
            "</task-notification>",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should keep background work pending while its notification is only queued", () => {
      const notification =
        "<task-notification><tool-use-id>toolu_background_queue</tool-use-id></task-notification>";

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_background_queue",
              name: "Bash",
              input: { run_in_background: true },
            },
          ],
        },
      });

      parser.trackBackgroundWorkState({
        type: "queue-operation",
        operation: "enqueue",
        content: notification,
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      // Queue bookkeeping can be written immediately before the current turn's
      // Stop. Only the subsequently delivered user event may release the hold.
      parser.trackBackgroundWorkState({
        type: "queue-operation",
        operation: "dequeue",
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content: notification,
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should clear pending background work from attachment notifications", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_background_attachment",
              name: "Bash",
              input: { run_in_background: true },
            },
          ],
        },
      });

      parser.trackBackgroundWorkState({
        type: "attachment",
        attachment: {
          prompt:
            "<task-notification><tool-use-id>toolu_background_attachment</tool-use-id></task-notification>",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should clear pending background work from a headless stdout task_notification", () => {
      // Shape captured from Claude Code 2.1.325 `-p --output-format
      // stream-json`: stdout has no `<task-notification>` text, only this
      // system record. It clears the launch without awaiting a resumed turn.
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_headless_bg",
              name: "Bash",
              input: { command: "node probe.js", run_in_background: true },
            },
          ],
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "system",
        subtype: "task_notification",
        task_id: "busi6rme3",
        tool_use_id: "toolu_headless_bg",
        status: "completed",
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should clear a stopped background task without waiting for a notification", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_background_stopped",
              name: "Bash",
              input: { command: "npm test", run_in_background: true },
            },
          ],
          stop_reason: "tool_use",
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_background_stopped",
              content: "Command running in background with ID: task-stopped.",
              is_error: false,
            },
          ],
        },
        toolUseResult: { backgroundTaskId: "task-stopped" },
      });

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_task_stop",
              name: "TaskStop",
              input: { task_id: "task-stopped" },
            },
          ],
          stop_reason: "tool_use",
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_task_stop",
              content: '{"message":"Successfully stopped task"}',
            },
          ],
        },
        toolUseResult: {
          message: "Successfully stopped task: task-stopped",
          task_id: "task-stopped",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should retain background work when TaskStop fails", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_background_not_stopped",
              name: "Bash",
              input: { command: "npm test", run_in_background: true },
            },
          ],
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_background_not_stopped",
              content: "Command running in background.",
            },
          ],
        },
        toolUseResult: { backgroundTaskId: "task-not-stopped" },
      });
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_failed_task_stop",
              name: "TaskStop",
              input: { task_id: "task-not-stopped" },
            },
          ],
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_failed_task_stop",
              content: "Task was not stopped",
              is_error: true,
            },
          ],
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
    });

    test("should clear a stopped Monitor, whose launch result names its task as taskId", () => {
      // Real capture: a Monitor's result carries `toolUseResult.taskId`, not
      // `backgroundTaskId`, and a stopped task never sends a notification —
      // this Monitor used to stay pending for the rest of the session.
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_monitor_stopped",
              name: "Monitor",
              input: { description: "bisect results", timeout_ms: 1800000 },
            },
          ],
          stop_reason: "tool_use",
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_monitor_stopped",
              content:
                "Monitor started (task b24c70xkd, expires in 30m unless the source ends first).",
            },
          ],
        },
        toolUseResult: {
          taskId: "b24c70xkd",
          timeoutMs: 1800000,
          persistent: false,
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      assert.strictEqual(
        parser.getBackgroundWorkHoldSnapshot().pendingTasks[0]?.taskId,
        "b24c70xkd"
      );

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_monitor_task_stop",
              name: "TaskStop",
              input: { task_id: "b24c70xkd" },
            },
          ],
          stop_reason: "tool_use",
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_monitor_task_stop",
              content:
                '{"message":"Successfully stopped task: b24c70xkd","task_id":"b24c70xkd"}',
            },
          ],
        },
        toolUseResult: {
          message: "Successfully stopped task: b24c70xkd",
          task_id: "b24c70xkd",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should track a foreground Bash call auto-promoted to background after it times out", () => {
      // No run_in_background on the input at all: the call started as an
      // ordinary synchronous Bash command and only became background because
      // it exceeded its own timeout mid-execution. That promotion is visible
      // solely via toolUseResult.backgroundTaskId on the result.
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_timeout_promoted",
              name: "Bash",
              input: { command: "npm test", timeout: 180000 },
            },
          ],
          stop_reason: "tool_use",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_timeout_promoted",
              content:
                "Command did not complete within its 180s timeout and was moved to the background (ID: task-promoted).",
              is_error: false,
            },
          ],
        },
        toolUseResult: {
          backgroundTaskId: "task-promoted",
          timedOutAfterMs: 180000,
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content:
            "<task-notification><tool-use-id>toolu_timeout_promoted</tool-use-id></task-notification>",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("describes pending tasks by description, command, tool, and Claude task id", () => {
      // Feeds the Stop-absorbed row in the output pane: a user watching a held
      // step needs to know which background process it is waiting on.
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_explicit",
              name: "Bash",
              input: {
                command: "npm run test:harness",
                description: "Run full real-harness test suite",
                run_in_background: true,
              },
            },
            {
              type: "tool_use",
              id: "toolu_promoted",
              name: "PowerShell",
              input: { command: "npm test", timeout: 600000 },
            },
          ],
          stop_reason: "tool_use",
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_explicit",
              content: "Command running in background with ID: b2gz1o2ty.",
            },
          ],
        },
        toolUseResult: { backgroundTaskId: "b2gz1o2ty" },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_promoted",
              content:
                "Command did not complete within its 600s timeout and was moved to the background (ID: beul1f741).",
            },
          ],
        },
        toolUseResult: { backgroundTaskId: "beul1f741" },
      });

      assert.deepStrictEqual(parser.getBackgroundWorkHoldSnapshot(), {
        pendingTasks: [
          {
            toolName: "Bash",
            description: "Run full real-harness test suite",
            command: "npm run test:harness",
            taskId: "b2gz1o2ty",
          },
          { toolName: "PowerShell", command: "npm test", taskId: "beul1f741" },
        ],
        awaitingResumedTurn: false,
      });

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content:
            "<task-notification><tool-use-id>toolu_explicit</tool-use-id></task-notification>",
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content:
            "<task-notification><tool-use-id>toolu_promoted</tool-use-id></task-notification>",
        },
      });

      assert.deepStrictEqual(parser.getBackgroundWorkHoldSnapshot(), {
        pendingTasks: [],
        awaitingResumedTurn: true,
      });
    });

    test("should track concurrent PowerShell, Bash, and Monitor work through the resumed turn", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_powershell",
              name: "PowerShell",
              input: { run_in_background: true },
            },
          ],
          stop_reason: "tool_use",
        },
      });

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_monitor",
              name: "Monitor",
              input: { persistent: false },
            },
          ],
          stop_reason: "tool_use",
        },
      });
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_monitor",
              content:
                "Monitor started (task monitor-1, timeout 900000ms). You will be notified on each event.",
            },
          ],
        },
      });

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_bash",
              name: "Bash",
              input: { run_in_background: true },
            },
          ],
          stop_reason: "tool_use",
        },
      });

      for (const toolUseId of [
        "toolu_powershell",
        "toolu_bash",
        "toolu_monitor",
      ]) {
        parser.trackBackgroundWorkState({
          type: "user",
          message: {
            content:
              `<task-notification><tool-use-id>${toolUseId}</tool-use-id>` +
              "</task-notification>",
          },
        });
      }

      // Delivery clears all task IDs, but it also schedules an auto-resumed
      // turn, so the Stop preceding these notifications is still not final.
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "tool_use" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [{ type: "text", text: "Tests pass." }],
          stop_reason: "end_turn",
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should keep pending background work for unmatched notifications", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_background_2",
              name: "Bash",
              input: { run_in_background: true },
            },
          ],
        },
      });

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content:
            "<task-notification><tool-use-id>toolu_other</tool-use-id></task-notification>",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
    });

    test("should hold completion for a Workflow launch until its notification's resumed turn ends", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_workflow",
              name: "Workflow",
              input: { script: "export const meta = { name: 'sweep' }" },
            },
          ],
        },
      });
      // A Workflow call has no run_in_background input: only its result,
      // whose shape was captured from Claude Code 2.1.310, says it launched.
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_workflow",
              content: "Workflow launched in background. Task ID: whovzfsh4",
            },
          ],
        },
        toolUseResult: {
          status: "async_launched",
          taskId: "whovzfsh4",
          taskType: "local_workflow",
          workflowName: "sweep",
          runId: "wf_57a5fed4-5cd",
          summary: "Sweep src/ for arbitrary timeouts",
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      assert.strictEqual(
        parser.getBackgroundWorkHoldSnapshot().pendingTasks[0]?.description,
        "Sweep src/ for arbitrary timeouts"
      );

      // The turn that launched it ends while the workflow runs.
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content:
            "<task-notification>\n<task-id>whovzfsh4</task-id>\n" +
            "<tool-use-id>toolu_workflow</tool-use-id>\n" +
            "<status>completed</status>\n</task-notification>",
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should consume a task-notification missing <tool-use-id> via <task-id> correlated from an Agent launch's agentId", () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_resumed_agent",
              name: "Agent",
              input: { description: "Investigate", subagent_type: "fork" },
            },
          ],
        },
      });

      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_resumed_agent",
              content: [
                {
                  type: "text",
                  text: "Async agent launched successfully.\nThe agent is working in the background.",
                },
              ],
            },
          ],
        },
        toolUseResult: {
          isAsync: true,
          status: "async_launched",
          agentId: "agent-task-id",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      // A resumed agent's later stop can notify without a <tool-use-id> tag —
      // only <task-id> identifies which launch finished.
      parser.trackBackgroundWorkState({
        type: "user",
        message: {
          role: "user",
          content:
            "<task-notification>\n" +
            "<task-id>agent-task-id</task-id>\n" +
            "<status>completed</status>\n" +
            "</task-notification>",
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: { content: [], stop_reason: "end_turn" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("should reset background-work tracking at the start of a new session discovery", async () => {
      parser.trackBackgroundWorkState({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_leaked_launch",
              name: "Bash",
              input: { command: "sleep 60", run_in_background: true },
            },
          ],
        },
      });

      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      // discoverSessionLog is the boundary for a brand-new claude-cli
      // execution on this reused parser instance (see ClaudeHarnessAdapter —
      // one ClaudeLogParser lives for the process lifetime). An aborted
      // signal short-circuits before any filesystem work, isolating just
      // the reset behavior.
      const controller = new AbortController();
      controller.abort();
      const result = await parser.discoverSessionLog(
        "unrelated prompt",
        new Date(),
        undefined,
        controller.signal
      );

      assert.strictEqual(result, null);
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });
  });

  suite("classifyUserEvent", () => {
    test("should classify string task notifications as resume signals", () => {
      const classification = parser.classifyUserEvent(
        {
          type: "user",
          message: {
            role: "user",
            content:
              "<task-notification><tool-use-id>toolu_1</tool-use-id></task-notification>",
          },
        },
        {}
      );

      assert.strictEqual(classification, "resume-signal");
    });

    test("should classify string dispatched prompts as prompts sent to a running terminal", () => {
      const classification = parser.classifyUserEvent(
        {
          type: "user",
          message: {
            role: "user",
            content: "Use these file references @C:\\dev\\ctrlyoke\\file.ts",
          },
        },
        {
          dispatchedPromptText:
            "Use these file references @C:\\dev\\ctrlyoke\\file.ts",
        }
      );

      assert.strictEqual(classification, "injected-prompt");
    });

    test("preserves dispatched-prompt echo matching behavior", () => {
      assertDispatchedPromptEchoClassifications(
        (loggedText, dispatchedPromptText) =>
          parser.classifyUserEvent(
            {
              type: "user",
              message: { role: "user", content: loggedText },
            },
            { dispatchedPromptText }
          ),
        "human-steer"
      );
    });

    test("should classify a CLI-injected isMeta message as a system message", () => {
      const resizeNote =
        "[Image: original 3390x748, displayed at 2000x441. Multiply coordinates by 1.70 to map to original image.]";
      const event = {
        type: "user",
        isMeta: true,
        message: { role: "user", content: resizeNote },
      };

      assert.strictEqual(parser.classifyUserEvent(event, {}), "system-message");
      assert.strictEqual(parser.extractUserSteerText(event), resizeNote);
      assert.strictEqual(
        parser.classifyUserEvent({ ...event, isMeta: false }, {}),
        "human-steer"
      );
    });

    test("should classify a compaction summary as a system message", () => {
      const summary =
        "This session is being continued from a previous conversation that ran out of context.";
      const event = {
        type: "user",
        isCompactSummary: true,
        isVisibleInTranscriptOnly: true,
        turnOrigin: "human",
        message: { role: "user", content: summary },
      };

      assert.strictEqual(parser.classifyUserEvent(event, {}), "system-message");
      assert.strictEqual(parser.extractUserSteerText(event), summary);
    });

    test("should not classify a subagent's prompt as a human steer", () => {
      const prompt = "You are bug-hunting in the ctrlyoke repo.";
      const subagentPrompt = {
        type: "user",
        parent_tool_use_id: "toolu_agent",
        message: { role: "user", content: [{ type: "text", text: prompt }] },
      };

      assert.strictEqual(parser.classifyUserEvent(subagentPrompt, {}), "other");
      assert.strictEqual(
        parser.classifyUserEvent(
          { ...subagentPrompt, parent_tool_use_id: null },
          {}
        ),
        "human-steer"
      );
    });

    // A message typed while a turn is running is absorbed into that turn and
    // logged only as a `queued_command` attachment, never as a `user` event.
    const midTurnSteer = (attachment: Record<string, unknown>) => ({
      type: "attachment",
      attachment: {
        type: "queued_command",
        prompt: "in celcius",
        commandMode: "prompt",
        origin: { kind: "human" },
        humanTurn: true,
        ...attachment,
      },
    });

    test("should classify a mid-turn queued human message as a human steer", () => {
      const event = midTurnSteer({});

      assert.strictEqual(parser.classifyUserEvent(event, {}), "human-steer");
      assert.strictEqual(parser.extractUserSteerText(event), "in celcius");
    });

    test("should classify a queued human message without an origin as a human steer", () => {
      const event = midTurnSteer({ origin: undefined });

      assert.strictEqual(parser.classifyUserEvent(event, {}), "human-steer");
    });

    test("should not classify queued task notifications or non-human commands as human steers", () => {
      const notification = midTurnSteer({
        commandMode: "task-notification",
        prompt:
          "<task-notification><tool-use-id>toolu_1</tool-use-id></task-notification>",
      });
      const nonHuman = midTurnSteer({ origin: { kind: "system" } });

      assert.strictEqual(parser.classifyUserEvent(notification, {}), "other");
      assert.strictEqual(parser.extractUserSteerText(notification), undefined);
      assert.strictEqual(parser.classifyUserEvent(nonHuman, {}), "other");
      assert.strictEqual(parser.extractUserSteerText(nonHuman), undefined);
    });

    test("should classify a queued copy of the dispatched prompt as an sent prompt", () => {
      assert.strictEqual(
        parser.classifyUserEvent(midTurnSteer({}), {
          dispatchedPromptText: "in celcius",
        }),
        "injected-prompt"
      );
    });
  });

  suite("readNewLines", () => {
    test("should read and parse JSONL file incrementally", async () => {
      const events = [
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "Line 1" }] },
        },
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "Line 2" }] },
        },
      ];

      const filePath = createTempJsonlFile(events);

      try {
        // First read - should get all events
        const firstRead = await parser.readNewLines(filePath);
        assert.strictEqual(firstRead.length, 2);
        assert.strictEqual(
          (firstRead[0] as any).message.content[0].text,
          "Line 1"
        );
        assert.strictEqual(
          (firstRead[1] as any).message.content[0].text,
          "Line 2"
        );

        // Second read - should get no new events (incremental)
        const secondRead = await parser.readNewLines(filePath);
        assert.strictEqual(secondRead.length, 0);

        // Append new event
        fs.appendFileSync(
          filePath,
          "\n" +
            JSON.stringify({
              type: "assistant",
              message: { content: [{ type: "text", text: "Line 3" }] },
            }),
          "utf8"
        );

        // Third read - should get only new event
        const thirdRead = await parser.readNewLines(filePath);
        assert.strictEqual(thirdRead.length, 1);
        assert.strictEqual(
          (thirdRead[0] as any).message.content[0].text,
          "Line 3"
        );
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should handle malformed JSON lines gracefully", async () => {
      const filePath = createTempJsonlFile([{ type: "valid", data: "line1" }]);

      try {
        // Append malformed JSON
        fs.appendFileSync(filePath, "\n{invalid json}\n", "utf8");
        fs.appendFileSync(
          filePath,
          JSON.stringify({ type: "valid", data: "line3" }) + "\n",
          "utf8"
        );

        const events = await parser.readNewLines(filePath);

        // Should skip malformed line and continue
        assert.strictEqual(events.length, 2); // First read gets initial event + valid line (malformed skipped)
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should return empty array for non-existent file", async () => {
      const events = await parser.readNewLines("/nonexistent/file.jsonl");
      assert.strictEqual(events.length, 0);
    });
  });
});

// ============================================================================
// CopilotLogParser Tests
// ============================================================================

suite("CopilotLogParser", () => {
  let parser: CopilotLogParser;

  setup(() => {
    parser = new CopilotLogParser();
  });

  test("applies Copilot subagent lifecycle events only to task calls in the final parse", () => {
    const start = (toolCallId: string, toolName: string): BaseCliEvent => ({
      type: "tool.execution_start",
      data: { toolCallId, toolName, arguments: { description: toolCallId } },
    });
    const started = (toolCallId: string): BaseCliEvent => ({
      type: "subagent.started",
      data: { toolCallId, agentName: "agent", agentDisplayName: "Agent" },
    });
    const output = parser.extractResponse([
      start("spawn", "task"),
      start("other", "custom_tool"),
      started("spawn"),
      started("other"),
    ]);
    const spawnOf = (id: string) =>
      (
        output.events.find(
          (event) =>
            event.type === CLI_EVENT_TYPES.TOOL_CALL &&
            (event.data as ToolCall).id === id
        )?.data as ToolCall | undefined
      )?.subagentSpawn;

    assert.ok(spawnOf("spawn"), "the task call keeps its spawn card");
    assert.strictEqual(spawnOf("other"), undefined);
  });

  test("attributes Copilot subagent events and shell output across interleaved children", () => {
    const events: BaseCliEvent[] = [
      {
        type: "tool.execution_start",
        data: {
          toolCallId: "spawn-a",
          toolName: "task",
          arguments: { description: "A", prompt: "do A" },
        },
      },
      {
        type: "tool.execution_start",
        data: {
          toolCallId: "spawn-b",
          toolName: "task",
          arguments: { description: "B", prompt: "do B" },
        },
      },
      {
        type: "subagent.started",
        data: {
          toolCallId: "spawn-a",
          agentName: "agent-a",
          agentDisplayName: "Alpha",
          agentDescription: "Read alpha",
          executionMode: "sync",
        },
      },
      {
        type: "subagent.started",
        data: {
          toolCallId: "spawn-b",
          agentName: "agent-b",
          agentDisplayName: "Beta",
          agentDescription: "Read beta",
          executionMode: "sync",
        },
      },
      {
        type: "assistant.message",
        data: {
          content: "A thinking",
          reasoningText: "reason A",
          parentToolCallId: "spawn-a",
        },
      },
      {
        type: "tool.execution_start",
        data: {
          toolCallId: "child-a",
          toolName: "powershell",
          arguments: {},
          parentToolCallId: "spawn-a",
        },
      },
      {
        type: "tool.execution_start",
        data: {
          toolCallId: "child-b",
          toolName: "powershell",
          arguments: {},
          parentToolCallId: "spawn-b",
        },
      },
      {
        type: "tool.shell_output",
        data: { toolCallId: "child-b", text: "B output" },
      },
      {
        type: "tool.shell_output",
        data: { toolCallId: "child-a", text: "A output" },
      },
      {
        type: "subagent.completed",
        data: { toolCallId: "spawn-a", agentDisplayName: "Alpha" },
      },
    ];
    const output = parser.extractResponse(events);
    assert.ok(
      output.events.some(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          event.subagent?.parentToolCallId === "spawn-a"
      )
    );
    const calls = output.events.filter(
      (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
    );
    assert.strictEqual(
      (calls[0].data as ToolCall).subagentSpawn?.description,
      "Read alpha"
    );
    assert.strictEqual(
      (calls[0].data as ToolCall).subagentSpawn?.state,
      "completed"
    );

    const streaming = new CopilotLogParser();
    const childStart = streaming.extractStructuredEventsFromEvent(events[5]);
    streaming.extractStructuredEventsFromEvent(events[6]);
    const shellOutput = streaming.extractStructuredEventsFromEvent(events[7]);
    assert.strictEqual(childStart[0].subagent?.parentToolCallId, "spawn-a");
    assert.strictEqual(shellOutput[0].subagent?.parentToolCallId, "spawn-b");
    assert.strictEqual(
      streaming.classifyUserEvent(
        {
          type: "user.message",
          data: { source: "agent-child", content: "child prompt" },
        },
        {}
      ),
      "other"
    );
  });

  test("attributes subagent tool events by envelope agentId (Copilot 1.0.114+)", () => {
    const events = [
      {
        type: "tool.execution_start",
        data: { toolCallId: "spawn-a", toolName: "task", arguments: {} },
      },
      {
        type: "subagent.started",
        agentId: "agent-a",
        data: { toolCallId: "spawn-a", agentDisplayName: "Alpha" },
      },
      {
        type: "tool.execution_start",
        agentId: "agent-a",
        data: {
          toolCallId: "child-a",
          toolName: "powershell",
          arguments: { command: "echo a" },
        },
      },
      {
        type: "tool.shell_output",
        data: { toolCallId: "child-a", text: "a" },
      },
    ] as unknown as BaseCliEvent[];

    const output = new CopilotLogParser().extractResponse(events);
    const attributed = output.events.filter(
      (event) => event.subagent?.parentToolCallId === "spawn-a"
    );
    assert.ok(
      attributed.some((event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND),
      "the child's command is attributed to its spawn call"
    );
    assert.ok(
      !output.events.some(
        (event) =>
          event.type === CLI_EVENT_TYPES.TOOL_CALL &&
          event.subagent !== undefined
      ),
      "the spawn call itself is not attributed to a subagent"
    );

    const streaming = new CopilotLogParser();
    streaming.extractStructuredEventsFromEvent(events[1]);
    const childStart = streaming.extractStructuredEventsFromEvent(events[2]);
    const shellOutput = streaming.extractStructuredEventsFromEvent(events[3]);
    assert.strictEqual(childStart[0].subagent?.parentToolCallId, "spawn-a");
    assert.strictEqual(shellOutput[0].subagent?.parentToolCallId, "spawn-a");
  });

  test("normalizes Copilot tool start, completion, and result triples into one row", () => {
    const scenarios = [
      {
        toolCallId: "call_mcp_claim",
        toolName: "ctrlyoke-claim_paths",
        arguments: { paths: ["a.txt"], reason: "probe" },
        output: "claimed",
      },
      {
        toolCallId: "call_report_intent",
        toolName: "report_intent",
        arguments: { intent: "review" },
        output: "reported",
      },
    ];

    for (const scenario of scenarios) {
      const copilotEvents: BaseCliEvent[] = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: scenario.toolCallId,
            toolName: scenario.toolName,
            arguments: scenario.arguments,
            ...(scenario.toolName === "ctrlyoke-claim_paths" && {
              toolTitle: "claim_paths",
              mcpServerName: "ctrlyoke",
              mcpConfigServerName: "ctrlyoke",
              mcpTransport: "stdio",
              mcpConfigSource: "user",
              mcpToolName: "claim_paths",
            }),
          },
          timestamp: 1,
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: scenario.toolCallId,
            success: true,
            result: { content: scenario.output },
          },
          timestamp: 2,
        },
      ];
      const streamingParser = new CopilotLogParser();
      const mappedEvents: CliEvent[] = copilotEvents.flatMap((event) =>
        streamingParser.extractStructuredEventsFromEvent(event)
      );

      const normalized = normalizeCliEvents(mappedEvents);

      assert.strictEqual(normalized.length, 1, scenario.toolName);
      const toolCall = normalized[0].data as ToolCall;
      assert.deepStrictEqual(toolCall.parameters, scenario.arguments);
      assert.deepStrictEqual(toolCall.result, {
        success: true,
        output: scenario.output,
        error: undefined,
      });
      assert.strictEqual(
        normalized[0].type === CLI_EVENT_TYPES.MCP_TOOL_CALL
          ? (normalized[0].data as { toolCallId?: string }).toolCallId
          : toolCall.id,
        scenario.toolCallId
      );
    }
  });

  test("classifies Copilot MCP calls from the structured identity fixture", () => {
    const fixturePath = path.resolve(
      __dirname,
      "../../../../src/test/fixtures/copilot/mcp-tool-call.jsonl"
    );
    const rawEvents = fs
      .readFileSync(fixturePath, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as BaseCliEvent);
    const streamingParser = new CopilotLogParser();
    const mappedEvents = rawEvents.flatMap((event) =>
      streamingParser.extractStructuredEventsFromEvent(event)
    );

    const normalized = normalizeCliEvents(mappedEvents);
    const mcpCalls = normalized.filter(
      (event) => event.type === CLI_EVENT_TYPES.MCP_TOOL_CALL
    );
    const genericCalls = normalized.filter(
      (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
    );

    assert.strictEqual(mcpCalls.length, 1);
    assert.deepStrictEqual(mcpCalls[0].data, {
      server: "ctrlyoke",
      tool: "claim_paths",
      toolCallId: "call_qcLN4uT6",
      parameters: { paths: ["a.txt"], reason: "probe" },
      result: {
        success: true,
        output: "claimed paths: a.txt",
        error: undefined,
      },
    });
    assert.strictEqual(genericCalls.length, 0);
    assert.ok(
      !normalized.some(
        (event) =>
          event.type === CLI_EVENT_TYPES.TOOL_CALL &&
          (event.data as ToolCall).name === "ctrlyoke-claim_paths"
      )
    );
  });

  test("keeps hyphenated generic tool names generic and legacy MCP names parsed", () => {
    assert.deepStrictEqual(CliEventMapper.classifyTool("my-custom-tool"), {
      type: CLI_EVENT_TYPES.TOOL_CALL,
    });
    assert.deepStrictEqual(
      CliEventMapper.classifyTool("ctrlyoke(claim_paths)"),
      {
        type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
        server: "ctrlyoke",
        tool: "claim_paths",
      }
    );
  });

  suite("headless golden output", () => {
    test("maps Copilot stdout and session-log events to equivalent universal output", () => {
      const fixtureRoot = path.resolve(
        __dirname,
        "../../../../src/test/fixtures/copilot"
      );
      const provider = new CopilotHarnessAdapter();
      provider.logParser.setCurrentModel("gpt-5.4");
      const stdout = fs.readFileSync(
        path.join(fixtureRoot, "headless-golden.stdout.jsonl"),
        "utf8"
      );
      const sessionLog = fs
        .readFileSync(
          path.join(fixtureRoot, "headless-golden.session.jsonl"),
          "utf8"
        )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as BaseCliEvent);

      const stdoutOutput = provider.logParser.extractResponse(
        provider.parseHeadlessStdout(stdout)
      );
      const logOutput = parser.extractResponse(sessionLog);
      const normalize = (output: UniversalCliOutput) =>
        JSON.parse(
          JSON.stringify(output, (key, value) =>
            key === "timestamp" ? undefined : value
          )
        );

      assert.deepStrictEqual(normalize(stdoutOutput), normalize(logOutput));
      assert.strictEqual(
        provider.extractSessionIdFromStdout(stdout),
        "copilot-session-golden"
      );
      assert.ok(
        stdoutOutput.events.some(
          (event) => event.type === CLI_EVENT_TYPES.THINKING
        ),
        "stdout path should preserve thinking blocks"
      );
      assert.ok(
        stdoutOutput.events.some(
          (event) => event.type === CLI_EVENT_TYPES.FILE_WRITE
        ),
        "stdout path should preserve file writes"
      );
      assert.ok(
        stdoutOutput.events.some(
          (event) => event.type === CLI_EVENT_TYPES.FILE_EDIT
        ),
        "stdout path should preserve file edits"
      );
      assert.strictEqual(stdoutOutput.metadata.usage?.outputTokens, 20);
    });

    test("reads canonical model-call token details without double-counting checkpoints", () => {
      const fixtureRoot = path.resolve(
        __dirname,
        "../../../../src/test/fixtures/copilot"
      );
      const events = fs
        .readFileSync(
          path.join(fixtureRoot, "cache-usage.stdout.jsonl"),
          "utf8"
        )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as BaseCliEvent);

      const streamingParser = new CopilotLogParser();
      assert.deepStrictEqual(
        streamingParser.extractStructuredEventsFromEvent(events[2]),
        []
      );

      const output = parser.extractResponse(events);
      assert.strictEqual(output.metadata.usage?.outputTokens, 12);
      assert.strictEqual(output.metadata.usage?.cachedInputTokens, 300);
      assert.strictEqual(output.metadata.usage?.cacheCreatedTokens, 75);
    });
  });

  suite("extractResponse", () => {
    test("uses Copilot's auto mode resolved model", () => {
      const response = parser.extractResponse([
        {
          type: "session.start",
          data: { sessionId: "copilot-auto-session", selectedModel: "auto" },
          timestamp: "2026-01-17T10:00:00Z",
        },
        {
          type: "session.auto_mode_resolved",
          data: { chosenModel: "gpt-6-luna", autoTier: "balance" },
          timestamp: "2026-01-17T10:00:01Z",
        },
      ] as unknown as BaseCliEvent[]);

      assert.strictEqual(response.metadata.model, "gpt-6-luna");
    });

    test("falls back to the latest usage record model for Copilot auto", () => {
      const response = parser.extractResponse([
        {
          type: "session.start",
          data: { sessionId: "copilot-auto-session", selectedModel: "auto" },
          timestamp: "2026-01-17T10:00:00Z",
        },
        {
          type: "session.usage_record",
          data: { usage: { model: "gpt-6-luna" } },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ] as unknown as BaseCliEvent[]);

      assert.strictEqual(response.metadata.model, "gpt-6-luna");
    });

    test("ignores sub-agent usage records when resolving Copilot auto", () => {
      const response = parser.extractResponse([
        {
          type: "session.start",
          data: { sessionId: "copilot-auto-session", selectedModel: "auto" },
          timestamp: "2026-01-17T10:00:00Z",
        },
        {
          type: "session.usage_record",
          data: {
            usage: {
              model: "gpt-6-luna",
              initiator: "user",
              accounting: { sourceSessionId: "copilot-auto-session" },
            },
          },
          timestamp: "2026-01-17T10:00:02Z",
        },
        {
          type: "session.usage_record",
          data: {
            usage: {
              model: "claude-haiku-5.5",
              initiator: "sub-agent",
              accounting: { sourceSessionId: "copilot-subagent-session" },
            },
          },
          timestamp: "2026-01-17T10:00:03Z",
        },
        {
          type: "session.usage_record",
          data: {
            usage: {
              model: "claude-haiku-5.5",
              accounting: { sourceSessionId: "copilot-subagent-session" },
            },
          },
          timestamp: "2026-01-17T10:00:04Z",
        },
      ] as unknown as BaseCliEvent[]);

      assert.strictEqual(response.metadata.model, "gpt-6-luna");
    });

    test("reports an explicitly requested Copilot model despite other usage models", () => {
      const response = parser.extractResponse([
        {
          type: "session.start",
          data: {
            sessionId: "copilot-session",
            selectedModel: "claude-opus-5.5",
          },
          timestamp: "2026-01-17T10:00:00Z",
        },
        {
          type: "session.usage_record",
          data: { usage: { model: "claude-haiku-5.5" } },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ] as unknown as BaseCliEvent[]);

      assert.strictEqual(response.metadata.model, "claude-opus-5.5");
    });

    test("should aggregate multi-event responses", () => {
      const events = [
        {
          type: "session.start",
          data: {
            sessionId: "copilot-session-123",
            selectedModel: "gpt-5",
          },
          timestamp: "2026-01-17T10:00:00Z",
        },
        {
          type: "assistant.message",
          data: {
            content: "Here is the first part. ",
          },
          timestamp: "2026-01-17T10:00:01Z",
        },
        {
          type: "assistant.message",
          data: {
            content: "And here is the second part.",
          },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(
        extractText(response),
        "Here is the first part. And here is the second part."
      );
      assert.strictEqual(response.metadata.sessionId, "copilot-session-123");
      assert.strictEqual(response.metadata.model, "gpt-5");
    });

    test("maps the built-in web_search to one web search row with its answer and sources", () => {
      // Shape captured from Copilot CLI: the search is served by the built-in
      // GitHub MCP server under its bare name, and the result content is an
      // output_text object written twice.
      const answer = {
        annotations: null,
        bing_searches: [{ text: "vitest latest release version" }],
        text: {
          annotations: [
            {
              url_citation: {
                title: "Vitest releases",
                url: "https://github.com/vitest-dev/vitest/releases",
              },
            },
            {
              url_citation: {
                title: "vitest - npm",
                url: "https://www.npmjs.com/package/vitest",
              },
            },
            {
              url_citation: {
                title: "Vitest releases",
                url: "https://github.com/vitest-dev/vitest/releases",
              },
            },
          ],
          value:
            "The latest release of Vitest is 5.0.5【3:7†source】【3:2†source】.",
        },
        type: "output_text",
      };
      const events = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "call_ws",
            toolName: "web_search",
            arguments: { query: "vitest latest release version" },
            mcpServerName: "github-mcp-server",
            mcpConfigServerName: "github-mcp-server",
            mcpConfigSource: "builtin",
            mcpToolName: "web_search",
          },
          timestamp: "2026-10-24T15:06:10.467Z",
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "call_ws",
            success: true,
            result: {
              content: `${JSON.stringify(answer)}\n\n${JSON.stringify(answer)}`,
            },
          },
          timestamp: "2026-10-24T15:06:14.000Z",
        },
      ];

      const normalized = normalizeCliEvents(
        parser.extractResponse(events as unknown as BaseCliEvent[]).events
      );

      assert.deepStrictEqual(
        normalized.map((event) => event.type),
        [CLI_EVENT_TYPES.WEB_SEARCH]
      );
      const search = normalized[0].data as WebSearchData;
      assert.strictEqual(search.query, "vitest latest release version");
      assert.strictEqual(search.success, true);
      assert.strictEqual(
        search.output,
        "The latest release of Vitest is 5.0.5."
      );
      assert.deepStrictEqual(search.results, [
        {
          title: "Vitest releases",
          url: "https://github.com/vitest-dev/vitest/releases",
        },
        { title: "vitest - npm", url: "https://www.npmjs.com/package/vitest" },
      ]);
    });

    test("should extract tool requests from assistant messages", () => {
      const events = [
        {
          type: "assistant.message",
          data: {
            content: "I'll create the file now.",
          },
          timestamp: new Date().toISOString(),
        },
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "tool-1",
            toolName: "write_file",
            arguments: { path: "test.ts", content: "export const x = 1;" },
          },
          timestamp: new Date().toISOString(),
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(extractText(response), "I'll create the file now.");
      // Tool calls are now converted to semantic events (FILE_WRITE)
      const fileWriteEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.FILE_WRITE
      );
      assert.strictEqual(fileWriteEvents.length, 1);
      assert.strictEqual((fileWriteEvents[0].data as any).path, "test.ts");
      assert.strictEqual(
        (fileWriteEvents[0].data as any).content,
        "export const x = 1;"
      );
    });

    test("should preserve Copilot read ranges and tool IDs", () => {
      const events = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "read-1",
            toolName: "view",
            arguments: {
              path: "src/example.ts",
              view_range: [12, 24],
            },
          },
          timestamp: "2026-08-13T21:42:10.574Z",
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "read-1",
            success: true,
            result: { content: "file contents" },
          },
          timestamp: "2026-08-13T21:42:20.965Z",
        },
      ];

      const streamingParser = new CopilotLogParser();
      const initiated = streamingParser.extractStructuredEventsFromEvent(
        events[0] as unknown as BaseCliEvent
      );
      const completed = streamingParser.extractStructuredEventsFromEvent(
        events[1] as unknown as BaseCliEvent
      );

      assert.strictEqual(initiated.length, 1);
      assert.deepStrictEqual(initiated[0].data, {
        path: "src/example.ts",
        toolCallId: "read-1",
        lineStart: 12,
        lineEnd: 24,
        status: OPERATION_STATUS.INITIATED,
      });
      assert.strictEqual(completed.length, 2);
      assert.deepStrictEqual(completed[0].data, {
        path: "src/example.ts",
        toolCallId: "read-1",
        lineStart: 12,
        lineEnd: 24,
        status: OPERATION_STATUS.COMPLETED,
        success: true,
        error: undefined,
      });
      assert.strictEqual((completed[1].data as any).toolCallId, "read-1");
    });

    test("should preserve Copilot ask_user questions, choices, and answer", () => {
      const choices = [
        "dog \u2014 loyal companion\n / \\__",
        "cat \u2014 curious friend\n /\\_/\\\\\n( o.o )",
        "snake \u2014 quiet reptile",
        { label: "owl", description: "Night hunter", preview: " /\\ /" },
        { label: "fox", description: 42, preview: false },
        7,
      ];
      const events = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "ask-1",
            toolName: "ask_user",
            arguments: {
              question: "What's your favorite animal?",
              choices,
            },
          },
          timestamp: "2026-08-13T21:42:10.574Z",
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "ask-1",
            success: true,
            result: {
              content:
                "User selected: cat \u2014 curious friend\n /\\_/\\\\\n( o.o )",
            },
            toolTelemetry: {
              properties: {
                outcome: "answered",
                had_choices: true,
                was_freeform: false,
              },
              restrictedProperties: {
                question: "What's your favorite animal?",
                choices: JSON.stringify(choices),
                answer: "cat \u2014 curious friend\n /\\_/\\\\\n( o.o )",
              },
            },
          },
          timestamp: "2026-08-13T21:42:20.965Z",
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const askEvents = response.events.filter(
        (event) => event.type === CLI_EVENT_TYPES.ASK_USER_QUESTION
      );

      assert.strictEqual(askEvents.length, 2);
      assert.strictEqual(
        response.events.filter(
          (event) => event.type === CLI_EVENT_TYPES.TOOL_RESULT
        ).length,
        0
      );
      assert.strictEqual(
        response.events.filter(
          (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
        ).length,
        0
      );

      const initiated = askEvents[0].data as AskUserQuestionData;
      assert.strictEqual(initiated.status, OPERATION_STATUS.INITIATED);
      assert.strictEqual(
        initiated.questions[0].question,
        "What's your favorite animal?"
      );
      assert.deepStrictEqual(
        initiated.questions[0].options.map((option) => option.label),
        ["dog", "cat", "snake", "owl", "fox", ""]
      );
      assert.deepStrictEqual(initiated.questions[0].options[3], {
        label: "owl",
        description: "Night hunter",
        preview: " /\\ /",
      });
      assert.deepStrictEqual(initiated.questions[0].options[4], {
        label: "fox",
        description: undefined,
        preview: undefined,
      });
      assert.deepStrictEqual(initiated.questions[0].options[5], {
        label: "",
        description: undefined,
        preview: undefined,
      });
      assert.strictEqual(
        initiated.questions[0].options[1].description,
        "curious friend"
      );
      assert.strictEqual(
        initiated.questions[0].options[1].preview,
        " /\\_/\\\\\n( o.o )"
      );

      const completed = askEvents[1].data as AskUserQuestionData;
      assert.strictEqual(completed.status, OPERATION_STATUS.COMPLETED);
      assert.strictEqual(completed.questions[0].answer, "cat");
      assert.strictEqual(
        completed.questions[0].answerPreview,
        " /\\_/\\\\\n( o.o )"
      );

      const streamingParser = new CopilotLogParser();
      const streamedInitiated =
        streamingParser.extractStructuredEventsFromEvent(
          events[0] as unknown as BaseCliEvent
        );
      const streamedCompleted =
        streamingParser.extractStructuredEventsFromEvent(
          events[1] as unknown as BaseCliEvent
        );
      assert.deepStrictEqual(
        streamedInitiated.map((event) => event.type),
        [CLI_EVENT_TYPES.ASK_USER_QUESTION]
      );
      assert.deepStrictEqual(
        streamedCompleted.map((event) => event.type),
        [CLI_EVENT_TYPES.ASK_USER_QUESTION]
      );
    });

    test("should extract file paths from apply_patch tool events", () => {
      const patch = [
        "*** Begin Patch",
        "*** Update File: src/first.ts",
        "@@",
        "-old",
        "+new",
        "*** Update File: src/second.ts",
        "@@",
        "-before",
        "+after",
        "*** End Patch",
      ].join("\n");

      const events = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "tool-1",
            toolName: "apply_patch",
            arguments: patch,
          },
          timestamp: "2026-01-17T10:00:01Z",
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "tool-1",
            success: true,
            result: {
              detailedContent: patch,
            },
          },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const fileEditEvents = response.events.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_EDIT
      );

      assert.strictEqual(fileEditEvents.length, 4);
      assert.deepStrictEqual(
        fileEditEvents.map((event) => (event.data as any).path),
        ["src/first.ts", "src/second.ts", "src/first.ts", "src/second.ts"]
      );
    });

    test("maps apply_patch add, delete, and update kinds for initiated and completed events", () => {
      const patch = [
        "*** Begin Patch",
        "*** Add File: src/added.ts",
        "@@",
        "+added",
        "*** Delete File: src/deleted.ts",
        "@@",
        "-deleted",
        "*** Update File: src/updated.ts",
        "@@",
        "-before",
        "+after",
        "*** End Patch",
      ].join("\n");
      const gitDiff = [
        "diff --git a/src/added.ts b/src/added.ts",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/src/added.ts",
        "@@ -0,0 +1,1 @@",
        "+added",
        "diff --git a/src/deleted.ts b/src/deleted.ts",
        "deleted file mode 100644",
        "--- a/src/deleted.ts",
        "+++ /dev/null",
        "@@ -1,1 +0,0 @@",
        "-deleted",
        "diff --git a/src/updated.ts b/src/updated.ts",
        "--- a/src/updated.ts",
        "+++ b/src/updated.ts",
        "@@ -1,1 +1,1 @@",
        "-before",
        "+after",
      ].join("\n");
      const events = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "apply-kinds",
            toolName: "apply_patch",
            arguments: patch,
          },
          timestamp: "2026-01-17T10:00:01Z",
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "apply-kinds",
            success: true,
            result: { detailedContent: gitDiff },
          },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const fileEventTypes = new Set<string>([
        CLI_EVENT_TYPES.FILE_WRITE,
        CLI_EVENT_TYPES.FILE_DELETE,
        CLI_EVENT_TYPES.FILE_EDIT,
      ]);
      const fileEvents = response.events.filter((event) =>
        fileEventTypes.has(event.type)
      );

      assert.deepStrictEqual(
        fileEvents.map((event) => [event.type, (event.data as any).path]),
        [
          [CLI_EVENT_TYPES.FILE_WRITE, "src/added.ts"],
          [CLI_EVENT_TYPES.FILE_DELETE, "src/deleted.ts"],
          [CLI_EVENT_TYPES.FILE_EDIT, "src/updated.ts"],
          [CLI_EVENT_TYPES.FILE_WRITE, "src/added.ts"],
          [CLI_EVENT_TYPES.FILE_DELETE, "src/deleted.ts"],
          [CLI_EVENT_TYPES.FILE_EDIT, "src/updated.ts"],
        ]
      );
    });

    test("parses delete-and-recreate diffs with dev/null headers and CRLF", () => {
      const gitDiff = [
        "diff --git a/src/recreated.ts b/src/recreated.ts",
        "--- a/src/recreated.ts",
        "+++ b/dev/null",
        "@@ -1,1 +0,0 @@",
        "-old content",
        "diff --git a/src/recreated.ts b/src/recreated.ts",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/src/recreated.ts",
        "@@ -0,0 +1,1 @@",
        "+new content",
      ].join("\r\n");
      const events = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "delete-recreate",
            toolName: "apply_patch",
            arguments: "*** Begin Patch\n*** End Patch",
          },
          timestamp: "2026-01-17T10:00:01Z",
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "delete-recreate",
            success: true,
            result: { detailedContent: gitDiff },
          },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ];

      const response = new CopilotLogParser().extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const fileEventTypes = new Set<string>([
        CLI_EVENT_TYPES.FILE_WRITE,
        CLI_EVENT_TYPES.FILE_DELETE,
        CLI_EVENT_TYPES.FILE_EDIT,
      ]);
      const completedFileEvents = response.events.filter(
        (event) =>
          fileEventTypes.has(event.type) &&
          (event.data as any).status === OPERATION_STATUS.COMPLETED
      );

      assert.deepStrictEqual(
        completedFileEvents.map((event) => [
          event.type,
          (event.data as any).path,
        ]),
        [
          [CLI_EVENT_TYPES.FILE_DELETE, "src/recreated.ts"],
          [CLI_EVENT_TYPES.FILE_WRITE, "src/recreated.ts"],
        ]
      );
      assert.ok(
        completedFileEvents.every(
          (event) => (event.data as any).path !== "dev/null"
        )
      );
    });

    test("keeps a top-level a/ or b/ directory in git diff paths", () => {
      const gitDiff = [
        "diff --git a/a/foo.ts b/a/foo.ts",
        "--- a/a/foo.ts",
        "+++ b/a/foo.ts",
        "@@ -1,1 +1,1 @@",
        "-old",
        "+new",
        "diff --git a/b/gone.ts b/b/gone.ts",
        "deleted file mode 100644",
        "--- a/b/gone.ts",
        "+++ /dev/null",
        "@@ -1,1 +0,0 @@",
        "-gone",
      ].join("\n");
      const events = [
        {
          type: "tool.execution_start",
          data: {
            toolCallId: "nested-prefix",
            toolName: "apply_patch",
            arguments: "*** Begin Patch\n*** End Patch",
          },
          timestamp: "2026-01-17T10:00:01Z",
        },
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "nested-prefix",
            success: true,
            result: { detailedContent: gitDiff },
          },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ];

      const response = new CopilotLogParser().extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const fileEventTypes = new Set<string>([
        CLI_EVENT_TYPES.FILE_WRITE,
        CLI_EVENT_TYPES.FILE_DELETE,
        CLI_EVENT_TYPES.FILE_EDIT,
      ]);

      assert.deepStrictEqual(
        response.events
          .filter(
            (event) =>
              fileEventTypes.has(event.type) &&
              (event.data as any).status === OPERATION_STATUS.COMPLETED
          )
          .map((event) => [event.type, (event.data as any).path]),
        [
          [CLI_EVENT_TYPES.FILE_EDIT, "a/foo.ts"],
          [CLI_EVENT_TYPES.FILE_DELETE, "b/gone.ts"],
        ]
      );
    });

    test("keeps a parallel shell call running when a sibling call completes", () => {
      // Real Copilot shape: two shell calls start together, only one
      // completes, and each completion is followed by a TOOL_RESULT. The
      // trailing result must not mark the still-running sibling complete.
      const start = (toolCallId: string, command: string) => ({
        type: "tool.execution_start",
        data: { toolCallId, toolName: "powershell", arguments: { command } },
        timestamp: "2026-09-04T16:52:40Z",
      });
      const events = [
        start("call_typecheck", "npm run typecheck"),
        start("call_lint", "npm run lint"),
        {
          type: "tool.execution_complete",
          data: {
            toolCallId: "call_typecheck",
            success: false,
            result: { content: "error TS2322" },
            error: { message: "exit code 2" },
          },
          timestamp: "2026-09-04T16:52:45Z",
        },
      ];

      const normalized = normalizeCliEvents(
        parser.extractResponse(events as unknown as BaseCliEvent[]).events
      );
      const bash = normalized
        .filter((e) => e.type === CLI_EVENT_TYPES.BASH_COMMAND)
        .map((e) => e.data as BashCommandData);

      assert.deepStrictEqual(
        bash.map((d) => [d.toolCallId, d.status]),
        [
          ["call_typecheck", OPERATION_STATUS.FAILED],
          ["call_lint", OPERATION_STATUS.INITIATED],
        ]
      );
      assert.strictEqual(bash[1].output, undefined);
      assert.strictEqual(bash[1].error, undefined);
      assert.strictEqual(
        normalized.filter((e) => e.type === CLI_EVENT_TYPES.TOOL_RESULT).length,
        0
      );
    });

    test("should extract session metadata from session.start event", () => {
      const events = [
        {
          type: "session.start",
          data: {
            sessionId: "session-abc",
            selectedModel: "claude-sonnet-4.5",
          },
          timestamp: "2026-01-17T10:00:00Z",
        },
        {
          type: "assistant.message",
          data: { content: "Response" },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(response.metadata.sessionId, "session-abc");
      assert.strictEqual(response.metadata.model, "claude-sonnet-4.5");
    });

    test("should handle missing data fields gracefully", () => {
      const events = [
        { type: "assistant.message" }, // Missing data
        { type: "assistant.message", data: {} }, // Missing content
        { type: "assistant.message", data: { content: null } }, // Null content
        { type: "assistant.message", data: { content: "Valid" } },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(extractText(response), "Valid");
      assert.strictEqual(extractToolCalls(response).length, 0);
    });

    test("should return empty response for empty events array", () => {
      const response = parser.extractResponse([]);

      assert.strictEqual(extractText(response), "");
      assert.strictEqual(extractToolCalls(response).length, 0);
      assert.strictEqual(response.metadata.harness, "copilot-cli");
    });

    test("should handle metadata from multiple events", () => {
      const events = [
        {
          type: "session.start",
          data: {
            sessionId: "merged-session",
            selectedModel: "gpt-5",
          },
        },
        {
          type: "assistant.message",
          data: {
            content: "Response",
          },
        },
        {
          type: "assistant.message",
          data: {
            content: " continued",
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(extractText(response), "Response continued");
      assert.strictEqual(response.metadata.sessionId, "merged-session");
      assert.strictEqual(response.metadata.model, "gpt-5");
    });

    test("should extract context window usage from session.shutdown currentTokens (Copilot CLI 1.0.x+)", () => {
      // session.shutdown persists the final used-token count but not the effective limit.
      const events = [
        {
          type: "session.start",
          data: { sessionId: "shutdown-session", selectedModel: "gpt-5.4" },
        },
        {
          type: "assistant.message",
          data: { content: "Done" },
        },
        {
          type: "session.shutdown",
          data: {
            shutdownType: "routine",
            currentModel: "gpt-5.4",
            currentTokens: 95987,
            systemTokens: 15141,
            conversationTokens: 72058,
            toolDefinitionsTokens: 8785,
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(
        response.metadata.usage?.contextWindowUsedTokens,
        95987
      );
      assert.strictEqual(response.metadata.usage?.contextWindowSize, undefined);
    });

    test("should use the exact limit from session.usage_info when available", () => {
      const response = parser.extractResponse([
        {
          type: "session.usage_info",
          data: { currentTokens: 24000, tokenLimit: 1000000 },
        } as unknown as BaseCliEvent,
      ]);

      assert.strictEqual(
        response.metadata.usage?.contextWindowUsedTokens,
        24000
      );
      assert.strictEqual(response.metadata.usage?.contextWindowSize, 1000000);
    });

    test("should let a trailing session.shutdown override earlier session.truncation values", () => {
      // Real chronology: session.truncation (if emitted at all) fires mid-session on earlier
      // turns, and session.shutdown always fires last at process exit.
      const events = [
        {
          type: "session.truncation",
          data: {
            postTruncationTokensInMessages: 5000,
            tokenLimit: 128000,
          },
        },
        {
          type: "session.shutdown",
          data: { currentTokens: 9000 },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(
        response.metadata.usage?.contextWindowUsedTokens,
        9000
      );
      assert.strictEqual(response.metadata.usage?.contextWindowSize, 128000);
    });
  });

  suite("extractLiveContextWindow", () => {
    test("should extract from session.truncation events", () => {
      const event = {
        type: "session.truncation",
        data: { postTruncationTokensInMessages: 42000, tokenLimit: 128000 },
      } as unknown as BaseCliEvent;

      const result = parser.extractLiveContextWindow(event, "gpt-5.4");

      assert.deepStrictEqual(result, { used: 42000, size: 128000 });
    });

    test("should extract exact current Copilot session.usage_info events", () => {
      const event = {
        type: "session.usage_info",
        data: { currentTokens: 95987, tokenLimit: 1000000 },
      } as unknown as BaseCliEvent;

      const result = parser.extractLiveContextWindow(event, "gpt-5.4");

      assert.deepStrictEqual(result, { used: 95987, size: 1000000 });
    });

    test("should not invent a limit for session.shutdown events", () => {
      const event = {
        type: "session.shutdown",
        data: { currentTokens: 95987 },
      } as unknown as BaseCliEvent;

      assert.strictEqual(
        parser.extractLiveContextWindow(event, "gpt-5.4"),
        null
      );
    });

    test("should return null for events with no context window data", () => {
      const event = {
        type: "assistant.message",
        data: { content: "hello" },
      } as unknown as BaseCliEvent;

      assert.strictEqual(
        parser.extractLiveContextWindow(event, "gpt-5.4"),
        null
      );
    });
  });

  suite("OTel context window tracking", () => {
    const usageInfoEvent = (currentTokens: number, tokenLimit: number) => ({
      name: "github.copilot.session.usage_info",
      attributes: {
        "github.copilot.current_tokens": currentTokens,
        "github.copilot.token_limit": tokenLimit,
      },
    });

    test("should return null when no OTel file path is set", async () => {
      const result = await parser.pollOtelContextWindow();
      assert.strictEqual(result, null);
      assert.strictEqual(parser.getFinalOtelUsage(), null);
    });

    test("should extract context window usage from chat spans", async () => {
      const otelLines = [
        { type: "span", name: "invoke_agent", attributes: {} },
        {
          type: "span",
          name: "chat gpt-5.4",
          attributes: {
            "gen_ai.usage.input_tokens": 18689,
            "gen_ai.usage.output_tokens": 42,
            "gen_ai.response.model": "gpt-5.4",
          },
          events: [usageInfoEvent(20692, 1000000)],
        },
      ];
      const filePath = createTempJsonlFile(otelLines);

      try {
        parser.setOtelFilePath(filePath);
        const result = await parser.pollOtelContextWindow();

        assert.deepStrictEqual(result, { used: 20692, size: 1000000 });

        const final = parser.getFinalOtelUsage();
        assert.strictEqual(final?.inputTokens, 18689);
        assert.strictEqual(final?.contextWindowUsedTokens, 20692);
        assert.strictEqual(final?.contextWindowSize, 1000000);
        assert.strictEqual(final?.outputTokens, 42);
        assert.strictEqual(final?.modelUsage?.["gpt-5.4"]?.inputTokens, 18689);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should exclude the previous invocation's spans after switching OTel files", async () => {
      const firstPath = createTempJsonlFile([
        {
          type: "span",
          name: "chat gpt-5.4",
          attributes: {
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 10,
          },
        },
      ]);
      const secondPath = createTempJsonlFile([
        {
          type: "span",
          name: "chat gpt-5.4",
          attributes: {
            "gen_ai.usage.input_tokens": 2000,
            "gen_ai.usage.output_tokens": 20,
          },
        },
      ]);

      try {
        parser.setOtelFilePath(firstPath);
        await parser.pollOtelContextWindow();
        assert.strictEqual(parser.getFinalOtelUsage()?.inputTokens, 1000);

        // A fresh invocation has a fresh exporter file, even at the same step index.
        parser.setOtelFilePath(secondPath);
        await parser.pollOtelContextWindow();
        assert.strictEqual(parser.getFinalOtelUsage()?.inputTokens, 2000);
        assert.strictEqual(parser.getFinalOtelUsage()?.outputTokens, 20);
      } finally {
        cleanupTempFile(firstPath);
        cleanupTempFile(secondPath);
      }
    });

    test("should reset cumulative usage when the OTel file is truncated", async () => {
      const firstSpan = {
        type: "span",
        name: "chat gpt-5.4",
        attributes: {
          "gen_ai.usage.input_tokens": 5000,
          "gen_ai.usage.output_tokens": 50,
          description: "x".repeat(300),
        },
        events: [usageInfoEvent(5500, 128000)],
      };
      const secondSpan = {
        type: "span",
        name: "chat gpt-5.4",
        attributes: {
          "gen_ai.usage.input_tokens": 2000,
          "gen_ai.usage.output_tokens": 20,
        },
        events: [usageInfoEvent(2200, 128000)],
      };
      const filePath = createTempJsonlFile([firstSpan]);

      try {
        parser.setOtelFilePath(filePath);
        await parser.pollOtelContextWindow();
        assert.strictEqual(parser.getFinalOtelUsage()?.inputTokens, 5000);

        fs.writeFileSync(filePath, JSON.stringify(secondSpan), "utf8");
        assert.deepStrictEqual(await parser.pollOtelContextWindow(), {
          used: 2200,
          size: 128000,
        });
        const usage = parser.getFinalOtelUsage();
        assert.strictEqual(usage?.inputTokens, 2000);
        assert.strictEqual(usage?.outputTokens, 20);
        assert.strictEqual(usage?.contextWindowUsedTokens, 2200);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should read usage_info events attached to the invoke_agent span (Copilot 1.0.92+)", async () => {
      const otelLines = [
        {
          type: "span",
          name: "chat gpt-6-luna",
          attributes: {
            "gen_ai.usage.input_tokens": 15412,
            "gen_ai.usage.output_tokens": 20,
          },
        },
        {
          type: "span",
          name: "chat gpt-6-luna",
          attributes: {
            "gen_ai.usage.input_tokens": 18491,
            "gen_ai.usage.output_tokens": 30,
          },
        },
        {
          type: "span",
          name: "invoke_agent",
          // Aggregate of the chat spans above; must not be double-counted.
          attributes: { "gen_ai.usage.input_tokens": 33903 },
          events: [
            { name: "github.copilot.user.message", attributes: {} },
            usageInfoEvent(17319, 272000),
            usageInfoEvent(20411, 272000),
            usageInfoEvent(18000, 200000),
          ],
        },
      ];
      const filePath = createTempJsonlFile(otelLines);

      try {
        parser.setOtelFilePath(filePath);
        const result = await parser.pollOtelContextWindow();

        assert.deepStrictEqual(result, { used: 20411, size: 272000 });
        const final = parser.getFinalOtelUsage();
        assert.strictEqual(final?.inputTokens, 33903);
        assert.strictEqual(final?.outputTokens, 50);
        assert.strictEqual(final?.contextWindowUsedTokens, 20411);
        assert.strictEqual(final?.contextWindowSize, 272000);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should start each turn sent to a running terminal with fresh usage on the same OTel file", async () => {
      const chatSpan = (input: number, output: number) => ({
        type: "span",
        name: "chat gpt-6-luna",
        attributes: {
          "gen_ai.usage.input_tokens": input,
          "gen_ai.usage.output_tokens": output,
        },
      });
      const invokeAgentSpan = (currentTokens: number) => ({
        type: "span",
        name: "invoke_agent",
        events: [usageInfoEvent(currentTokens, 272000)],
      });
      const appendLines = (filePath: string, lines: object[]) =>
        fs.appendFileSync(
          filePath,
          lines.map((line) => JSON.stringify(line) + "\n").join("")
        );
      const filePath = createTempJsonlFile([chatSpan(1000, 10)]);

      try {
        // Turn 1: a freshly spawned process. Its invoke_agent span lands only
        // after the turn's final poll.
        parser.setOtelFilePath(filePath);
        await parser.beginMonitoringTurn();
        await parser.pollOtelContextWindow();
        appendLines(filePath, [invokeAgentSpan(19096)]);

        // Turn 2: sent to the same live process, so the OTel path is not reset.
        await parser.beginMonitoringTurn();
        assert.strictEqual(parser.getFinalOtelUsage(), null);
        appendLines(filePath, [chatSpan(2000, 20), invokeAgentSpan(19377)]);
        const result = await parser.pollOtelContextWindow();

        assert.deepStrictEqual(result, { used: 19377, size: 272000 });
        const final = parser.getFinalOtelUsage();
        assert.strictEqual(final?.inputTokens, 2000);
        assert.strictEqual(final?.outputTokens, 20);
        assert.strictEqual(final?.contextWindowUsedTokens, 19377);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should keep the previous turn's late context reading when a new turn begins", async () => {
      const filePath = createTempJsonlFile([
        {
          type: "span",
          name: "invoke_agent",
          events: [usageInfoEvent(19096, 272000)],
        },
      ]);

      try {
        parser.setOtelFilePath(filePath);
        await parser.pollOtelContextWindow();
        fs.appendFileSync(
          filePath,
          JSON.stringify({
            type: "span",
            name: "invoke_agent",
            events: [usageInfoEvent(19200, 272000)],
          }) + "\n"
        );

        await parser.beginMonitoringTurn();
        // The drained reading is already folded in, so this poll has nothing new.
        assert.strictEqual(await parser.pollOtelContextWindow(), null);
        fs.appendFileSync(
          filePath,
          JSON.stringify({
            type: "span",
            name: "chat gpt-6-luna",
            attributes: { "gen_ai.usage.output_tokens": 5 },
          }) + "\n"
        );
        await parser.pollOtelContextWindow();
        assert.strictEqual(
          parser.getFinalOtelUsage()?.contextWindowUsedTokens,
          19200
        );
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should accumulate cache-read and cache-write attributes per chat span", async () => {
      const otelLines = [
        {
          type: "span",
          name: "chat gpt-5.6-luna",
          attributes: {
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 10,
            "gen_ai.usage.cache_read.input_tokens": 900,
            "gen_ai.usage.cache_write.input_tokens": 80,
          },
          events: [usageInfoEvent(1200, 128000)],
        },
        {
          type: "span",
          name: "chat gpt-5.6-luna",
          attributes: {
            "gen_ai.usage.input_tokens": 1100,
            "gen_ai.usage.output_tokens": 11,
            "gen_ai.usage.cache_read.input_tokens": 950,
            "gen_ai.usage.cache_write.input_tokens": 90,
          },
          events: [usageInfoEvent(1300, 128000)],
        },
      ];
      const filePath = createTempJsonlFile(otelLines);

      try {
        parser.setOtelFilePath(filePath);
        await parser.pollOtelContextWindow();

        const final = parser.getFinalOtelUsage();
        assert.strictEqual(final?.cachedInputTokens, 1850);
        assert.strictEqual(final?.cacheCreatedTokens, 170);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("normalizes Copilot input by subtracting cache read and write", async () => {
      const filePath = createTempJsonlFile([
        {
          type: "span",
          name: "chat gpt-5.6-luna",
          attributes: {
            "gen_ai.usage.input_tokens": 63_754,
            "gen_ai.usage.output_tokens": 484,
            "gen_ai.usage.cache_read.input_tokens": 31_232,
            "gen_ai.usage.cache_write.input_tokens": 32_516,
          },
          events: [usageInfoEvent(63_754, 128_000)],
        },
      ]);

      try {
        parser.setOtelFilePath(filePath);
        await parser.pollOtelContextWindow();

        const usage = parser.getFinalOtelUsage();
        assert.strictEqual(usage?.inputTokens, 6);
        assert.strictEqual(usage?.cachedInputTokens, 31_232);
        assert.strictEqual(usage?.cacheCreatedTokens, 32_516);
        assert.strictEqual(usage?.totalTokens, 490);
        // Runtime context occupancy remains the provider's exact signal.
        assert.strictEqual(usage?.contextWindowUsedTokens, 63_754);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should separate cumulative input/output from last-turn context", async () => {
      const otelLines = [
        {
          type: "span",
          name: "chat gpt-5.4",
          attributes: {
            "gen_ai.usage.input_tokens": 18719,
            "gen_ai.usage.output_tokens": 147,
          },
          events: [usageInfoEvent(20000, 1000000)],
        },
        { type: "span", name: "execute_tool powershell", attributes: {} },
        {
          type: "span",
          name: "chat gpt-5.4",
          attributes: {
            "gen_ai.usage.input_tokens": 18894,
            "gen_ai.usage.output_tokens": 53,
          },
          events: [usageInfoEvent(21000, 1000000)],
        },
      ];
      const filePath = createTempJsonlFile(otelLines);

      try {
        parser.setOtelFilePath(filePath);
        const result = await parser.pollOtelContextWindow();

        // "used" reflects the latest turn's context size, not a sum across turns.
        assert.strictEqual(result?.used, 21000);

        const final = parser.getFinalOtelUsage();
        assert.strictEqual(final?.contextWindowUsedTokens, 21000);
        // Billing input and output both accumulate across every chat span.
        assert.strictEqual(final?.inputTokens, 37613);
        assert.strictEqual(final?.outputTokens, 200);
        assert.strictEqual(final?.totalTokens, 37813);
        assert.strictEqual(
          final?.totalConfidence,
          TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
        );
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should return null on a second poll when no new spans were written", async () => {
      const filePath = createTempJsonlFile([
        {
          type: "span",
          name: "chat gpt-5.4",
          attributes: {
            "gen_ai.usage.input_tokens": 1000,
            "gen_ai.usage.output_tokens": 10,
          },
          events: [usageInfoEvent(1200, 128000)],
        },
      ]);

      try {
        parser.setOtelFilePath(filePath);
        const first = await parser.pollOtelContextWindow();
        assert.ok(first !== null);

        const second = await parser.pollOtelContextWindow();
        assert.strictEqual(second, null);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should retain a JSONL record split across polls and parse it once", async () => {
      const filePath = createTempJsonlFile([]);
      const event = {
        type: "span",
        name: "chat gpt-5.4",
        attributes: {
          "gen_ai.usage.input_tokens": 1000,
          "gen_ai.usage.output_tokens": 10,
          description: "split across a UTF-8 boundary 😀",
        },
        events: [usageInfoEvent(1200, 128000)],
      };
      const content = JSON.stringify(event) + "\n";
      const emojiByteStart = Buffer.from(content, "utf8").indexOf(
        Buffer.from("😀", "utf8")
      );

      try {
        parser.setOtelFilePath(filePath);
        fs.writeFileSync(
          filePath,
          Buffer.from(content, "utf8").subarray(0, emojiByteStart + 1)
        );
        assert.strictEqual(await parser.pollOtelContextWindow(), null);

        fs.appendFileSync(
          filePath,
          Buffer.from(content, "utf8").subarray(emojiByteStart + 1)
        );
        assert.deepStrictEqual(await parser.pollOtelContextWindow(), {
          used: 1200,
          size: 128000,
        });
        assert.strictEqual(parser.getFinalOtelUsage()?.inputTokens, 1000);
        assert.strictEqual(await parser.pollOtelContextWindow(), null);
        assert.strictEqual(parser.getFinalOtelUsage()?.inputTokens, 1000);
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("should clear a pending OTel line when the path changes", async () => {
      const firstPath = createTempJsonlFile([]);
      const secondEvent = {
        type: "span",
        name: "chat gpt-5.4",
        attributes: {
          "gen_ai.usage.input_tokens": 2000,
          "gen_ai.usage.output_tokens": 20,
        },
        events: [usageInfoEvent(2200, 128000)],
      };
      const secondPath = createTempJsonlFile([secondEvent]);
      const firstHalf = JSON.stringify({ type: "span", name: "chat " });

      try {
        parser.setOtelFilePath(firstPath);
        fs.writeFileSync(firstPath, firstHalf, "utf8");
        assert.strictEqual(await parser.pollOtelContextWindow(), null);

        parser.setOtelFilePath(secondPath);
        assert.deepStrictEqual(await parser.pollOtelContextWindow(), {
          used: 2200,
          size: 128000,
        });
        assert.strictEqual(parser.getFinalOtelUsage()?.inputTokens, 2000);
      } finally {
        cleanupTempFile(firstPath);
        cleanupTempFile(secondPath);
      }
    });

    test("should reset all state when the OTel path is cleared (parser instance reuse across prompts)", async () => {
      const filePath = createTempJsonlFile([
        {
          type: "span",
          name: "chat gpt-5.4",
          attributes: {
            "gen_ai.usage.input_tokens": 5000,
            "gen_ai.usage.output_tokens": 20,
          },
          events: [usageInfoEvent(5500, 128000)],
        },
      ]);

      try {
        parser.setOtelFilePath(filePath);
        await parser.pollOtelContextWindow();
        assert.ok(parser.getFinalOtelUsage() !== null);

        // Simulate the next prompt execution with no OTel path available.
        parser.setOtelFilePath(undefined);
        assert.strictEqual(await parser.pollOtelContextWindow(), null);
        assert.strictEqual(parser.getFinalOtelUsage(), null);
      } finally {
        cleanupTempFile(filePath);
      }
    });
  });

  suite("background work tracking", () => {
    const asyncLaunch = (shellId: string): BaseCliEvent => ({
      type: "tool.execution_complete",
      data: {
        toolTelemetry: { properties: { executionMode: "async" } },
        result: {
          content: `<command started in background with shellId: ${shellId}>`,
        },
      },
    });

    const notification = (
      type:
        | "shell_completed"
        | "shell_failed"
        | "shell_detached_completed"
        | "shell_detached_failed",
      shellId: string
    ): BaseCliEvent => ({
      type: "system.notification",
      data: {
        kind: {
          type,
          shellId,
          exitCode: type.endsWith("failed") ? 1 : 0,
        },
      },
    });

    test("holds one completed shell through its resumed turn", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState(
        notification("shell_completed", "shell-1")
      );
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      // A turn_end from an unrelated turn cannot release the notification latch.
      parser.trackBackgroundWorkState({ type: "assistant.turn_end" });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({ type: "assistant.turn_start" });
      parser.trackBackgroundWorkState({ type: "assistant.turn_end" });

      // No stale-stop guard: Copilot's log watcher stays active during a hold
      // and settles this state independently of Stop-hook timing (like
      // Antigravity), so the resumed turn's own close is enough — see the
      // Copilot gotcha in harness-adapters.instructions.md for why a
      // guard here caused a real production hang instead.
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("describes an async shell by its start event's command and description", () => {
      parser.trackBackgroundWorkState({
        type: "tool.execution_start",
        data: {
          toolCallId: "call-1",
          toolName: "powershell",
          arguments: { command: "npm test", description: "Run unit tests" },
        },
      });
      parser.trackBackgroundWorkState({
        type: "tool.execution_complete",
        data: {
          toolCallId: "call-1",
          toolTelemetry: { properties: { executionMode: "async" } },
          result: {
            content: "<command started in background with shellId: shell-7>",
          },
        },
      });

      assert.deepStrictEqual(parser.getBackgroundWorkHoldSnapshot(), {
        pendingTasks: [
          {
            toolName: "powershell",
            description: "Run unit tests",
            command: "npm test",
            taskId: "shell-7",
          },
        ],
        awaitingResumedTurn: false,
      });
    });

    test("tracks overlapping shells independently and keeps failure notifications equivalent", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      parser.trackBackgroundWorkState(asyncLaunch("shell-2"));
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState(
        notification("shell_completed", "shell-1")
      );
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      // The second shell is still pending, so its failure cannot release the
      // hold prematurely even after the first notification was consumed.
      parser.trackBackgroundWorkState(notification("shell_failed", "shell-2"));
      parser.trackBackgroundWorkState({ type: "assistant.turn_start" });
      parser.trackBackgroundWorkState({ type: "assistant.turn_end" });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("recognizes detached-shell completion notifications, not just plain async ones", () => {
      // Regression: a real capture of two concurrent `powershell` calls with
      // `mode: "async", detach: true` reported completion via
      // `system.notification` kind.type "shell_detached_completed" (not the
      // plain "shell_completed"). Before matching that name too, both shell
      // IDs stayed in pendingTaskIds forever, so the step was reported as
      // still running even though the turn had already ended cleanly with
      // no background work left.
      parser.trackBackgroundWorkState(asyncLaunch("0"));
      parser.trackBackgroundWorkState(asyncLaunch("1"));
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState(
        notification("shell_detached_completed", "1")
      );
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState(
        notification("shell_detached_completed", "0")
      );
      parser.trackBackgroundWorkState({ type: "assistant.turn_start" });
      parser.trackBackgroundWorkState({ type: "assistant.turn_end" });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("does not require a fresh turn_start when a second shell's notification lands mid-turn", () => {
      // Regression: a real capture showed two concurrent shells' notifications
      // straddling assistant.turn_start (one before, one after). The handler
      // used to unconditionally reset the "turn started" latch on every
      // consumed notification, which invalidated the turn already in
      // progress and forced waiting for a second, unnecessary turn cycle
      // before recognizing completion.
      parser.trackBackgroundWorkState(asyncLaunch("0"));
      parser.trackBackgroundWorkState(asyncLaunch("1"));

      parser.trackBackgroundWorkState(notification("shell_completed", "0"));
      parser.trackBackgroundWorkState({ type: "assistant.turn_start" });
      // Second shell's notification lands mid-turn, after turn_start.
      parser.trackBackgroundWorkState(notification("shell_completed", "1"));
      // The turn already in progress still closes correctly on its own
      // turn_end — no second turn_start/turn_end cycle required.
      parser.trackBackgroundWorkState({ type: "assistant.turn_end" });

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("resets tracking at a new session boundary", () => {
      parser.trackBackgroundWorkState(asyncLaunch("old-shell"));
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      parser.trackBackgroundWorkState({
        type: "session.start",
        data: { sessionId: "new-session" },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("stop_powershell removes the pending shell without waiting for a notification", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      // The model stops the shell itself — Copilot never emits a
      // system.notification for this, so removal must happen right here.
      parser.trackBackgroundWorkState({
        type: "tool.execution_start",
        data: {
          toolName: "stop_powershell",
          arguments: { shellId: "shell-1" },
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("stop_powershell only clears the matching shell when several are pending", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      parser.trackBackgroundWorkState(asyncLaunch("shell-2"));
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "tool.execution_start",
        data: {
          toolName: "stop_powershell",
          arguments: { shellId: "shell-1" },
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      parser.trackBackgroundWorkState({
        type: "tool.execution_start",
        data: {
          toolName: "stop_powershell",
          arguments: { shellId: "shell-2" },
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    let readCallCounter = 0;
    /** Replays a `read_powershell` call's start/complete pair, shaped like Copilot 1.0.103's. */
    const readShell = (shellId: string, resultContent: string): void => {
      const toolCallId = `read-${++readCallCounter}`;
      parser.trackBackgroundWorkState({
        type: "tool.execution_start",
        data: {
          toolCallId,
          toolName: "read_powershell",
          arguments: { shellId, delay: 30 },
        },
      });
      parser.trackBackgroundWorkState({
        type: "tool.execution_complete",
        data: {
          toolCallId,
          success: true,
          toolTelemetry: {
            properties: {
              read_target_state: "active",
              read_target_original_mode: "async",
            },
          },
          result: { content: resultContent },
        },
      });
    };

    test("read_powershell returning a shell's completion removes it without a notification", () => {
      // Regression: a real capture had four async shells whose completion a
      // read returned in-turn; Copilot sent no system.notification for any of
      // them, so they stayed pending and the step was held until the idle
      // backstop.
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      readShell(
        "shell-1",
        "exit 0\n461\n<shellId: shell-1 completed with exit code 0>"
      );

      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
      // No resumed-turn latch: the model handled the result in this turn, so
      // no turn_start/turn_end is needed to release the hold.
      assert.deepStrictEqual(parser.getBackgroundWorkHoldSnapshot(), {
        pendingTasks: [],
        awaitingResumedTurn: false,
      });
    });

    test("read_powershell reporting a non-zero exit also removes the shell", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      readShell(
        "shell-1",
        "boom\n<shellId: shell-1 completed with exit code 1>"
      );
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("read_powershell of a detached shell recognizes the detached completion marker", () => {
      parser.trackBackgroundWorkState(asyncLaunch("0"));
      readShell(
        "0",
        "Output:\nbackground task 1 complete\n<detached command with shellId: 0 completed with exit code 0>"
      );
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("read_powershell that times out while the shell is still running leaves it pending", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      // Wordings observed in real Copilot session logs.
      for (const stillRunning of [
        "<command with shellId: shell-1 is still running after 5 seconds. The command is still running but hasn't produced output yet. Use read_powershell to continue waiting, or stop_powershell to stop it.>",
        "partial\n<command with shellId: shell-1 is still running after 30 seconds. The command is still running. You will be automatically notified when it completes; if you need the command to complete end your response with no tool calls to wait for the notification. Use stop_powershell to stop it.>",
        "partial\n<command with shellId: shell-1 is still running after 30 seconds. The command is still running. Check the output above - if it looks like the command is waiting for input, use write_powershell to provide it. Otherwise, use read_powershell to continue waiting for output, or stop_powershell to stop it.>",
      ]) {
        readShell("shell-1", stillRunning);
        assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      }
    });

    test("read_powershell completing one shell leaves the others pending", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      parser.trackBackgroundWorkState(asyncLaunch("shell-2"));

      readShell("shell-1", "<shellId: shell-1 completed with exit code 0>");
      assert.deepStrictEqual(
        parser
          .getBackgroundWorkHoldSnapshot()
          .pendingTasks.map((task) => task.taskId),
        ["shell-2"]
      );

      readShell("shell-2", "<shellId: shell-2 completed with exit code 0>");
      assert.strictEqual(parser.hasPendingBackgroundWork(), false);
    });

    test("read_powershell removes the shell named by its result marker, not by its argument", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));
      parser.trackBackgroundWorkState(asyncLaunch("shell-2"));

      readShell("shell-1", "<shellId: shell-2 completed with exit code 0>");
      assert.deepStrictEqual(
        parser
          .getBackgroundWorkHoldSnapshot()
          .pendingTasks.map((task) => task.taskId),
        ["shell-1"]
      );
    });

    test("only read_powershell results clear a shell, and only when the marker ends the result", () => {
      parser.trackBackgroundWorkState(asyncLaunch("shell-1"));

      // Another (sync) tool whose output merely contains the marker text.
      parser.trackBackgroundWorkState({
        type: "tool.execution_start",
        data: {
          toolCallId: "sync-1",
          toolName: "powershell",
          arguments: { command: "Get-Content notes.txt" },
        },
      });
      parser.trackBackgroundWorkState({
        type: "tool.execution_complete",
        data: {
          toolCallId: "sync-1",
          toolTelemetry: { properties: { executionMode: "sync" } },
          result: { content: "<shellId: shell-1 completed with exit code 0>" },
        },
      });
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);

      // A still-running read whose output echoes the marker mid-stream.
      readShell(
        "shell-1",
        "log: <shellId: shell-1 completed with exit code 0>\n<command with shellId: shell-1 is still running after 5 seconds. The command is still running. Use read_powershell to continue waiting for output, or stop_powershell to stop it.>"
      );
      assert.strictEqual(parser.hasPendingBackgroundWork(), true);
    });
  });

  suite("classifyUserEvent", () => {
    test("preserves dispatched-prompt echo matching behavior", () => {
      assertDispatchedPromptEchoClassifications(
        (loggedText, dispatchedPromptText) =>
          parser.classifyUserEvent(
            {
              type: "user.message",
              data: { content: loggedText, delivery: "steering" },
            },
            { dispatchedPromptText }
          ),
        "injected-prompt"
      );
    });

    test("classifies the dispatched idle message as an sent prompt", () => {
      const prompt = "Please inspect the terminal resize behavior.";
      const event: BaseCliEvent = {
        type: "user.message",
        data: {
          content: prompt,
          delivery: "idle",
        },
      };

      assert.strictEqual(
        parser.classifyUserEvent(event, { dispatchedPromptText: prompt }),
        "injected-prompt"
      );
    });

    test("ignores source-system user messages even when they carry text", () => {
      const event: BaseCliEvent = {
        type: "user.message",
        data: {
          content: "Deferred tool definitions were updated.",
          transformedContent: "<system_reminder>...</system_reminder>",
          source: "system",
          delivery: "steering",
        },
      };

      assert.strictEqual(parser.classifyUserEvent(event, {}), "other");
      assert.strictEqual(parser.extractUserSteerText(event), undefined);
    });

    test("classifies a genuine delivery-steering message as a human steer", () => {
      const text =
        "Another agent is working on command handling; keep their changes.";
      const event: BaseCliEvent = {
        type: "user.message",
        data: {
          content: text,
          delivery: "steering",
        },
      };

      assert.strictEqual(
        parser.classifyUserEvent(event, {
          dispatchedPromptText: "Fix the terminal viewport.",
        }),
        "human-steer"
      );
      assert.strictEqual(parser.extractUserSteerText(event), text);
    });

    test("suppresses an idle prompt echo even when transformed text differs", () => {
      const event: BaseCliEvent = {
        type: "user.message",
        data: {
          content: "using these file references @request.prompt.md",
          transformedContent:
            "<current_datetime>2026-08-24T14:59:05.283-05:00</current_datetime>",
          delivery: "idle",
        },
      };

      assert.strictEqual(
        parser.classifyUserEvent(event, {
          dispatchedPromptText:
            "using these file references @request.prompt.md\n\n<system_reminder>...</system_reminder>",
        }),
        "injected-prompt"
      );
    });
  });

  suite("isComplete", () => {
    test("should always return false (uses hooks for completion detection)", () => {
      // CopilotLogParser intentionally returns false for all events
      // because it uses hooks for completion detection, not log parsing
      const event = { type: "assistant.turn_end" };
      assert.strictEqual(parser.isComplete(event), false);
    });

    test("should not detect completion for other event types", () => {
      const incompleteEvents = [
        { type: "session.start" },
        { type: "assistant.message" },
        { type: "user.message" },
        { type: "turn.start" },
      ];

      for (const event of incompleteEvents) {
        assert.strictEqual(
          parser.isComplete(event),
          false,
          `Should not detect completion for type: ${event.type}`
        );
      }
    });

    test("should handle malformed events", () => {
      const malformedEvents = [
        {}, // Missing type
        { type: null },
        { type: undefined },
      ];

      for (const event of malformedEvents) {
        assert.strictEqual(
          parser.isComplete(event as unknown as BaseCliEvent),
          false
        );
      }
    });
  });

  suite("extractSessionId", () => {
    test("should extract session ID from session.start event", () => {
      const events = [
        {
          type: "session.start",
          data: { sessionId: "extracted-copilot-session" },
        },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, "extracted-copilot-session");
    });

    test("should return first session ID if multiple session.start events", () => {
      const events = [
        { type: "session.start", data: { sessionId: "first-session" } },
        { type: "session.start", data: { sessionId: "second-session" } },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, "first-session");
    });

    test("should return null when no session.start event", () => {
      const events = [
        { type: "assistant.message", data: { content: "Response" } },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, null);
    });

    test("should return null for empty events array", () => {
      const sessionId = parser.extractSessionId([]);
      assert.strictEqual(sessionId, null);
    });

    test("should handle missing data.sessionId field", () => {
      const events = [
        { type: "session.start", data: {} }, // Missing sessionId
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, null);
    });
  });

  suite("format detection", () => {
    test("should detect old format (flat file)", () => {
      // Old format: ~/.copilot/session-state/<session-id>.jsonl
      const oldFormatPath = "/home/user/.copilot/session-state/abc-123.jsonl";
      const isOldFormat = !oldFormatPath.includes("/events.jsonl");

      assert.strictEqual(isOldFormat, true);
    });

    test("should detect new format (subdirectory)", () => {
      // New format: ~/.copilot/session-state/<session-id>/events.jsonl
      const newFormatPath =
        "/home/user/.copilot/session-state/abc-123/events.jsonl";
      const isNewFormat = newFormatPath.endsWith("/events.jsonl");

      assert.strictEqual(isNewFormat, true);
    });
  });

  suite("readNewLines", () => {
    test("should read and parse JSONL file incrementally", async () => {
      const events = [
        { type: "session.start", data: { sessionId: "test-session" } },
        { type: "assistant.message", data: { content: "Response" } },
      ];

      const filePath = createTempJsonlFile(events);

      try {
        const firstRead = await parser.readNewLines(filePath);
        assert.strictEqual(firstRead.length, 2);

        const secondRead = await parser.readNewLines(filePath);
        assert.strictEqual(secondRead.length, 0);

        fs.appendFileSync(
          filePath,
          "\n" + JSON.stringify({ type: "assistant.turn_end" }),
          "utf8"
        );

        const thirdRead = await parser.readNewLines(filePath);
        assert.strictEqual(thirdRead.length, 1);
        assert.strictEqual(thirdRead[0].type, "assistant.turn_end");
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("retains a partially written user message until the next append", async () => {
      const event = {
        type: "user.message",
        data: {
          content: "Do not revert the other agent's changes.",
          delivery: "steering",
        },
      };
      const serialized = JSON.stringify(event);
      const filePath = createTempJsonlFile([]);

      try {
        fs.writeFileSync(filePath, serialized.slice(0, -8), "utf8");
        assert.deepStrictEqual(await parser.readNewLines(filePath), []);

        fs.appendFileSync(filePath, serialized.slice(-8) + "\n", "utf8");
        const completed = await parser.readNewLines(filePath);
        assert.deepStrictEqual(completed, [event]);
        assert.strictEqual(
          parser.classifyUserEvent(completed[0], {}),
          "human-steer"
        );
      } finally {
        cleanupTempFile(filePath);
      }
    });

    test("tails user messages appended after the watcher starts", async () => {
      const filePath = createTempJsonlFile([
        { type: "session.start", data: { sessionId: "tail-session" } },
      ]);
      parser.seekToEnd(filePath);
      let watcher: fs.FSWatcher | undefined;

      try {
        const observed = new Promise<BaseCliEvent>((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error("Copilot user-message tail timed out")),
            2_000
          );
          watcher = parser.watchLogFile(
            filePath,
            (event) => {
              if (event.type === "user.message") {
                clearTimeout(timeout);
                resolve(event);
              }
            },
            new Date(0)
          );
        });

        const event = {
          type: "user.message",
          timestamp: new Date().toISOString(),
          data: {
            content: "Please keep following this session.",
            delivery: "steering",
          },
        };
        // macOS arms an fs.watch asynchronously, so an append in the same tick
        // that created the watcher is never reported; give it a moment first.
        await new Promise((resolve) => setTimeout(resolve, 200));
        fs.appendFileSync(filePath, "\n" + JSON.stringify(event), "utf8");

        const tailed = await observed;
        assert.deepStrictEqual(tailed, event);
        assert.strictEqual(parser.classifyUserEvent(tailed, {}), "human-steer");
      } finally {
        watcher?.close();
        cleanupTempFile(filePath);
      }
    });
  });
});

// ============================================================================
// CodexLogParser Tests
// ============================================================================

suite("Subagent usage cost attribution", () => {
  test("prices parent and child tokens when the parent has no model breakdown", () => {
    const parentModel = "gpt-5.4";
    const childModels = [parentModel, "gpt-5-mini"];
    for (const childModel of childModels) {
      const merged = mergeSubagentOutput(
        {
          events: [],
          metadata: {
            model: parentModel,
            usage: {
              inputTokens: 1_000,
              outputTokens: 100,
              totalTokens: 1_100,
              cachedInputTokens: 200,
              reasoningOutputTokens: 20,
            },
          },
        },
        {
          events: [],
          partial: false,
          usageByModel: {
            [childModel]: {
              inputTokens: 500,
              outputTokens: 50,
              cacheReadInputTokens: 100,
              reasoningOutputTokens: 10,
            },
          },
        }
      );
      const usage = merged.metadata.usage;
      const cost = calculateAttemptCost({
        harnessId: HARNESS_IDS.CODEX_CLI,
        modelId: parentModel,
        prompt: usage?.inputTokens ?? 0,
        completion: usage?.outputTokens ?? 0,
        cached: usage?.cachedInputTokens,
        reasoning: usage?.reasoningOutputTokens,
        totalConfidence: usage?.totalConfidence,
        modelUsage: usage?.modelUsage,
      }).cost;
      const childOnlyCost = calculateAttemptCost({
        harnessId: HARNESS_IDS.CODEX_CLI,
        modelId: childModel,
        prompt: 500,
        completion: 50,
        cached: 100,
        reasoning: 10,
        modelUsage: {
          [childModel]: {
            inputTokens: 500,
            outputTokens: 50,
            cacheReadInputTokens: 100,
            reasoningOutputTokens: 10,
          },
        },
      }).cost;

      assert.ok(usage?.modelUsage?.[parentModel]);
      assert.strictEqual(
        usage?.modelUsage?.[parentModel]?.inputTokens,
        childModel === parentModel ? 1_500 : 1_000
      );
      assert.strictEqual(
        usage?.modelUsage?.[childModel]?.inputTokens,
        childModel === parentModel ? 1_500 : 500
      );
      assert.strictEqual(cost?.confidence, "complete");
      assert.ok((cost?.usd ?? 0) > 0);
      assert.ok((cost?.usd ?? 0) > (childOnlyCost?.usd ?? 0));
    }
  });

  test("marks per-model coverage partial when the parent model is unknown", () => {
    const merged = mergeSubagentOutput(
      {
        events: [],
        metadata: { usage: { inputTokens: 100, outputTokens: 10 } },
      },
      {
        events: [],
        partial: false,
        usageByModel: { "gpt-5-mini": { inputTokens: 20, outputTokens: 2 } },
      }
    );

    assert.strictEqual(merged.metadata.modelUsage, undefined);
    assert.strictEqual(merged.metadata.usage?.modelUsage, undefined);
    assert.strictEqual(
      merged.metadata.usage?.totalConfidence,
      TOKEN_TOTAL_CONFIDENCE.PARTIAL
    );
  });
});

suite("CodexLogParser", () => {
  let parser: CodexLogParser;

  setup(() => {
    parser = new CodexLogParser();
  });

  test("follows linked child rollouts, adds cumulative usage once, and completes from FINAL_ANSWER", async () => {
    const tempDir = await makeTempDir("codex-subagent-follow");
    const previousCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = tempDir;
    try {
      const dayDir = path.join(tempDir, "sessions", "2026", "10", "23");
      fs.mkdirSync(dayDir, { recursive: true });
      const parentThread = "parent-thread";
      const parentFile = path.join(
        dayDir,
        `rollout-parent-${parentThread}.jsonl`
      );
      fs.writeFileSync(parentFile, "");
      const childRecords = [
        {
          type: "session_meta",
          payload: {
            id: "child-thread",
            parent_thread_id: parentThread,
            agent_path: "/root/worker",
            source: {
              subagent: { thread_spawn: { agent_nickname: "Carver" } },
            },
            model: "gpt-child",
          },
        },
        {
          type: "response_item",
          payload: {
            role: "user",
            content: [{ type: "input_text", text: "replayed parent prompt" }],
          },
        },
        { type: "event_msg", payload: { type: "task_started" } },
        {
          type: "event_msg",
          payload: {
            type: "task_started",
            turn_attribution: { initiating_agent_path: "/root" },
          },
        },
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "output_text", text: "child work" }],
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 50,
                output_tokens: 4,
                cached_input_tokens: 10,
                reasoning_output_tokens: 1,
              },
            },
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 100,
                output_tokens: 8,
                cached_input_tokens: 20,
                reasoning_output_tokens: 2,
              },
            },
          },
        },
        { type: "event_msg", payload: { type: "task_complete" } },
      ];
      fs.writeFileSync(
        path.join(dayDir, "rollout-child.jsonl"),
        childRecords.map((record) => JSON.stringify(record)).join("\n") + "\n"
      );
      const unrelated = {
        ...childRecords[0],
        payload: {
          ...childRecords[0].payload,
          parent_thread_id: "different-parent",
        },
      };
      fs.writeFileSync(
        path.join(dayDir, "rollout-unrelated.jsonl"),
        JSON.stringify(unrelated) + "\n"
      );
      const parentEvents = [
        {
          type: "session_meta",
          payload: { id: parentThread, model: "gpt-parent" },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "spawn_agent",
            namespace: "collaboration",
            call_id: "spawn-call",
            arguments: JSON.stringify({
              task_name: "worker",
              message: "encrypted",
            }),
          },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call_output",
            call_id: "spawn-call",
            output: JSON.stringify({ task_name: "/root/worker" }),
          },
        },
        {
          type: "response_item",
          payload: {
            type: "agent_message",
            author: "/root/worker",
            content: "Message Type: FINAL_ANSWER\nPayload:\nChild result text",
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 900,
                output_tokens: 40,
                cached_input_tokens: 150,
                reasoning_output_tokens: 12,
              },
            },
          },
        },
      ] as unknown as BaseCliEvent[];

      const output = parser.extractResponse(parentEvents);
      const drain = await parser.getSubagentFollower().drainToEof(500);
      const merged = mergeSubagentOutput(output, drain);
      const spawn = merged.events.find(
        (event) => (event.data as ToolCall).id === "spawn-call"
      );
      assert.strictEqual(
        (spawn?.data as ToolCall).subagentSpawn?.children?.[0]?.label,
        "Carver"
      );
      assert.strictEqual(
        (spawn?.data as ToolCall).subagentSpawn?.state,
        "completed"
      );
      assert.deepStrictEqual((spawn?.data as ToolCall).result, {
        success: true,
        output: "Child result text",
      });
      assert.strictEqual(
        merged.events.some(
          (event) =>
            event.type === CLI_EVENT_TYPES.TEXT &&
            (event.data as TextData).text.includes("replayed parent")
        ),
        false
      );
      assert.strictEqual(
        merged.events.some(
          (event) =>
            event.type === CLI_EVENT_TYPES.TEXT &&
            (event.data as TextData).text === "child work" &&
            event.subagent?.parentToolCallId === "spawn-call"
        ),
        true
      );
      assert.strictEqual(
        merged.metadata.usage?.modelUsage?.["gpt-child"]?.inputTokens,
        100
      );
      assert.strictEqual(
        merged.metadata.usage?.modelUsage?.["gpt-child"]?.outputTokens,
        8
      );
      assert.strictEqual(
        merged.metadata.usage?.modelUsage?.["gpt-parent"]?.inputTokens,
        900
      );
      assert.strictEqual(
        merged.metadata.usage?.modelUsage?.["gpt-parent"]?.outputTokens,
        40
      );
      assert.strictEqual(drain.partial, false);
    } finally {
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
      await removeTempDir(tempDir);
    }
  });

  test("follows a reused task name's child rollout in a later session on the same parser", async () => {
    // One parser lives as long as the orchestrator, so a later step or
    // workflow that spawns a subagent with an already-used task name must
    // still have its own child rollout followed and its own card completed.
    const tempDir = await makeTempDir("codex-subagent-reused-name");
    const previousCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = tempDir;
    try {
      const dayDir = path.join(tempDir, "sessions", "2026", "11", "01");
      fs.mkdirSync(dayDir, { recursive: true });
      const runSession = async (parentThread: string) => {
        fs.writeFileSync(
          path.join(dayDir, `rollout-parent-${parentThread}.jsonl`),
          ""
        );
        const childRecords = [
          {
            type: "session_meta",
            payload: {
              id: `child-of-${parentThread}`,
              parent_thread_id: parentThread,
              agent_path: "/root/worker",
              model: "gpt-child",
            },
          },
          {
            type: "event_msg",
            payload: {
              type: "task_started",
              turn_attribution: { initiating_agent_path: "/root" },
            },
          },
          {
            type: "response_item",
            payload: {
              role: "assistant",
              content: [
                { type: "output_text", text: `child work ${parentThread}` },
              ],
            },
          },
          { type: "event_msg", payload: { type: "task_complete" } },
        ];
        fs.writeFileSync(
          path.join(dayDir, `rollout-child-${parentThread}.jsonl`),
          childRecords.map((record) => JSON.stringify(record)).join("\n") + "\n"
        );
        const spawnCallId = `spawn-${parentThread}`;
        const parentEvents = [
          {
            type: "session_meta",
            payload: { id: parentThread, model: "gpt-parent" },
          },
          {
            type: "response_item",
            payload: {
              type: "function_call",
              name: "spawn_agent",
              namespace: "collaboration",
              call_id: spawnCallId,
              arguments: JSON.stringify({ task_name: "worker" }),
            },
          },
          {
            type: "response_item",
            payload: {
              type: "function_call_output",
              call_id: spawnCallId,
              output: JSON.stringify({ task_name: "/root/worker" }),
            },
          },
          {
            type: "response_item",
            payload: {
              type: "agent_message",
              author: "/root/worker",
              content: `Message Type: FINAL_ANSWER\nPayload:\nresult ${parentThread}`,
            },
          },
        ] as unknown as BaseCliEvent[];
        const output = parser.extractResponse(parentEvents);
        const drain = await parser.getSubagentFollower().drainToEof(500);
        return { spawnCallId, merged: mergeSubagentOutput(output, drain) };
      };

      for (const parentThread of ["session-A", "session-B"]) {
        const { spawnCallId, merged } = await runSession(parentThread);
        assert.ok(
          merged.events.some(
            (event) =>
              event.type === CLI_EVENT_TYPES.TEXT &&
              (event.data as TextData).text === `child work ${parentThread}` &&
              event.subagent?.parentToolCallId === spawnCallId
          ),
          `${parentThread}'s child rollout was not followed`
        );
        const spawn = merged.events.find(
          (event) => (event.data as ToolCall).id === spawnCallId
        );
        assert.strictEqual(
          (spawn?.data as ToolCall).subagentSpawn?.state,
          "completed",
          `${parentThread}'s spawn card never completed`
        );
        assert.deepStrictEqual((spawn?.data as ToolCall).result, {
          success: true,
          output: `result ${parentThread}`,
        });
      }
    } finally {
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
      await removeTempDir(tempDir);
    }
  });

  test("follows a child rollout from the live stream when its header is over 8 KB", async () => {
    // Codex 0.16x embeds base_instructions in session_meta, so a child's
    // first line is tens of kilobytes; and a headless tail only ever calls
    // extractStructuredEventsFromEvent, never extractResponse.
    const tempDir = await makeTempDir("codex-subagent-large-header");
    const previousCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = tempDir;
    try {
      const dayDir = path.join(tempDir, "sessions", "2026", "10", "31");
      fs.mkdirSync(dayDir, { recursive: true });
      const parentThread = "parent-thread-large";
      fs.writeFileSync(
        path.join(dayDir, `rollout-parent-${parentThread}.jsonl`),
        ""
      );
      const childRecords = [
        {
          type: "session_meta",
          payload: {
            id: "child-thread",
            parent_thread_id: parentThread,
            agent_path: "/root/alpha",
            base_instructions: "x".repeat(40_000),
            model: "gpt-child",
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "task_started",
            turn_attribution: { initiating_agent_path: "/root" },
          },
        },
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "output_text", text: "alpha done" }],
          },
        },
        { type: "event_msg", payload: { type: "task_complete" } },
      ];
      fs.writeFileSync(
        path.join(dayDir, "rollout-child.jsonl"),
        childRecords.map((record) => JSON.stringify(record)).join("\n") + "\n"
      );
      const parentEvents = [
        {
          type: "session_meta",
          payload: { id: parentThread, model: "gpt-parent" },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "spawn_agent",
            namespace: "collaboration",
            call_id: "spawn-alpha",
            arguments: JSON.stringify({ task_name: "alpha" }),
          },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call_output",
            call_id: "spawn-alpha",
            output: JSON.stringify({ task_name: "/root/alpha" }),
          },
        },
      ] as unknown as BaseCliEvent[];

      const streamingParser = new CodexLogParser();
      for (const event of parentEvents) {
        streamingParser.extractStructuredEventsFromEvent(event);
      }
      const drain = await streamingParser.getSubagentFollower().drainToEof(500);
      assert.ok(
        drain.events.some(
          (event) =>
            event.type === CLI_EVENT_TYPES.TEXT &&
            (event.data as TextData).text === "alpha done" &&
            event.subagent?.parentToolCallId === "spawn-alpha"
        ),
        "the child's output was not attributed to its spawn"
      );
      assert.strictEqual(drain.partial, false);
    } finally {
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
      await removeTempDir(tempDir);
    }
  });

  test("keeps each live child's held reasoning events with that child", async () => {
    // The reasoning grouper holds a response's events until its usage record.
    // Alpha's command is still held when beta's rollout is next read, so a
    // grouper shared between rollouts either drops it (beta's turn start
    // resets the grouper) or releases it with beta's usage record and
    // attribution.
    const tempDir = await makeTempDir("codex-subagent-interleaved");
    const previousCodexHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = tempDir;
    const parser = new CodexLogParser();
    try {
      const dayDir = path.join(tempDir, "sessions", "2026", "10", "31");
      fs.mkdirSync(dayDir, { recursive: true });
      const parentThread = "parent-thread-interleaved";
      fs.writeFileSync(
        path.join(dayDir, `rollout-parent-${parentThread}.jsonl`),
        ""
      );
      const childRecords = (name: string, phase: "head" | "call" | "end") => {
        const records = {
          head: [
            {
              type: "session_meta",
              payload: {
                id: `child-${name}`,
                parent_thread_id: parentThread,
                agent_path: `/root/${name}`,
              },
            },
            {
              type: "event_msg",
              payload: {
                type: "task_started",
                turn_attribution: { initiating_agent_path: "/root" },
              },
            },
          ],
          call: [
            {
              type: "response_item",
              payload: { type: "reasoning", summary: [{ text: "thinking" }] },
            },
            {
              type: "response_item",
              payload: {
                type: "function_call",
                name: "exec_command",
                call_id: `exec-${name}`,
                arguments: JSON.stringify({ cmd: `echo marker-${name}` }),
              },
            },
          ],
          end: [
            {
              type: "event_msg",
              payload: {
                type: "token_count",
                info: { last_token_usage: { reasoning_output_tokens: 5 } },
              },
            },
            {
              type: "response_item",
              payload: {
                type: "function_call_output",
                call_id: `exec-${name}`,
                output: `marker-${name}`,
              },
            },
            { type: "event_msg", payload: { type: "task_complete" } },
          ],
        }[phase];
        return records.map((record) => JSON.stringify(record) + "\n").join("");
      };
      const alphaFile = path.join(dayDir, "rollout-alpha.jsonl");
      const betaFile = path.join(dayDir, "rollout-beta.jsonl");
      fs.writeFileSync(
        alphaFile,
        childRecords("alpha", "head") + childRecords("alpha", "call")
      );
      fs.writeFileSync(betaFile, childRecords("beta", "head"));
      const parentEvents = [
        { type: "session_meta", payload: { id: parentThread } },
        ...["beta", "alpha"].flatMap((name) => [
          {
            type: "response_item",
            payload: {
              type: "function_call",
              name: "spawn_agent",
              namespace: "collaboration",
              call_id: `spawn-${name}`,
              arguments: JSON.stringify({ task_name: name }),
            },
          },
          {
            type: "response_item",
            payload: {
              type: "function_call_output",
              call_id: `spawn-${name}`,
              output: JSON.stringify({ task_name: `/root/${name}` }),
            },
          },
        ]),
      ] as unknown as BaseCliEvent[];

      const live: CliEvent[] = [];
      parser.getSubagentFollower().start((events) => live.push(...events), 5);
      for (const event of parentEvents) {
        parser.extractStructuredEventsFromEvent(event);
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
      fs.appendFileSync(
        betaFile,
        childRecords("beta", "call") + childRecords("beta", "end")
      );
      fs.appendFileSync(alphaFile, childRecords("alpha", "end"));
      await parser.getSubagentFollower().drainToEof(2000);

      for (const name of ["alpha", "beta"]) {
        const marker = `marker-${name}`;
        const events = live.filter(
          (event) =>
            event.type !== CLI_EVENT_TYPES.THINKING &&
            JSON.stringify(event.data).includes(marker)
        );
        assert.ok(
          events.some((event) =>
            JSON.stringify(event.data).includes(`echo ${marker}`)
          ),
          `${name}'s command was dropped`
        );
        assert.deepStrictEqual(
          [...new Set(events.map((e) => e.subagent?.parentToolCallId))],
          [`spawn-${name}`],
          `${name}'s command was attributed to another spawn`
        );
      }
    } finally {
      parser.getSubagentFollower().stop();
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
      await removeTempDir(tempDir);
    }
  });

  test("completes a live spawn card from the linked FINAL_ANSWER payload", () => {
    const streamingParser = new CodexLogParser();
    const parentRecords = [
      { type: "session_meta", payload: { id: "live-parent" } },
      {
        type: "response_item",
        payload: {
          type: "function_call",
          name: "spawn_agent",
          namespace: "collaboration",
          call_id: "live-spawn",
          arguments: JSON.stringify({ task_name: "worker" }),
        },
      },
      {
        type: "response_item",
        payload: {
          type: "function_call_output",
          call_id: "live-spawn",
          output: JSON.stringify({ task_name: "/root/worker" }),
        },
      },
    ];
    for (const record of parentRecords) {
      streamingParser.extractStructuredEventsFromEvent(record as BaseCliEvent);
    }
    const completed = streamingParser.extractStructuredEventsFromEvent({
      type: "response_item",
      payload: {
        type: "agent_message",
        author: "/root/worker",
        content: "Message Type: FINAL_ANSWER\nPayload:\nLive child result",
      },
    } as BaseCliEvent);
    assert.strictEqual((completed[0].data as ToolCall).id, "live-spawn");
    assert.strictEqual(
      (completed[0].data as ToolCall).subagentSpawn?.state,
      "completed"
    );
    assert.deepStrictEqual((completed[0].data as ToolCall).result, {
      success: true,
      output: "Live child result",
    });
  });

  suite("fixture-based per-step usage", () => {
    function readUsageFixture(name: string): BaseCliEvent[] {
      const fixturePath = path.resolve(
        __dirname,
        `../../../../src/test/fixtures/codex/${name}`
      );
      return fs
        .readFileSync(fixturePath, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line) as BaseCliEvent);
    }

    test("reports the fresh session totals as this step's usage", () => {
      const output = parser.extractResponse(
        readUsageFixture("fresh-session-usage.jsonl")
      );

      assert.deepStrictEqual(
        {
          inputTokens: output.metadata.usage?.inputTokens,
          outputTokens: output.metadata.usage?.outputTokens,
          cachedInputTokens: output.metadata.usage?.cachedInputTokens,
          totalTokens: output.metadata.usage?.totalTokens,
        },
        {
          inputTokens: 240,
          outputTokens: 30,
          cachedInputTokens: 40,
          totalTokens: 270,
        }
      );
    });

    test("keeps cumulative totals when the first turn uses multiple model calls", () => {
      const output = parser.extractResponse(
        readUsageFixture("fresh-multi-request-session-usage.jsonl")
      );

      assert.deepStrictEqual(
        {
          inputTokens: output.metadata.usage?.inputTokens,
          outputTokens: output.metadata.usage?.outputTokens,
          cachedInputTokens: output.metadata.usage?.cachedInputTokens,
          reasoningOutputTokens: output.metadata.usage?.reasoningOutputTokens,
          totalTokens: output.metadata.usage?.totalTokens,
        },
        {
          inputTokens: 1300,
          outputTokens: 140,
          cachedInputTokens: 1050,
          reasoningOutputTokens: 28,
          totalTokens: 1440,
        }
      );
    });

    test("subtracts the replayed prior session total from resumed usage", () => {
      const output = parser.extractResponse(
        readUsageFixture("resumed-session-usage.jsonl")
      );

      assert.deepStrictEqual(
        {
          inputTokens: output.metadata.usage?.inputTokens,
          outputTokens: output.metadata.usage?.outputTokens,
          cachedInputTokens: output.metadata.usage?.cachedInputTokens,
          reasoningOutputTokens: output.metadata.usage?.reasoningOutputTokens,
          totalTokens: output.metadata.usage?.totalTokens,
        },
        {
          inputTokens: 300,
          outputTokens: 40,
          cachedInputTokens: 250,
          reasoningOutputTokens: 8,
          totalTokens: 340,
        }
      );
    });
  });

  suite("headless golden output", () => {
    test("maps the real stdout/log pair to equivalent universal semantics", () => {
      const fixtureRoot = path.resolve(
        __dirname,
        "../../../../src/test/fixtures/codex"
      );
      const stdout = CliParseUtils.parseJsonLines(
        fs.readFileSync(
          path.join(fixtureRoot, "headless-golden.stdout.jsonl"),
          "utf8"
        )
      ) as Array<Record<string, any>>;
      const sessionLog = fs
        .readFileSync(
          path.join(fixtureRoot, "headless-golden.session.jsonl"),
          "utf8"
        )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as BaseCliEvent);
      const output = parser.extractResponse(sessionLog);

      const stdoutSemantics = {
        sessionId: stdout.find((event) => event.type === "thread.started")
          ?.thread_id,
        text: stdout
          .filter(
            (event) =>
              event.type === "item.completed" &&
              event.item?.type === CODEX_PAYLOAD_TYPES.AGENT_MESSAGE
          )
          .map((event) => event.item.text),
        commandCount: stdout.filter(
          (event) =>
            event.type === "item.completed" &&
            event.item?.type === "command_execution"
        ).length,
        usage: stdout.find((event) => event.type === "turn.completed")?.usage,
      };
      const logSemantics = {
        sessionId: output.metadata.sessionId,
        text: output.events
          .filter(
            (event) =>
              event.type === CLI_EVENT_TYPES.TEXT &&
              typeof (event.data as TextData)?.text === "string"
          )
          .map((event) => (event.data as TextData).text),
        commandCount: output.events.filter(
          (event) =>
            event.type === CLI_EVENT_TYPES.BASH_COMMAND &&
            (event.data as { status?: string })?.status === "initiated"
        ).length,
        usage: {
          input_tokens: output.metadata.usage?.inputTokens,
          cached_input_tokens: output.metadata.usage?.cachedInputTokens,
          output_tokens: output.metadata.usage?.outputTokens,
        },
      };

      assert.deepStrictEqual(logSemantics, {
        sessionId: stdoutSemantics.sessionId,
        text: stdoutSemantics.text,
        commandCount: stdoutSemantics.commandCount,
        usage: stdoutSemantics.usage,
      });
      assert.ok(
        output.events.some((event) => event.type === CLI_EVENT_TYPES.THINKING),
        "the matching session log must retain reasoning events"
      );
    });

    suite("encrypted reasoning", () => {
      // One response as Codex writes it: reasoning, a tool call, then the
      // per-response usage record — before the tool's output.
      const turn = (summary: string, tokens: number): BaseCliEvent[] => [
        {
          type: "response_item",
          payload: {
            type: "reasoning",
            summary: summary ? [{ type: "summary_text", text: summary }] : [],
            encrypted_content: "gAAAA-opaque",
          },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "shell",
            arguments: JSON.stringify({ command: ["ls"] }),
            call_id: "call-1",
          },
        },
        {
          type: "token_usage_record",
          payload: { usage: { reasoning_output_tokens: tokens } },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call_output",
            call_id: "call-1",
            output: "file.txt",
          },
        },
      ];
      const taskStarted: BaseCliEvent = {
        type: "event_msg",
        payload: { type: "task_started" },
      };
      const reasoningBlocks = (events: CliEvent[]) =>
        events
          .filter((event) => event.type === CLI_EVENT_TYPES.THINKING)
          .map((event) => event.data as ThinkingBlock);

      test("maps encrypted reasoning to a redacted block carrying its summary and token count", () => {
        const output = parser.extractResponse(turn("**Listing files**", 453));

        assert.deepStrictEqual(reasoningBlocks(output.events), [
          {
            text: "**Listing files**",
            label: "Reasoning",
            redacted: true,
            reasoningTokens: 453,
          },
        ]);
        assert.strictEqual(
          output.events[0].type,
          CLI_EVENT_TYPES.THINKING,
          "reasoning keeps its place before the tool call"
        );
      });

      test("streams the same blocks as the batch parse, in the same order", () => {
        const events = turn("", 80);
        const streamed = events.flatMap((event) =>
          parser.extractStructuredEventsFromEvent(event)
        );
        const batch = new CodexLogParser().extractResponse(events).events;

        assert.deepStrictEqual(
          streamed.map((event) => event.type),
          batch.map((event) => event.type)
        );
        assert.deepStrictEqual(reasoningBlocks(streamed), [
          { text: "", label: "Reasoning", redacted: true, reasoningTokens: 80 },
        ]);
      });

      test("drops a response held from an interrupted turn when the next turn starts", () => {
        const [interruptedReasoning] = turn("**Stale**", 1);
        parser.extractStructuredEventsFromEvent(interruptedReasoning);

        const streamed = [taskStarted, ...turn("**Fresh**", 7)].flatMap(
          (event) => parser.extractStructuredEventsFromEvent(event)
        );

        assert.deepStrictEqual(
          reasoningBlocks(streamed).map((block) => block.text),
          ["**Fresh**"]
        );
      });
    });

    test("retains log coverage for todo lists, web search, MCP, and commands", () => {
      const output = parser.extractResponse([
        {
          type: "response_item",
          payload: {
            type: "todo_list",
            items: [
              { text: "Inspect parser", completed: true },
              { text: "Remove duplicate mapping", completed: false },
            ],
          },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "web_search",
            arguments: JSON.stringify({ query: "Codex logs" }),
            call_id: "web-1",
          },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "docs__lookup",
            arguments: JSON.stringify({ query: "parser" }),
            call_id: "mcp-1",
          },
        },
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "shell_command",
            arguments: JSON.stringify({ command: "Get-Content README.md" }),
            call_id: "cmd-1",
          },
        },
      ]);

      assert.ok(
        output.events.some(
          (event) =>
            event.type === CLI_EVENT_TYPES.TEXT &&
            (event.data as TextData).text.includes("Todo List:")
        )
      );
      const webSearch = output.events.find(
        (event) => event.type === CLI_EVENT_TYPES.WEB_SEARCH
      );
      // The call id pairs the search with its own result when several run.
      assert.strictEqual(
        (webSearch?.data as WebSearchData | undefined)?.toolCallId,
        "web-1"
      );
      assert.ok(
        output.events.some(
          (event) => event.type === CLI_EVENT_TYPES.MCP_TOOL_CALL
        )
      );
      assert.ok(
        output.events.some(
          (event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND
        )
      );
    });

    test("maps built-in web_search_call items to web search rows in both parse paths", () => {
      // Real rollout records: a search, a multi-query search, a page open, a
      // find-in-page, and a page open with no URL (nothing to show). Newer
      // Codex also writes each call as an item_completed WebSearch item,
      // which must not add a second row.
      const records = [
        {
          type: "event_msg",
          payload: {
            type: "item_completed",
            item: {
              type: "WebSearch",
              id: "ws_1",
              query: "weather: Austin, TX",
              action: { type: "search", query: "weather: Austin, TX" },
            },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "web_search_call",
            id: "ws_1",
            status: "completed",
            action: {
              type: "search",
              query: "weather: Austin, TX",
              queries: ["weather: Austin, TX"],
            },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "web_search_call",
            status: "completed",
            action: { type: "search", queries: ["codemirror 6", "lsp client"] },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "web_search_call",
            status: "completed",
            action: { type: "open_page", url: "https://example.test/docs" },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "web_search_call",
            status: "failed",
            action: {
              type: "find_in_page",
              url: "https://example.test/docs",
              pattern: "restartExtensionHost",
            },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "web_search_call",
            status: "completed",
            action: { type: "open_page" },
          },
        },
      ];
      const expected = [
        { query: "weather: Austin, TX", success: true, toolCallId: "ws_1" },
        { query: "codemirror 6 | lsp client", success: true },
        {
          query: "",
          action: WEB_SEARCH_ACTIONS.OPEN_PAGE,
          url: "https://example.test/docs",
          success: true,
        },
        {
          query: "restartExtensionHost",
          action: WEB_SEARCH_ACTIONS.FIND_IN_PAGE,
          url: "https://example.test/docs",
          success: false,
          error: "Web search failed",
        },
      ];
      const searches = (events: CliEvent[]) =>
        events
          .filter((event) => event.type === CLI_EVENT_TYPES.WEB_SEARCH)
          .map((event) => event.data);

      assert.deepStrictEqual(
        searches(parser.extractResponse(records).events),
        expected
      );
      assert.deepStrictEqual(
        searches(
          records.flatMap((record) =>
            new CodexLogParser().extractStructuredEventsFromEvent(record)
          )
        ),
        expected
      );
    });
  });

  suite("classifyUserEvent", () => {
    test("preserves dispatched-prompt echo matching behavior", () => {
      assertDispatchedPromptEchoClassifications(
        (loggedText, dispatchedPromptText) =>
          parser.classifyUserEvent(
            {
              type: "event_msg",
              payload: { type: "user_message", message: loggedText },
            },
            { dispatchedPromptText }
          ),
        "injected-prompt"
      );
    });

    test("should ignore user-role response items containing injected project context", () => {
      const event = {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: "# AGENTS.md instructions for /workspace\n<INSTRUCTIONS>...</INSTRUCTIONS>",
            },
            {
              type: "input_text",
              text: "<environment_context><cwd>/workspace</cwd></environment_context>",
            },
          ],
        },
      } as unknown as BaseCliEvent;

      assert.strictEqual(parser.classifyUserEvent(event, {}), "other");
      assert.strictEqual(parser.extractUserSteerText(event), undefined);
    });

    test("should classify the event_msg echo of the dispatched prompt as injected", () => {
      const event = {
        type: "event_msg",
        payload: {
          type: "user_message",
          message: "Please update src/app.ts",
        },
      } as unknown as BaseCliEvent;

      assert.strictEqual(
        parser.classifyUserEvent(event, {
          dispatchedPromptText: "Please update src/app.ts",
        }),
        "injected-prompt"
      );
    });

    test("should classify an unmatched event_msg user message as a human steer", () => {
      const event = {
        type: "event_msg",
        payload: {
          type: "user_message",
          message: "Also update the tests",
        },
      } as unknown as BaseCliEvent;

      assert.strictEqual(
        parser.classifyUserEvent(event, {
          dispatchedPromptText: "Please update src/app.ts",
        }),
        "human-steer"
      );
      assert.strictEqual(
        parser.extractUserSteerText(event),
        "Also update the tests"
      );
    });
  });

  suite("extractResponse", () => {
    test("should extract session metadata", () => {
      const events = [
        {
          type: "session_meta",
          payload: {
            id: "thread_abc123xyz789",
            model: "gpt-5.1-codex",
            cli_version: "1.0.0",
          },
          timestamp: "2026-01-17T10:00:00Z",
        },
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Response content" }],
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(response.metadata.sessionId, "thread_abc123xyz789");
      assert.strictEqual(response.metadata.model, "gpt-5.1-codex");
      assert.strictEqual(response.metadata.cliVersion, "1.0.0");
    });

    test("should parse nested payload structure", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [
              { type: "input_text", text: "Here is the implementation: " },
              { type: "input_text", text: "console.log('hello');" },
            ],
          },
          timestamp: "2026-01-17T10:00:01Z",
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(
        extractText(response),
        "Here is the implementation: console.log('hello');"
      );
    });

    test("should extract tool calls from nested payload", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [
              { type: "input_text", text: "Creating file..." },
              {
                type: "tool_use",
                name: "write_file",
                input: {
                  path: "app.ts",
                  content: "export const app = 'ctrlyoke';",
                },
                id: "tool-codex-1",
              },
            ],
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(extractText(response), "Creating file...");
      // Tool calls are now converted to semantic events (FILE_WRITE)
      const fileWriteEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.FILE_WRITE
      );
      assert.strictEqual(fileWriteEvents.length, 1);
      assert.strictEqual((fileWriteEvents[0].data as any).path, "app.ts");
      assert.strictEqual(
        (fileWriteEvents[0].data as any).content,
        "export const app = 'ctrlyoke';"
      );
    });

    test("should extract tool calls from function_call payload type", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "shell",
            arguments: { command: "npm test" },
            call_id: "call-123",
          },
        },
      ];

      const response = parser.extractResponse(events);

      // Shell commands are converted to BASH_COMMAND events
      const bashEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.BASH_COMMAND
      );
      assert.strictEqual(bashEvents.length, 1);
      assert.strictEqual((bashEvents[0].data as any).command, "npm test");
    });

    test("should parse request_user_input questions and resolved answers", () => {
      const events = [
        {
          type: "response_item",
          timestamp: 1786659661471,
          payload: {
            type: "function_call",
            name: "request_user_input",
            arguments: JSON.stringify({
              questions: [
                {
                  header: "Favorite animal",
                  id: "favorite_animal",
                  question: "What's your favorite animal?",
                  options: [
                    {
                      label: "Dog",
                      description: "Loyal and playful companion.",
                      preview: " /\\__",
                    },
                    {
                      label: "Cat",
                      description: 42,
                      preview: false,
                    },
                    {
                      label: "Snake",
                      description: "Sleek and fascinating reptile.",
                    },
                  ],
                },
              ],
            }),
            call_id: "call-question-1",
          },
        },
        {
          type: "response_item",
          timestamp: 1786659669721,
          payload: {
            type: "function_call_output",
            call_id: "call-question-1",
            output: JSON.stringify({
              answers: { favorite_animal: { answers: ["Snake"] } },
            }),
          },
        },
      ];

      const response = parser.extractResponse(events);
      const askEvents = response.events.filter(
        (event) => event.type === CLI_EVENT_TYPES.ASK_USER_QUESTION
      );

      assert.strictEqual(askEvents.length, 2);
      const initiated = askEvents[0].data as AskUserQuestionData;
      assert.strictEqual(initiated.status, OPERATION_STATUS.INITIATED);
      assert.strictEqual(initiated.questions[0].id, "favorite_animal");
      assert.deepStrictEqual(initiated.questions[0].options, [
        {
          label: "Dog",
          description: "Loyal and playful companion.",
          preview: " /\\__",
        },
        { label: "Cat", description: undefined, preview: undefined },
        {
          label: "Snake",
          description: "Sleek and fascinating reptile.",
          preview: undefined,
        },
      ]);

      const completed = askEvents[1].data as AskUserQuestionData;
      assert.strictEqual(completed.status, OPERATION_STATUS.COMPLETED);
      assert.strictEqual(completed.questions[0].answer, "Snake");

      const streamingParser = new CodexLogParser();
      const streamedInitiated =
        streamingParser.extractStructuredEventsFromEvent(
          events[0] as unknown as BaseCliEvent
        );
      const streamedCompleted =
        streamingParser.extractStructuredEventsFromEvent(
          events[1] as unknown as BaseCliEvent
        );
      assert.deepStrictEqual(
        streamedInitiated.map((event) => event.type),
        [CLI_EVENT_TYPES.ASK_USER_QUESTION]
      );
      assert.strictEqual(
        (streamedCompleted[0].data as AskUserQuestionData).questions[0].answer,
        "Snake"
      );
    });

    test("should parse function_call arguments when passed as JSON string", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "custom_tool",
            arguments: '{"path":"test.ts","content":"export const x = 1;"}',
            call_id: "call-456",
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(extractToolCalls(response).length, 1);
      assert.strictEqual(extractToolCalls(response)[0].name, "custom_tool");
      assert.deepStrictEqual(extractToolCalls(response)[0].parameters, {
        path: "test.ts",
        content: "export const x = 1;",
      });
    });

    test("should handle malformed JSON string arguments gracefully", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            type: "function_call",
            name: "shell",
            arguments: "{invalid json}",
            call_id: "call-789",
          },
        },
      ];

      const response = parser.extractResponse(events);

      // Shell commands are converted to BASH_COMMAND events
      // Malformed JSON is wrapped in { raw: ... }, but command extraction still tries params.command
      // which doesn't exist, so command becomes empty string
      const bashEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.BASH_COMMAND
      );
      assert.strictEqual(bashEvents.length, 1);
      assert.strictEqual((bashEvents[0].data as any).command, "");
      assert.strictEqual((bashEvents[0].data as any).status, "initiated");
      assert.strictEqual((bashEvents[0].data as any).workingDir, undefined);
    });

    test("should extract thinking blocks from thinking type", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [
              { type: "thinking", text: "Let me think about this approach..." },
              { type: "input_text", text: "Based on my analysis, " },
              { type: "thinking", text: "Actually, a better way would be..." },
              { type: "input_text", text: "I recommend using pattern X." },
            ],
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(
        extractText(response),
        "Based on my analysis, I recommend using pattern X."
      );
      assert.strictEqual(extractThinkingBlocks(response).length, 2);
      assert.strictEqual(
        extractThinkingBlocks(response)[0].text,
        "Let me think about this approach..."
      );
      assert.strictEqual(
        extractThinkingBlocks(response)[1].text,
        "Actually, a better way would be..."
      );
    });

    test("should correct apply_patch diff line numbers from patch_apply_end", () => {
      // Codex apply_patch payloads use bare `@@` markers (no line numbers), so the
      // INITIATED hunk defaults to oldStart/newStart = 1. The follow-up
      // patch_apply_end event carries a real unified diff with correct offsets.
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "apply_patch",
            call_id: "call-patch-1",
            input:
              "*** Begin Patch\n" +
              "*** Update File: c:\\dev\\ctrlyoke\\package.json\n" +
              "@@\n" +
              "       ],\n" +
              '+      "scm/historyItem/context": [],\n' +
              '       "scm/title": [\n' +
              "*** End Patch",
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "patch_apply_end",
            call_id: "call-patch-1",
            success: true,
            changes: {
              "c:\\dev\\ctrlyoke\\package.json": {
                type: "update",
                unified_diff:
                  "@@ -482,2 +482,3 @@\n" +
                  "       ],\n" +
                  '+      "scm/historyItem/context": [],\n' +
                  '       "scm/title": [\n',
              },
            },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call-patch-1",
            output: "Success. Updated the following files:\nM package.json",
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      const fileEditEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.FILE_EDIT
      );
      assert.ok(fileEditEvents.length > 0, "expected FILE_EDIT events");
      // Every emitted FILE_EDIT hunk (INITIATED and COMPLETED) must carry the
      // corrected offset (482), not the line-number-less default (1).
      for (const editEvent of fileEditEvents) {
        const hunks = (editEvent.data as any).structuredPatch as
          Array<{ oldStart: number; newStart: number }> | undefined;
        assert.ok(hunks && hunks.length > 0, "expected structuredPatch hunks");
        assert.strictEqual(hunks[0].oldStart, 482);
        assert.strictEqual(hunks[0].newStart, 482);
      }
    });

    test("should correct exec-wrapped apply_patch line numbers from disk when patch_apply_end never fires", () => {
      // Newer Codex builds execute apply_patch from inside the `exec` sandbox
      // wrapper (tools.apply_patch(patch) as a JS call) instead of the discrete
      // apply_patch tool, and this shape emits no patch_apply_end event at all —
      // confirmed against a real session capture. Without a disk-based fallback,
      // every hunk stays at the bare-marker default of line 1 forever.
      const tmpFile = path.join(
        os.tmpdir(),
        `codex-apply-patch-disk-test-${Date.now()}.txt`
      );
      const lines: string[] = [];
      for (let i = 1; i <= 30; i++) lines.push(`Line ${i}`);
      lines[19] = "Line 20 EDITED";
      lines[20] = "Line 21 EDITED";
      fs.writeFileSync(tmpFile, lines.join("\n") + "\n");

      try {
        const patchInput =
          "*** Begin Patch\n" +
          `*** Update File: ${tmpFile}\n` +
          "@@\n" +
          " Line 19\n" +
          "-Line 20\n" +
          "-Line 21\n" +
          "+Line 20 EDITED\n" +
          "+Line 21 EDITED\n" +
          " Line 22\n" +
          "*** End Patch";

        const events = [
          {
            type: "response_item",
            payload: {
              type: "custom_tool_call",
              name: "exec",
              call_id: "call_exec_patch",
              input: `const patch = ${JSON.stringify(patchInput)};\ntext(await tools.apply_patch(patch));\n`,
            },
          },
          {
            type: "response_item",
            payload: {
              type: "custom_tool_call_output",
              call_id: "call_exec_patch",
              output: "{}",
            },
          },
        ];

        const response = parser.extractResponse(
          events as unknown as BaseCliEvent[]
        );

        const fileEditEvents = response.events.filter(
          (e) => e.type === CLI_EVENT_TYPES.FILE_EDIT
        );
        assert.ok(fileEditEvents.length > 0, "expected FILE_EDIT events");
        for (const editEvent of fileEditEvents) {
          const hunks = (editEvent.data as any).structuredPatch as
            Array<{ oldStart: number; newStart: number }> | undefined;
          assert.ok(
            hunks && hunks.length > 0,
            "expected structuredPatch hunks"
          );
          assert.strictEqual(hunks[0].oldStart, 19);
          assert.strictEqual(hunks[0].newStart, 19);
        }
      } finally {
        fs.unlinkSync(tmpFile);
      }
    });

    test("should unwrap exec shell_command into BASH_COMMAND (gpt-5.x format)", () => {
      // Newer Codex models wrap every action in a single `exec` custom tool whose
      // input is a JS snippet driving sandbox helpers. The output is an array of
      // {type, text} parts (not a string) carrying an `Exit code:` / `Output:` body.
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "exec",
            call_id: "call_exec_shell",
            input:
              'const r = await tools.shell_command({"command":"npm test",' +
              '"workdir":"C:\\\\dev\\\\ctrlyoke","timeout_ms":10000}); text(r)\n',
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call_exec_shell",
            output: [
              {
                type: "input_text",
                text: "Script completed\nWall time 1s\nOutput:\n",
              },
              {
                type: "input_text",
                text: "Exit code: 0\nWall time: 1s\nOutput:\nall tests passed\n",
              },
            ],
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      // No event should remain an opaque generic tool call named "exec".
      const execToolCalls = response.events.filter(
        (e) =>
          e.type === CLI_EVENT_TYPES.TOOL_CALL &&
          (e.data as { name?: string }).name === CODEX_TOOL_NAMES.EXEC
      );
      assert.strictEqual(
        execToolCalls.length,
        0,
        "exec must be unwrapped, not rendered as a generic tool call"
      );

      const bashEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.BASH_COMMAND
      );
      assert.ok(
        bashEvents.length >= 2,
        "expected INITIATED + COMPLETED bash events"
      );
      assert.strictEqual(
        (bashEvents[0].data as { command?: string }).command,
        "npm test"
      );
      const completed = bashEvents.find(
        (e) => (e.data as { output?: string }).output
      );
      assert.ok(completed, "expected a completed bash event with output");
      const data = completed!.data as { output: string; exitCode?: number };
      assert.strictEqual(data.exitCode, 0);
      // Output should be stripped of the Codex shell wrapper preamble.
      assert.strictEqual(data.output, "all tests passed\n");
    });

    test("should unwrap exec MCP tool calls into MCP_TOOL_CALL, not opaque exec(...)", () => {
      // Codex calls ctrlyoke's own MCP server through the same exec wrapper as
      // shell commands: `tools.mcp__<server>__<tool>(...)`. Before this fix the
      // call surfaced as a generic "exec" tool call whose row title truncated to
      // `exec(input: const result = await tools.mcp__ctr...)`, hiding the real
      // tool name from both the row label and "find in output".
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "exec",
            call_id: "call_mcp_append_queue",
            input:
              "const result = await tools.mcp__ctrlyoke__append_step({\n" +
              '  position: "end",\n' +
              '  source: "planning pass",\n' +
              '  steps: [{ name: "Add tests", prompt: "Write tests." }],\n' +
              "});\n" +
              'for (const c of (result?.content ?? [])) if (c.type === "text") text(c.text);\n',
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call_mcp_append_queue",
            output: [
              { type: "input_text", text: "Queued 1 step at position end." },
            ],
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      const execToolCalls = response.events.filter(
        (e) =>
          e.type === CLI_EVENT_TYPES.TOOL_CALL &&
          (e.data as { name?: string }).name === CODEX_TOOL_NAMES.EXEC
      );
      assert.strictEqual(
        execToolCalls.length,
        0,
        "MCP calls must be unwrapped, not rendered as a generic tool call"
      );

      const mcpEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.MCP_TOOL_CALL
      );
      assert.ok(
        mcpEvents.length >= 2,
        "expected INITIATED + COMPLETED MCP_TOOL_CALL events"
      );
      const initiated = mcpEvents[0].data as { server: string; tool: string };
      assert.strictEqual(initiated.server, "ctrlyoke");
      assert.strictEqual(initiated.tool, "append_step");

      const completed = mcpEvents.find(
        (e) => (e.data as { result?: unknown }).result
      );
      assert.ok(
        completed,
        "expected a completed MCP_TOOL_CALL event with a result"
      );
      const completedData = completed!.data as {
        result?: { success: boolean; output: string };
      };
      assert.strictEqual(completedData.result?.success, true);
      assert.strictEqual(
        completedData.result?.output,
        "Queued 1 step at position end."
      );
    });

    test("should unwrap exec_command's cmd field into BASH_COMMAND (newer gpt-5.x sandbox helper)", () => {
      // Even newer Codex builds call `tools.exec_command({cmd, workdir, ...})`
      // (not `tools.shell_command({command, ...})`) and forward the whole result
      // object via JSON.stringify(r) instead of r.output — both of which must be
      // unwrapped so the row shows the real command instead of raw JS/JSON.
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "exec",
            call_id: "call_exec_cmd",
            input:
              'const r = await tools.exec_command({cmd: "npm run lint", ' +
              'workdir: "C:\\\\dev\\\\ctrlyoke", yield_time_ms: 1000, ' +
              "max_output_tokens: 16000}); text(JSON.stringify(r));",
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call_exec_cmd",
            output: [
              {
                type: "input_text",
                text: "Script completed\nWall time 1.0 seconds\nOutput:\n",
              },
              {
                type: "input_text",
                text:
                  '{"chunk_id":"580097","wall_time_seconds":1.0,"session_id":56047,' +
                  '"exit_code":0,"original_token_count":13,' +
                  '"output":"\\n> ctrlyoke@0.1.0 lint\\n> eslint src\\n\\n"}',
              },
            ],
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      const execToolCalls = response.events.filter(
        (e) =>
          e.type === CLI_EVENT_TYPES.TOOL_CALL &&
          (e.data as { name?: string }).name === CODEX_TOOL_NAMES.EXEC
      );
      assert.strictEqual(
        execToolCalls.length,
        0,
        "exec_command must be unwrapped, not rendered as a generic tool call"
      );

      const bashEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.BASH_COMMAND
      );
      assert.ok(
        bashEvents.length >= 2,
        "expected INITIATED + COMPLETED bash events"
      );
      assert.strictEqual(
        (bashEvents[0].data as { command?: string }).command,
        "npm run lint"
      );
      const completed = bashEvents.find(
        (e) => (e.data as { output?: string }).output
      );
      assert.ok(completed, "expected a completed bash event with output");
      const data = completed!.data as { output: string; exitCode?: number };
      assert.strictEqual(data.exitCode, 0);
      // Should show the real stdout, not the JSON.stringify(r) metadata blob.
      assert.strictEqual(
        data.output,
        "\n> ctrlyoke@0.1.0 lint\n> eslint src\n\n"
      );
    });

    test("should show the command when one exec script runs it and polls it", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "exec",
            call_id: "call_run_and_poll",
            input:
              'let r = await tools.exec_command({cmd:"node write-outside.js", workdir:"/repo", yield_time_ms:1000});\n' +
              'while (r.session_id) r = await tools.write_stdin({session_id: r.session_id, chars: ""});\n' +
              "text(r.output);",
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      const commands = response.events
        .filter((e) => e.type === CLI_EVENT_TYPES.BASH_COMMAND)
        .map((e) => (e.data as { command?: string }).command);
      assert.deepStrictEqual(commands, ["node write-outside.js"]);
    });

    test("should render exec write_stdin polls as a labeled BASH_COMMAND, not opaque exec(...)", () => {
      // Long-running commands time out at yield_time_ms and hand back a
      // session_id; Codex then polls via tools.write_stdin({session_id, chars})
      // instead of re-issuing exec_command. These must not surface as a raw
      // `exec(input: const r = await tools.write_stdin(...))` tool-call row.
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "exec",
            call_id: "call_write_stdin",
            input:
              'const r = await tools.write_stdin({session_id: 56047, chars: "", ' +
              "yield_time_ms: 1000, max_output_tokens: 16000}); text(JSON.stringify(r));",
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call_write_stdin",
            output: [
              {
                type: "input_text",
                text: "Script completed\nWall time 5.0 seconds\nOutput:\n",
              },
              {
                type: "input_text",
                text:
                  '{"chunk_id":"108903","wall_time_seconds":5.0,"session_id":56047,' +
                  '"original_token_count":0,"output":""}',
              },
            ],
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      const execToolCalls = response.events.filter(
        (e) =>
          e.type === CLI_EVENT_TYPES.TOOL_CALL &&
          (e.data as { name?: string }).name === CODEX_TOOL_NAMES.EXEC
      );
      assert.strictEqual(
        execToolCalls.length,
        0,
        "write_stdin must be unwrapped, not rendered as a generic tool call"
      );

      const bashEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.BASH_COMMAND
      );
      assert.ok(bashEvents.length >= 1, "expected a BASH_COMMAND event");
      const command = (bashEvents[0].data as { command?: string }).command;
      assert.ok(
        command?.includes("56047"),
        `expected label to reference the session id, got: ${command}`
      );
    });

    test("should unwrap exec update_plan into a Todo List TEXT event", () => {
      // Plan/todo updates also arrive wrapped in the `exec` tool with bare
      // (unquoted) object keys, so JSON.parse cannot be used directly.
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "exec",
            call_id: "call_update_plan",
            input:
              "const r = await tools.update_plan({plan: [\n" +
              '  {step: "Inspect current implementation", status: "completed"},\n' +
              '  {step: "Add coverage", status: "in_progress"},\n' +
              '  {step: "Verify", status: "pending"}\n' +
              "]}); text(JSON.stringify(r));",
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      const execToolCalls = response.events.filter(
        (e) =>
          e.type === CLI_EVENT_TYPES.TOOL_CALL &&
          (e.data as { name?: string }).name === CODEX_TOOL_NAMES.EXEC
      );
      assert.strictEqual(
        execToolCalls.length,
        0,
        "update_plan must be unwrapped, not rendered as a generic tool call"
      );

      const textEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.TEXT
      );
      const planText = textEvents.find((e) =>
        (e.data as { text?: string }).text?.includes("Todo List:")
      );
      assert.ok(planText, "expected a Todo List text event");
      const text = (planText!.data as { text: string }).text;
      assert.ok(text.includes("[x] Inspect current implementation"));
      assert.ok(text.includes("[ ] Add coverage"));
      assert.ok(text.includes("[ ] Verify"));
    });

    test("should unwrap exec apply_patch into FILE_EDIT (gpt-5.x format)", () => {
      // exec apply_patch: the patch is a JS string literal (escaped \n / \\) and the
      // patch_apply_end event uses a separate `exec-<uuid>` call_id that does NOT
      // match the tool call_id — correlation must fall back to file-path matching.
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "exec",
            call_id: "call_exec_patch",
            input:
              'const patch = "*** Begin Patch\\n' +
              "*** Update File: src/foo.ts\\n" +
              "@@\\n" +
              " context\\n" +
              "-old line\\n" +
              '+new line\\n*** End Patch";\n' +
              "text(await tools.apply_patch(patch));",
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "patch_apply_end",
            call_id: "exec-70bd704a-1978-4cab-a8f4-aab7736f4b58",
            success: true,
            changes: {
              "src/foo.ts": {
                type: "update",
                unified_diff:
                  "@@ -120,3 +120,3 @@\n context\n-old line\n+new line\n",
              },
            },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call_exec_patch",
            output: [
              {
                type: "input_text",
                text: "Success. Updated the following files:\nM src/foo.ts\n",
              },
            ],
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      const execToolCalls = response.events.filter(
        (e) =>
          e.type === CLI_EVENT_TYPES.TOOL_CALL &&
          (e.data as { name?: string }).name === CODEX_TOOL_NAMES.EXEC
      );
      assert.strictEqual(execToolCalls.length, 0, "exec must be unwrapped");

      const fileEditEvents = response.events.filter(
        (e) => e.type === CLI_EVENT_TYPES.FILE_EDIT
      );
      assert.ok(fileEditEvents.length > 0, "expected FILE_EDIT events");
      assert.strictEqual(
        (fileEditEvents[0].data as { path?: string }).path,
        "src/foo.ts"
      );
      // patch_apply_end offsets (120) must be applied despite the mismatched
      // exec-<uuid> call_id, via path-based correlation.
      for (const editEvent of fileEditEvents) {
        const hunks = (editEvent.data as any).structuredPatch as
          Array<{ oldStart: number; newStart: number }> | undefined;
        assert.ok(hunks && hunks.length > 0, "expected structuredPatch hunks");
        assert.strictEqual(hunks[0].oldStart, 120);
        assert.strictEqual(hunks[0].newStart, 120);
      }
    });

    test("should preserve add and delete kinds from patch_apply_end", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "apply_patch",
            call_id: "call-add-delete",
            input:
              "*** Begin Patch\n" +
              "*** Add File: src/new.txt\n" +
              "@@\n" +
              "+created\n" +
              "*** Delete File: src/old.txt\n" +
              "@@\n" +
              "-removed\n" +
              "*** End Patch",
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "patch_apply_end",
            call_id: "call-add-delete",
            changes: {
              "src/new.txt": { type: "add", content: "created\n" },
              "src/old.txt": { type: "delete", content: "removed\n" },
            },
          },
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call-add-delete",
            output: "Success",
          },
        },
      ];

      const output = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const fileEvents = output.events.filter((event) =>
        [CLI_EVENT_TYPES.FILE_WRITE, CLI_EVENT_TYPES.FILE_DELETE].includes(
          event.type as any
        )
      );

      assert.deepStrictEqual(
        fileEvents.map((event) => event.type),
        [
          CLI_EVENT_TYPES.FILE_WRITE,
          CLI_EVENT_TYPES.FILE_DELETE,
          CLI_EVENT_TYPES.FILE_WRITE,
          CLI_EVENT_TYPES.FILE_DELETE,
        ]
      );
      assert.strictEqual(
        (fileEvents[2].data as FileWriteData).content,
        "created\n"
      );
      assert.strictEqual(
        (fileEvents[2].data as FileWriteData).path,
        "src/new.txt"
      );
    });

    test("should handle thread_xxx session ID format", () => {
      const events = [
        {
          type: "session_meta",
          payload: {
            id: "thread_xyz987abc654",
            model: "gpt-5.1-codex-max",
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.ok(response.metadata.sessionId!.startsWith("thread_"));
      assert.strictEqual(response.metadata.sessionId, "thread_xyz987abc654");
    });

    test("should handle missing payload fields gracefully", () => {
      const events = [
        { type: "response_item" }, // Missing payload
        { type: "response_item", payload: {} }, // Missing role
        { type: "response_item", payload: { role: "assistant" } }, // Missing content
        {
          type: "response_item",
          payload: { role: "assistant", content: null },
        }, // Null content
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Valid" }],
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(extractText(response), "Valid");
      assert.strictEqual(extractToolCalls(response).length, 0);
    });

    test("should return empty response for empty events array", () => {
      const response = parser.extractResponse([]);

      assert.strictEqual(extractText(response), "");
      assert.strictEqual(extractToolCalls(response).length, 0);
      assert.ok(response.metadata);
    });

    test("should aggregate content from multiple response_item events", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Part 1. " }],
          },
        },
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Part 2. " }],
          },
        },
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Part 3." }],
          },
        },
      ];

      const response = parser.extractResponse(events);

      assert.strictEqual(extractText(response), "Part 1. Part 2. Part 3.");
    });

    test("should not duplicate text when event_msg agent_message precedes response_item output_text", () => {
      const events = [
        {
          type: "event_msg",
          payload: {
            type: "agent_message",
            message: "Duplicate candidate",
          },
          timestamp: "2026-01-17T10:00:01Z",
        },
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "output_text", text: "Duplicate candidate" }],
          },
          timestamp: "2026-01-17T10:00:02Z",
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const textEvents = response.events.filter(
        (event) => event.type === CLI_EVENT_TYPES.TEXT
      );

      assert.strictEqual(extractText(response), "Duplicate candidate");
      assert.strictEqual(textEvents.length, 1);
    });

    test("should cache session metadata for fallback", () => {
      const events1 = [
        {
          type: "session_meta",
          payload: { id: "thread_cached", model: "gpt-5.1-codex" },
        },
      ];

      const response1 = parser.extractResponse(events1);
      assert.strictEqual(response1.metadata.sessionId, "thread_cached");

      // Second extraction without session_meta should use cached value
      const events2 = [
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Response" }],
          },
        },
      ];

      const response2 = parser.extractResponse(events2);
      assert.strictEqual(response2.metadata.sessionId, "thread_cached");
    });

    test("should use last token total for context window usage", () => {
      const events = [
        {
          timestamp: "2026-04-14T15:53:22.453Z",
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 5191984,
                cached_input_tokens: 5032192,
                output_tokens: 14864,
                reasoning_output_tokens: 6001,
                total_tokens: 5206848,
              },
              last_token_usage: {
                input_tokens: 154273,
                cached_input_tokens: 153984,
                output_tokens: 770,
                reasoning_output_tokens: 309,
                total_tokens: 155043,
              },
              model_context_window: 258400,
            },
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(
        response.metadata.usage?.contextWindowUsedTokens,
        155043
      );
      assert.strictEqual(response.metadata.usage?.contextWindowSize, 258400);
      assert.strictEqual(response.metadata.usage?.inputTokens, 5191984);
      assert.strictEqual(response.metadata.usage?.outputTokens, 14864);
      assert.strictEqual(response.metadata.usage?.cachedInputTokens, 5032192);
      assert.strictEqual(response.metadata.usage?.reasoningOutputTokens, 6001);
      assert.strictEqual(response.metadata.usage?.totalTokens, 5206848);
      assert.strictEqual(
        response.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.PROVIDER
      );
    });
    test("should fall back to the Codex 5.6 context window when token_count omits it", () => {
      const events = [
        {
          type: "session_meta",
          payload: {
            id: "thread_5_6",
            model: "gpt-5.6-terra",
            cli_version: "1.0.0",
          },
        },
        {
          type: "event_msg",
          payload: {
            type: "token_count",
            info: {
              total_token_usage: {
                input_tokens: 4000,
                cached_input_tokens: 3000,
                output_tokens: 200,
                reasoning_output_tokens: 50,
              },
              last_token_usage: {
                total_tokens: 3200,
              },
            },
          },
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );

      assert.strictEqual(response.metadata.usage?.contextWindowSize, 1_050_000);
      assert.strictEqual(response.metadata.harness, HARNESS_IDS.CODEX_CLI);
      assert.strictEqual(response.metadata.usage?.totalTokens, 4200);
      assert.strictEqual(
        response.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
      );
    });

    test("should emit one file edit per file for multi-file apply_patch calls", () => {
      const patchInput = [
        "*** Begin Patch",
        "*** Update File: src/one.ts",
        "@@",
        "-old one",
        "+new one",
        "*** Update File: src/two.ts",
        "@@",
        "-old two",
        "+new two",
        "*** End Patch",
      ].join("\n");

      const events = [
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call",
            name: "apply_patch",
            call_id: "call-multi-edit",
            input: patchInput,
          },
          timestamp: "2026-04-29T23:28:40.994Z",
        },
        {
          type: "response_item",
          payload: {
            type: "custom_tool_call_output",
            call_id: "call-multi-edit",
            output: JSON.stringify({
              output: "Success",
              metadata: { exit_code: 0, duration_seconds: 0.1 },
            }),
          },
          timestamp: "2026-04-29T23:28:41.787Z",
        },
      ];

      const response = parser.extractResponse(
        events as unknown as BaseCliEvent[]
      );
      const fileEditEvents = response.events.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_EDIT
      );
      const completedFileEditEvents = fileEditEvents.filter(
        (event) => (event.data as any).status === OPERATION_STATUS.COMPLETED
      );

      assert.strictEqual(fileEditEvents.length, 4);
      assert.deepStrictEqual(
        completedFileEditEvents.map((event) => (event.data as any).path),
        ["src/one.ts", "src/two.ts"]
      );
      assert.deepStrictEqual(
        completedFileEditEvents.map((event) => (event.data as any).status),
        ["completed", "completed"]
      );
      assert.ok(
        (completedFileEditEvents[0].data as any).structuredPatch?.length
      );
      assert.ok(
        (completedFileEditEvents[1].data as any).structuredPatch?.length
      );
    });
  });

  suite("extractStructuredEventsFromEvent", () => {
    test("should ignore event_msg agent_message when the same text arrives in response_item", () => {
      const eventMsgEvents = parser.extractStructuredEventsFromEvent({
        type: "event_msg",
        payload: {
          type: "agent_message",
          message: "Duplicate candidate",
        },
        timestamp: "2026-01-17T10:00:01Z",
      } as unknown as BaseCliEvent);
      const responseItemEvents = parser.extractStructuredEventsFromEvent({
        type: "response_item",
        payload: {
          role: "assistant",
          content: [{ type: "output_text", text: "Duplicate candidate" }],
        },
        timestamp: "2026-01-17T10:00:02Z",
      } as unknown as BaseCliEvent);

      const textEvents = responseItemEvents.filter(
        (event) => event.type === CLI_EVENT_TYPES.TEXT
      );

      assert.deepStrictEqual(eventMsgEvents, []);
      assert.strictEqual(textEvents.length, 1);
      assert.strictEqual(
        (textEvents[0].data as TextData).text,
        "Duplicate candidate"
      );
    });

    test("should stream one file edit per file for multi-file apply_patch calls", () => {
      const patchInput = [
        "*** Begin Patch",
        "*** Update File: src/one.ts",
        "@@",
        "-old one",
        "+new one",
        "*** Update File: src/two.ts",
        "@@",
        "-old two",
        "+new two",
        "*** End Patch",
      ].join("\n");

      const initiatedEvents = parser.extractStructuredEventsFromEvent({
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          name: "apply_patch",
          call_id: "call-stream-multi-edit",
          input: patchInput,
        },
        timestamp: "2026-04-29T23:28:40.994Z",
      } as unknown as BaseCliEvent);
      parser.extractStructuredEventsFromEvent({
        type: "event_msg",
        payload: {
          type: "patch_apply_end",
          call_id: "call-stream-multi-edit",
          changes: {
            "src/one.ts": {
              unified_diff: "@@ -14,1 +14,1 @@\n-old one\n+new one\n",
            },
            "src/two.ts": {
              unified_diff: "@@ -28,1 +28,1 @@\n-old two\n+new two\n",
            },
          },
        },
        timestamp: "2026-04-29T23:28:41.100Z",
      } as unknown as BaseCliEvent);
      const completedEvents = parser.extractStructuredEventsFromEvent({
        type: "response_item",
        payload: {
          type: "custom_tool_call_output",
          call_id: "call-stream-multi-edit",
          output: JSON.stringify({
            output: "Success",
            metadata: { exit_code: 0, duration_seconds: 0.1 },
          }),
        },
        timestamp: "2026-04-29T23:28:41.787Z",
      } as unknown as BaseCliEvent);

      assert.strictEqual(initiatedEvents.length, 2);
      assert.deepStrictEqual(
        initiatedEvents.map((event) => (event.data as any).path),
        ["src/one.ts", "src/two.ts"]
      );
      assert.deepStrictEqual(
        initiatedEvents.map(
          (event) => (event.data as any).structuredPatch[0].newStart
        ),
        [14, 28]
      );
      assert.deepStrictEqual(
        completedEvents.map((event) => (event.data as any).path),
        ["src/one.ts", "src/two.ts"]
      );
      assert.deepStrictEqual(
        completedEvents.map((event) => (event.data as any).status),
        ["completed", "completed"]
      );
    });
  });

  suite("isComplete", () => {
    test("should detect completion via turn.completed event", () => {
      const event = {
        type: "event_msg",
        payload: { type: "turn.completed" },
      };

      assert.strictEqual(parser.isComplete(event), true);
    });

    test("should not detect completion for other event types", () => {
      const incompleteEvents = [
        { type: "session_meta", payload: {} },
        { type: "response_item", payload: {} },
        { type: "turn_context", payload: {} },
        { type: "event_msg", payload: { type: "turn.started" } },
        { type: "event_msg", payload: { type: "other" } },
      ];

      for (const event of incompleteEvents) {
        assert.strictEqual(
          parser.isComplete(event),
          false,
          `Should not detect completion for: ${JSON.stringify(event)}`
        );
      }
    });

    test("should handle missing payload fields", () => {
      const malformedEvents = [
        { type: "event_msg" }, // Missing payload
        { type: "event_msg", payload: {} }, // Missing type
        { type: "event_msg", payload: { type: null } },
      ];

      for (const event of malformedEvents) {
        assert.strictEqual(parser.isComplete(event), false);
      }
    });
  });

  suite("extractLiveContextWindow", () => {
    test("should fall back to the resolved Codex 5.6 context window", () => {
      const event = {
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            last_token_usage: {
              total_tokens: 98765,
            },
          },
        },
      } as unknown as BaseCliEvent;

      const result = parser.extractLiveContextWindow(event, "gpt-5.6-luna");

      assert.deepStrictEqual(result, { used: 98765, size: 1_050_000 });
    });
  });

  test("should derive Codex log token context window size from a 5.6 session model", () => {
    const response = new CodexLogParser().extractResponse([
      {
        type: "session_meta",
        payload: { id: "thread_5_6", model: "gpt-5.6-sol" },
      },
      {
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1200,
              cached_input_tokens: 200,
              output_tokens: 80,
              reasoning_output_tokens: 10,
            },
            last_token_usage: { total_tokens: 900 },
          },
        },
      },
    ]);

    assert.strictEqual(response.metadata.usage?.contextWindowSize, 1_050_000);
    assert.strictEqual(response.metadata.usage?.contextWindowUsedTokens, 900);
  });

  suite("extractSessionId", () => {
    test("should extract thread_xxx session ID from session_meta", () => {
      const events = [
        {
          type: "session_meta",
          payload: { id: "thread_testid123" },
        },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, "thread_testid123");
    });

    test("should return first session ID if multiple session_meta events", () => {
      const events = [
        { type: "session_meta", payload: { id: "thread_first" } },
        { type: "session_meta", payload: { id: "thread_second" } },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, "thread_first");
    });

    test("should return null when no session_meta event", () => {
      const events = [
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Response" }],
          },
        },
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, null);
    });

    test("should return null for empty events array", () => {
      const sessionId = parser.extractSessionId([]);
      assert.strictEqual(sessionId, null);
    });

    test("should handle missing payload.id field", () => {
      const events = [
        { type: "session_meta", payload: {} }, // Missing id
      ];

      const sessionId = parser.extractSessionId(events);
      assert.strictEqual(sessionId, null);
    });
  });

  suite("readNewLines", () => {
    test("should read and parse JSONL file incrementally", async () => {
      const events = [
        { type: "session_meta", payload: { id: "thread_test" } },
        {
          type: "response_item",
          payload: {
            role: "assistant",
            content: [{ type: "input_text", text: "Response" }],
          },
        },
      ];

      const filePath = createTempJsonlFile(events);

      try {
        const firstRead = await parser.readNewLines(filePath);
        assert.strictEqual(firstRead.length, 2);

        const secondRead = await parser.readNewLines(filePath);
        assert.strictEqual(secondRead.length, 0);

        fs.appendFileSync(
          filePath,
          "\n" +
            JSON.stringify({
              type: "event_msg",
              payload: { type: "turn.completed" },
            }),
          "utf8"
        );

        const thirdRead = await parser.readNewLines(filePath);
        assert.strictEqual(thirdRead.length, 1);
        assert.strictEqual(thirdRead[0].type, "event_msg");
      } finally {
        cleanupTempFile(filePath);
      }
    });
  });

  suite("date-based directory structure", () => {
    test("should handle YYYY/MM/DD directory format", () => {
      // Codex log path: ~/.codex/sessions/2026/01/17/rollout-timestamp-thread_xxx.jsonl
      const codexLogPath =
        "/home/user/.codex/sessions/2026/01/17/rollout-1705492800-thread_abc123.jsonl";

      const pathParts = codexLogPath.split("/");
      const sessionsIndex = pathParts.indexOf("sessions");

      assert.ok(sessionsIndex > -1);
      assert.strictEqual(pathParts[sessionsIndex + 1], "2026"); // Year
      assert.strictEqual(pathParts[sessionsIndex + 2], "01"); // Month
      assert.strictEqual(pathParts[sessionsIndex + 3], "17"); // Day
    });

    test("should extract session ID from filename format", () => {
      const filename = "rollout-1705492800-thread_xyz789.jsonl";
      const match = filename.match(/thread_[a-zA-Z0-9]+/);

      assert.ok(match);
      assert.strictEqual(match[0], "thread_xyz789");
    });
  });
});

// ============================================================================
// OpenCodeLogParser Tests
// ============================================================================

suite("OpenCodeLogParser", () => {
  let parser: OpenCodeLogParser;

  setup(() => {
    parser = new OpenCodeLogParser();
  });

  suite("classifyUserEvent", () => {
    test("preserves dispatched-prompt echo matching behavior", () => {
      assertDispatchedPromptEchoClassifications(
        (loggedText, dispatchedPromptText) =>
          parser.classifyUserEvent(
            { type: OPENCODE_EVENT_TYPES.USER_TEXT, text: loggedText },
            { dispatchedPromptText }
          ),
        "injected-prompt"
      );
    });
  });

  test("follows registered sidecar records and merges child usage", async () => {
    const directory = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "opencode-child-")
    );
    try {
      const file = path.join(directory, "run-subagents.jsonl");
      const records = [
        {
          kind: "part",
          childSessionId: "child",
          part: {
            type: "text",
            id: "text-part",
            sessionID: "child",
            messageID: "message",
            text: "child text",
          },
        },
        {
          kind: "part",
          childSessionId: "child",
          part: {
            type: "step-finish",
            id: "usage-part",
            sessionID: "child",
            messageID: "message",
            modelID: "provider/child-model",
            tokens: { input: 10, output: 2, total: 12 },
          },
        },
        { kind: "child-idle", childSessionId: "child" },
      ];
      fs.writeFileSync(
        file,
        [...records, records[1]]
          .map((record) => JSON.stringify(record))
          .join("\n") + "\n"
      );
      fs.writeFileSync(
        path.join(directory, "other-run-subagents.jsonl"),
        JSON.stringify({
          kind: "part",
          childSessionId: "child",
          part: {
            type: "text",
            id: "other",
            sessionID: "child",
            messageID: "message",
            text: "wrong run",
          },
        }) + "\n"
      );
      parser.setSubagentSidecar(directory, "run");
      parser.extractStructuredEventsFromEvent({
        type: OPENCODE_EVENT_TYPES.SUBTASK,
        part: {
          callID: "task-call",
          sessionID: "parent",
          state: { metadata: { sessionId: "child" } },
        },
      });
      const drain = await parser.getSubagentFollower()?.drainToEof(100);
      assert.ok(drain);
      const output = mergeSubagentOutput(
        {
          events: [],
          metadata: {
            model: "provider/parent-model",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          },
        },
        drain
      );
      assert.strictEqual(output.metadata.usage?.inputTokens, 11);
      assert.strictEqual(output.metadata.usage?.outputTokens, 3);
      assert.strictEqual(
        output.metadata.usage?.modelUsage?.["provider/child-model"]
          ?.inputTokens,
        10
      );
      assert.strictEqual(
        output.events.some(
          (event) =>
            (event.data as ToolCall).subagentSpawn?.state === "completed"
        ),
        true
      );
      const childText = output.events.find(
        (event) => (event.data as TextData).text === "child text"
      );
      assert.strictEqual(childText?.subagent?.parentToolCallId, "task-call");
      assert.strictEqual(
        output.events.some(
          (event) => (event.data as TextData).text === "wrong run"
        ),
        false
      );
    } finally {
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  test("follows a headless task spawn reported as a completed tool_use", async () => {
    // `opencode run --format json` reports a spawn only as a completed
    // `tool_use` for the task tool, never as a `subtask`, and a run that does
    // not stream reaches the parser only through extractResponse().
    const directory = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "opencode-headless-task-")
    );
    try {
      await fs.promises.writeFile(
        path.join(directory, "run-subagents.jsonl"),
        [
          {
            kind: "part",
            childSessionId: "child",
            part: {
              type: "text",
              id: "child-text",
              sessionID: "child",
              messageID: "message",
              text: "headless child text",
            },
          },
          { kind: "child-idle", childSessionId: "child" },
        ]
          .map((record) => JSON.stringify(record))
          .join("\n") + "\n"
      );
      parser.setSubagentSidecar(directory, "run");
      parser.extractResponse([
        {
          type: OPENCODE_EVENT_TYPES.TOOL_USE,
          sessionID: "parent",
          part: {
            type: "tool",
            tool: "task",
            callID: "task-call",
            sessionID: "parent",
            state: {
              status: "completed",
              input: { description: "alpha" },
              metadata: {
                sessionId: "child",
                model: { modelID: "claude-haiku-5-5", providerID: "opencode" },
              },
            },
          },
        },
      ]);
      const drain = await parser.getSubagentFollower()?.drainToEof(100);
      const childText = drain?.events.find(
        (event) => (event.data as TextData).text === "headless child text"
      );
      assert.strictEqual(childText?.subagent?.parentToolCallId, "task-call");
    } finally {
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  test("streams child parts interactively and attributes grandchildren to their task", async () => {
    const directory = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "opencode-grandchild-")
    );
    try {
      const file = path.join(directory, "run-subagents.jsonl");
      const records = [
        {
          kind: "part",
          childSessionId: "child",
          part: {
            type: "tool",
            id: "grandchild-task-part",
            sessionID: "child",
            messageID: "message-child",
            callID: "grandchild-call",
            tool: "task",
            state: {
              status: "running",
              metadata: { sessionId: "grandchild" },
            },
          },
        },
        {
          kind: "part",
          childSessionId: "grandchild",
          part: {
            type: "text",
            id: "grandchild-text",
            sessionID: "grandchild",
            messageID: "message-grandchild",
            text: "grandchild output",
          },
        },
        { kind: "child-idle", childSessionId: "grandchild" },
      ];
      await fs.promises.writeFile(
        file,
        records.map((record) => JSON.stringify(record)).join("\n") + "\n"
      );
      parser.setSubagentSidecar(directory, "run");
      parser.extractStructuredEventsFromEvent({
        type: OPENCODE_EVENT_TYPES.SUBTASK,
        part: {
          callID: "parent-call",
          sessionID: "parent",
          state: { metadata: { sessionId: "child" } },
        },
      });

      const streamed: CliEvent[] = [];
      const follower = parser.getSubagentFollower();
      follower.start((events) => streamed.push(...events), 5);
      await new Promise((resolve) => setTimeout(resolve, 100));
      follower.stop();

      const grandchildText = streamed.find(
        (event) => (event.data as TextData).text === "grandchild output"
      );
      assert.strictEqual(
        grandchildText?.subagent?.parentToolCallId,
        "grandchild-call"
      );
      assert.strictEqual(grandchildText?.subagent?.agentId, "grandchild");
    } finally {
      parser.getSubagentFollower().reset();
      await fs.promises.rm(directory, { recursive: true, force: true });
    }
  });

  test("surfaces failed write and bash tool outcomes from stdout fixtures", () => {
    const fixturePath = path.join(
      __dirname,
      "../../../../src/test/fixtures/opencode/failed-tool-events.stdout.jsonl"
    );
    const events = fs
      .readFileSync(fixturePath, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as BaseCliEvent);
    const response = parser.extractResponse(events);

    const write = response.events.find(
      (event) => event.type === CLI_EVENT_TYPES.FILE_WRITE
    )?.data as FileWriteData;
    const bash = response.events.find(
      (event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND
    )?.data as BashCommandData;

    assert.strictEqual(write.success, false);
    assert.strictEqual(write.status, OPERATION_STATUS.FAILED);
    assert.strictEqual(write.error, "Permission denied writing file");
    assert.strictEqual(bash.status, OPERATION_STATUS.FAILED);
    assert.strictEqual(bash.error, "Build command failed");
    assert.strictEqual(bash.output, "Build command failed");
  });

  test("surfaces error stream events as response and failure text", () => {
    const fixturePath = path.join(
      __dirname,
      "../../../../src/test/fixtures/opencode/error-event.stdout.jsonl"
    );
    const event = JSON.parse(
      fs.readFileSync(fixturePath, "utf8").trim()
    ) as BaseCliEvent;
    const response = parser.extractResponse([event]);
    const streamed = parser.extractStructuredEventsFromEvent(event);

    assert.strictEqual(
      response.metadata.error,
      "The provider rejected the API key"
    );
    assert.strictEqual(
      (response.events[0].data as TextData).text,
      "The provider rejected the API key"
    );
    assert.strictEqual(
      (streamed[0].data as TextData).text,
      "The provider rejected the API key"
    );
  });

  test("parses the captured hyphenated MCP server name as one normalized row", () => {
    const fixturePath = path.join(
      __dirname,
      "../../../../src/test/fixtures/opencode/hyphenated-mcp-server.stdout.jsonl"
    );
    const fixtureLine = fs.readFileSync(fixturePath, "utf8").trim();
    const event = JSON.parse(fixtureLine) as BaseCliEvent;
    parser.setAttachedMcpServerIds(new Set(["ctrlyoke", "ctrlyoke-commit"]));

    const response = parser.extractResponse([event]);
    const normalized = normalizeCliEvents(response.events);
    const mcpRows = normalized.filter(
      (row) => row.type === CLI_EVENT_TYPES.MCP_TOOL_CALL
    );

    assert.strictEqual(mcpRows.length, 1);
    const data = mcpRows[0].data as McpToolCallData;
    assert.strictEqual(data.server, "ctrlyoke-commit");
    assert.strictEqual(data.tool, "global_status");
    assert.strictEqual(data.toolCallId, "call_opencode_global_status_1");
    assert.strictEqual(data.result?.success, true);
    assert.ok(data.result?.output?.includes('"workspaceRoot": "<workspace>"'));
  });

  suite("extractResponse token attribution", () => {
    test("captures reasoning and cache writes while preserving last-step context", () => {
      const response = parser.extractResponse([
        {
          type: "step_finish",
          sessionID: "ses_open_code",
          part: {
            model: "anthropic/claude-sonnet-4-6",
            tokens: {
              input: 100,
              output: 20,
              reasoning: 7,
              total: 120,
              cache: { read: 30, write: 4 },
            },
            cost: 0.12,
          },
        },
        {
          type: "step_finish",
          sessionID: "ses_open_code",
          part: {
            tokens: {
              input: 200,
              output: 10,
              reasoning: 3,
              total: 230,
              cache: { read: 50, write: 6 },
            },
            cost: 0.08,
          },
        },
      ] as unknown as BaseCliEvent[]);

      assert.strictEqual(response.metadata.harness, HARNESS_IDS.OPENCODE_CLI);
      assert.strictEqual(
        response.metadata.model,
        "anthropic/claude-sonnet-4-6"
      );
      assert.strictEqual(response.metadata.usage?.inputTokens, 300);
      assert.strictEqual(response.metadata.usage?.outputTokens, 30);
      assert.strictEqual(response.metadata.usage?.totalTokens, 340);
      assert.strictEqual(response.metadata.usage?.reasoningOutputTokens, 10);
      assert.strictEqual(response.metadata.usage?.cachedInputTokens, 80);
      assert.strictEqual(response.metadata.usage?.cacheCreatedTokens, 10);
      assert.strictEqual(response.metadata.usage?.contextWindowUsedTokens, 230);
      assert.strictEqual(
        response.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
      );
      assert.strictEqual(response.metadata.harnessReportedCostUsd, 0.2);
    });

    test("includes disjoint reasoning in output usage totals", () => {
      const response = parser.extractResponse([
        {
          type: "step_finish",
          sessionID: "ses_open_code",
          part: {
            model: "opencode/big-pickle",
            tokens: {
              input: 24_073,
              output: 207,
              reasoning: 749,
              total: 25_029,
            },
          },
        },
      ] as unknown as BaseCliEvent[]);

      assert.strictEqual(response.metadata.usage?.inputTokens, 24_073);
      assert.strictEqual(response.metadata.usage?.outputTokens, 207);
      assert.strictEqual(response.metadata.usage?.reasoningOutputTokens, 749);
      assert.strictEqual(response.metadata.usage?.totalTokens, 25_029);
    });
  });

  suite("ask user question events", () => {
    test("parses OpenCode question options, previews, and selected answer", () => {
      const questionPart = {
        tool: "question",
        callID: "call_question_1",
        state: {
          status: "completed",
          input: {
            questions: [
              {
                question: "What's your favorite animal?",
                header: "Favorite animal",
                options: [
                  {
                    label: "Dog",
                    description:
                      "Loyal, playful companion.\n\n   / \\__\n  (    @\\___",
                  },
                  {
                    label: "Cat",
                    description: "Independent, graceful.\n\n /\\_/\\\n( o.o )",
                  },
                ],
              },
            ],
          },
          output:
            'User has answered your questions: "What\'s your favorite animal?"="Cat".',
          metadata: { answers: [["Cat"]] },
        },
      };
      const event = {
        type: "tool_use",
        sessionID: "ses_question",
        timestamp: 1000,
        part: questionPart,
      } as unknown as BaseCliEvent;

      const response = parser.extractResponse([event]);
      assert.strictEqual(response.events.length, 1);
      assert.strictEqual(
        response.events[0].type,
        CLI_EVENT_TYPES.ASK_USER_QUESTION
      );

      const data = response.events[0].data as AskUserQuestionData;
      assert.strictEqual(data.toolCallId, "call_question_1");
      assert.strictEqual(data.status, OPERATION_STATUS.COMPLETED);
      assert.strictEqual(
        data.questions[0].question,
        "What's your favorite animal?"
      );
      assert.deepStrictEqual(data.questions[0].options[0], {
        label: "Dog",
        description: "Loyal, playful companion.",
        preview: "   / \\__\n  (    @\\___",
      });
      assert.strictEqual(data.questions[0].answer, "Cat");
      assert.strictEqual(data.questions[0].answerPreview, " /\\_/\\\n( o.o )");
    });

    test("keeps a multi-paragraph OpenCode option description as prose", () => {
      const description =
        "Rewrite the parser.\n\nThis touches every harness, so it needs a test per alias key.";
      const event = {
        type: "tool_use",
        sessionID: "ses_question",
        timestamp: 1000,
        part: {
          tool: "question",
          callID: "call_question_prose",
          state: {
            status: "running",
            input: {
              questions: [
                {
                  question: "Which approach?",
                  options: [{ label: "Rewrite", description }],
                },
              ],
            },
          },
        },
      } as unknown as BaseCliEvent;

      const response = parser.extractResponse([event]);
      const data = response.events[0].data as AskUserQuestionData;
      assert.deepStrictEqual(data.questions[0].options[0], {
        label: "Rewrite",
        description,
        preview: undefined,
      });
    });

    test("uses the same question mapping for streaming events", () => {
      const event = {
        type: "tool_use",
        sessionID: "ses_question",
        timestamp: 1000,
        part: {
          tool: "question",
          callID: "call_question_stream",
          state: {
            status: "completed",
            input: {
              questions: [
                { question: "Continue?", options: [{ label: "Yes" }] },
              ],
            },
            output: 'User has answered your questions: "Continue?"="Yes".',
            metadata: { answers: [["Yes"]] },
          },
        },
      } as unknown as BaseCliEvent;

      const events = parser.extractStructuredEventsFromEvent(event);
      assert.deepStrictEqual(
        events.map((item) => item.type),
        [CLI_EVENT_TYPES.ASK_USER_QUESTION]
      );
      assert.strictEqual(
        (events[0].data as AskUserQuestionData).questions[0].answer,
        "Yes"
      );
    });
  });

  suite("read line-range events", () => {
    test("preserves line ranges reported in state.metadata.display", () => {
      const event = {
        type: "tool_use",
        sessionID: "ses_read_segment",
        timestamp: 1000,
        part: {
          tool: "read",
          callID: "call_read_segment",
          state: {
            status: "completed",
            input: {
              filePath: "src/example.ts",
              offset: 384,
              limit: 45,
            },
            output: "<content>...</content>",
            metadata: {
              display: {
                lineStart: 384,
                lineEnd: 428,
                totalLines: 487,
                truncated: true,
              },
            },
          },
        },
      } as unknown as BaseCliEvent;

      const response = parser.extractResponse([event]);
      assert.strictEqual(response.events.length, 1);
      assert.strictEqual(response.events[0].type, CLI_EVENT_TYPES.FILE_READ);
      assert.strictEqual((response.events[0].data as any).lineStart, 384);
      assert.strictEqual((response.events[0].data as any).lineEnd, 428);

      const streamed = parser.extractStructuredEventsFromEvent(event);
      assert.strictEqual(streamed.length, 1);
      assert.strictEqual((streamed[0].data as any).lineStart, 384);
      assert.strictEqual((streamed[0].data as any).lineEnd, 428);
    });

    test("does not surface a line range for a whole-file read", () => {
      const event = {
        type: "tool_use",
        sessionID: "ses_read_whole",
        timestamp: 1000,
        part: {
          tool: "read",
          callID: "call_read_whole",
          state: {
            status: "completed",
            input: { filePath: "src/small.ts" },
            output: "<content>...</content>",
            metadata: {
              display: {
                lineStart: 1,
                lineEnd: 89,
                totalLines: 89,
                truncated: false,
              },
            },
          },
        },
      } as unknown as BaseCliEvent;

      const response = parser.extractResponse([event]);
      assert.strictEqual(response.events.length, 1);
      assert.strictEqual((response.events[0].data as any).lineStart, undefined);
      assert.strictEqual((response.events[0].data as any).lineEnd, undefined);
    });
  });

  suite("getFinalEventsOnCompletion", () => {
    test("should return no additional events by default for file-backed parsers", async () => {
      const copilotParser = new CopilotLogParser();
      const finalEvents =
        await copilotParser.getFinalEventsOnCompletion("ignored-log-path");

      assert.deepStrictEqual(finalEvents, []);
    });

    test("should call fetchNewEvents with the session ID for OpenCode", async () => {
      // Cast via any to access private members for testing purposes.
      const parserWithInternals = parser as any as {
        seenPartIds: Set<string>;
        fetchNewEvents: (sessionId: string) => Promise<BaseCliEvent[]>;
      };

      parserWithInternals.seenPartIds.add("part-1");

      let fetchCalledWith: string | undefined;
      parserWithInternals.fetchNewEvents = async (sessionId: string) => {
        fetchCalledWith = sessionId;
        return [
          {
            type: "text",
            sessionID: sessionId,
            timestamp: Date.now(),
            part: { text: "final response" },
          },
        ];
      };

      const finalEvents =
        await parser.getFinalEventsOnCompletion("ses_test_final");

      assert.strictEqual(fetchCalledWith, "ses_test_final");
      assert.strictEqual(finalEvents.length, 1);
      assert.strictEqual(finalEvents[0].type, "text");
    });
  });

  suite("export command execution", () => {
    test("uses the injected OpenCode export runner instead of a shell command", async () => {
      let requestedSessionId: string | undefined;
      const parserWithExportRunner = new OpenCodeLogParser(
        () => undefined,
        async (sessionId) => {
          requestedSessionId = sessionId;
          return JSON.stringify({
            info: { id: sessionId },
            messages: [],
          });
        }
      );

      const events =
        await parserWithExportRunner.readNewLines("ses_export_test");

      assert.strictEqual(requestedSessionId, "ses_export_test");
      assert.deepStrictEqual(events, []);
    });
  });

  suite("extractNewEventsFromExport — part completion gating", () => {
    function makeExport(parts: object[]): object {
      return {
        info: { id: "ses_test" },
        messages: [
          {
            info: { role: "assistant", time: { created: 1000 } },
            parts,
          },
        ],
      };
    }

    function callExtractNewEvents(
      p: OpenCodeLogParser,
      exportData: object
    ): BaseCliEvent[] {
      return (p as any).extractNewEventsFromExport(exportData);
    }

    test("should skip tool parts with pending status and not add to seenPartIds", () => {
      const exportData = makeExport([
        {
          type: "tool",
          id: "prt_pending_tool",
          sessionID: "ses_test",
          messageID: "msg_1",
          tool: "read",
          callID: "call_1",
          state: { status: "pending", input: {}, output: "" },
        },
      ]);

      const events = callExtractNewEvents(parser, exportData);

      assert.strictEqual(
        events.length,
        0,
        "pending tool should not emit an event"
      );
      assert.ok(
        !(parser as any).seenPartIds.has("prt_pending_tool"),
        "pending tool ID should NOT be in seenPartIds"
      );
    });

    test("should emit tool parts with completed status and add to seenPartIds", () => {
      const exportData = makeExport([
        {
          type: "tool",
          id: "prt_completed_tool",
          sessionID: "ses_test",
          messageID: "msg_1",
          tool: "read",
          callID: "call_1",
          state: {
            status: "completed",
            input: { filePath: "/some/file.ts" },
            output: "file contents",
            time: { start: 1001, end: 1005 },
          },
        },
      ]);

      const events = callExtractNewEvents(parser, exportData);

      assert.strictEqual(
        events.length,
        1,
        "completed tool should emit an event"
      );
      assert.strictEqual(events[0].type, "tool_use");
      assert.ok(
        (parser as any).seenPartIds.has("prt_completed_tool"),
        "completed tool ID should be in seenPartIds"
      );
    });

    test("should emit failed tool parts from an export fixture", async () => {
      const fixturePath = path.join(
        __dirname,
        "../../../../src/test/fixtures/opencode/failed-tool-export.json"
      );
      const fixtureText = fs.readFileSync(fixturePath, "utf8");
      const parserWithExportRunner = new OpenCodeLogParser(
        () => undefined,
        async () => fixtureText
      );
      const events =
        await parserWithExportRunner.readNewLines("ses_export_failed");

      assert.strictEqual(events.length, 1);
      assert.strictEqual(events[0].type, OPENCODE_EVENT_TYPES.TOOL_USE);
      const response = parserWithExportRunner.extractResponse(events);
      const write = response.events[0].data as FileWriteData;
      assert.strictEqual(write.success, false);
      assert.strictEqual(write.status, OPERATION_STATUS.FAILED);
      assert.strictEqual(write.error, "OpenCode export write failed");
    });

    test("should pick up a tool part on the next poll once it transitions to completed", () => {
      const pendingExport = makeExport([
        {
          type: "tool",
          id: "prt_transitioning",
          sessionID: "ses_test",
          messageID: "msg_1",
          tool: "write",
          callID: "call_2",
          state: { status: "pending", input: {}, output: "" },
        },
      ]);
      const completedExport = makeExport([
        {
          type: "tool",
          id: "prt_transitioning",
          sessionID: "ses_test",
          messageID: "msg_1",
          tool: "write",
          callID: "call_2",
          state: {
            status: "completed",
            input: { filePath: "/some/output.ts" },
            output: "",
            time: { start: 2000, end: 2010 },
          },
        },
      ]);

      const firstPoll = callExtractNewEvents(parser, pendingExport);
      assert.strictEqual(firstPoll.length, 0, "pending: no event emitted");

      const secondPoll = callExtractNewEvents(parser, completedExport);
      assert.strictEqual(
        secondPoll.length,
        1,
        "completed: event emitted on next poll"
      );
      assert.strictEqual(secondPoll[0].type, "tool_use");
    });

    test("should skip text parts without time.end and emit once time.end is present", () => {
      const inProgressExport = makeExport([
        {
          type: "text",
          id: "prt_text_1",
          sessionID: "ses_test",
          messageID: "msg_1",
          text: "partial...",
          time: { start: 3000 },
        },
      ]);
      const finalExport = makeExport([
        {
          type: "text",
          id: "prt_text_1",
          sessionID: "ses_test",
          messageID: "msg_1",
          text: "Full response text.",
          time: { start: 3000, end: 3100 },
        },
      ]);

      const firstPoll = callExtractNewEvents(parser, inProgressExport);
      assert.strictEqual(
        firstPoll.length,
        0,
        "in-progress text: no event emitted"
      );

      const secondPoll = callExtractNewEvents(parser, finalExport);
      assert.strictEqual(secondPoll.length, 1, "finalized text: event emitted");
      assert.strictEqual(secondPoll[0].type, "text");
      assert.strictEqual(
        (secondPoll[0] as any).part?.text,
        "Full response text."
      );
    });

    test("should skip reasoning parts without time.end and emit once time.end is present", () => {
      const inProgressExport = makeExport([
        {
          type: "reasoning",
          id: "prt_reasoning_1",
          sessionID: "ses_test",
          messageID: "msg_1",
          text: "thinking...",
          time: { start: 4000 },
        },
      ]);
      const finalExport = makeExport([
        {
          type: "reasoning",
          id: "prt_reasoning_1",
          sessionID: "ses_test",
          messageID: "msg_1",
          text: "I should read the file first.",
          time: { start: 4000, end: 4500 },
        },
      ]);

      const firstPoll = callExtractNewEvents(parser, inProgressExport);
      assert.strictEqual(
        firstPoll.length,
        0,
        "in-progress reasoning: no event emitted"
      );

      const secondPoll = callExtractNewEvents(parser, finalExport);
      assert.strictEqual(
        secondPoll.length,
        1,
        "finalized reasoning: event emitted"
      );
      assert.strictEqual(secondPoll[0].type, "thinking");
      assert.strictEqual(
        (secondPoll[0] as any).part?.text,
        "I should read the file first."
      );
    });
  });

  suite("extractResponse — thinking events", () => {
    test("should include thinking events from reasoning parts in cliEvents", () => {
      const events: BaseCliEvent[] = [
        {
          type: "thinking",
          sessionID: "ses_test",
          timestamp: 1000,
          part: { text: "I need to analyze the file." },
        } as any,
        {
          type: "text",
          sessionID: "ses_test",
          timestamp: 2000,
          part: { text: "Here is the analysis." },
        } as any,
      ];

      const result = parser.extractResponse(events);
      const thinkingEvents = result.events.filter((e) => e.type === "thinking");
      const textEvents = result.events.filter(
        (e) => e.type === OPENCODE_EVENT_TYPES.TEXT
      );

      assert.strictEqual(thinkingEvents.length, 1);
      assert.strictEqual(
        (thinkingEvents[0].data as any).text,
        "I need to analyze the file."
      );
      assert.strictEqual(textEvents.length, 1);
    });
  });
});

// ============================================================================
// QwenLogParser Tests
// ============================================================================

suite("Antigravity subagent attribution", () => {
  test("keeps invoke_subagent running and groups children by conversation id", () => {
    const call = {
      name: "invoke_subagent",
      args: {
        Subagents: JSON.stringify([
          { Role: "Researcher" },
          { Role: "Reviewer" },
        ]),
      },
    };
    const result = {
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      content:
        '{"conversationId":"child-one","logAbsoluteUri":"file:///tmp/one/transcript.jsonl"}\n{"conversationId":"child-two","logAbsoluteUri":"file:///tmp/two/transcript.jsonl"}',
    };
    const events = AntigravityToolEventBuilder.build({
      call,
      result,
      timestamp: 1,
      toolCallId: "spawn-id",
    });
    const spawn = events[0].data as ToolCall;
    assert.strictEqual(spawn.id, "spawn-id");
    assert.strictEqual(spawn.subagentSpawn?.state, "running");
    assert.deepStrictEqual(spawn.subagentSpawn?.children, [
      { agentId: "child-one", label: "Researcher" },
      { agentId: "child-two", label: "Reviewer" },
    ]);
  });

  test("reads the one-subagent-per-call arguments of agy 1.4.12", () => {
    // agy 1.4.12 dropped the `Subagents` array: each call spawns one
    // subagent and passes its fields directly.
    const events = AntigravityToolEventBuilder.build({
      call: {
        name: "invoke_subagent",
        args: {
          Prompt: "Run echo alpha",
          Role: "Alpha Worker",
          TypeName: "self",
        },
      },
      result: {
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        content:
          'Created the following subagent:\n{"conversationId":"child-alpha","logAbsoluteUri":"file:///tmp/alpha/transcript.jsonl"}',
      },
      timestamp: 1,
      toolCallId: "spawn-alpha",
    });
    assert.deepStrictEqual(
      (events[0].data as ToolCall).subagentSpawn?.children,
      [{ agentId: "child-alpha", label: "Alpha Worker" }]
    );
    assert.deepStrictEqual(
      readAntigravitySubagentDescriptors({ Prompt: "p", Role: "r" }),
      [{ Prompt: "p", Role: "r" }]
    );
    assert.deepStrictEqual(readAntigravitySubagentDescriptors({}), []);
  });

  test("follows child transcripts live and completes only after every report", async () => {
    const workspace = makeTempDir("antigravity-subagents-");
    const childOne = path.join(workspace, "child-one");
    const childTwo = path.join(workspace, "child-two");
    fs.mkdirSync(childOne, { recursive: true });
    fs.mkdirSync(childTwo, { recursive: true });
    const firstId = "11111111-1111-4111-8111-111111111111";
    const secondId = "22222222-2222-4222-8222-222222222222";
    const parentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const writeChild = (directory: string, text: string, input: number) => {
      fs.writeFileSync(
        path.join(directory, "transcript_full.jsonl"),
        [
          {
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            step_index: 1,
            content: text,
            input_tokens: input,
            output_tokens: 2,
          },
        ]
          .map((record) => JSON.stringify(record))
          .join("\n") + "\n"
      );
    };
    writeChild(childOne, "child one output", 10);
    writeChild(childTwo, "child two output", 20);
    const parser = new AntigravityLogParser();
    try {
      const descriptors = [
        { Role: "Researcher", Model: "inherit" },
        { Role: "Reviewer", Model: "inherit" },
      ];
      const resultContent = [
        `created ${JSON.stringify({ conversationId: firstId, logAbsoluteUri: `file://${path.join(childOne, "transcript.jsonl")}` })}`,
        JSON.stringify({
          conversationId: secondId,
          logAbsoluteUri: `file://${path.join(childTwo, "transcript.jsonl")}`,
        }),
      ].join("\n");
      const parentRecords = [
        {
          entry: {
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            tool_calls: [
              {
                name: "invoke_subagent",
                args: { Subagents: JSON.stringify(descriptors) },
              },
            ],
          },
          eventId: "parent-planner",
          lineNumber: 1,
        },
        {
          entry: {
            source: "MODEL",
            type: "GENERIC",
            status: "DONE",
            content: resultContent,
          },
          eventId: "parent-result",
          lineNumber: 2,
        },
      ];
      const parsed = parser.parseTranscriptRecords(parentRecords, parentId);
      const spawn = parsed
        .flatMap((event) => parser.extractStructuredEventsFromEvent(event))
        .find((event) => event.type === CLI_EVENT_TYPES.TOOL_CALL);
      assert.strictEqual(
        (spawn?.data as ToolCall).subagentSpawn?.state,
        "running"
      );
      assert.deepStrictEqual(
        (spawn?.data as ToolCall).subagentSpawn?.children?.map(
          (child) => child.agentId
        ),
        [firstId, secondId]
      );

      const streamed: CliEvent[] = [];
      parser
        .getSubagentFollower()
        .start((events) => streamed.push(...events), 5);
      const report = {
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        status: "DONE",
        content: `sender=${firstId} priority=MESSAGE_PRIORITY_HIGH content=done`,
      };
      const reportEvent = parser.parseTranscriptRecords(
        [{ entry: report, eventId: "report-one", lineNumber: 3 }],
        parentId
      )[0];
      const oneReportUpdates =
        parser.extractStructuredEventsFromEvent(reportEvent);
      assert.strictEqual(
        oneReportUpdates.some(
          (event) =>
            (event.data as ToolCall).subagentSpawn?.state === "completed"
        ),
        false
      );
      const secondReport = parser.parseTranscriptRecords(
        [
          {
            entry: {
              ...report,
              content: `sender=${secondId} priority=MESSAGE_PRIORITY_HIGH content=done`,
            },
            eventId: "report-two",
            lineNumber: 4,
          },
        ],
        parentId
      )[0];
      const completed = parser.extractStructuredEventsFromEvent(secondReport);
      assert.strictEqual(
        completed.some(
          (event) =>
            (event.data as ToolCall).subagentSpawn?.state === "completed"
        ),
        true
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      const drain = await parser.getSubagentFollower().drainToEof(100);
      const usage = Object.values(drain.usageByModel);
      assert.strictEqual(
        usage.reduce((sum, model) => sum + (model.inputTokens ?? 0), 0),
        30
      );
      assert.strictEqual(
        usage.reduce((sum, model) => sum + (model.outputTokens ?? 0), 0),
        4
      );
      assert.strictEqual(
        streamed.filter((event) => event.subagent?.agentId).length,
        2
      );
    } finally {
      parser.getSubagentFollower().reset();
      removeTempDir(workspace);
    }
  });

  test("maps each child record once so results pair with their own calls across polls", async () => {
    const workspace = makeTempDir("antigravity-subagent-polls-");
    const childDir = path.join(workspace, "child");
    fs.mkdirSync(childDir, { recursive: true });
    const transcript = path.join(childDir, "transcript_full.jsonl");
    const childId = "33333333-3333-4333-8333-333333333333";
    const parentId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const planner = (name: string, stepIndex: number) => ({
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      step_index: stepIndex,
      tool_calls: [{ name, args: {} }],
    });
    const result = (stepIndex: number) => ({
      source: "MODEL",
      type: "GENERIC",
      status: "DONE",
      step_index: stepIndex,
      content: `result ${stepIndex}`,
    });
    const append = (records: object[]) =>
      fs.appendFileSync(
        transcript,
        records.map((record) => JSON.stringify(record)).join("\n") + "\n"
      );
    append([planner("first_tool", 1)]);
    const parser = new AntigravityLogParser();
    try {
      const spawnRecords = [
        {
          entry: {
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            tool_calls: [
              {
                name: "invoke_subagent",
                args: { Subagents: JSON.stringify([{ Role: "Worker" }]) },
              },
            ],
          },
          eventId: "parent-planner",
          lineNumber: 1,
        },
        {
          entry: {
            source: "MODEL",
            type: "GENERIC",
            status: "DONE",
            content: JSON.stringify({
              conversationId: childId,
              logAbsoluteUri: `file://${path.join(childDir, "transcript.jsonl")}`,
            }),
          },
          eventId: "parent-result",
          lineNumber: 2,
        },
      ];
      parser
        .parseTranscriptRecords(spawnRecords, parentId)
        .forEach((event) => parser.extractStructuredEventsFromEvent(event));

      const streamed: CliEvent[] = [];
      const toolNames = () =>
        streamed
          .filter((event) => event.type === CLI_EVENT_TYPES.TOOL_CALL)
          .map((event) => (event.data as ToolCall).name);
      // Wait on the streamed state rather than a fixed sleep: under the
      // concurrent npm test suites a 5 ms poll can miss a 30 ms window.
      const waitForToolCount = async (count: number) => {
        const deadline = Date.now() + 5_000;
        while (toolNames().length < count && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      };
      parser
        .getSubagentFollower()
        .start((events) => streamed.push(...events), 5);
      await waitForToolCount(1);
      append([result(2), planner("second_tool", 3), result(4)]);
      await waitForToolCount(2);
      // A few more polls so a re-emitted record would show up as a duplicate.
      await new Promise((resolve) => setTimeout(resolve, 30));

      assert.deepStrictEqual(toolNames(), ["first_tool", "second_tool"]);
    } finally {
      parser.getSubagentFollower().reset();
      removeTempDir(workspace);
    }
  });
});

suite("QwenLogParser", () => {
  // Sidechain fixtures are written under `~/.qwen/projects`, where the parser
  // reads them. Point the home at a temp dir so they never land in (or leave
  // an empty `projects` folder in) the developer's real ~/.qwen.
  let fakeHome: string | undefined;
  let restoreHome: (() => void) | undefined;
  setup(() => {
    fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "qwen-home-"));
    restoreHome = useFakeUserHome(fakeHome);
  });
  teardown(() => {
    restoreHome?.();
    restoreHome = undefined;
    if (fakeHome) {
      fs.rmSync(fakeHome, { recursive: true, force: true });
      fakeHome = undefined;
    }
  });

  test("classifies bridged, bare and background agent calls as subagent spawns", () => {
    const parser = new QwenLogParser();
    const calls = [
      {
        id: "call-bridged",
        name: "tool_call",
        args: {
          name: "agent",
          arguments: {
            description: "Run echo and read alpha.txt",
            prompt: "Read alpha.txt",
            run_in_background: false,
            subagent_type: "general-purpose",
          },
        },
      },
      {
        id: "call-bare",
        name: "agent",
        args: {
          description: "Run echo and read beta.txt",
          prompt: "Read beta.txt",
          subagent_type: "general-purpose",
        },
      },
      {
        id: "call-background",
        name: "agent",
        args: {
          description: "Background task",
          run_in_background: true,
          subagent_type: "general-purpose",
        },
      },
    ];
    const output = parser.extractResponse([
      {
        type: QWEN_EVENT_TYPES.ASSISTANT,
        sessionId: "qwen-session",
        message: {
          role: "assistant",
          parts: calls.map((functionCall) => ({ functionCall })),
        },
      } as BaseCliEvent,
    ]);
    const spawns = output.events
      .filter((event) => event.type === CLI_EVENT_TYPES.TOOL_CALL)
      .map((event) => event.data as ToolCall);

    assert.strictEqual(spawns.length, 3);
    assert.deepStrictEqual(
      spawns.map((spawn) => spawn.subagentSpawn),
      [
        {
          description: "Run echo and read alpha.txt",
          agentType: "general-purpose",
          prompt: "Read alpha.txt",
          state: "running",
        },
        {
          description: "Run echo and read beta.txt",
          agentType: "general-purpose",
          prompt: "Read beta.txt",
          state: "running",
        },
        {
          description: "Background task",
          agentType: "general-purpose",
          prompt: undefined,
          state: "running",
        },
      ]
    );
  });

  test("follows Qwen sidechains by spawn call id and counts child usage once interactively", async () => {
    const workspace = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "qwen-subagent-workspace-")
    );
    const projectDir = path.join(
      os.homedir(),
      ".qwen",
      "projects",
      sanitizeQwenProjectPath(workspace)
    );
    const sidechainDir = path.join(
      projectDir,
      "subagents",
      "session-with-hyphens"
    );
    const sidechainPath = path.join(
      sidechainDir,
      "agent-general-purpose-call_with-hyphens.jsonl"
    );
    try {
      await fs.promises.mkdir(sidechainDir, { recursive: true });
      const childRecords = [
        {
          type: QWEN_EVENT_TYPES.ASSISTANT,
          uuid: "child-usage-record",
          sessionId: "session-with-hyphens",
          model: "qwen-child-model",
          agentId: "general-purpose-call_with-hyphens",
          agentName: "general-purpose",
          isSidechain: true,
          message: {
            role: "assistant",
            parts: [{ text: "Child result" }],
          },
          usageMetadata: {
            promptTokenCount: 35_223,
            candidatesTokenCount: 20,
            thoughtsTokenCount: 0,
            totalTokenCount: 35_243,
            cachedContentTokenCount: 3,
          },
        },
      ];
      await fs.promises.writeFile(
        sidechainPath,
        childRecords.map((record) => JSON.stringify(record)).join("\n") + "\n"
      );

      const parser = new QwenLogParser();
      parser.setWorkspaceRoot(workspace);
      const parentOutput = parser.extractResponse([
        {
          type: QWEN_EVENT_TYPES.ASSISTANT,
          sessionId: "session-with-hyphens",
          model: "qwen-parent-model",
          message: {
            role: "assistant",
            parts: [
              {
                functionCall: {
                  id: "call_with-hyphens",
                  name: "tool_call",
                  args: {
                    name: "agent",
                    arguments: {
                      description: "Read alpha.txt",
                      prompt: "Read alpha.txt",
                      run_in_background: false,
                      subagent_type: "general-purpose",
                    },
                  },
                },
              },
            ],
          },
        } as BaseCliEvent,
      ]);
      const drain = await parser.getSubagentFollower().drainToEof(100);
      const output = mergeSubagentOutput(parentOutput, drain);
      const childText = output.events.find(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          (event.data as TextData).text === "Child result"
      );

      assert.strictEqual(
        childText?.subagent?.parentToolCallId,
        "call_with-hyphens"
      );
      assert.strictEqual(
        output.metadata.modelUsage?.["qwen-child-model"]?.inputTokens,
        35_223
      );
      assert.strictEqual(output.metadata.usage?.inputTokens, 35_223);
    } finally {
      await fs.promises.rm(projectDir, { recursive: true, force: true });
      await fs.promises.rm(workspace, { recursive: true, force: true });
    }
  });

  test("keeps following a Qwen child past its thought record until meta.json is terminal", async () => {
    // Records captured from Qwen 0.27.4 (trimmed): the child writes its
    // thought as one assistant record and the tool call as the next, a few ms
    // later. A poll between them used to mark the child finished.
    const workspace = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "qwen-subagent-meta-")
    );
    const projectDir = path.join(
      os.homedir(),
      ".qwen",
      "projects",
      sanitizeQwenProjectPath(workspace)
    );
    const sessionId = "qwen-meta-session";
    const spawnId = "call_3a65d7ca123e430a96025ca2";
    const sidechainDir = path.join(projectDir, "subagents", sessionId);
    const transcriptPath = path.join(
      sidechainDir,
      `agent-general-purpose-${spawnId}.jsonl`
    );
    const metaPath = path.join(
      sidechainDir,
      `agent-general-purpose-${spawnId}.meta.json`
    );
    const child = {
      sessionId,
      agentId: `general-purpose-${spawnId}`,
      agentName: "general-purpose",
      isSidechain: true,
    };
    const thoughtRecords = [
      {
        ...child,
        uuid: "child-user",
        type: QWEN_EVENT_TYPES.USER,
        message: {
          role: "user",
          parts: [{ text: "Run exactly: `echo subagent-marker-beta`" }],
        },
      },
      {
        ...child,
        uuid: "child-thought",
        type: QWEN_EVENT_TYPES.ASSISTANT,
        message: {
          role: "model",
          parts: [{ text: "Just echo a string.", thought: true }],
        },
        usageMetadata: {
          promptTokenCount: 16069,
          candidatesTokenCount: 75,
          thoughtsTokenCount: 24,
          totalTokenCount: 16144,
          cachedContentTokenCount: 0,
        },
        agentRound: 1,
      },
    ];
    const laterRecords = [
      {
        ...child,
        uuid: "child-call",
        type: QWEN_EVENT_TYPES.ASSISTANT,
        message: {
          role: "model",
          parts: [
            {
              functionCall: {
                id: "call_d0b07de997b94f5e85778db7",
                name: "run_shell_command",
                args: {
                  command: "echo subagent-marker-beta",
                  description: "Echo the subagent marker string",
                },
              },
            },
          ],
        },
      },
      {
        ...child,
        uuid: "child-result",
        type: QWEN_EVENT_TYPES.TOOL_RESULT,
        message: {
          role: "user",
          parts: [
            {
              functionResponse: {
                id: "call_d0b07de997b94f5e85778db7",
                name: "run_shell_command",
                response: {
                  output:
                    "Command: echo subagent-marker-beta\nOutput: subagent-marker-beta\nExit Code: 0",
                },
              },
            },
          ],
        },
        toolCallResult: {
          callId: "call_d0b07de997b94f5e85778db7",
          durationMs: 332,
        },
      },
      {
        ...child,
        uuid: "child-final",
        type: QWEN_EVENT_TYPES.ASSISTANT,
        message: {
          role: "model",
          parts: [
            { text: "Report the output.", thought: true },
            { text: "The command output is: subagent-marker-beta" },
          ],
        },
        agentRound: 2,
      },
    ];
    const jsonl = (records: readonly object[]) =>
      records.map((record) => JSON.stringify(record)).join("\n") + "\n";
    const writeMeta = (status: string) =>
      fs.promises.writeFile(
        metaPath,
        JSON.stringify({ agentId: child.agentId, toolUseId: spawnId, status })
      );

    const parser = new QwenLogParser();
    const follower = parser.getSubagentFollower();
    try {
      await fs.promises.mkdir(sidechainDir, { recursive: true });
      parser.setWorkspaceRoot(workspace);
      parser.setSubagentUsageEnabled(false);
      parser.extractResponse([
        {
          type: QWEN_EVENT_TYPES.ASSISTANT,
          sessionId,
          message: {
            role: "assistant",
            parts: [
              {
                functionCall: {
                  id: spawnId,
                  name: "tool_call",
                  args: {
                    name: "agent",
                    arguments: {
                      description: "Run beta",
                      prompt: "Run exactly: `echo subagent-marker-beta`",
                      run_in_background: false,
                      subagent_type: "general-purpose",
                    },
                  },
                },
              },
            ],
          },
        } as BaseCliEvent,
      ]);

      await writeMeta("running");
      await fs.promises.writeFile(transcriptPath, jsonl(thoughtRecords));
      let streamed: CliEvent[] = [];
      follower.start((events) => {
        streamed = [...streamed, ...events];
      }, 5);
      // Let several polls see the transcript ending at the thought record.
      await new Promise((resolve) => setTimeout(resolve, 60));

      await fs.promises.appendFile(transcriptPath, jsonl(laterRecords));
      await writeMeta("completed");
      const drain = await follower.drainToEof(1000);

      const command = drain.events.find(
        (event) =>
          event.type === CLI_EVENT_TYPES.BASH_COMMAND &&
          JSON.stringify(event.data).includes("subagent-marker-beta")
      );
      assert.ok(
        command,
        `the child's command was never read; follower events: ${JSON.stringify(drain.events.map((event) => event.type))}`
      );
      assert.strictEqual(command.subagent?.parentToolCallId, spawnId);
      assert.strictEqual(drain.partial, false);
      assert.ok(
        streamed.some(
          (event) =>
            (event.data as ToolCall).subagentSpawn?.state ===
            SUBAGENT_SPAWN_STATES.COMPLETED
        ),
        "the spawn card was never marked completed"
      );
    } finally {
      follower.stop();
      await fs.promises.rm(projectDir, { recursive: true, force: true });
      await fs.promises.rm(workspace, { recursive: true, force: true });
    }
  });

  test("closes a Qwen child whose meta.json turns terminal after its last record was read", async () => {
    const workspace = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "qwen-subagent-meta-late-")
    );
    const projectDir = path.join(
      os.homedir(),
      ".qwen",
      "projects",
      sanitizeQwenProjectPath(workspace)
    );
    const sessionId = "qwen-meta-late";
    const spawnId = "call_meta_late";
    const sidechainDir = path.join(projectDir, "subagents", sessionId);
    const base = path.join(sidechainDir, `agent-general-purpose-${spawnId}`);
    const parser = new QwenLogParser();
    const follower = parser.getSubagentFollower();
    try {
      await fs.promises.mkdir(sidechainDir, { recursive: true });
      parser.setWorkspaceRoot(workspace);
      parser.extractResponse([
        {
          type: QWEN_EVENT_TYPES.ASSISTANT,
          sessionId,
          message: {
            role: "assistant",
            parts: [
              {
                functionCall: {
                  id: spawnId,
                  name: "agent",
                  args: { subagent_type: "general-purpose" },
                },
              },
            ],
          },
        } as BaseCliEvent,
      ]);
      await fs.promises.writeFile(
        `${base}.meta.json`,
        JSON.stringify({ status: "running" })
      );
      await fs.promises.writeFile(
        `${base}.jsonl`,
        `${JSON.stringify({
          type: QWEN_EVENT_TYPES.ASSISTANT,
          uuid: "late-final",
          message: { role: "model", parts: [{ text: "Child done" }] },
        })}\n`
      );
      follower.start(() => undefined, 5);
      await new Promise((resolve) => setTimeout(resolve, 40));
      await fs.promises.writeFile(
        `${base}.meta.json`,
        JSON.stringify({ status: "completed" })
      );

      const drain = await follower.drainToEof(1000);
      assert.strictEqual(drain.partial, false);
      assert.ok(
        drain.events.some(
          (event) =>
            event.type === CLI_EVENT_TYPES.TEXT &&
            (event.data as TextData).text === "Child done"
        )
      );
    } finally {
      follower.stop();
      await fs.promises.rm(projectDir, { recursive: true, force: true });
      await fs.promises.rm(workspace, { recursive: true, force: true });
    }
  });

  suite("Qwen children completed by the parent stream", () => {
    let workspace: string;
    let projectDir: string;
    const sessionId = "qwen-parent-report";

    setup(async () => {
      workspace = await fs.promises.mkdtemp(
        path.join(os.tmpdir(), "qwen-subagent-parent-")
      );
      projectDir = path.join(
        os.homedir(),
        ".qwen",
        "projects",
        sanitizeQwenProjectPath(workspace)
      );
      await fs.promises.mkdir(path.join(projectDir, "subagents", sessionId), {
        recursive: true,
      });
    });

    teardown(async () => {
      await fs.promises.rm(projectDir, { recursive: true, force: true });
      await fs.promises.rm(workspace, { recursive: true, force: true });
    });

    /** A finished child whose meta.json stays `running`, as Qwen 0.27.4 left one. */
    async function writeStuckChild(agentId: string): Promise<void> {
      const base = path.join(
        projectDir,
        "subagents",
        sessionId,
        `agent-${agentId}`
      );
      await fs.promises.writeFile(
        `${base}.meta.json`,
        JSON.stringify({ agentId, status: "running" })
      );
      await fs.promises.writeFile(
        `${base}.jsonl`,
        `${JSON.stringify({
          type: QWEN_EVENT_TYPES.ASSISTANT,
          uuid: `${agentId}-final`,
          message: { role: "model", parts: [{ text: `${agentId} done` }] },
        })}\n`
      );
    }

    function spawnRecord(spawnId: string): BaseCliEvent {
      return {
        type: QWEN_EVENT_TYPES.ASSISTANT,
        sessionId,
        message: {
          role: "assistant",
          parts: [
            {
              functionCall: {
                id: spawnId,
                name: "tool_call",
                args: {
                  name: "agent",
                  arguments: { description: "child", prompt: "child" },
                },
              },
            },
          ],
        },
      } as BaseCliEvent;
    }

    function spawnResult(spawnId: string, output: string): BaseCliEvent {
      return {
        type: QWEN_EVENT_TYPES.TOOL_RESULT,
        sessionId,
        message: {
          role: "user",
          parts: [
            {
              functionResponse: {
                id: spawnId,
                name: "tool_call",
                response: { output },
              },
            },
          ],
        },
      } as BaseCliEvent;
    }

    test("a foreground spawn's own result completes its child", async () => {
      const spawnId = "call_fg_stuck";
      // No subagent_type: ctrlyoke names the child `agent-…`, Qwen
      // `general-purpose-…`; the files are found by the call id either way.
      await writeStuckChild(`general-purpose-${spawnId}`);
      const parser = new QwenLogParser();
      parser.setWorkspaceRoot(workspace);
      const follower = parser.getSubagentFollower();
      let streamed: CliEvent[] = [];
      try {
        parser.extractStructuredEventsFromEvent(spawnRecord(spawnId));
        follower.start((events) => {
          streamed = [...streamed, ...events];
        }, 5);
        parser.extractStructuredEventsFromEvent(
          spawnResult(spawnId, "Output: done")
        );
        const drain = await follower.drainToEof(500);

        assert.strictEqual(drain.partial, false);
        assert.ok(
          drain.events.some(
            (event) =>
              (event.data as TextData).text ===
              `general-purpose-${spawnId} done`
          )
        );
        assert.ok(
          [...streamed, ...drain.events].some(
            (event) =>
              (event.data as ToolCall).subagentSpawn?.state ===
              SUBAGENT_SPAWN_STATES.COMPLETED
          )
        );
      } finally {
        follower.stop();
      }
    });

    test("a background launch result waits for the agent's task notification", async () => {
      const spawnId = "call_bg_stuck";
      const agentId = `fork-${spawnId}`;
      await writeStuckChild(agentId);
      const parser = new QwenLogParser();
      parser.setWorkspaceRoot(workspace);
      const follower = parser.getSubagentFollower();
      try {
        parser.extractStructuredEventsFromEvent(spawnRecord(spawnId));
        parser.extractStructuredEventsFromEvent(
          spawnResult(
            spawnId,
            `Background agent launched successfully.\ntask_id: ${agentId} (internal ID)`
          )
        );
        const early = await follower.drainToEof(100, {
          retainUnfinished: true,
        });
        assert.strictEqual(
          early.partial,
          true,
          "a background launch result must not end the child"
        );

        parser.extractStructuredEventsFromEvent({
          type: QWEN_EVENT_TYPES.USER,
          subtype: QWEN_USER_RECORD_SUBTYPES.NOTIFICATION,
          sessionId,
          message: {
            role: "user",
            parts: [
              {
                text: `<task-notification>\n<task-id>${agentId}</task-id>\n<tool-use-id>${spawnId}</tool-use-id>\n<status>completed</status>\n</task-notification>`,
              },
            ],
          },
        } as BaseCliEvent);
        const drain = await follower.drainToEof(500);
        assert.strictEqual(drain.partial, false);
      } finally {
        follower.stop();
      }
    });
  });

  test("does not add sidechain usage to Qwen headless result totals", async () => {
    const workspace = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "qwen-subagent-headless-")
    );
    const projectDir = path.join(
      os.homedir(),
      ".qwen",
      "projects",
      sanitizeQwenProjectPath(workspace)
    );
    const sidechainDir = path.join(projectDir, "subagents", "qwen-session");
    try {
      await fs.promises.mkdir(sidechainDir, { recursive: true });
      await fs.promises.writeFile(
        path.join(sidechainDir, "agent-general-purpose-call-headless.jsonl"),
        `${JSON.stringify({
          type: QWEN_EVENT_TYPES.ASSISTANT,
          uuid: "headless-child-usage",
          model: "qwen-child-model",
          message: { role: "assistant", parts: [{ text: "Child" }] },
          usageMetadata: {
            promptTokenCount: 100,
            candidatesTokenCount: 5,
            thoughtsTokenCount: 0,
            totalTokenCount: 105,
            cachedContentTokenCount: 0,
          },
        })}\n`
      );
      const parser = new QwenLogParser();
      parser.setWorkspaceRoot(workspace);
      parser.setSubagentUsageEnabled(false);
      const output = parser.extractResponse([
        {
          type: QWEN_EVENT_TYPES.ASSISTANT,
          sessionId: "qwen-session",
          message: {
            role: "assistant",
            parts: [
              {
                functionCall: {
                  id: "call-headless",
                  name: "agent",
                  args: { subagent_type: "general-purpose" },
                },
              },
            ],
          },
        },
        {
          type: QWEN_EVENT_TYPES.RESULT,
          usage: { input_tokens: 900, output_tokens: 40, total_tokens: 940 },
        },
      ] as BaseCliEvent[]);
      const merged = mergeSubagentOutput(
        output,
        await parser.getSubagentFollower().drainToEof(100)
      );

      assert.strictEqual(merged.metadata.usage?.inputTokens, 900);
      assert.strictEqual(merged.metadata.usage?.outputTokens, 40);
      assert.strictEqual(merged.metadata.modelUsage, undefined);
    } finally {
      await fs.promises.rm(projectDir, { recursive: true, force: true });
      await fs.promises.rm(workspace, { recursive: true, force: true });
    }
  });

  test("uses headless result usage as the whole-process total", () => {
    const parser = new QwenLogParser();
    const output = parser.extractResponse([
      {
        type: QWEN_EVENT_TYPES.ASSISTANT,
        model: "qwen3-coder-plus",
        message: { role: "assistant", parts: [] },
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 2,
          thoughtsTokenCount: 0,
          totalTokenCount: 12,
          cachedContentTokenCount: 0,
        },
      },
      {
        type: QWEN_EVENT_TYPES.RESULT,
        usage: { input_tokens: 90, output_tokens: 8, total_tokens: 98 },
      },
    ] as any);
    assert.strictEqual(output.metadata.usage?.inputTokens, 90);
    assert.strictEqual(output.metadata.usage?.outputTokens, 8);
    assert.strictEqual(output.metadata.usage?.totalTokens, 98);
  });

  suite("sanitizeQwenProjectPath", () => {
    test("replaces dots, underscores, and spaces with dashes", () => {
      const user = process.platform === "win32" ? "user" : "User";
      for (const [projectPath, expected] of [
        ["/home/User/my.project", `-home-${user}-my-project`],
        ["/home/User/my_project", `-home-${user}-my-project`],
        ["/home/User/my project", `-home-${user}-my-project`],
      ]) {
        assert.strictEqual(sanitizeQwenProjectPath(projectPath), expected);
      }
    });
  });

  test("unwraps Qwen's MCP tool_call envelope and pairs its result", () => {
    const parser = new QwenLogParser();
    const output = parser.extractResponse([
      {
        type: QWEN_EVENT_TYPES.ASSISTANT,
        message: {
          role: "assistant",
          parts: [
            {
              functionCall: {
                id: "qwen-mcp-call",
                name: "tool_call",
                args: {
                  name: "mcp__ctrlyoke__claim_paths",
                  arguments: { paths: ["probe.txt"], reason: "fixture" },
                },
              },
            },
          ],
        },
      } as BaseCliEvent,
      {
        type: QWEN_EVENT_TYPES.TOOL_RESULT,
        message: {
          role: "tool",
          parts: [
            {
              functionResponse: {
                id: "qwen-mcp-call",
                name: "tool_call",
                response: { output: "claimed probe.txt" },
              },
            },
          ],
        },
      } as BaseCliEvent,
    ]);

    const normalized = normalizeCliEvents(output.events);
    const mcpCalls = normalized.filter(
      (event) => event.type === CLI_EVENT_TYPES.MCP_TOOL_CALL
    );
    assert.strictEqual(mcpCalls.length, 1);
    assert.deepStrictEqual(mcpCalls[0].data, {
      server: "ctrlyoke",
      tool: "claim_paths",
      toolCallId: "qwen-mcp-call",
      parameters: { paths: ["probe.txt"], reason: "fixture" },
      result: {
        success: true,
        output: "claimed probe.txt",
        error: undefined,
      },
    });
    assert.strictEqual(
      normalized.filter((event) => event.type === CLI_EVENT_TYPES.TOOL_CALL)
        .length,
      0
    );
  });

  suite("headless golden output", () => {
    test("extracts in-band API errors from captured stream-json stdout", () => {
      const fixturePath = path.resolve(
        __dirname,
        "../../../../src/test/fixtures/qwen/headless-api-error.stdout.jsonl"
      );
      const provider = new QwenHarnessAdapter();
      const stdout = fs.readFileSync(fixturePath, "utf8");

      assert.strictEqual(
        provider.extractErrorFromStdout(stdout),
        "[API Error: 401 Incorrect API key provided (request_id: sanitized)]"
      );
    });

    test("maps the real stdout/log pair and preserves richer log semantics", () => {
      const fixtureRoot = path.resolve(
        __dirname,
        "../../../../src/test/fixtures/qwen"
      );
      const provider = new QwenHarnessAdapter();
      provider.logParser.setCurrentModel("qwen3.5-plus");
      const stdout = CliParseUtils.parseJsonLines(
        fs.readFileSync(
          path.join(fixtureRoot, "headless-golden.stdout.jsonl"),
          "utf8"
        )
      ) as Array<Record<string, any>>;
      const sessionLog = fs
        .readFileSync(
          path.join(fixtureRoot, "headless-golden.session.jsonl"),
          "utf8"
        )
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as BaseCliEvent);
      const output = provider.logParser.extractResponse(sessionLog);
      const stdoutAssistantParts = stdout
        .filter((event) => event.type === QWEN_EVENT_TYPES.ASSISTANT)
        .flatMap((event) => event.message?.content ?? []);
      const stdoutSemantics = {
        sessionId: stdout.find((event) => event.session_id)?.session_id,
        thinkingCount: stdoutAssistantParts.filter(
          (part) => part.type === QWEN_CONTENT_PART_TYPES.THINKING
        ).length,
        text: stdoutAssistantParts
          .filter((part) => part.type === QWEN_CONTENT_PART_TYPES.TEXT)
          .map((part) => part.text),
        toolCallNames: stdoutAssistantParts
          .filter((part) => part.type === QWEN_CONTENT_PART_TYPES.TOOL_USE)
          .map((part) => part.name),
        toolResultCount: stdout.filter(
          (event) =>
            event.type === QWEN_EVENT_TYPES.USER && event.message?.content
        ).length,
        usage: stdout.find((event) => event.type === QWEN_EVENT_TYPES.RESULT)
          ?.usage,
      };
      const logSemantics = {
        sessionId: output.metadata.sessionId,
        thinkingCount: output.events.filter(
          (event) => event.type === CLI_EVENT_TYPES.THINKING
        ).length,
        text: output.events
          .filter((event) => event.type === CLI_EVENT_TYPES.TEXT)
          .map((event) => (event.data as TextData).text),
        toolCallNames: output.events
          .filter((event) => event.type === CLI_EVENT_TYPES.FILE_READ)
          .map(() => "read_file"),
        toolResultCount: output.events.filter(
          (event) => event.type === CLI_EVENT_TYPES.TOOL_RESULT
        ).length,
        usage: {
          input_tokens: output.metadata.usage?.inputTokens,
          output_tokens: output.metadata.usage?.outputTokens,
          cached_input_tokens: output.metadata.usage?.cachedInputTokens,
        },
      };

      assert.deepStrictEqual(logSemantics, {
        sessionId: stdoutSemantics.sessionId,
        thinkingCount: stdoutSemantics.thinkingCount,
        text: stdoutSemantics.text,
        toolCallNames: stdoutSemantics.toolCallNames,
        toolResultCount: stdoutSemantics.toolResultCount,
        usage: {
          input_tokens: 28147,
          output_tokens: 285,
          cached_input_tokens: 24641,
        },
      });
      assert.deepStrictEqual(stdoutSemantics.usage, {
        input_tokens: 28147,
        output_tokens: 285,
        cache_read_input_tokens: 24641,
        total_tokens: 28432,
      });
      assert.strictEqual(provider.headlessSource, "log");
      assert.strictEqual(
        provider.extractSessionIdFromStdout(
          fs.readFileSync(
            path.join(fixtureRoot, "headless-golden.stdout.jsonl"),
            "utf8"
          )
        ),
        stdoutSemantics.sessionId
      );
      assert.strictEqual(output.metadata.model, "qwen3.5-plus");
      assert.strictEqual(output.metadata.usage?.contextWindowUsedTokens, 14167);
      assert.strictEqual(output.metadata.usage?.contextWindowSize, 1_000_000);
      assert.strictEqual(output.metadata.usage?.totalTokens, 28432);
      assert.strictEqual(
        output.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.ACCUMULATED
      );
    });

    test("maps Qwen ask_user_question calls and answers to rich question events", () => {
      const parser = new QwenLogParser();
      const events = [
        {
          type: "assistant",
          timestamp: "2026-08-13T22:54:59.892Z",
          sessionId: "qwen-session",
          message: {
            role: "model",
            parts: [
              {
                functionCall: {
                  id: "call-ask-1",
                  name: "ask_user_question",
                  args: {
                    questions: [
                      {
                        question: "What's your favorite animal?",
                        header: "Favorite",
                        options: [
                          {
                            label: "Dog",
                            description:
                              "Loyal companions.\n\n    /\\_/\\\n   ( o.o )",
                          },
                          {
                            label: "Cat",
                            description:
                              "Independent and curious.\n\n     /\\_/\\\n    ( =.= )",
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            ],
          },
        },
        {
          type: "tool_result",
          timestamp: "2026-08-13T22:55:08.152Z",
          sessionId: "qwen-session",
          message: {
            role: "user",
            parts: [
              {
                functionResponse: {
                  id: "call-ask-1",
                  name: "ask_user_question",
                  response: {
                    output:
                      "User has provided the following answers:\n\n**Favorite**: Cat",
                  },
                },
              },
            ],
          },
          toolCallResult: {
            callId: "call-ask-1",
            status: "success",
            resultDisplay:
              "User has provided the following answers:\n\n**Favorite**: Cat",
          },
        },
      ] as unknown as BaseCliEvent[];

      const output = parser.extractResponse(events);
      assert.deepStrictEqual(
        output.events.map((event) => event.type),
        [CLI_EVENT_TYPES.ASK_USER_QUESTION, CLI_EVENT_TYPES.ASK_USER_QUESTION]
      );

      const initiated = output.events[0].data as AskUserQuestionData;
      assert.strictEqual(initiated.status, OPERATION_STATUS.INITIATED);
      assert.strictEqual(
        initiated.questions[0].options[0].description,
        "Loyal companions."
      );
      assert.ok(initiated.questions[0].options[0].preview?.includes("/\\_/\\"));

      const completed = output.events[1].data as AskUserQuestionData;
      assert.strictEqual(completed.status, OPERATION_STATUS.COMPLETED);
      assert.strictEqual(completed.questions[0].answer, "Cat");
      assert.ok(completed.questions[0].answerPreview?.includes("/\\_/\\"));

      const streamingParser = new QwenLogParser();
      const streamed = events.flatMap((event) =>
        streamingParser.extractStructuredEventsFromEvent(event)
      );
      assert.deepStrictEqual(
        streamed.map((event) => event.type),
        [CLI_EVENT_TYPES.ASK_USER_QUESTION, CLI_EVENT_TYPES.ASK_USER_QUESTION]
      );
      assert.strictEqual(
        (streamed[1].data as AskUserQuestionData).questions[0].answer,
        "Cat"
      );
    });

    test("maps Qwen read_file line-range reads and confirms them from the rendered summary", () => {
      const parser = new QwenLogParser();
      const events = [
        {
          type: "assistant",
          timestamp: "2026-09-01T14:57:36.808Z",
          sessionId: "qwen-session",
          message: {
            role: "model",
            parts: [
              {
                functionCall: {
                  id: "call-read-1",
                  name: "read_file",
                  args: {
                    file_path: "src/example.ts",
                    offset: 383,
                    limit: 45,
                  },
                },
              },
            ],
          },
        },
        {
          type: "tool_result",
          timestamp: "2026-09-01T14:57:36.833Z",
          sessionId: "qwen-session",
          message: {
            role: "user",
            parts: [
              {
                functionResponse: {
                  id: "call-read-1",
                  name: "read_file",
                  response: {
                    output:
                      "Showing lines 384-428 of 488 total lines.\n\n---\n\nexport const FileReadOutput = () => {",
                  },
                },
              },
            ],
          },
          toolCallResult: {
            callId: "call-read-1",
            status: "success",
            resultDisplay: "Read lines 384-428 of 488 from src/example.ts",
            executionStatus: "success",
          },
        },
      ] as unknown as BaseCliEvent[];

      const output = parser.extractResponse(events);
      const readEvents = output.events.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_READ
      );
      assert.strictEqual(readEvents.length, 2);

      const initiated = readEvents[0].data as FileReadData;
      assert.strictEqual(initiated.status, OPERATION_STATUS.INITIATED);
      assert.strictEqual(initiated.lineStart, 384);
      assert.strictEqual(initiated.lineEnd, 428);

      const completed = readEvents[1].data as FileReadData;
      assert.strictEqual(completed.status, OPERATION_STATUS.COMPLETED);
      assert.strictEqual(completed.lineStart, 384);
      assert.strictEqual(completed.lineEnd, 428);
      assert.strictEqual(
        completed.content,
        "export const FileReadOutput = () => {"
      );
    });

    test("does not surface a line range for a whole-file read_file read", () => {
      const parser = new QwenLogParser();
      const events = [
        {
          type: "assistant",
          timestamp: "2026-09-01T14:57:32.659Z",
          sessionId: "qwen-session",
          message: {
            role: "model",
            parts: [
              {
                functionCall: {
                  id: "call-read-2",
                  name: "read_file",
                  args: { file_path: "src/small.md" },
                },
              },
            ],
          },
        },
        {
          type: "tool_result",
          timestamp: "2026-09-01T14:57:32.706Z",
          sessionId: "qwen-session",
          message: {
            role: "user",
            parts: [
              {
                functionResponse: {
                  id: "call-read-2",
                  name: "read_file",
                  response: { output: "hello world" },
                },
              },
            ],
          },
          toolCallResult: {
            callId: "call-read-2",
            status: "success",
            resultDisplay: "",
            executionStatus: "success",
          },
        },
      ] as unknown as BaseCliEvent[];

      const output = parser.extractResponse(events);
      const readEvents = output.events.filter(
        (event) => event.type === CLI_EVENT_TYPES.FILE_READ
      );
      assert.strictEqual(readEvents.length, 1);
      const initiated = readEvents[0].data as FileReadData;
      assert.strictEqual(initiated.lineStart, undefined);
      assert.strictEqual(initiated.lineEnd, undefined);
    });
  });
});

// ============================================================================
// Cross-Parser Compatibility Tests
// ============================================================================

suite("Cross-Parser Compatibility", () => {
  test("all parsers should implement extractResponse", () => {
    for (const parser of createAllHarnessParsers()) {
      assert.ok(typeof parser.extractResponse === "function");
    }
  });

  test("all parsers should implement isComplete", () => {
    for (const parser of createAllHarnessParsers()) {
      assert.ok(typeof parser.isComplete === "function");
    }
  });

  test("all parsers should implement extractSessionId", () => {
    for (const parser of createAllHarnessParsers()) {
      assert.ok(typeof parser.extractSessionId === "function");
    }
  });

  test("all parsers should implement readNewLines", () => {
    for (const parser of createAllHarnessParsers()) {
      assert.ok(typeof parser.readNewLines === "function");
    }
  });

  test("all parsers should handle empty events array", () => {
    for (const parser of createAllHarnessParsers()) {
      assert.strictEqual(extractText(parser.extractResponse([])), "");
    }
  });

  test("all parsers should handle malformed events gracefully", () => {
    const malformedEvents = [
      {}, // Empty object
      { type: null },
      { type: "unknown" },
    ] as BaseCliEvent[];

    // Should not throw
    for (const parser of createAllHarnessParsers()) {
      assert.doesNotThrow(() => parser.extractResponse(malformedEvents));
    }
  });
});

function createAllHarnessParsers(): ILogParser[] {
  return [
    new ClaudeLogParser(),
    new CopilotLogParser(),
    new CodexLogParser(),
    new AntigravityLogParser(),
    new OpenCodeLogParser(() => 200_000),
    new QwenLogParser(),
  ];
}
