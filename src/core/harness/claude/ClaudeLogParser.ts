import * as fs from "fs";
import * as path from "path";
import { BaseLogParser, PROMPT_ECHO_MATCH } from "../shared/BaseLogParser";
import {
  BaseCliEvent,
  ILogParser,
  UserEventClassification,
} from "../shared/interfaces/ILogParser";
import { Log } from "../../../utils/Log";
import { getClaudeConfigDir } from "../../../utils/HarnessHome";
import { claudeContextWindows } from "./ClaudeContextWindowRegistry";
import { retryWithBackoff } from "../../../utils/RetryUtils";
import {
  UniversalCliOutput,
  ThinkingBlock,
  CliEvent,
  TextData,
  ToolResultData,
  CompactionData,
  HarnessModelUsage,
  BackgroundTaskSummary,
  BackgroundWorkHoldSnapshot,
  ToolCall,
  SubagentSpawn,
} from "../../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  CLAUDE_TOOL_NAMES,
  COMPACTION_TRIGGERS,
  HARNESS_IDS,
  TOKEN_TOTAL_CONFIDENCE,
  SUBAGENT_SPAWN_STATES,
} from "../../../types/DashboardConstants";
import { ClaudeToolBuilder } from "./ClaudeToolBuilder";
import { BackgroundFollowUpState } from "../shared/BackgroundFollowUpState";
import { SubagentSourceFollower } from "../shared/SubagentSourceFollower";
import { readIncrementalJsonl } from "../shared/IncrementalJsonlReader";
import { parseClaudeRateLimitEventQuota } from "../shared/usage/collectors/ClaudeQuotaCollector";
import type { HarnessQuotaSnapshot } from "../../../types/UsageTypes";
import type {
  SubagentChildSource,
  SubagentRecordUsage,
} from "../shared/interfaces/SubagentChildSource";
import {
  CLAUDE_ATTACHMENT_TYPES,
  CLAUDE_CONTENT_BLOCK_TYPES,
  CLAUDE_EVENT_TYPES,
  CLAUDE_MODEL_SENTINELS,
  CLAUDE_PER_TURN_EFFORT_KEY,
  CLAUDE_QUEUED_COMMAND_MODES,
  CLAUDE_QUEUED_COMMAND_ORIGINS,
  CLAUDE_PROGRESS_TYPES,
  CLAUDE_STOP_REASONS,
  CLAUDE_SYSTEM_SUBTYPES,
  CLAUDE_SUBAGENT_TOOL_NAMES,
  CLAUDE_TASK_STATUSES,
  CLAUDE_ASYNC_LAUNCH_RESULT_MARKERS,
  CLAUDE_TOOL_RESULT_STATUSES,
  CLAUDE_WORKFLOW_JOURNAL_TYPES,
  CLAUDE_WORKFLOW_PATHS,
  CLAUDE_WORKFLOW_TOOL_NAME,
  isClaudeSubagentToolName,
} from "./ClaudeProtocolConstants";
import {
  SESSION_AVAILABILITY,
  type SessionProbeResult,
} from "../../../types/DashboardConstants";

/**
 * Claude CLI Log Parser
 *
 * Parses Claude CLI log files in JSONL format from `~/.claude/projects/<workspace-path>/`.
 * Each session creates a `<session-id>.jsonl` file with streaming event entries.
 *
 * @remarks
 * **Log Format:**
 * - Location: `~/.claude/projects/<workspace-path>/`
 * - File naming: `<session-id>.jsonl` (e.g., `550e8400-e29b-41d4-a716-446655440000.jsonl`)
 * - Index file: `sessions-index.json` (metadata about all sessions)
 *
 * **Event Types (6 main types):**
 * 1. `assistant` - Claude responses with text, thinking, tool_use blocks
 * 2. `user` - User messages and tool_result blocks
 * 3. `progress` - Hook progress, bash progress, agent progress
 * 4. `system` - stop_hook_summary, turn_duration, local_command
 * 5. `file-history-snapshot` - File backup tracking
 * 6. `summary` - Session summary
 *
 * **Content Block Types (in assistant/user events):**
 * - `text` - Response text (field: `text`)
 * - `thinking` - Extended thinking (field: `thinking`, NOT `text`)
 * - `tool_use` - Tool invocation (fields: `id`, `name`, `input`)
 * - `tool_result` - Tool execution result (in user events)
 *
 * **Session Discovery:**
 * - Uses `findModifiedSessionLogs()` to get recently modified files
 * - Reads first 10 events from each candidate
 * - Matches prompt text against user event content (first 100 chars)
 * - Returns first matching log file path
 *
 * @example
 * ```typescript
 * const parser = new ClaudeLogParser();
 * const logPath = await parser.discoverSessionLog("Analyze code", new Date());
 * if (logPath) {
 *   const events = await parser.readNewLines(logPath);
 *   const response = parser.extractResponse(events);
 *   const sessionId = parser.extractSessionId(events);
 * }
 * ```
 */

/** Cache writes split by TTL; the two fields sum to `cache_creation_input_tokens`. */
interface ClaudeCacheCreationUsage {
  ephemeral_5m_input_tokens?: number;
  ephemeral_1h_input_tokens?: number;
}

/**
 * Provider-specific event type for internal loop bodies.
 *
 * Extends BaseCliEvent with typed properties for Claude's log event structure.
 * This avoids `as any[]` casts while preserving flexible access to provider-specific fields.
 * Top-level fields (`type`, `timestamp`) remain properly typed from BaseCliEvent.
 */
interface ClaudeProviderEvent extends BaseCliEvent {
  message?: Record<string, any>;
  requestId?: string;
  sessionId?: string;
  model?: string;
  subtype?: string;
  durationMs?: number;
  /**
   * CLI-injected structured metadata for the paired tool_result. Usually an
   * object (Edit/Write/Bash results), but a rejected tool_use reports it as a
   * plain string (e.g. "User rejected tool use") — see `userFeedback`, which
   * carries the human's guidance on a sibling field when they typed a reason.
   */
  toolUseResult?: unknown;
  /** Human guidance accompanying a tool-use rejection, when they typed one. */
  userFeedback?: string;
  /**
   * Set in headless stream-json output on every message a foreground subagent
   * exchanges, naming the parent's Agent tool_use. `null` on the main thread.
   */
  parent_tool_use_id?: string | null;
  /**
   * Set on a `user` message the CLI injected itself rather than one a human
   * typed, e.g. the "[Image: original WxH, displayed at …]" resize note that
   * follows a screenshot read, or a loaded skill's body.
   */
  isMeta?: boolean;
  /**
   * Set on the `user` message that carries a compaction's summary, logged
   * right after a `compact_boundary`. The CLI writes it in the user role (and
   * may mark it `turnOrigin: "human"`) but without `isMeta`; nobody typed it.
   */
  isCompactSummary?: boolean;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation?: ClaudeCacheCreationUsage;
  };
  data?: Record<string, any>;
  content?: string;
  attachment?: {
    type?: string;
    prompt?: string;
    commandMode?: string;
    origin?: { kind?: string };
  };
  total_cost_usd?: number;
  modelUsage?: Record<string, HarnessModelUsage>;
}

function isClaudeProviderEvent(value: unknown): value is ClaudeProviderEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string"
  );
}

/** One line of a workflow run's `journal.jsonl`. */
interface ClaudeWorkflowJournalRecord {
  type: string;
  agentId?: string;
  label?: string;
  phase?: string;
}

function isClaudeWorkflowJournalRecord(
  value: unknown
): value is ClaudeWorkflowJournalRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string"
  );
}

/** A followed workflow run: its agents and the journal that announces them. */
interface FollowedWorkflowRun {
  journalAgentId: string;
  children: { agentId: string; label?: string }[];
  /** The workflow's task notification (or a TaskStop) has been seen. */
  finished: boolean;
}

/** Claude's ids for a workflow run and its agents are plain path segments. */
const CLAUDE_PATH_SEGMENT_PATTERN = /^[\w-]+$/;

/**
 * Task id of an asynchronous launch confirmed by a tool result: an
 * auto-promoted or background shell's `backgroundTaskId`, an async Agent's
 * `agentId`, or any other `status: "async_launched"` result's `taskId` (the
 * Workflow tool reports only that).
 */
function getAsyncLaunchTaskId(
  resultMetadata: Record<string, unknown> | undefined
): string | undefined {
  if (!resultMetadata) return undefined;
  if (typeof resultMetadata.backgroundTaskId === "string") {
    return resultMetadata.backgroundTaskId;
  }
  if (
    resultMetadata.isAsync === true &&
    typeof resultMetadata.agentId === "string"
  ) {
    return resultMetadata.agentId;
  }
  if (
    resultMetadata.status === CLAUDE_TOOL_RESULT_STATUSES.ASYNC_LAUNCHED &&
    typeof resultMetadata.taskId === "string"
  ) {
    return resultMetadata.taskId;
  }
  return undefined;
}

type UnconfirmedAsyncLaunch = (typeof CLAUDE_TOOL_NAMES)["AGENT" | "MONITOR"];

/** Match Claude's workspace naming under `~/.claude/projects`. */
export function normalizeClaudeWorkspacePath(workspacePath: string): string {
  return workspacePath
    .replace(/^([A-Z]):[\\/]/i, "$1--")
    .replace(/[\\/.]/g, "-");
}

export class ClaudeLogParser extends BaseLogParser implements ILogParser {
  /**
   * @param onProviderUsageUpdate Receives the account quota carried by a
   *   headless `rate_limit_event`. Headless Claude never runs the statusline,
   *   so without this its quota would only refresh from interactive steps.
   */
  constructor(
    private readonly onProviderUsageUpdate?: (
      quota: HarnessQuotaSnapshot
    ) => void,
    private readonly now: () => number = Date.now
  ) {
    super();
  }

  probeSessionId(sessionId: string): SessionProbeResult {
    const projectsDir = path.join(getClaudeConfigDir(), "projects");
    try {
      return this.findSessionLogAcrossProjectDirectories(projectsDir, [
        `${sessionId}.jsonl`,
      ])
        ? SESSION_AVAILABILITY.AVAILABLE
        : SESSION_AVAILABILITY.MISSING;
    } catch {
      return SESSION_AVAILABILITY.UNKNOWN;
    }
  }
  private readonly subagentFollower = new SubagentSourceFollower();

  getSubagentFollower(): SubagentSourceFollower {
    return this.subagentFollower;
  }
  /**
   * Workspace root directory — set by CliIntegration after construction.
   * Used by getClaudeProjectDirectory() to locate Claude's session log folder.
   * Falls back to process.cwd() when not set (CLI mode).
   */
  private workspaceRoot?: string;

  /** Maps tool_use id → tool name for associating streaming tool results with their calls. */
  private pendingStreamingToolUses = new Map<string, string>();

  /**
   * Agent/Task tool_use ids. Claude emits the same `task_*` lifecycle records
   * for long-running Bash, Monitor and workflow tasks, so only these ids may
   * become subagent spawn updates.
   */
  private agentSpawnToolUseIds = new Set<string>();

  /** Parent group for nested Agent tool calls, used by their lifecycle updates. */
  private subagentSpawnAttributions = new Map<
    string,
    { parentToolCallId: string }
  >();

  /** Workflow tool_use id -> the run whose agent transcripts are followed. */
  private followedWorkflowRuns = new Map<string, FollowedWorkflowRun>();

  /** Background follow-up state; Claude's provider-specific signals feed it below. */
  private readonly backgroundFollowUpState = new BackgroundFollowUpState();

  /**
   * Tool calls whose asynchronous launch must be confirmed by their result.
   * Explicit `run_in_background: true` is sufficient on its own, but Agent
   * calls without that field and Monitor calls report their async status only
   * in the correlated tool result.
   */
  private unconfirmedAsyncLaunches = new Map<string, UnconfirmedAsyncLaunch>();

  /** Claude task id -> the tool_use id whose launch blocks completion. */
  private backgroundTaskLaunchToolUseIds = new Map<string, string>();

  /** TaskStop tool_use id -> the Claude task id it is attempting to stop. */
  private pendingTaskStopTargets = new Map<string, string>();

  /**
   * tool_use id -> display summary, held only until that call's result
   * arrives. A launch is often confirmed by the result (an auto-promoted
   * foreground command, an async Agent/Monitor), and the result carries none
   * of the call's description or command.
   */
  private toolUseSummaries = new Map<string, BackgroundTaskSummary>();

  /**
   * Set the workspace root directory for session log discovery.
   * Called by CliIntegration so the log parser knows where to look.
   */
  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  /**
   * Clear all per-session background-work tracking at Claude's session
   * boundary — one log file per session, so this runs at the start of
   * `discoverSessionLog()`. See `ILogParser.trackBackgroundWorkState`'s
   * session-reset contract for why every parser with background-work
   * tracking must do this at its own boundary.
   */
  private resetSessionTrackingState(): void {
    this.subagentFollower.reset();
    this.pendingStreamingToolUses.clear();
    this.agentSpawnToolUseIds.clear();
    this.subagentSpawnAttributions.clear();
    this.followedWorkflowRuns.clear();
    this.backgroundFollowUpState.reset();
    this.unconfirmedAsyncLaunches.clear();
    this.backgroundTaskLaunchToolUseIds.clear();
    this.pendingTaskStopTargets.clear();
    this.toolUseSummaries.clear();
  }

  /**
   * Extract complete response from Claude log events
   *
   * Processes Claude JSONL events and combines:
   * - Text content from assistant messages
   * - Tool calls (tool_use events) with normalized 'parameters' field
   * - Thinking blocks (extended thinking feature)
   * - Tool results from user events (both content and structured metadata)
   * - Metadata (session ID, usage stats including cache tokens, model info)
   *
   * @param events - Array of parsed Claude log events
   * @returns UniversalCliOutput - Standardized response object
   *
   * @remarks
   * **Event Types Processed:**
   * - `assistant` - Claude responses with content blocks
   * - `user` - Tool results (tool_result blocks + toolUseResult metadata)
   * - `progress` - Bash progress (extracted for streaming display)
   * - `system` - Turn duration (for metadata)
   *
   * **Content Block Types:**
   * - `text` - Response text (field: `text`)
   * - `thinking` - Extended thinking (field: `thinking`, NOT `text`)
   * - `tool_use` - Tool invocation (fields: `id`, `name`, `input`)
   * - `tool_result` - Tool execution result (in user events)
   *
   * **Tool Result Metadata (toolUseResult field):**
   * - Edit operations: Extracts `structuredPatch` for line-number-based diffs
   * - Edit operations: Extracts `originalFile` for full file context
   * - Edit operations: Supports both camelCase (oldString) and snake_case (old_string)
   * - Write operations: Extracts file creation metadata
   * - Read operations: Extracts file read results
   *
   * **Usage Statistics:**
   * - Standard: input_tokens, output_tokens
   * - Cache: cache_creation_input_tokens, cache_read_input_tokens
   * - Service tier: "standard" or other tier identifiers
   *
   * @example
   * ```typescript
   * const events = [
   *   { type: "assistant", message: { content: [{type: "text", text: "Hello"}] }, sessionId: "abc" },
   *   { type: "user", message: { content: [{type: "tool_result", tool_use_id: "123", content: "result"}] },
   *     toolUseResult: { oldString: "old", newString: "new", structuredPatch: [...] } },
   *   { type: "assistant", message: { stop_reason: "end_turn", usage: {...} } }
   * ];
   * const response = parser.extractResponse(events);
   * // { events: [...], metadata: { sessionId, usage: {...}, cacheTokens: {...} } }
   * ```
   */
  extractResponse(events: BaseCliEvent[]): UniversalCliOutput {
    const outputEvents: CliEvent[] = [];
    let sessionId: string | undefined;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let cacheCreationTokens = 0;
    let cacheCreationLongTtlTokens = 0;
    let cacheReadTokens = 0;
    let resultUsage: ClaudeProviderEvent["usage"];
    let reportedError: string | undefined;
    let resultTotalTokens: number | undefined;
    let harnessReportedCostUsd: number | undefined;
    let modelUsage: Record<string, HarnessModelUsage> | undefined;
    let lastAssistantUsage:
      | {
          input_tokens: number;
          output_tokens: number;
          cache_creation_input_tokens?: number;
          cache_read_input_tokens?: number;
        }
      | undefined;
    const countedUsageIds = new Set<string>();
    let model: string | undefined;
    let elapsed: number | undefined;
    // tool_use id -> tool name, populated as assistant tool_use blocks are
    // seen so the later user/tool_result event can attribute a decline (which
    // carries no structured data of its own) to AskUserQuestion specifically —
    // see ClaudeToolBuilder.tryBuildAskUserQuestionEvent.
    const pendingToolNames = new Map<string, string>();

    for (const event of events as ClaudeProviderEvent[]) {
      const firstOutputEventIndex = outputEvents.length;
      // Extract session ID from any event
      if (event.sessionId && !sessionId) {
        sessionId = event.sessionId;
      }

      // Claude's headless stream ends with a result event that is not present
      // in the session JSONL. Fold its billing/session metadata into the same
      // output metadata used by the log path; it is never a user-facing event.
      if (event.type === CLAUDE_EVENT_TYPES.RESULT) {
        if (event.is_error === true) {
          const error = event.error;
          if (typeof error === "string" && error.trim()) {
            reportedError = error;
          } else if (
            error &&
            typeof error === "object" &&
            typeof (error as { message?: unknown }).message === "string"
          ) {
            reportedError = (error as { message: string }).message;
          } else if (typeof event.result === "string" && event.result.trim()) {
            reportedError = event.result;
          } else {
            reportedError =
              "Claude reported an error while executing the request";
          }
        }
        if (event.sessionId) {
          sessionId = event.sessionId;
        }
        if (event.model && !model) {
          model = event.model;
        }
        if (event.usage) {
          resultUsage = event.usage;
          totalInputTokens = event.usage.input_tokens ?? totalInputTokens;
          totalOutputTokens = event.usage.output_tokens ?? totalOutputTokens;
          cacheCreationTokens =
            event.usage.cache_creation_input_tokens ?? cacheCreationTokens;
          cacheReadTokens =
            event.usage.cache_read_input_tokens ?? cacheReadTokens;
          cacheCreationLongTtlTokens =
            event.usage.cache_creation?.ephemeral_1h_input_tokens ??
            cacheCreationLongTtlTokens;
          resultTotalTokens = event.usage.total_tokens;
        }
        if (
          typeof event.total_cost_usd === "number" &&
          Number.isFinite(event.total_cost_usd) &&
          event.total_cost_usd >= 0
        ) {
          harnessReportedCostUsd = event.total_cost_usd;
        }
        if (event.modelUsage) {
          // Claude states each model's window on its own result: keep it
          // instead of estimating it from the model's name.
          for (const [modelId, usage] of Object.entries(event.modelUsage)) {
            if (usage.contextWindow !== undefined) {
              claudeContextWindows.record(modelId, usage.contextWindow);
            }
          }
          modelUsage = Object.fromEntries(
            Object.entries(event.modelUsage).map(([modelId, usage]) => [
              modelId,
              modelId === event.model && cacheCreationLongTtlTokens > 0
                ? {
                    ...usage,
                    cacheCreationLongTtlInputTokens: cacheCreationLongTtlTokens,
                  }
                : usage,
            ])
          );
          // result.modelUsage includes foreground subagents; result.usage is
          // parent-only and remains the source for the parent's context fill
          // and Claude's cache TTL split.
          totalInputTokens = Object.values(event.modelUsage).reduce(
            (sum, usage) => sum + (usage.inputTokens ?? 0),
            0
          );
          totalOutputTokens = Object.values(event.modelUsage).reduce(
            (sum, usage) => sum + (usage.outputTokens ?? 0),
            0
          );
          cacheReadTokens = Object.values(event.modelUsage).reduce(
            (sum, usage) => sum + (usage.cacheReadInputTokens ?? 0),
            0
          );
          cacheCreationTokens = Object.values(event.modelUsage).reduce(
            (sum, usage) => sum + (usage.cacheCreationInputTokens ?? 0),
            0
          );
          resultTotalTokens = undefined;
          if (!model && Object.keys(event.modelUsage).length === 1) {
            model = Object.keys(event.modelUsage)[0];
          }
        }
      }

      if (event.type === CLAUDE_EVENT_TYPES.SYSTEM && event.model && !model) {
        model = event.model;
      }

      // Get timestamp for events
      const timestamp = event.timestamp
        ? new Date(event.timestamp).getTime()
        : Date.now();

      // Process assistant messages (Claude responses)
      if (
        event.type === CLAUDE_EVENT_TYPES.ASSISTANT &&
        event.message?.content
      ) {
        const isSyntheticMessage =
          event.message.model === CLAUDE_MODEL_SENTINELS.SYNTHETIC;

        // Process content blocks in order they appear
        for (const contentBlock of event.message.content) {
          // TEXT - Extract text content
          if (
            contentBlock.type === CLAUDE_CONTENT_BLOCK_TYPES.TEXT &&
            contentBlock.text
          ) {
            outputEvents.push({
              type: CLI_EVENT_TYPES.TEXT,
              timestamp,
              data: {
                text: contentBlock.text,
              } as TextData,
            });
          }

          // THINKING - Note: field is 'thinking' NOT 'text'
          if (
            contentBlock.type === CLAUDE_CONTENT_BLOCK_TYPES.THINKING &&
            contentBlock.thinking
          ) {
            outputEvents.push({
              type: CLI_EVENT_TYPES.THINKING,
              timestamp,
              data: {
                text: contentBlock.thinking,
                label: "Extended Thinking",
              } as ThinkingBlock,
            });
          }

          // TOOL_USE - Map Claude tools to semantic event types
          if (contentBlock.type === CLAUDE_CONTENT_BLOCK_TYPES.TOOL_USE) {
            if (contentBlock.id && contentBlock.name) {
              pendingToolNames.set(contentBlock.id, contentBlock.name);
            }
            if (
              contentBlock.id &&
              isClaudeSubagentToolName(contentBlock.name)
            ) {
              this.agentSpawnToolUseIds.add(contentBlock.id);
              if (event.parent_tool_use_id) {
                this.subagentSpawnAttributions.set(contentBlock.id, {
                  parentToolCallId: event.parent_tool_use_id,
                });
              }
            }
            outputEvents.push(
              ...ClaudeToolBuilder.buildInitiatedEvents(
                contentBlock.name,
                contentBlock.input || {},
                contentBlock.id,
                timestamp
              )
            );
          }
        }

        // Extract usage stats (including cache tokens)
        if (event.message.usage) {
          const usage = event.message.usage;
          const usageId =
            typeof event.message.id === "string"
              ? event.message.id
              : typeof event.requestId === "string"
                ? event.requestId
                : undefined;
          if (!usageId || !countedUsageIds.has(usageId)) {
            totalInputTokens += usage.input_tokens || 0;
            totalOutputTokens += usage.output_tokens || 0;
            cacheCreationTokens += usage.cache_creation_input_tokens || 0;
            cacheReadTokens += usage.cache_read_input_tokens || 0;
            cacheCreationLongTtlTokens +=
              usage.cache_creation?.ephemeral_1h_input_tokens || 0;
            if (usageId) {
              countedUsageIds.add(usageId);
            }
          }
          // Track last assistant turn's usage — this represents the current
          // context window state (not cumulative across turns like the totals above)
          if (!isSyntheticMessage && !event.parent_tool_use_id) {
            lastAssistantUsage = usage;
          }
        }

        // Extract model info
        if (event.message.model && !isSyntheticMessage && !model) {
          model = event.message.model;
        }
      }

      // Process user events for TOOL_RESULT blocks and structured metadata
      if (
        event.type === CLAUDE_EVENT_TYPES.USER &&
        Array.isArray(event.message?.content)
      ) {
        ClaudeToolBuilder.processToolResultBlocks(
          event.message.content,
          timestamp,
          outputEvents,
          {
            toolUseResult: event.toolUseResult,
            userFeedback: event.userFeedback,
            resolveToolName: (toolUseId) =>
              toolUseId ? pendingToolNames.get(toolUseId) : undefined,
          }
        );
        for (const block of event.message.content as Array<
          Record<string, any>
        >) {
          if (block.type !== CLAUDE_CONTENT_BLOCK_TYPES.TOOL_RESULT) continue;
          const toolName = pendingToolNames.get(block.tool_use_id);
          outputEvents.push(
            ...this.buildBackgroundSpawnUpdate(
              toolName,
              block.tool_use_id,
              ClaudeToolBuilder.extractToolResultText(block.content),
              block.is_error === true,
              timestamp
            ),
            ...this.buildWorkflowLaunchUpdate(toolName, block, event, timestamp)
          );
        }

        // Process structured tool_use_result metadata for rich diff data
        // This contains accurate line numbers and full file context for Edit
        // operations. toolUseResult is a plain string for a rejected tool_use
        // (handled above), so only objects reach the field-based matching here.
        if (event.toolUseResult && typeof event.toolUseResult === "object") {
          const toolResultBlock = (
            event.message.content as Array<Record<string, any>>
          ).find(
            (block) => block.type === CLAUDE_CONTENT_BLOCK_TYPES.TOOL_RESULT
          );
          ClaudeToolBuilder.processToolUseResultMetadata(
            event.toolUseResult as Record<string, any>,
            timestamp,
            outputEvents,
            toolResultBlock?.tool_use_id
          );
        }
      }

      // Process system events
      if (event.type === CLAUDE_EVENT_TYPES.SYSTEM) {
        outputEvents.push(...this.buildSubagentSpawnUpdate(event, timestamp));
        // Turn duration → elapsed time metadata
        if (
          event.subtype === CLAUDE_SYSTEM_SUBTYPES.TURN_DURATION &&
          typeof event.durationMs === "number"
        ) {
          elapsed = event.durationMs;
        }

        // Compact boundary → visible compaction event
        if (event.subtype === CLAUDE_SYSTEM_SUBTYPES.COMPACT_BOUNDARY) {
          const meta =
            (event as any).compactMetadata ??
            (event as any).compact_metadata ??
            {};
          outputEvents.push({
            type: CLI_EVENT_TYPES.COMPACTION,
            timestamp,
            data: {
              trigger: meta.trigger ?? COMPACTION_TRIGGERS.AUTO,
              preTokens: meta.preTokens ?? meta.pre_tokens,
              postTokens: meta.postTokens ?? meta.post_tokens,
              durationMs: meta.durationMs ?? meta.duration_ms,
            } as CompactionData,
          });
        }
      }

      if (event.parent_tool_use_id) {
        for (const outputEvent of outputEvents.slice(firstOutputEventIndex)) {
          outputEvent.subagent = {
            parentToolCallId: event.parent_tool_use_id,
          };
        }
      }
    }

    // Compute context window occupancy from last assistant turn only.
    // Cumulative totals (totalInputTokens etc.) are billing totals across all turns,
    // not the current context window state.
    const contextUsage = lastAssistantUsage ?? resultUsage;
    const contextWindowUsedTokens = contextUsage
      ? (contextUsage.input_tokens || 0) +
        (contextUsage.cache_creation_input_tokens || 0) +
        (contextUsage.cache_read_input_tokens || 0)
      : undefined;

    return {
      events: outputEvents,
      metadata: {
        sessionId,
        model,
        harness: HARNESS_IDS.CLAUDE_CLI,
        ...(reportedError ? { error: reportedError } : {}),
        ...(harnessReportedCostUsd === undefined
          ? {}
          : { harnessReportedCostUsd }),
        ...(modelUsage === undefined ? {} : { modelUsage }),
        elapsed,
        usage:
          totalInputTokens > 0 ||
          totalOutputTokens > 0 ||
          resultTotalTokens !== undefined
            ? {
                inputTokens: totalInputTokens,
                outputTokens: totalOutputTokens,
                totalTokens:
                  resultTotalTokens ?? totalInputTokens + totalOutputTokens,
                totalConfidence:
                  resultTotalTokens !== undefined
                    ? TOKEN_TOTAL_CONFIDENCE.PROVIDER
                    : TOKEN_TOTAL_CONFIDENCE.ACCUMULATED,
                cachedInputTokens:
                  cacheReadTokens > 0 ? cacheReadTokens : undefined,
                cacheCreatedTokens:
                  cacheCreationTokens > 0 ? cacheCreationTokens : undefined,
                cacheCreatedLongTtlTokens:
                  cacheCreationLongTtlTokens > 0
                    ? cacheCreationLongTtlTokens
                    : undefined,
                modelUsage,
                contextWindowUsedTokens,
                contextWindowSize: claudeContextWindows.resolve(
                  model ?? this.resolvedModel
                ),
              }
            : undefined,
        ...(cacheCreationTokens > 0 || cacheReadTokens > 0
          ? {
              cacheTokens: {
                created: cacheCreationTokens,
                read: cacheReadTokens,
              },
            }
          : {}),
      },
    };
  }

  /**
   * Check if event indicates completion
   *
   * Claude events are complete when:
   * - Event type is "assistant"
   * - message.stop_reason is not null AND not "tool_use"
   *
   * @param event - Single parsed Claude log event
   * @returns True if event signals final completion
   *
   * @remarks
   * **Stop Reason Values:**
   * - `null` - Still streaming (NOT complete)
   * - `"end_turn"` - Normal completion ✓ COMPLETE
   * - `"max_tokens"` - Token limit reached ✓ COMPLETE
   * - `"stop_sequence"` - Stop sequence encountered ✓ COMPLETE
   * - `"tool_use"` - Stopped to execute tools (intermediate, NOT final)
   *
   * **Important:** `tool_use` stop reason is NOT a final completion.
   * Claude stops to let the tool execute, then continues after receiving
   * the tool_result. Only treat as complete when stop_reason indicates
   * the turn is truly finished.
   *
   * @example
   * ```typescript
   * // Final completion
   * const event = { type: "assistant", message: { stop_reason: "end_turn" } };
   * if (parser.isComplete(event)) {
   *   // Response is complete - stop watching
   * }
   *
   * // Intermediate (tool execution)
   * const toolEvent = { type: "assistant", message: { stop_reason: "tool_use" } };
   * if (!parser.isComplete(toolEvent)) {
   *   // Keep watching - Claude will continue after tool result
   * }
   * ```
   */
  isComplete(event: BaseCliEvent): boolean {
    // Must be an assistant event with a stop_reason
    if (event.type !== CLAUDE_EVENT_TYPES.ASSISTANT) {
      return false;
    }

    const stopReason = (event as ClaudeProviderEvent).message?.stop_reason;

    // Still streaming if stop_reason is null/undefined
    if (stopReason === null || stopReason === undefined) {
      return false;
    }

    // "tool_use" is NOT a final completion - Claude paused to execute tools
    // and will continue after receiving tool_result
    if (stopReason === CLAUDE_STOP_REASONS.TOOL_USE) {
      return false;
    }

    // All other stop reasons indicate final completion:
    // - "end_turn" - Normal completion
    // - "max_tokens" - Token limit reached
    // - "stop_sequence" - Stop sequence encountered
    return true;
  }

  override extractLiveContextWindow(
    event: BaseCliEvent,
    modelId: string
  ): { used: number; size: number } | null {
    if (event.type === CLAUDE_EVENT_TYPES.ASSISTANT) {
      const assistantEvent = event as ClaudeProviderEvent;
      if (assistantEvent.message?.model === CLAUDE_MODEL_SENTINELS.SYNTHETIC) {
        return null;
      }
      const usage = assistantEvent.message?.usage;
      if (!usage) return null;
      const used =
        (usage.input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0);
      const eventModel = assistantEvent.message?.model as string | undefined;
      const size = claudeContextWindows.resolve(eventModel ?? modelId);
      return used > 0 && size ? { used, size } : null;
    }
    return null;
  }

  /**
   * Classify a `user` log event per the four-way rule (see `UserEventClassification`):
   * Claude's log uses the `user` role for tool results, ctrlyoke's own injected
   * prompts echoed back, its own `<task-notification>` resume signal, notices the
   * CLI injects itself (flagged `isMeta` or `isCompactSummary`, shown as system
   * messages), and genuine
   * human follow-ups typed into the live TUI — only the last is a "user steer".
   *
   * A message typed while a turn is still running never becomes a `user` event:
   * Claude absorbs it into the running turn and logs only a `queued_command`
   * attachment (see `extractHumanQueuedCommandText`), so that shape is a steer too.
   *
   * Other events and events with no text content are always `"other"`.
   */
  override classifyUserEvent(
    event: BaseCliEvent,
    ctx: { dispatchedPromptText?: string }
  ): UserEventClassification {
    const e = event as ClaudeProviderEvent;
    if (e.type === CLAUDE_EVENT_TYPES.ATTACHMENT) {
      const text = this.extractHumanQueuedCommandText(e);
      if (!text) {
        return "other";
      }
      return this.isDispatchedPromptEcho(
        text,
        ctx.dispatchedPromptText,
        PROMPT_ECHO_MATCH.PREFIX_EQUALS
      )
        ? "injected-prompt"
        : "human-steer";
    }
    if (e.type !== CLAUDE_EVENT_TYPES.USER) {
      return "other";
    }

    if (this.hasToolResultBlock(e)) {
      return "tool-result";
    }

    // A subagent's prompt arrives as a `user` turn on its own thread; it was
    // written by the parent agent, not by a human.
    if (e.parent_tool_use_id) {
      return "other";
    }

    const text = this.extractUserMessageText(e);
    if (!text) {
      return "other";
    }

    if (text.includes("<task-notification>")) {
      return "resume-signal";
    }

    if (e.isMeta === true || e.isCompactSummary === true) {
      return "system-message";
    }

    return this.isDispatchedPromptEcho(
      text,
      ctx.dispatchedPromptText,
      PROMPT_ECHO_MATCH.PREFIX_EQUALS
    )
      ? "injected-prompt"
      : "human-steer";
  }

  /**
   * Text of a human message Claude absorbed into a running turn. Claude logs
   * it as an `attachment` of type `queued_command` with `commandMode: "prompt"`;
   * background-task notifications use the same attachment type with
   * `commandMode: "task-notification"` and are excluded here. An explicit
   * non-human `origin` is excluded too; older logs omit `origin` entirely.
   */
  private extractHumanQueuedCommandText(e: ClaudeProviderEvent): string {
    const attachment = e.attachment;
    if (
      e.parent_tool_use_id ||
      attachment?.type !== CLAUDE_ATTACHMENT_TYPES.QUEUED_COMMAND ||
      attachment.commandMode !== CLAUDE_QUEUED_COMMAND_MODES.PROMPT ||
      (attachment.origin?.kind !== undefined &&
        attachment.origin.kind !== CLAUDE_QUEUED_COMMAND_ORIGINS.HUMAN) ||
      typeof attachment.prompt !== "string"
    ) {
      return "";
    }
    return attachment.prompt.trim();
  }

  /**
   * Extract the display text for an event already classified as `"human-steer"`
   * or `"system-message"` by `classifyUserEvent`. Reuses the same extraction helpers so the two stay
   * in sync — see `extractUserMessageText` and `extractHumanQueuedCommandText`.
   */
  override extractUserSteerText(event: BaseCliEvent): string | undefined {
    const e = event as ClaudeProviderEvent;
    let text = "";
    if (e.type === CLAUDE_EVENT_TYPES.USER) {
      text = this.extractUserMessageText(e);
    } else if (e.type === CLAUDE_EVENT_TYPES.ATTACHMENT) {
      text = this.extractHumanQueuedCommandText(e);
    }
    return text || undefined;
  }

  /** Returns true when a `user` event is only carrying tool results. */
  private hasToolResultBlock(e: ClaudeProviderEvent): boolean {
    return (
      Array.isArray(e.message?.content) &&
      (e.message.content as Array<Record<string, any>>).some(
        (block) => block.type === CLAUDE_CONTENT_BLOCK_TYPES.TOOL_RESULT
      )
    );
  }

  /**
   * Extracts text from a Claude `user` event.
   *
   * Claude logs user-originated content in both historical block-array form
   * and current string form. Task notifications use the string shape, so
   * background-work tracking must normalize both.
   */
  private extractUserMessageText(e: ClaudeProviderEvent): string {
    const content = e.message?.content;
    if (typeof content === "string") {
      return content.trim();
    }
    if (!Array.isArray(content)) {
      return "";
    }
    return (content as Array<Record<string, any>>)
      .filter(
        (block) =>
          block.type === CLAUDE_CONTENT_BLOCK_TYPES.TEXT &&
          typeof block.text === "string"
      )
      .map((block) => block.text as string)
      .join("")
      .trim();
  }

  /**
   * Extract a background-task notification only after Claude has consumed it.
   * Between turns, delivery is a `user` message. During an active turn, Claude
   * injects it as a `queued_command` attachment before continuing. A preceding
   * `queue-operation` only records queue bookkeeping: clearing on `enqueue`
   * creates a race where the current turn can Stop before the notification is
   * delivered and starts the resumed turn.
   */
  private extractTaskNotificationText(e: ClaudeProviderEvent): string {
    if (e.type === CLAUDE_EVENT_TYPES.USER) {
      return this.extractUserMessageText(e);
    }
    if (
      e.type === CLAUDE_EVENT_TYPES.ATTACHMENT &&
      typeof e.attachment?.prompt === "string"
    ) {
      return e.attachment.prompt;
    }
    return "";
  }

  /**
   * Update pending launch state from correlated tool results.
   *
   * `toolUseResult.backgroundTaskId` on its own (regardless of what the
   * originating `tool_use.input.run_in_background` said) is treated as a
   * launch: an ordinary foreground Bash/PowerShell call that exceeds its
   * timeout is auto-promoted to a background task by the CLI mid-execution
   * ("Command did not complete within its Ns timeout and was moved to the
   * background"), and that promotion is only ever visible here, in the
   * result — the `run_in_background` input flag stays unset because the
   * caller never asked for background mode. Keying off the result's task ID
   * is a strict superset of the explicit-launch path in
   * `trackBackgroundWorkState` (which fires first and makes this a harmless
   * duplicate `launch()` call for that case); it is the only signal at all
   * for the auto-promoted case. Without it, the resumed turn's Stop hook
   * arrives with nothing marked pending and the step completes before the
   * background command — and its later `<task-notification>` — ever lands.
   */
  private trackAsyncLaunchResult(e: ClaudeProviderEvent): void {
    if (
      e.type !== CLAUDE_EVENT_TYPES.USER ||
      !Array.isArray(e.message?.content)
    ) {
      return;
    }

    for (const block of e.message.content as Array<Record<string, any>>) {
      const toolUseId = block.tool_use_id;
      if (
        block.type !== CLAUDE_CONTENT_BLOCK_TYPES.TOOL_RESULT ||
        typeof toolUseId !== "string"
      ) {
        continue;
      }
      const summary = this.toolUseSummaries.get(toolUseId);
      this.toolUseSummaries.delete(toolUseId);

      if (block.is_error === true) {
        this.backgroundFollowUpState.remove(toolUseId);
      }

      const resultMetadata =
        e.toolUseResult &&
        typeof e.toolUseResult === "object" &&
        !Array.isArray(e.toolUseResult)
          ? (e.toolUseResult as Record<string, unknown>)
          : undefined;
      // The task id is recorded so a later notification can be correlated
      // back to this launch by <task-id> even when it arrives without a
      // <tool-use-id> tag (see the task-id fallback in
      // trackBackgroundWorkState), and so a TaskStop can find it. A Workflow
      // call has no description input; its result's `summary` names it.
      const asyncTaskId = getAsyncLaunchTaskId(resultMetadata);
      if (block.is_error !== true && asyncTaskId) {
        this.backgroundTaskLaunchToolUseIds.set(asyncTaskId, toolUseId);
        const resultSummary =
          typeof resultMetadata?.summary === "string"
            ? resultMetadata.summary
            : undefined;
        this.backgroundFollowUpState.launch(toolUseId, {
          ...summary,
          description: summary?.description ?? resultSummary,
          taskId: asyncTaskId,
        });
      }

      const stoppedTaskId = this.pendingTaskStopTargets.get(toolUseId);
      if (stoppedTaskId) {
        this.pendingTaskStopTargets.delete(toolUseId);
        if (block.is_error !== true) {
          const launchToolUseId =
            this.backgroundTaskLaunchToolUseIds.get(stoppedTaskId);
          if (launchToolUseId) {
            this.backgroundFollowUpState.remove(launchToolUseId);
            this.backgroundTaskLaunchToolUseIds.delete(stoppedTaskId);
            this.finishFollowedWorkflowRun(launchToolUseId);
          }
        }
      }

      const candidateType = this.unconfirmedAsyncLaunches.get(toolUseId);
      if (!candidateType) {
        continue;
      }
      this.unconfirmedAsyncLaunches.delete(toolUseId);

      const resultText = ClaudeToolBuilder.extractToolResultText(block.content);
      const launchConfirmed =
        candidateType === CLAUDE_TOOL_NAMES.AGENT
          ? resultText.includes(CLAUDE_ASYNC_LAUNCH_RESULT_MARKERS.AGENT)
          : resultText.includes(CLAUDE_ASYNC_LAUNCH_RESULT_MARKERS.MONITOR);
      if (block.is_error !== true && launchConfirmed) {
        // A Monitor's result names its task as `toolUseResult.taskId` — not
        // `backgroundTaskId` or `agentId` — so record it here, or a TaskStop
        // of that Monitor cannot be correlated back to this launch. A stopped
        // task never sends a notification, so the launch would otherwise
        // block completion for the rest of the session.
        const monitorTaskId =
          candidateType === CLAUDE_TOOL_NAMES.MONITOR &&
          typeof resultMetadata?.taskId === "string"
            ? resultMetadata.taskId
            : undefined;
        if (monitorTaskId) {
          this.backgroundTaskLaunchToolUseIds.set(monitorTaskId, toolUseId);
        }
        this.backgroundFollowUpState.launch(toolUseId, {
          ...summary,
          ...(monitorTaskId ? { taskId: monitorTaskId } : {}),
        });
      }
    }
  }

  /**
   * Track background-task launch/notification markers per the empirically
   * confirmed rule (see `dev/implemented/TERMINAL_FOLLOWUP_TRACKING_PLAN.md`,
   * "Claude Code — CONFIRMED"):
   * - **Launch:** any `assistant` `tool_use` block with
   *   `input.run_in_background === true` (Claude uses both `Bash` and
   *   `PowerShell` command tools), or an Agent/Monitor result that confirms
   *   asynchronous execution, or any result with `status: "async_launched"`
   *   and a `taskId` (the `Workflow` tool, which has no input flag and always
   *   runs in the background). Every outstanding id is retained because Claude
   *   can run and notify several background tools concurrently. A second,
   *   independent path lives in `trackAsyncLaunchResult`: any tool_result
   *   carrying `toolUseResult.backgroundTaskId` is also a launch, regardless
   *   of what `input.run_in_background` said — a plain foreground Bash/
   *   PowerShell call that exceeds its timeout gets auto-promoted to a
   *   background task by the CLI mid-execution, and that promotion is only
   *   ever visible in the result.
   * - **Cancellation:** a successful `TaskStop` result clears the launch it
   *   targets. Claude does not emit a task notification for stopped tasks, so
   *   the launch result's provider task id must be correlated with TaskStop.
   * - **Notification delivery:** a `user` or `attachment` event whose payload contains
   *   `<task-notification>`. It clears a matching launch id and latches
   *   resumed-turn completion: the Stop preceding delivery is intermediate,
   *   so completion remains gated until the auto-resumed turn reaches a later
   *   terminal assistant event. Queue operations deliberately do not affect
   *   either state because they are bookkeeping, not notification consumption.
   */
  override trackBackgroundWorkState(event: BaseCliEvent): void {
    const e = event as ClaudeProviderEvent;

    if (e.type === CLAUDE_EVENT_TYPES.ASSISTANT) {
      if (Array.isArray(e.message?.content)) {
        for (const block of e.message.content as Array<Record<string, any>>) {
          if (
            block.type !== CLAUDE_CONTENT_BLOCK_TYPES.TOOL_USE ||
            typeof block.id !== "string"
          ) {
            continue;
          }

          const summary = ClaudeLogParser.summarizeToolUse(block);
          this.toolUseSummaries.set(block.id, summary);

          if (block.input?.run_in_background === true) {
            this.backgroundFollowUpState.launch(block.id, summary);
          } else if (
            block.name === CLAUDE_TOOL_NAMES.AGENT &&
            block.input?.run_in_background !== false
          ) {
            this.unconfirmedAsyncLaunches.set(
              block.id,
              CLAUDE_TOOL_NAMES.AGENT
            );
          } else if (block.name === CLAUDE_TOOL_NAMES.MONITOR) {
            this.unconfirmedAsyncLaunches.set(
              block.id,
              CLAUDE_TOOL_NAMES.MONITOR
            );
          }

          if (
            block.name === CLAUDE_TOOL_NAMES.TASK_STOP &&
            typeof block.input?.task_id === "string"
          ) {
            this.pendingTaskStopTargets.set(block.id, block.input.task_id);
          }
        }
      }

      const stopReason = e.message?.stop_reason;
      if (
        this.backgroundFollowUpState.isResumedTurnPending() &&
        stopReason !== null &&
        stopReason !== undefined &&
        stopReason !== CLAUDE_STOP_REASONS.TOOL_USE
      ) {
        this.backgroundFollowUpState.resumedTurnClosed();
      }
      return;
    }

    this.trackAsyncLaunchResult(e);

    // Headless stream-json stdout reports a finished task as a `system`
    // `task_notification` record instead of the session log's
    // `<task-notification>` user/attachment text. Clear the launch without
    // latching a resumed turn: a headless step ends at its turn boundary, so
    // no follow-up turn is awaited.
    if (
      e.type === CLAUDE_EVENT_TYPES.SYSTEM &&
      e.subtype === CLAUDE_SYSTEM_SUBTYPES.TASK_NOTIFICATION
    ) {
      const notifiedToolUseId = (e as { tool_use_id?: unknown }).tool_use_id;
      const notifiedTaskId = (e as { task_id?: unknown }).task_id;
      const launchToolUseId =
        typeof notifiedToolUseId === "string"
          ? notifiedToolUseId
          : typeof notifiedTaskId === "string"
            ? this.backgroundTaskLaunchToolUseIds.get(notifiedTaskId)
            : undefined;
      if (launchToolUseId) {
        this.backgroundFollowUpState.remove(launchToolUseId);
        this.finishFollowedWorkflowRun(launchToolUseId);
      }
      if (typeof notifiedTaskId === "string") {
        this.backgroundTaskLaunchToolUseIds.delete(notifiedTaskId);
      }
      return;
    }

    const text = this.extractTaskNotificationText(e);
    if (text.includes("<task-notification>")) {
      const toolUseIdMatch = text.match(/<tool-use-id>([^<]+)<\/tool-use-id>/);
      const taskIdMatch = text.match(/<task-id>([^<]+)<\/task-id>/);

      // Some notifications — observed on a resumed agent's later stop, which
      // is not the tool_use call's own original completion — omit
      // <tool-use-id> entirely. Fall back to the launch id recorded against
      // this <task-id> (populated in trackAsyncLaunchResult) so the launch
      // still gets consumed instead of blocking completion forever.
      const launchToolUseId =
        toolUseIdMatch?.[1] ??
        (taskIdMatch
          ? this.backgroundTaskLaunchToolUseIds.get(taskIdMatch[1])
          : undefined);
      if (launchToolUseId) {
        this.backgroundFollowUpState.consumeNotification(launchToolUseId);
        this.finishFollowedWorkflowRun(launchToolUseId);
      }

      if (taskIdMatch) {
        this.backgroundTaskLaunchToolUseIds.delete(taskIdMatch[1]);
      }
    }
  }

  override hasPendingBackgroundWork(): boolean {
    return this.backgroundFollowUpState.isCompletionBlocked();
  }

  override getBackgroundWorkHoldSnapshot(): BackgroundWorkHoldSnapshot {
    return this.backgroundFollowUpState.snapshot();
  }

  /** Display summary of a tool_use block, in case it turns into a background task. */
  private static summarizeToolUse(
    block: Record<string, any>
  ): BackgroundTaskSummary {
    const input = block.input ?? {};
    return {
      toolName: typeof block.name === "string" ? block.name : undefined,
      description:
        typeof input.description === "string" ? input.description : undefined,
      command: typeof input.command === "string" ? input.command : undefined,
    };
  }

  /**
   * Discover session log file for a prompt
   *
   * Searches Claude project directory for log file matching session ID or prompt text.
   *
   * @param promptText - The prompt text sent to Claude CLI (used for matching if no sessionId)
   * @param startTime - Execution start timestamp (used to filter candidates)
   * @param sessionId - Optional session ID from SessionStart hook (faster, more reliable)
   * @returns Absolute path to session log file, or null if not found
   *
   * @remarks
   * **Fast Path (Session ID provided):**
   * 1. Find Claude project directory for current workspace
   * 2. Construct log file path: `<projectDir>/<sessionId>.jsonl`
   * 3. If absent, probe the same session filename in every Claude project
   *    directory (the session may have originated in another worktree)
   * 4. Verify the discovered file was modified after startTime
   * 5. Return file path if valid
   *
   * **Fallback (No Session ID):**
   * 1. Find Claude project directory for current workspace
   * 2. Get candidate log files modified after startTime (via findModifiedSessionLogs)
   * 3. Read first 10 events from each candidate
   * 4. Look for user event containing prompt text (first 100 chars)
   * 5. Return first matching file path
   *
   * **Project Directory Resolution:**
   * - Base: `~/.claude/projects/`
   * - Path: Normalized workspace path (e.g., `dev_ctrlyoke`)
   * - Full: `~/.claude/projects/dev_ctrlyoke/`
   *
   * **Matching Strategy:**
   * - Session ID: Direct current-project lookup, then exact filename lookup
   *   across workspace-scoped project directories
   * - Prompt text: Compares first 100 chars, case-sensitive exact match
   *
   * @example
   * ```typescript
   * // Fast path (with session ID from hook)
   * const logPath = await parser.discoverSessionLog(
   *   "Analyze code",
   *   new Date(),
   *   "abc-123-session-id"
   * );
   *
   * // Fallback (no session ID)
   * const logPath = await parser.discoverSessionLog("Analyze code", new Date());
   * ```
   */
  async discoverSessionLog(
    promptText: string,
    startTime: Date,
    sessionId?: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    // See ILogParser.trackBackgroundWorkState's session-reset contract.
    this.resetSessionTrackingState();

    try {
      if (signal?.aborted) {
        return null;
      }

      // Get Claude project directory for current workspace
      const projectDir = this.getClaudeProjectDirectory();
      if (!projectDir) {
        Log.debug("[ClaudeLogParser] No Claude project directory found");
        return null;
      }

      Log.debug(
        `[ClaudeLogParser] Searching for session logs in: ${projectDir}`
      );

      // FAST PATH: If session ID provided, try the current workspace's project
      // directory first, then every other workspace-scoped Claude project.
      // Claude keeps a resumed session in the project directory where it was
      // created even when the workflow switches execution worktrees.
      if (sessionId) {
        const projectsDirectory = path.dirname(projectDir);
        const expectedLogPath = path.join(projectDir, `${sessionId}.jsonl`);
        let discoveredLogPath: string | null = null;

        // Retry with backoff: Claude writes log file within ~50-100ms of SessionStart hook
        // NOTE: When resuming a session, the log file may have an old mtime initially,
        // but the CLI will update it as it writes new content. This can take several seconds
        // if Claude is processing the resume request. We retry with longer delays to handle this.
        const result = await retryWithBackoff(
          async () => {
            const logPath =
              discoveredLogPath ??
              (fs.existsSync(expectedLogPath)
                ? expectedLogPath
                : this.findSessionLogAcrossProjectDirectories(
                    projectsDirectory,
                    [`${sessionId}.jsonl`]
                  ));

            // Verify file exists
            if (logPath && fs.existsSync(logPath)) {
              discoveredLogPath = logPath;
              const stats = fs.statSync(logPath);
              if (stats.mtime >= startTime) {
                return logPath; // Success - file exists and is recent
              } else {
                // File exists but hasn't been updated yet - might be resuming an old session
                // The CLI will update it soon, so retry instead of failing
                Log.trace(
                  `[ClaudeLogParser] Session log exists but not yet updated (mtime: ${stats.mtime.toISOString()}, startTime: ${startTime.toISOString()}), will retry...`
                );
                return null; // Retry - file will be updated soon
              }
            }
            return null; // File doesn't exist yet, will retry
          },
          {
            signal,
            onRetry: (attempt, max, delay) => {
              if (attempt > 1) {
                Log.trace(
                  `[ClaudeLogParser] Session log not ready (attempt ${attempt}/${max}), retrying in ${delay}ms...`
                );
              }
            },
          }
        );

        if (signal?.aborted) {
          return null;
        }

        if (result) {
          Log.debug(
            `[ClaudeLogParser] Found session log via session ID: ${result}`
          );
          return result;
        } else {
          Log.debug(
            `[ClaudeLogParser] Session log file not found after retries. Expected ${expectedLogPath} or a matching session under ${projectsDirectory}`
          );
        }
      }

      // FALLBACK: Get candidate log files modified after startTime
      const candidates = this.findModifiedSessionLogs(projectDir, startTime);
      if (candidates.length === 0) {
        Log.debug("[ClaudeLogParser] No candidate log files found");
        return null;
      }

      Log.debug(
        `[ClaudeLogParser] Found ${candidates.length} candidate log files`
      );

      // Prepare prompt text for matching (first 100 chars)
      // Normalize for path escaping: Claude may escape backslashes in file paths
      const promptPrefix = this.normalizePromptForMatching(
        promptText.substring(0, 100)
      );

      // Check each candidate for matching prompt text
      for (const candidatePath of candidates) {
        try {
          // Read first 10 events from log file
          const events = await this.readFirstNJsonlEvents(candidatePath, 10);

          // Look for user event with matching prompt text
          for (const event of events as ClaudeProviderEvent[]) {
            if (event.type === CLAUDE_EVENT_TYPES.USER) {
              const text = this.extractUserMessageText(event);
              if (text) {
                const logPromptPrefix = this.normalizePromptForMatching(
                  text.substring(0, 100)
                );
                if (logPromptPrefix === promptPrefix) {
                  Log.debug(
                    `[ClaudeLogParser] Found matching session log: ${candidatePath}`
                  );
                  return candidatePath;
                }
              }
            }
          }
        } catch (error) {
          // Skip files that can't be read or parsed
          Log.trace(
            `[ClaudeLogParser] Error reading candidate ${candidatePath}:`,
            error
          );
          continue;
        }
      }

      Log.debug("[ClaudeLogParser] No matching session log found");
      return null;
    } catch (error) {
      Log.warn("[ClaudeLogParser] Error discovering session log:", error);
      return null;
    }
  }

  /**
   * Extract session ID from log events
   *
   * Searches events for first entry with sessionId field.
   * Claude events include sessionId in most event types.
   *
   * @param events - Array of parsed Claude log events
   * @returns Session ID (UUID format), or null if not found
   *
   * @remarks
   * **Session ID Format:**
   * - UUID v4 (e.g., `550e8400-e29b-41d4-a716-446655440000`)
   * - Present in all event types (assistant, user, queue-operation)
   *
   * **Search Strategy:**
   * - Returns first non-empty sessionId field found
   * - No preference for event type
   *
   * @example
   * ```typescript
   * const events = [
   *   { type: "user", sessionId: "abc-123" },
   *   { type: "assistant", sessionId: "abc-123" }
   * ];
   * const sessionId = parser.extractSessionId(events);
   * // Returns: "abc-123"
   * ```
   */
  extractSessionId(events: BaseCliEvent[]): string | null {
    for (const event of events) {
      if (event.sessionId) {
        return event.sessionId as string;
      }
    }
    return null;
  }

  /**
   * Extract text content from a single Claude log event for streaming
   *
   * @param event - Single parsed Claude log event
   * @returns Text content to display, or undefined if no displayable content
   *
   * @remarks
   * **Supported Event Types:**
   * - `assistant` - Extract text from content blocks
   * - `progress` (bash_progress) - Extract bash output for real-time display
   *
   * **Claude Event Formats:**
   * - Assistant: `{ type: "assistant", message: { content: [{ type: "text", text: "..." }] } }`
   * - Bash Progress: `{ type: "progress", data: { type: "bash_progress", output: "...", fullOutput: "..." } }`
   */
  extractContentFromEvent(event: BaseCliEvent): string | undefined {
    // Claude assistant: Extract text from content array
    const e = event as ClaudeProviderEvent;
    if (e.type === CLAUDE_EVENT_TYPES.ASSISTANT && e.message?.content) {
      const textContent = e.message.content
        .filter((c: any) => c.type === CLAUDE_CONTENT_BLOCK_TYPES.TEXT)
        .map((c: any) => c.text)
        .join("");
      return textContent || undefined;
    }

    // Bash progress: Extract output for streaming display
    if (
      e.type === CLAUDE_EVENT_TYPES.PROGRESS &&
      e.data?.type === CLAUDE_PROGRESS_TYPES.BASH
    ) {
      // Prefer incremental output over fullOutput for streaming
      return e.data.output || e.data.fullOutput || undefined;
    }

    return undefined;
  }

  private effectiveReasoningEffortListener?: (level: string) => void;

  setEffectiveReasoningEffortListener(
    listener: ((level: string) => void) | undefined
  ): void {
    this.effectiveReasoningEffortListener = listener;
  }

  /** The effort an `assistant` record names; anything but a non-empty string is none. */
  private static perTurnEffortOf(event: BaseCliEvent): string | undefined {
    if (event.type !== CLAUDE_EVENT_TYPES.ASSISTANT) return undefined;
    const effort = event[CLAUDE_PER_TURN_EFFORT_KEY];
    return typeof effort === "string" && effort ? effort : undefined;
  }

  /** An assistant record without a non-empty string effort is ignored. */
  private reportEffectiveReasoningEffort(event: BaseCliEvent): void {
    const effort = ClaudeLogParser.perTurnEffortOf(event);
    if (effort) this.effectiveReasoningEffortListener?.(effort);
  }

  /**
   * Headless stdout carries no effort, so read it from the session JSONL: the
   * last `assistant` record's `perTurnEffort` is the level the final turn ran
   * at. A missing or unreadable file, or no such record, yields `undefined`.
   */
  async readEffectiveReasoningEffort(
    sessionId: string
  ): Promise<string | undefined> {
    try {
      const logPath = this.findSessionLogAcrossProjectDirectories(
        path.join(getClaudeConfigDir(), "projects"),
        [`${sessionId}.jsonl`]
      );
      if (!logPath) return undefined;
      const lines = (await fs.promises.readFile(logPath, "utf8")).split("\n");
      for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index].trim();
        if (!line) continue;
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof record !== "object" || record === null) continue;
        if ((record as BaseCliEvent).type !== CLAUDE_EVENT_TYPES.ASSISTANT) {
          continue;
        }
        // The last assistant record decides, even when it names no effort.
        return ClaudeLogParser.perTurnEffortOf(record as BaseCliEvent);
      }
    } catch (error) {
      Log.debug(
        `[ClaudeLogParser] Could not read the effective effort of ${sessionId}: ${String(error)}`
      );
    }
    return undefined;
  }

  /**
   * Extract structured CliEvents from a single Claude log event for streaming.
   *
   * Overrides the BaseLogParser default to emit rich semantic events:
   * - `assistant` text blocks → TEXT
   * - `assistant` thinking blocks → THINKING
   * - `assistant` tool_use blocks → semantic INITIATED event (BASH_COMMAND, FILE_READ, etc.)
   * - `user` tool_result blocks → TOOL_RESULT (looks up tool name from pendingStreamingToolUses)
   * - `progress` bash_progress → TEXT (same as extractContentFromEvent)
   */
  override extractStructuredEventsFromEvent(event: BaseCliEvent): CliEvent[] {
    this.reportEffectiveReasoningEffort(event);
    // Headless stdout reaches this once per record as it streams, so quota is
    // pushed when Claude reports it rather than when the step ends. It maps to
    // no dashboard event.
    if (event.type === CLAUDE_EVENT_TYPES.RATE_LIMIT_EVENT) {
      const quota = parseClaudeRateLimitEventQuota(event, this.now());
      if (quota) {
        this.onProviderUsageUpdate?.(quota);
      }
      return [];
    }

    const events: CliEvent[] = [];
    const e = event as ClaudeProviderEvent;
    const timestamp = e.timestamp
      ? new Date(e.timestamp as number).getTime()
      : Date.now();

    if (e.type === CLAUDE_EVENT_TYPES.ASSISTANT && e.message?.content) {
      for (const block of e.message.content) {
        if (block.type === CLAUDE_CONTENT_BLOCK_TYPES.TEXT && block.text) {
          events.push({
            type: CLI_EVENT_TYPES.TEXT,
            timestamp,
            data: { text: block.text } as TextData,
          });
        }

        if (
          block.type === CLAUDE_CONTENT_BLOCK_TYPES.THINKING &&
          block.thinking
        ) {
          events.push({
            type: CLI_EVENT_TYPES.THINKING,
            timestamp,
            data: {
              text: block.thinking,
              label: "Extended Thinking",
            } as ThinkingBlock,
          });
        }

        if (block.type === CLAUDE_CONTENT_BLOCK_TYPES.TOOL_USE) {
          events.push(
            ...ClaudeToolBuilder.buildInitiatedEvents(
              block.name,
              block.input || {},
              block.id,
              timestamp
            )
          );
          if (block.id && block.name) {
            this.pendingStreamingToolUses.set(block.id, block.name);
            if (isClaudeSubagentToolName(block.name)) {
              this.agentSpawnToolUseIds.add(block.id);
              if (e.parent_tool_use_id) {
                this.subagentSpawnAttributions.set(block.id, {
                  parentToolCallId: e.parent_tool_use_id,
                });
              }
              if (!("parent_tool_use_id" in e) && e.sessionId) {
                this.registerInteractiveSubagentSource(e.sessionId, block.id);
              }
            }
          }
        }
      }
    }

    if (
      e.type === CLAUDE_EVENT_TYPES.USER &&
      Array.isArray(e.message?.content)
    ) {
      let toolResultId: string | undefined;
      for (const block of e.message.content) {
        if (block.type === CLAUDE_CONTENT_BLOCK_TYPES.TOOL_RESULT) {
          toolResultId = block.tool_use_id;
          const toolName = block.tool_use_id
            ? this.pendingStreamingToolUses.get(block.tool_use_id)
            : undefined;
          const askEvent = ClaudeToolBuilder.tryBuildAskUserQuestionEvent(
            toolName,
            block.tool_use_id,
            e.toolUseResult,
            block.is_error === true,
            e.userFeedback,
            timestamp
          );
          if (askEvent) {
            events.push(askEvent);
          } else {
            const outputText = ClaudeToolBuilder.extractToolResultText(
              block.content
            );
            events.push({
              type: CLI_EVENT_TYPES.TOOL_RESULT,
              timestamp,
              data: {
                toolCallId: block.tool_use_id,
                result: {
                  success: !block.is_error,
                  output: outputText,
                  error: block.is_error ? outputText : undefined,
                },
              } as ToolResultData,
            });
            const workflowLaunch = this.buildWorkflowLaunchUpdate(
              toolName,
              block,
              e,
              timestamp
            );
            events.push(
              ...this.buildBackgroundSpawnUpdate(
                toolName,
                block.tool_use_id,
                outputText,
                block.is_error === true,
                timestamp
              ),
              ...workflowLaunch
            );
            const runId = (e.toolUseResult as Record<string, unknown>)?.runId;
            if (
              workflowLaunch.length &&
              !("parent_tool_use_id" in e) &&
              e.sessionId &&
              typeof runId === "string"
            ) {
              this.registerWorkflowSubagentSources(
                e.sessionId,
                block.tool_use_id,
                runId
              );
            }
          }
          if (block.tool_use_id) {
            this.pendingStreamingToolUses.delete(block.tool_use_id);
          }
        }
      }

      // Structured tool_use_result metadata (accurate structuredPatch line
      // numbers, full file context, etc.) — mirrors extractResponse() below.
      // Without this, live streaming only ever emits the plain TOOL_RESULT
      // above, so DiffView falls back to diffing the Edit tool's bare
      // old_string/new_string snippets against each other, which always
      // starts hunks at line 1 until the run finishes and the log is
      // reparsed in full via extractResponse().
      if (e.toolUseResult && typeof e.toolUseResult === "object") {
        ClaudeToolBuilder.processToolUseResultMetadata(
          e.toolUseResult as Record<string, any>,
          timestamp,
          events,
          toolResultId
        );
      }
    }

    if (e.type === CLAUDE_EVENT_TYPES.SYSTEM) {
      events.push(...this.buildSubagentSpawnUpdate(e, timestamp));
    }

    if (
      e.type === CLAUDE_EVENT_TYPES.PROGRESS &&
      e.data?.type === CLAUDE_PROGRESS_TYPES.BASH
    ) {
      const text = e.data.output || e.data.fullOutput;
      if (text) {
        events.push({
          type: CLI_EVENT_TYPES.TEXT,
          timestamp,
          priorContextExcluded: true,
          data: { text } as TextData,
        });
      }
    }

    // Compact boundary → emit visible compaction event during live log monitoring
    if (
      e.type === CLAUDE_EVENT_TYPES.SYSTEM &&
      e.subtype === CLAUDE_SYSTEM_SUBTYPES.COMPACT_BOUNDARY
    ) {
      const meta =
        (e as any).compactMetadata ?? (e as any).compact_metadata ?? {};
      events.push({
        type: CLI_EVENT_TYPES.COMPACTION,
        timestamp,
        data: {
          trigger: meta.trigger ?? COMPACTION_TRIGGERS.AUTO,
          preTokens: meta.preTokens ?? meta.pre_tokens,
          postTokens: meta.postTokens ?? meta.post_tokens,
          durationMs: meta.durationMs ?? meta.duration_ms,
        } as CompactionData,
      });
    }

    if (e.parent_tool_use_id) {
      for (const emittedEvent of events) {
        emittedEvent.subagent = {
          parentToolCallId: e.parent_tool_use_id,
        };
      }
    }

    return events;
  }

  private registerInteractiveSubagentSource(
    sessionId: string,
    parentToolUseId: string
  ): void {
    const subagentsDirectory = path.join(
      this.getClaudeProjectDirectory() ?? "",
      sessionId,
      "subagents"
    );
    const source: SubagentChildSource<ClaudeProviderEvent> = {
      key: `claude:${sessionId}:${parentToolUseId}`,
      attribution: { parentToolCallId: parentToolUseId },
      read: async (fromOffset) => {
        let agentId: string | undefined;
        try {
          for (const filename of fs.readdirSync(subagentsDirectory)) {
            if (
              !filename.startsWith("agent-") ||
              !filename.endsWith(".meta.json")
            )
              continue;
            try {
              const metadata: unknown = JSON.parse(
                fs.readFileSync(path.join(subagentsDirectory, filename), "utf8")
              );
              if (
                metadata &&
                typeof metadata === "object" &&
                "toolUseId" in metadata &&
                metadata.toolUseId === parentToolUseId
              ) {
                agentId = filename.slice("agent-".length, -".meta.json".length);
                break;
              }
            } catch {
              // A metadata file may still be being written; retry on the next poll.
            }
          }
        } catch {
          return { records: [], nextOffset: fromOffset };
        }
        if (!agentId) return { records: [], nextOffset: fromOffset };
        const transcriptPath = path.join(
          subagentsDirectory,
          `agent-${agentId}.jsonl`
        );
        return readIncrementalJsonl(
          transcriptPath,
          fromOffset,
          isClaudeProviderEvent
        );
      },
      map: (record) => this.extractStructuredEventsFromEvent(record),
      usage: (record) => this.getSubagentRecordUsage(record),
      isComplete: (record) =>
        record.type === CLAUDE_EVENT_TYPES.ASSISTANT &&
        record.message?.stop_reason === CLAUDE_STOP_REASONS.END_TURN,
    };
    this.subagentFollower.register(source);
  }

  /** Convert Claude task lifecycle records into updates keyed by Agent tool id. */
  private buildSubagentSpawnUpdate(
    event: ClaudeProviderEvent,
    timestamp: number
  ): CliEvent[] {
    const toolUseId = (event as any).tool_use_id;
    if (
      typeof toolUseId !== "string" ||
      !this.agentSpawnToolUseIds.has(toolUseId)
    )
      return [];

    const subtype = event.subtype;
    if (
      subtype !== CLAUDE_SYSTEM_SUBTYPES.TASK_STARTED &&
      subtype !== CLAUDE_SYSTEM_SUBTYPES.TASK_PROGRESS &&
      subtype !== CLAUDE_SYSTEM_SUBTYPES.TASK_NOTIFICATION &&
      subtype !== CLAUDE_SYSTEM_SUBTYPES.TASK_UPDATED
    )
      return [];

    const status = (event as any).status;
    let state: SubagentSpawn["state"] = SUBAGENT_SPAWN_STATES.RUNNING;
    if (subtype === CLAUDE_SYSTEM_SUBTYPES.TASK_NOTIFICATION) {
      state =
        status === CLAUDE_TASK_STATUSES.COMPLETED
          ? SUBAGENT_SPAWN_STATES.COMPLETED
          : SUBAGENT_SPAWN_STATES.FAILED;
    } else if (status === CLAUDE_TASK_STATUSES.COMPLETED) {
      state = SUBAGENT_SPAWN_STATES.COMPLETED;
    } else if (
      status === CLAUDE_TASK_STATUSES.FAILED ||
      status === CLAUDE_TASK_STATUSES.STOPPED
    ) {
      state = SUBAGENT_SPAWN_STATES.FAILED;
    }

    const description = (event as any).description;
    const statusLine =
      subtype === CLAUDE_SYSTEM_SUBTYPES.TASK_PROGRESS ||
      subtype === CLAUDE_SYSTEM_SUBTYPES.TASK_UPDATED
        ? typeof description === "string"
          ? description
          : undefined
        : undefined;

    return [
      this.buildSpawnUpdateEvent(
        toolUseId,
        { ...(statusLine ? { statusLine } : {}), state },
        timestamp
      ),
    ];
  }

  /**
   * Mark an Agent call whose result confirms a background launch, so its card
   * does not present that launch acknowledgement as the agent's report.
   */
  private buildBackgroundSpawnUpdate(
    toolName: string | undefined,
    toolUseId: string | undefined,
    resultText: string,
    isError: boolean,
    timestamp: number
  ): CliEvent[] {
    if (
      !toolUseId ||
      isError ||
      !isClaudeSubagentToolName(toolName) ||
      !resultText.includes(CLAUDE_ASYNC_LAUNCH_RESULT_MARKERS.AGENT)
    )
      return [];
    return [
      this.buildSpawnUpdateEvent(
        toolUseId,
        { background: true, state: SUBAGENT_SPAWN_STATES.RUNNING },
        timestamp
      ),
    ];
  }

  /** Per-call usage of a child transcript's assistant record, deduped by message id. */
  private getSubagentRecordUsage(
    record: ClaudeProviderEvent
  ): SubagentRecordUsage | undefined {
    const message = record.message;
    const usage = message?.usage;
    const model = message?.model;
    const messageId = message?.id;
    if (
      record.type !== CLAUDE_EVENT_TYPES.ASSISTANT ||
      typeof model !== "string" ||
      !model ||
      model === CLAUDE_MODEL_SENTINELS.SYNTHETIC ||
      typeof messageId !== "string" ||
      !usage ||
      typeof usage !== "object"
    ) {
      return undefined;
    }
    const cacheCreation = usage.cache_creation as
      ClaudeCacheCreationUsage | undefined;
    return {
      recordId: messageId,
      model,
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      cacheReadInputTokens: usage.cache_read_input_tokens,
      cacheCreationInputTokens: usage.cache_creation_input_tokens,
      cacheCreationLongTtlInputTokens: cacheCreation?.ephemeral_1h_input_tokens,
    };
  }

  /**
   * Name a launched workflow's spawn card from its launch result, which is
   * the only record that carries the workflow's summary. The result is a
   * launch acknowledgement, not the workflow's report.
   */
  private buildWorkflowLaunchUpdate(
    toolName: string | undefined,
    block: Record<string, any>,
    event: ClaudeProviderEvent,
    timestamp: number
  ): CliEvent[] {
    const toolUseId = block.tool_use_id;
    const result =
      event.toolUseResult &&
      typeof event.toolUseResult === "object" &&
      !Array.isArray(event.toolUseResult)
        ? (event.toolUseResult as Record<string, unknown>)
        : undefined;
    if (
      toolName !== CLAUDE_WORKFLOW_TOOL_NAME ||
      typeof toolUseId !== "string" ||
      block.is_error === true ||
      result?.status !== CLAUDE_TOOL_RESULT_STATUSES.ASYNC_LAUNCHED
    ) {
      return [];
    }
    const description =
      typeof result.summary === "string"
        ? result.summary
        : typeof result.workflowName === "string"
          ? result.workflowName
          : undefined;
    return [
      this.buildSpawnUpdateEvent(
        toolUseId,
        {
          ...(description ? { description } : {}),
          background: true,
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        },
        timestamp,
        CLAUDE_WORKFLOW_TOOL_NAME
      ),
    ];
  }

  /**
   * Follow a workflow run's agents. Their meta files carry no `toolUseId`, so
   * the link is the run directory named by the launch result. The journal is
   * registered as one more child of the Workflow call: it emits nothing
   * itself, but registers each agent's transcript when the agent starts,
   * completes it when the agent's result lands, and finishes when the
   * workflow's own task notification arrives, so the spawn card completes
   * only after every phase has run.
   */
  private registerWorkflowSubagentSources(
    sessionId: string,
    workflowToolUseId: string,
    runId: string
  ): void {
    const projectDirectory = this.getClaudeProjectDirectory();
    if (
      !projectDirectory ||
      !CLAUDE_PATH_SEGMENT_PATTERN.test(runId) ||
      this.followedWorkflowRuns.has(workflowToolUseId)
    ) {
      return;
    }
    const runDirectory = path.join(
      projectDirectory,
      sessionId,
      CLAUDE_WORKFLOW_PATHS.SUBAGENTS_DIRECTORY,
      CLAUDE_WORKFLOW_PATHS.WORKFLOWS_DIRECTORY,
      runId
    );
    const run: FollowedWorkflowRun = {
      journalAgentId: `${runId}:${CLAUDE_WORKFLOW_PATHS.JOURNAL_FILE}`,
      children: [],
      finished: false,
    };
    this.followedWorkflowRuns.set(workflowToolUseId, run);
    const journalSource: SubagentChildSource<ClaudeWorkflowJournalRecord> = {
      key: `claude:${sessionId}:${workflowToolUseId}:journal`,
      attribution: {
        parentToolCallId: workflowToolUseId,
        agentId: run.journalAgentId,
      },
      read: async (fromOffset) => {
        const result = await readIncrementalJsonl(
          path.join(runDirectory, CLAUDE_WORKFLOW_PATHS.JOURNAL_FILE),
          fromOffset,
          isClaudeWorkflowJournalRecord
        );
        for (const record of result.records) {
          this.applyWorkflowJournalRecord(
            sessionId,
            workflowToolUseId,
            runDirectory,
            run,
            record
          );
        }
        return { records: [], nextOffset: result.nextOffset };
      },
      map: () => [],
      isComplete: () => false,
    };
    this.subagentFollower.register(journalSource);
  }

  private applyWorkflowJournalRecord(
    sessionId: string,
    workflowToolUseId: string,
    runDirectory: string,
    run: FollowedWorkflowRun,
    record: ClaudeWorkflowJournalRecord
  ): void {
    const agentId = record.agentId;
    if (
      typeof agentId !== "string" ||
      !CLAUDE_PATH_SEGMENT_PATTERN.test(agentId)
    ) {
      return;
    }
    if (record.type === CLAUDE_WORKFLOW_JOURNAL_TYPES.RESULT) {
      this.subagentFollower.markChildComplete(agentId);
      return;
    }
    if (
      record.type !== CLAUDE_WORKFLOW_JOURNAL_TYPES.STARTED ||
      run.children.some((child) => child.agentId === agentId)
    ) {
      return;
    }
    run.children.push({
      agentId,
      ...(typeof record.label === "string" ? { label: record.label } : {}),
    });
    const transcriptPath = path.join(runDirectory, `agent-${agentId}.jsonl`);
    this.subagentFollower.register<ClaudeProviderEvent>({
      key: `claude:${sessionId}:${workflowToolUseId}:${agentId}`,
      attribution: { parentToolCallId: workflowToolUseId, agentId },
      read: (fromOffset) =>
        readIncrementalJsonl(transcriptPath, fromOffset, isClaudeProviderEvent),
      map: (childRecord) => this.extractStructuredEventsFromEvent(childRecord),
      usage: (childRecord) => this.getSubagentRecordUsage(childRecord),
      // A workflow agent ends on its structured-output tool call, not an
      // end_turn, so its journal result is the completion signal.
      isComplete: () => false,
    });
    if (run.finished) {
      // Read only after the workflow ended: its transcript is already whole.
      this.subagentFollower.markChildComplete(agentId);
      return;
    }
    this.subagentFollower.updateSpawn(workflowToolUseId, {
      children: [...run.children],
      ...(typeof record.phase === "string" ? { statusLine: record.phase } : {}),
      state: SUBAGENT_SPAWN_STATES.RUNNING,
    });
  }

  /**
   * The workflow's task finished or was stopped, so every agent it ran is
   * done too, including one whose journal result never landed.
   */
  private finishFollowedWorkflowRun(workflowToolUseId: string): void {
    const run = this.followedWorkflowRuns.get(workflowToolUseId);
    if (!run || run.finished) return;
    run.finished = true;
    for (const child of run.children) {
      this.subagentFollower.markChildComplete(child.agentId);
    }
    this.subagentFollower.markChildComplete(run.journalAgentId);
  }

  private buildSpawnUpdateEvent(
    toolUseId: string,
    spawn: SubagentSpawn,
    timestamp: number,
    toolName: string = CLAUDE_SUBAGENT_TOOL_NAMES.AGENT
  ): CliEvent {
    return {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      timestamp,
      ...(this.subagentSpawnAttributions.has(toolUseId)
        ? { subagent: this.subagentSpawnAttributions.get(toolUseId) }
        : {}),
      data: {
        name: toolName,
        parameters: {},
        id: toolUseId,
        subagentSpawn: spawn,
      } as ToolCall,
    };
  }

  /**
   * Format Claude metadata into statistics string
   *
   * @param metadata - Metadata from extractResponse() (sessionId, model, usage, cacheTokens)
   * @returns Formatted statistics string
   *
   * @remarks
   * **Metadata Fields:**
   * - `sessionId` - Session UUID (truncated to 8 chars for display)
   * - `model` - Model name (e.g., "claude-sonnet-4-5-20250929")
   * - `usage` - Token counts (input, output, total)
   * - `cacheTokens` - Cache token counts (created, read) for cost optimization
   * - `elapsed` - Turn duration in milliseconds
   *
   * @example
   * ```typescript
   * const metadata = {
   *   sessionId: "abc-123",
   *   model: "claude-sonnet-4.5",
   *   usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 },
   *   cacheTokens: { created: 1000, read: 500 },
   *   elapsed: 2500
   * };
   * const stats = parser.formatStatistics(metadata);
   * // "Session: abc-123 | Model: claude-sonnet-4.5 | Tokens: 100 in / 50 out | Cache: 1000 created, 500 read | Duration: 2.5s"
   * ```
   */
  formatStatistics(metadata: BaseCliEvent): string {
    const parts = this.buildCommonStatisticsParts(metadata);
    const meta = metadata as Record<string, any>;

    // Cache tokens (Claude-specific, important for cost calculation)
    if (meta.cacheTokens) {
      const cache = meta.cacheTokens;
      const cacheParts: string[] = [];
      if (cache.created > 0) {
        cacheParts.push(`${cache.created} created`);
      }
      if (cache.read > 0) {
        cacheParts.push(`${cache.read} read`);
      }
      if (cacheParts.length > 0) {
        parts.push(`Cache: ${cacheParts.join(", ")}`);
      }
    }

    // Turn duration (Claude-specific)
    if (meta.elapsed) {
      const seconds = (meta.elapsed / 1000).toFixed(1);
      parts.push(`Duration: ${seconds}s`);
    }

    return parts.join(" | ");
  }

  // ========================================================================
  // Private Helper Methods
  // ========================================================================

  /**
   * Get Claude project directory for current workspace
   *
   * Resolves to `~/.claude/projects/<workspace-path>/`
   *
   * @returns Absolute path to Claude project directory, or null if no workspace
   *
   * @remarks
   * **Path Normalization:**
   * - Replaces path separators with underscores
   * - Example: `/Users/name/dev/ctrlyoke` → `dev_ctrlyoke`
   * - Windows: `C:\dev\ctrlyoke` → `dev_ctrlyoke`
   *
   * **Directory Structure:**
   * - Base: `~/.claude/projects/`
   * - Project: `<normalized-workspace-path>/`
   * - Session logs: `<session-id>.jsonl`
   */
  private getClaudeProjectDirectory(): string | null {
    // Use stored workspaceRoot (set by CliIntegration) or fall back to process.cwd()
    const workspacePath = this.workspaceRoot ?? process.cwd();
    const normalizedPath = normalizeClaudeWorkspacePath(workspacePath);

    return path.join(getClaudeConfigDir(), "projects", normalizedPath);
  }
}
