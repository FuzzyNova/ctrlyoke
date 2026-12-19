import * as fs from "fs";
import * as path from "path";
import { BaseLogParser, PROMPT_ECHO_MATCH } from "../shared/BaseLogParser";
import {
  BaseCliEvent,
  SessionErrorSignal,
  UserEventClassification,
} from "../shared/interfaces/ILogParser";
import { Log } from "../../../utils/Log";
import { getCodexHomeDir } from "../../../utils/HarnessHome";
import { retryWithBackoff } from "../../../utils/RetryUtils";
import { CodexToolBuilder } from "./CodexToolBuilder";
import {
  UniversalCliOutput,
  ThinkingBlock,
  CliEvent,
  TextData,
  ToolResultData,
  CompactionData,
  McpToolCallData,
  FileEditData,
  FileWriteData,
  UnifiedDiffHunk,
  SubagentSpawn,
} from "../../../types/CliOutputTypes";
import { CliParseUtils } from "../shared/CliParseUtils";
import {
  CLI_EVENT_TYPES,
  COMPACTION_TRIGGERS,
  HARNESS_IDS,
  TOKEN_TOTAL_CONFIDENCE,
  SUBAGENT_SPAWN_STATES,
} from "../../../types/DashboardConstants";
import type { HarnessQuotaSnapshot } from "../../../types/UsageTypes";
import { getCodexContextWindowSize } from "../../../utils/ModelConstants";
import { normalizeCodexRolloutQuota } from "./CodexUsageNormalization";
import { SubagentSourceFollower } from "../shared/SubagentSourceFollower";
import {
  readFirstJsonlRecord,
  readIncrementalJsonl,
} from "../shared/IncrementalJsonlReader";
import type { SubagentChildSource } from "../shared/interfaces/SubagentChildSource";
import {
  buildCodexReasoningBlock,
  CodexReasoningGrouper,
} from "./CodexReasoningGrouper";
import { isRecord } from "../../../utils/JsonTypeGuards";
import {
  CODEX_CONFIGURATION_UPDATE_KEYS,
  CODEX_CONTENT_BLOCK_TYPES,
  CODEX_EVENT_TYPES,
  CODEX_ITEM_TYPES,
  CODEX_MESSAGE_ROLES,
  CODEX_PAYLOAD_TYPES,
  CODEX_SUBAGENT_ACTIVITY_KINDS,
  CODEX_TOOL_NAMES,
  CODEX_COLLABORATION_NAMESPACES,
  CODEX_AGENT_MESSAGE_MARKERS,
  CODEX_ROLLOUT_FILE_PREFIX,
  CODEX_ROLLOUT_FILE_SUFFIX,
} from "./CodexProtocolConstants";
import {
  SESSION_AVAILABILITY,
  type SessionProbeResult,
} from "../../../types/DashboardConstants";

/**
 * How many leading rollout events prompt-text discovery searches for the
 * dispatched prompt. Codex writes its session metadata, developer
 * instructions, skills, multi-agent role and AGENTS.md before the prompt
 * (event 11 as of Codex 0.172), so a small window never reaches it.
 */
const CODEX_PROMPT_MATCH_EVENT_WINDOW = 60;

// ============================================================================
// Codex Log Event Payload Types
// ============================================================================

/**
 * Session metadata (session_meta event)
 */
interface CodexSessionMetaPayload {
  id: string;
  timestamp: string;
  cwd: string;
  originator: string;
  cli_version: string;
  instructions: string;
  source?:
    string | { subagent?: { thread_spawn?: { agent_nickname?: string } } };
  model_harness: string;
  session_id?: string;
  parent_thread_id?: string;
  agent_path?: string;
  model?: string;
  git?: {
    commit_hash: string;
    branch: string;
    repository_url: string;
  };
}

/**
 * Codex CLI log parser
 *
 * Parses Codex CLI session logs to extract responses, session IDs, and
 * detect completion. Handles nested payload structure and date-based
 * directory hierarchy with recursive search.
 *
 * @remarks
 * **Log Location:** `~/.codex/sessions/` (searched recursively)
 *
 * **File Naming:** `rollout-<timestamp>-<session-id>.jsonl`
 *
 * **Directory Structure:**
 * - Date-based hierarchy (YYYY/MM/DD) created by Codex as needed
 * - No index file (unlike Copilot)
 * - Multiple sessions per day in same directory
 * - Recursive search handles missing date directories gracefully
 *
 * **Event Structure (Nested Payloads):**
 * ```json
 * {
 *   "type": "response_item" | "event_msg" | "session_meta" | "turn_context",
 *   "payload": {
 *     "type": "message" | "turn.completed" | "function_call",
 *     "role": "assistant",
 *     "content": [{ "type": "output_text", "text": "Response..." }]
 *   },
 *   "timestamp": "ISO8601"
 * }
 * ```
 *
 * **Event Types:**
 * - `session_meta` - Session initialization (contains session ID)
 * - `response_item` - Assistant response chunks (nested payload)
 * - `turn_context` - User message context
 * - `event_msg` - Control events (completion, errors)
 *
 * **Completion Signal:** `{"type": "event_msg", "payload": {"type": "turn.completed"}}`
 *
 * **Session Discovery:**
 * - Fast path: Direct session ID lookup (recursive search)
 * - Fallback: Prompt text matching across all recent log files
 * - Robust: Works even when date directory doesn't exist yet (first session of the day)
 *
 * @example
 * ```typescript
 * const parser = new CodexLogParser();
 * const logPath = await parser.discoverSessionLog("Implement feature", new Date());
 * if (logPath) {
 *   const events = await parser.readNewLines(logPath);
 *   const response = parser.extractResponse(events);
 *   const sessionId = parser.extractSessionId(events);
 * }
 * ```
 */

/**
 * Provider-specific event type for internal loop bodies.
 *
 * Extends BaseCliEvent with a typed `payload` property for Codex's nested event structure.
 * This avoids `as any[]` casts while preserving flexible access to provider-specific data fields.
 * Top-level fields (`type`, `timestamp`) remain properly typed from BaseCliEvent.
 */
interface CodexProviderEvent extends BaseCliEvent {
  payload?: Record<string, any>;
}

function isCodexProviderEvent(value: unknown): value is CodexProviderEvent {
  return Boolean(value && typeof value === "object" && "type" in value);
}

interface CodexTrackedToolCall {
  type: string;
  toolName: string;
  initiatedEvents?: CliEvent[];
}

/**
 * Streaming-path state for one rollout. The parent and each subagent rollout
 * keep their own: the grouper holds a response's events until its usage
 * record, so a shared one would release one stream's events while mapping
 * another's record (and attribute them to it), and a child's turn start would
 * drop the parent's held events.
 */
interface CodexStreamState {
  pendingCalls: Map<string, CodexTrackedToolCall>;
  reasoning: CodexReasoningGrouper;
}

function createCodexStreamState(): CodexStreamState {
  return { pendingCalls: new Map(), reasoning: new CodexReasoningGrouper() };
}

export class CodexLogParser extends BaseLogParser {
  /** A rollout `task_complete` carrying `error` ends the turn without a Stop hook. */
  getSessionError(entry: BaseCliEvent): SessionErrorSignal | undefined {
    if (entry.type !== CODEX_EVENT_TYPES.EVENT_MSG) return undefined;
    const payload = entry.payload as
      { type?: unknown; error?: { message?: unknown } } | undefined;
    if (
      payload?.type !== CODEX_PAYLOAD_TYPES.TASK_COMPLETE ||
      typeof payload.error?.message !== "string" ||
      !payload.error.message.trim()
    ) {
      return undefined;
    }
    return { message: payload.error.message.trim() };
  }

  /** Check the Codex rollout store by ID without prompt matching. */
  probeSessionId(sessionId: string): SessionProbeResult {
    return this.findSessionFileRecursive(
      path.join(getCodexHomeDir(), "sessions"),
      sessionId
    )
      ? SESSION_AVAILABILITY.AVAILABLE
      : SESSION_AVAILABILITY.MISSING;
  }

  private readonly subagentFollower = new SubagentSourceFollower();
  // Per parent session: cleared by recordParentSessionMeta() when a different
  // parent thread starts, because one parser outlives many sessions and models
  // reuse task names such as "worker" across them.
  private readonly pendingSubagentSpawns = new Map<string, CliEvent>();
  /** Keyed by {@link subagentRegistrationKey}, the follower's own identity. */
  private readonly registeredSubagentTasks = new Set<string>();
  private readonly subagentPathByTask = new Map<string, string>();

  getSubagentFollower(): SubagentSourceFollower {
    return this.subagentFollower;
  }

  private readonly onProviderUsageUpdate?: (
    quota: HarnessQuotaSnapshot
  ) => void;
  private readonly now: () => number;

  constructor(
    onProviderUsageUpdate?: (quota: HarnessQuotaSnapshot) => void,
    now: () => number = Date.now
  ) {
    super();
    this.onProviderUsageUpdate = onProviderUsageUpdate;
    this.now = now;
  }

  /**
   * Session metadata cache
   *
   * Stores session_meta event data for later reference.
   * Used to extract session ID and model information.
   */
  private sessionMeta: CodexSessionMetaPayload | null = null;

  /**
   * Tool call tracking map
   *
   * Maps call_id to tool metadata for correlating INITIATED and COMPLETED events.
   * Key: call_id, Value: tool metadata plus the initiated event so completion
   * events can preserve path and diff data that Codex omits from tool output.
   */
  private toolCallMap: Map<string, CodexTrackedToolCall> = new Map();

  /**
   * The parent rollout's streaming state, used only by
   * extractStructuredEventsFromEvent so it never contaminates
   * extractResponse()'s toolCallMap.
   */
  private readonly parentStream = createCodexStreamState();

  /**
   * Extract complete response from Codex log events
   *
   * Combines multiple response_item events with nested payloads into a single
   * response object. Extracts tool calls, thinking blocks, and metadata.
   *
   * @param events - Array of parsed Codex log events
   * @returns UniversalCliOutput - Standardized response object
   *
   * @remarks
   * **Response Assembly:**
   * - Processes response_item events with role="assistant"
   * - Extracts text from nested payload.content[].text fields
   * - Identifies tool calls from payload.content[].tool_use items or function_call payloads
   * - Normalizes tool call parameters (input/arguments → parameters)
   * - Captures thinking blocks from content[{type: "thinking"}]
   * - Retrieves session ID from session_meta event
   *
   * **Payload Structure:**
   * ```json
   * {
   *   "type": "response_item",
   *   "payload": {
   *     "role": "assistant",
   *     "content": [
   *       { "type": "output_text", "text": "Response..." },
   *       { "type": "tool_use", "name": "write_file", "input": {...} }
   *     ]
   *   }
   * }
   * ```
   */
  extractResponse(events: BaseCliEvent[]): UniversalCliOutput {
    // Reset per-invocation state to prevent cross-run contamination
    // Note: sessionMeta is intentionally NOT reset — it caches session ID
    // across multiple extractResponse calls for the same session
    this.toolCallMap.clear();

    const outputEvents: CliEvent[] = [];
    let sessionId: string | undefined;
    let model: string | undefined;
    let cliVersion: string | undefined;
    let sessionError: string | undefined;

    // Token statistics tracking
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let cachedInputTokens = 0;
    let reasoningOutputTokens = 0;
    let providerTotalTokens: number | undefined;
    let hasSeenModelOutput = false;
    let startingTokenUsage:
      | {
          inputTokens: number;
          outputTokens: number;
          cachedInputTokens: number;
          reasoningOutputTokens: number;
          totalTokens?: number;
        }
      | undefined;
    // Per-turn (last) usage — used for context window (not cumulative billing total)
    let lastTurnContextWindowUsed: number | undefined;
    let modelContextWindow: number | undefined;
    const isModelOutputEvent = (event: BaseCliEvent): boolean => {
      const codexEvent = event as CodexProviderEvent;
      return (
        codexEvent.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        (codexEvent.payload?.role === CODEX_MESSAGE_ROLES.ASSISTANT ||
          codexEvent.payload?.type === CODEX_PAYLOAD_TYPES.REASONING ||
          codexEvent.payload?.type === CODEX_PAYLOAD_TYPES.FUNCTION_CALL ||
          codexEvent.payload?.type ===
            CODEX_PAYLOAD_TYPES.FUNCTION_CALL_OUTPUT ||
          codexEvent.payload?.type === CODEX_PAYLOAD_TYPES.CUSTOM_TOOL_CALL ||
          codexEvent.payload?.type ===
            CODEX_PAYLOAD_TYPES.CUSTOM_TOOL_CALL_OUTPUT ||
          codexEvent.payload?.type === CODEX_PAYLOAD_TYPES.WEB_SEARCH_CALL ||
          codexEvent.payload?.type === CODEX_PAYLOAD_TYPES.TODO_LIST)
      );
    };
    const hasModelOutputEvents = events.some(isModelOutputEvent);
    const reasoningGrouper = new CodexReasoningGrouper();

    for (const event of events as CodexProviderEvent[]) {
      const errorSignal = this.getSessionError(event);
      if (errorSignal) {
        sessionError = errorSignal.message;
      }
      this.observeSubagentActivity(event);

      // Everything this iteration maps is routed through the grouper below.
      const mappedFrom = outputEvents.length;
      const timestamp = event.timestamp
        ? new Date(event.timestamp).getTime()
        : Date.now();

      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.AGENT_MESSAGE &&
        typeof event.payload.author === "string" &&
        typeof event.payload.content === "string" &&
        event.payload.content.includes(CODEX_AGENT_MESSAGE_MARKERS.FINAL_ANSWER)
      ) {
        const answerAuthor = event.payload.author;
        const expectedPath = [...this.subagentPathByTask.values()].find(
          (agentPath) => agentPath === answerAuthor
        );
        const spawnEntry = [...this.pendingSubagentSpawns.entries()].find(
          ([, spawn]) => {
            const data = spawn.data;
            return Boolean(
              expectedPath &&
              data &&
              "subagentSpawn" in data &&
              data.subagentSpawn?.description &&
              expectedPath.endsWith(`/${data.subagentSpawn.description}`)
            );
          }
        );
        const spawn = spawnEntry?.[1];
        const data = spawn?.data;
        if (spawn && data && "subagentSpawn" in data && data.subagentSpawn) {
          data.subagentSpawn.state = SUBAGENT_SPAWN_STATES.COMPLETED;
          const answer = event.payload.content;
          const payloadStart = answer.indexOf("Payload:");
          data.result = {
            success: true,
            output:
              payloadStart >= 0
                ? answer.slice(payloadStart + "Payload:".length).trim()
                : answer,
          };
          outputEvents.push({ ...spawn, timestamp });
        }
      }

      // Codex's rollout log records MCP calls as completed items in newer
      // versions. Older versions expose the same calls inside response_item
      // tool inputs, which are still handled below.
      if (
        event.type === CODEX_EVENT_TYPES.EVENT_MSG &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.ITEM_COMPLETED &&
        event.payload.item?.type === CODEX_ITEM_TYPES.MCP_TOOL_CALL
      ) {
        const item = event.payload.item;
        const server = item.server;
        const tool = item.tool;
        const parameters = item.arguments;
        const toolCallId = item.id;
        if (
          typeof server === "string" &&
          typeof tool === "string" &&
          parameters &&
          typeof parameters === "object" &&
          !Array.isArray(parameters)
        ) {
          const result = item.result as
            | { content?: Array<{ text?: unknown }>; isError?: boolean }
            | undefined;
          const output = result?.content
            ?.map((part) => part.text)
            .filter((part): part is string => typeof part === "string")
            .join("\n");
          const resultData = {
            success: !result?.isError,
            output: output ?? "",
          };
          const alreadyParsedIndex = outputEvents.findIndex((outputEvent) => {
            if (outputEvent.type !== CLI_EVENT_TYPES.MCP_TOOL_CALL) {
              return false;
            }
            const data = outputEvent.data as McpToolCallData;
            return (
              data.server === server &&
              data.tool === tool &&
              JSON.stringify(data.parameters ?? {}) ===
                JSON.stringify(parameters) &&
              !data.result
            );
          });
          if (alreadyParsedIndex >= 0) {
            const alreadyParsed = outputEvents[alreadyParsedIndex];
            outputEvents[alreadyParsedIndex] = {
              ...alreadyParsed,
              data: {
                ...(alreadyParsed.data as McpToolCallData),
                result: resultData,
              } as McpToolCallData,
            };
          } else {
            outputEvents.push({
              type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
              timestamp,
              data: {
                server,
                tool,
                toolCallId:
                  typeof toolCallId === "string" ? toolCallId : undefined,
                parameters: parameters as Record<string, unknown>,
                result: resultData,
              } as McpToolCallData,
            });
          }
        }
      }

      if (isModelOutputEvent(event)) {
        hasSeenModelOutput = true;
      }

      // Track session metadata (session_meta)
      if (event.type === CODEX_EVENT_TYPES.SESSION_META && event.payload) {
        this.recordParentSessionMeta(event.payload as CodexSessionMetaPayload);
        sessionId = event.payload.id;
        model = event.payload.model;
        cliVersion = event.payload.cli_version;
      }

      // Extract model from turn_context (if not already set)
      if (
        event.type === CODEX_EVENT_TYPES.TURN_CONTEXT &&
        event.payload?.model
      ) {
        if (!model) {
          model = event.payload.model;
        }
      }

      // event_msg:agent_message is a duplicate of response_item:role=assistant:output_text
      // that appears in every Codex log immediately before the response_item entry.
      // Text is extracted from response_item below to avoid emitting it twice.

      // event_msg:token_count - Token usage statistics
      if (
        event.type === CODEX_EVENT_TYPES.EVENT_MSG &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.TOKEN_COUNT
      ) {
        const info = event.payload.info;
        if (info?.total_token_usage) {
          // Cumulative billing totals (used for inputTokens/outputTokens)
          const total = info.total_token_usage;
          totalInputTokens = total.input_tokens || 0;
          totalOutputTokens = total.output_tokens || 0;
          cachedInputTokens = total.cached_input_tokens || 0;
          reasoningOutputTokens = total.reasoning_output_tokens || 0;
          if (typeof total.total_tokens === "number") {
            providerTotalTokens = total.total_tokens;
          }
          // A resumed rollout replays its prior cumulative total before this
          // step emits any model output. Fresh-session cumulative totals can
          // exceed the last-turn total when a turn makes several model calls,
          // so event order is the reliable discriminator.
          if (
            !startingTokenUsage &&
            !hasSeenModelOutput &&
            hasModelOutputEvents
          ) {
            startingTokenUsage = {
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              cachedInputTokens,
              reasoningOutputTokens,
              totalTokens:
                typeof total.total_tokens === "number"
                  ? total.total_tokens
                  : undefined,
            };
          }
        }
        if (info?.last_token_usage) {
          // Per-turn usage — Codex reports cached tokens as a subset of input,
          // so use total_tokens rather than adding cached input again.
          const last = info.last_token_usage;
          lastTurnContextWindowUsed =
            typeof last.total_tokens === "number"
              ? last.total_tokens
              : (last.input_tokens || 0) + (last.output_tokens || 0);
        }
        if (info?.model_context_window) {
          modelContextWindow = info.model_context_window;
        }
        // The rollout rate-limit object is an unstable, best-effort fallback.
        // Keep it at this existing token_count parse site and push only the
        // normalized quota contract through the injected host callback.
        const quota = normalizeCodexRolloutQuota(
          event.payload.rate_limits,
          this.now()
        );
        if (quota) {
          this.onProviderUsageUpdate?.(quota);
        }
      }

      // event_msg:patch_apply_end - Correct apply_patch diff line numbers.
      // Codex's apply_patch tool payload uses bare `@@` markers with no line
      // numbers, so the INITIATED FILE_EDIT events default every hunk to line 1.
      // This follow-up event carries a proper unified diff per file with real
      // offsets; rewrite the tracked INITIATED events in place so the diff
      // renders at the correct location.
      if (
        event.type === CODEX_EVENT_TYPES.EVENT_MSG &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.PATCH_APPLY_END
      ) {
        this.applyPatchApplyEndPositions(event.payload, this.toolCallMap);
      }

      // response_item with role="assistant" - Assistant content
      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.role === CODEX_MESSAGE_ROLES.ASSISTANT
      ) {
        const content = event.payload.content;
        if (Array.isArray(content)) {
          // Process content items in order they appear
          for (const item of content) {
            // Text content
            if (
              (item.type === CODEX_CONTENT_BLOCK_TYPES.INPUT_TEXT ||
                item.type === CODEX_CONTENT_BLOCK_TYPES.OUTPUT_TEXT) &&
              item.text
            ) {
              outputEvents.push({
                type: CLI_EVENT_TYPES.TEXT,
                timestamp,
                data: {
                  text: item.text,
                } as TextData,
              });
            }

            // Tool calls - map to semantic event types based on tool name
            if (item.type === CODEX_CONTENT_BLOCK_TYPES.TOOL_USE) {
              const toolName = item.name?.toLowerCase() || "";
              const params = (item.input || {}) as Record<string, unknown>;
              const callId = item.id as string | undefined;
              const eventsForTool =
                CodexToolBuilder.buildLogToolInitiatedEvents(
                  toolName,
                  params,
                  callId,
                  timestamp
                );
              if (
                callId &&
                eventsForTool.length > 0 &&
                eventsForTool.every((toolEvent) =>
                  CodexToolBuilder.needsCompletionTracking(toolEvent.type)
                )
              ) {
                this.toolCallMap.set(callId, {
                  type: eventsForTool[0].type,
                  toolName,
                  initiatedEvents: eventsForTool,
                });
              }
              outputEvents.push(...eventsForTool);
            }

            // Thinking blocks
            if (item.type === CODEX_CONTENT_BLOCK_TYPES.THINKING && item.text) {
              outputEvents.push({
                type: CLI_EVENT_TYPES.THINKING,
                timestamp,
                data: {
                  text: item.text,
                  label: "Thinking",
                } as ThinkingBlock,
              });
            }
          }
        }
      }

      // response_item:todo_list - Codex's structured plan item
      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.TODO_LIST
      ) {
        outputEvents.push(
          ...this.buildTodoListEvents(event.payload.items, timestamp)
        );
      }

      // response_item:reasoning - AI reasoning process (usually encrypted)
      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.REASONING
      ) {
        const reasoning = buildCodexReasoningBlock(event.payload);
        if (reasoning) {
          outputEvents.push({
            type: CLI_EVENT_TYPES.THINKING,
            timestamp,
            data: reasoning,
          });
        }
      }

      // response_item:function_call - Function call request
      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.FUNCTION_CALL
      ) {
        let params: Record<string, unknown> =
          event.payload.arguments || event.payload.input || {};
        // Arguments may be a JSON string!
        if (typeof params === "string") {
          try {
            params = JSON.parse(params);
          } catch {
            params = { raw: params };
          }
        }

        const functionName = event.payload.name?.toLowerCase() || "";
        const callId = (event.payload.call_id ?? event.payload.id) as
          string | undefined;
        if (
          functionName === CODEX_TOOL_NAMES.SPAWN_AGENT &&
          event.payload.namespace ===
            CODEX_COLLABORATION_NAMESPACES.COLLABORATION
        ) {
          const spawnEvent = this.buildSubagentSpawnEvent(
            params,
            callId,
            timestamp
          );
          if (callId) {
            this.pendingSubagentSpawns.set(callId, spawnEvent);
            this.toolCallMap.set(callId, {
              type: CLI_EVENT_TYPES.TOOL_CALL,
              toolName: functionName,
              initiatedEvents: [spawnEvent],
            });
          }
          outputEvents.push(spawnEvent);
          continue;
        }
        const eventsForTool = CodexToolBuilder.buildLogToolInitiatedEvents(
          functionName,
          params,
          callId,
          timestamp
        );
        if (
          callId &&
          eventsForTool.length > 0 &&
          eventsForTool.every((toolEvent) =>
            CodexToolBuilder.needsCompletionTracking(toolEvent.type)
          )
        ) {
          this.toolCallMap.set(callId, {
            type: eventsForTool[0].type,
            toolName: functionName,
            initiatedEvents: eventsForTool,
          });
        }
        outputEvents.push(...eventsForTool);
      }

      // response_item:function_call_output - Function result (COMPLETED event)
      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.FUNCTION_CALL_OUTPUT
      ) {
        const callId = event.payload.call_id as string | undefined;
        const output = event.payload.output;
        const taskName = this.parseTaskName(output);
        if (callId && taskName) {
          this.registerCodexSubagent(callId, taskName);
        }
        const toolInfo = callId ? this.toolCallMap.get(callId) : undefined;
        const isBash = toolInfo?.type === CLI_EVENT_TYPES.BASH_COMMAND;
        outputEvents.push(
          CodexToolBuilder.buildFunctionCallOutputCompletedEvent(
            isBash,
            event.payload.output || "",
            callId,
            timestamp,
            toolInfo?.initiatedEvents?.[0]
          )
        );
        if (callId) {
          this.toolCallMap.delete(callId);
        }
      }

      // response_item:custom_tool_call - Custom tool call request
      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.CUSTOM_TOOL_CALL
      ) {
        const toolName = event.payload.name?.toLowerCase() || "";
        const input = event.payload.input;
        const callId = event.payload.call_id as string | undefined;
        const eventsForTool = this.buildCustomToolCallInitiatedEvents(
          toolName,
          input,
          callId,
          timestamp
        );
        if (
          callId &&
          eventsForTool.length > 0 &&
          eventsForTool.every((toolEvent) =>
            CodexToolBuilder.needsCompletionTracking(toolEvent.type)
          )
        ) {
          this.toolCallMap.set(callId, {
            type: eventsForTool[0].type,
            toolName,
            initiatedEvents: eventsForTool,
          });
        }
        outputEvents.push(...eventsForTool);
      }

      // response_item:custom_tool_call_output - Custom tool result (COMPLETED event)
      if (
        event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
        event.payload?.type === CODEX_PAYLOAD_TYPES.CUSTOM_TOOL_CALL_OUTPUT
      ) {
        const callId = event.payload.call_id as string | undefined;
        const toolInfo = callId ? this.toolCallMap.get(callId) : undefined;

        const { outputText, exitCode } = this.parseCustomToolCallOutput(
          event.payload.output
        );
        const success = exitCode === 0 || exitCode === undefined;

        if (toolInfo) {
          outputEvents.push(
            ...CodexToolBuilder.buildCustomToolCallCompletedEvents(
              toolInfo,
              exitCode,
              success,
              outputText,
              callId,
              timestamp,
              toolInfo.initiatedEvents
            )
          );
          this.toolCallMap.delete(callId!);
        } else {
          // No tracking info — emit generic TOOL_RESULT
          outputEvents.push({
            type: CLI_EVENT_TYPES.TOOL_RESULT,
            timestamp,
            data: {
              toolCallId: callId,
              result: { success, output: outputText },
            } as ToolResultData,
          });
        }
      }

      const webSearch = this.mapWebSearchCall(event, timestamp);
      if (webSearch) outputEvents.push(webSearch);

      // compacted → context window compaction event
      if (event.type === CODEX_EVENT_TYPES.COMPACTED) {
        outputEvents.push({
          type: CLI_EVENT_TYPES.COMPACTION,
          timestamp,
          data: {
            trigger: COMPACTION_TRIGGERS.AUTO,
          } as CompactionData,
        });
      }

      outputEvents.push(
        ...reasoningGrouper.accept(event, outputEvents.splice(mappedFrom))
      );
    }
    outputEvents.push(...reasoningGrouper.flush());

    // Fallback to cached session meta if not found in current events
    if (!sessionId && this.sessionMeta) {
      sessionId = this.sessionMeta.id;
      model = this.sessionMeta.model;
      cliVersion = this.sessionMeta.cli_version;
    }

    // Fallback: if model_context_window wasn't in the token_count event, use known size
    if (modelContextWindow === undefined) {
      modelContextWindow = getCodexContextWindowSize(model);
    }

    // Build token usage object if we have any token data
    const metadata: Record<string, any> = {
      sessionId,
      model,
      cliVersion,
      harness: HARNESS_IDS.CODEX_CLI,
      ...(sessionError ? { error: sessionError } : {}),
    };

    if (
      totalInputTokens > 0 ||
      totalOutputTokens > 0 ||
      providerTotalTokens !== undefined
    ) {
      const stepInputTokens = Math.max(
        0,
        totalInputTokens - (startingTokenUsage?.inputTokens ?? 0)
      );
      const stepOutputTokens = Math.max(
        0,
        totalOutputTokens - (startingTokenUsage?.outputTokens ?? 0)
      );
      const stepCachedInputTokens = Math.max(
        0,
        cachedInputTokens - (startingTokenUsage?.cachedInputTokens ?? 0)
      );
      const stepReasoningOutputTokens = Math.max(
        0,
        reasoningOutputTokens - (startingTokenUsage?.reasoningOutputTokens ?? 0)
      );
      const stepTotalTokens =
        providerTotalTokens === undefined
          ? undefined
          : Math.max(
              0,
              providerTotalTokens - (startingTokenUsage?.totalTokens ?? 0)
            );
      metadata.usage = {
        inputTokens: stepInputTokens,
        outputTokens: stepOutputTokens,
        totalTokens: stepTotalTokens ?? stepInputTokens + stepOutputTokens,
        cachedInputTokens: stepCachedInputTokens,
        reasoningOutputTokens: stepReasoningOutputTokens,
        totalConfidence:
          providerTotalTokens !== undefined
            ? TOKEN_TOTAL_CONFIDENCE.PROVIDER
            : TOKEN_TOTAL_CONFIDENCE.ACCUMULATED,
        contextWindowUsedTokens: lastTurnContextWindowUsed,
        contextWindowSize: modelContextWindow,
      };
    }

    return {
      events: outputEvents,
      metadata,
    };
  }

  /**
   * Check if log event indicates completion
   *
   * Detects Codex-specific completion signal with nested payload structure.
   *
   * @param event - Single parsed log event
   * @returns True if event signals completion
   *
   * @remarks
   * **Completion Signal:**
   * - Outer type: `"event_msg"`
   * - Nested payload type: `"turn.completed"`
   *
   * **Event Structure:**
   * ```json
   * {
   *   "type": "event_msg",
   *   "payload": {
   *     "type": "turn.completed"
   *   }
   * }
   * ```
   */
  isComplete(event: BaseCliEvent): boolean {
    // Check for nested payload type (standard format)
    const payload = (event as CodexProviderEvent).payload;
    if (
      event.type === CODEX_EVENT_TYPES.EVENT_MSG &&
      payload?.type === CODEX_PAYLOAD_TYPES.TURN_COMPLETED
    ) {
      return true;
    }
    // Alternate format check (payload.type at top level)
    if (payload?.type === CODEX_PAYLOAD_TYPES.TURN_COMPLETED) {
      return true;
    }
    return false;
  }

  override extractLiveContextWindow(
    event: BaseCliEvent,
    modelId: string
  ): { used: number; size: number } | null {
    const e = event as any;
    if (
      e.type === CODEX_EVENT_TYPES.EVENT_MSG &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.TOKEN_COUNT
    ) {
      const last = e.payload.info?.last_token_usage;
      if (!last) return null;
      const used =
        typeof last.total_tokens === "number"
          ? last.total_tokens
          : (last.input_tokens ?? 0) + (last.output_tokens ?? 0);
      const size =
        e.payload.info?.model_context_window ??
        getCodexContextWindowSize(modelId);
      return used > 0 && size ? { used, size } : null;
    }
    return null;
  }

  /**
   * Classify a user-authored log event. Codex persists both harness-injected
   * context (for example AGENTS.md + environment_context) and genuine user text
   * as `response_item:role=user`. Only genuine submitted text also receives an
   * `event_msg:user_message` live echo, so that is the authoritative shape for
   * steer classification and naturally avoids both injected context and the
   * duplicate persisted response item.
   */
  override classifyUserEvent(
    event: BaseCliEvent,
    ctx: { dispatchedPromptText?: string }
  ): UserEventClassification {
    const e = event as CodexProviderEvent;
    if (
      e.type !== CODEX_EVENT_TYPES.EVENT_MSG ||
      e.payload?.type !== CODEX_PAYLOAD_TYPES.USER_MESSAGE
    ) {
      return "other";
    }

    const text = this.extractUserMessageText(e);
    if (!text) {
      return "other";
    }

    if (
      this.isDispatchedPromptEcho(
        text,
        ctx.dispatchedPromptText,
        PROMPT_ECHO_MATCH.PREFIX_CONTAINS
      )
    ) {
      return "injected-prompt";
    }

    return "human-steer";
  }

  override isTurnStartLogEvent(event: BaseCliEvent): boolean {
    const e = event as CodexProviderEvent;
    if (
      e.type === CODEX_EVENT_TYPES.EVENT_MSG &&
      e.payload?.type === "CommandExecution" &&
      e.payload?.source === "user_shell"
    ) {
      return false;
    }
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.role === "user" &&
      Array.isArray(e.payload?.content_item_kinds) &&
      e.payload.content_item_kinds.includes("shell.user_command")
    ) {
      return false;
    }
    return true;
  }

  override extractUserSteerText(event: BaseCliEvent): string | undefined {
    const e = event as CodexProviderEvent;
    if (
      e.type !== CODEX_EVENT_TYPES.EVENT_MSG ||
      e.payload?.type !== CODEX_PAYLOAD_TYPES.USER_MESSAGE
    ) {
      return undefined;
    }
    const text = this.extractUserMessageText(e);
    return text || undefined;
  }

  /** Extracts submitted text from a Codex `event_msg:user_message` event. */
  private extractUserMessageText(e: CodexProviderEvent): string {
    return typeof e.payload?.message === "string"
      ? e.payload.message.trim()
      : "";
  }

  /**
   * Discover session log file for a prompt
   *
   * Searches `~/.codex/sessions/` recursively for the log file corresponding
   * to a specific prompt execution. Uses session ID (if provided) or prompt text matching.
   *
   * @param promptText - The prompt text sent to Codex CLI (not used when sessionId provided)
   * @param startTime - Execution start timestamp
   * @param sessionId - Optional session ID for direct file matching (bypasses prompt matching)
   * @returns Absolute path to session log file, or null if not found
   *
   * @remarks
   * **Discovery Algorithm:**
   * 1. If sessionId provided: Search recursively for file matching `rollout-*-{sessionId}.jsonl`
   * 2. Otherwise: Find all `rollout-*.jsonl` files recursively, modified after startTime
   * 3. Sort by modification time (newest first)
   * 4. Read first 10 events from each candidate
   * 5. Look for user message in response_items or event_msg
   * 6. Return first matching log file path
   *
   * **Directory Structure:**
   * - Base: `~/.codex/sessions/`
   * - Date hierarchy: `YYYY/MM/DD/` (created as needed by Codex)
   * - Recursive search handles missing date directories gracefully
   *
   * **Prompt Matching:**
   * - Uses first 100 chars of prompt for fuzzy matching
   * - Case-insensitive substring match
   * - Searches in turn_context and response_item events
   *
   * **File Naming:** `rollout-<timestamp>-<session-id>.jsonl`
   *
   * **Robustness:**
   * - No longer requires date directory to exist (handles first session of the day)
   * - Works with session resume (searches all dates, not just today)
   * - Retry logic handles async file creation
   */
  async discoverSessionLog(
    promptText: string,
    startTime: Date,
    sessionId?: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    try {
      if (signal?.aborted) {
        return null;
      }

      // Honours CODEX_HOME, where Codex actually writes its session logs.
      const basePath = path.join(getCodexHomeDir(), "sessions");

      // FAST PATH: If session ID provided, search for matching file recursively
      if (sessionId) {
        Log.debug(
          `[CodexLogParser] Using session ID ${sessionId} to find log file in ${basePath}`
        );

        // Retry with backoff: Codex writes log file asynchronously after session start
        // When resuming, the file may exist but not be updated yet
        const result = await retryWithBackoff(
          async () => {
            // Search recursively for rollout-*-<sessionId>.jsonl in base sessions directory
            const matchingFile = this.findSessionFileRecursive(
              basePath,
              sessionId
            );

            if (matchingFile) {
              const stats = fs.statSync(matchingFile);

              // Verify file is recent (handles resume case where file exists but isn't updated yet)
              if (stats.mtime >= startTime) {
                return matchingFile; // Success - file exists and is recent
              } else {
                Log.trace(
                  `[CodexLogParser] Session log exists but not yet updated (mtime: ${stats.mtime.toISOString()}, startTime: ${startTime.toISOString()}), will retry...`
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
                  `[CodexLogParser] Session log not ready (attempt ${attempt}/${max}), retrying in ${delay}ms...`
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
            `[CodexLogParser] Found session log via session ID: ${result}`
          );
          return result;
        } else {
          // Session ID provided but file not found - fall back to prompt-text matching
          // This handles: bad session ID from user, logs cleaned up, or format change
          Log.warn(
            `[CodexLogParser] No log file found for session ${sessionId} in ${basePath}. ` +
              `Falling back to prompt-text matching.`
          );
          // Fall through to prompt-text matching below
        }
      }

      // FALLBACK: Find all .jsonl files modified after startTime (search recursively)
      // Retry with backoff: Codex may take a moment to create the log file
      // Normalize for path escaping: Codex may double backslashes in file paths
      const promptPrefix = this.normalizePromptForMatching(
        promptText.slice(0, 100)
      );

      const result = await retryWithBackoff(
        async () => {
          // Get all rollout-*.jsonl files recursively, newest first
          const candidates = this.findModifiedSessionLogs(basePath, startTime, {
            recursive: true,
            filter: (name) =>
              name.startsWith("rollout-") && name.endsWith(".jsonl"),
          });

          if (candidates.length === 0) {
            return null; // No candidates yet, will retry
          }

          // Check each candidate
          for (const candidatePath of candidates) {
            try {
              const events = await this.readFirstNJsonlEvents(
                candidatePath,
                CODEX_PROMPT_MATCH_EVENT_WINDOW
              );

              // Look for user message in turn_context or response_item events
              for (const event of events as CodexProviderEvent[]) {
                let userMessage: string | null = null;

                // Check turn_context for user message (if present)
                if (
                  event.type === CODEX_EVENT_TYPES.TURN_CONTEXT &&
                  event.payload?.messages
                ) {
                  const userMsg = event.payload.messages.find(
                    (m: any) => m.role === CODEX_MESSAGE_ROLES.USER
                  );
                  if (userMsg?.content) {
                    userMessage = Array.isArray(userMsg.content)
                      ? userMsg.content.map((c: any) => c.text).join("")
                      : userMsg.content;
                  }
                }

                // Check response_item for user echo
                if (
                  event.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
                  event.payload?.role === CODEX_MESSAGE_ROLES.USER
                ) {
                  const content = event.payload.content;
                  if (Array.isArray(content)) {
                    userMessage = content
                      .filter(
                        (c: any) =>
                          (c.type === CODEX_CONTENT_BLOCK_TYPES.INPUT_TEXT ||
                            c.type === CODEX_CONTENT_BLOCK_TYPES.OUTPUT_TEXT) &&
                          c.text
                      )
                      .map((c: any) => c.text)
                      .join("");
                  }
                }

                // Check event_msg for user_message (prompt echo)
                if (
                  event.type === CODEX_EVENT_TYPES.EVENT_MSG &&
                  event.payload?.type === CODEX_PAYLOAD_TYPES.USER_MESSAGE &&
                  event.payload?.message
                ) {
                  userMessage = event.payload.message;
                }

                // Match prompt text
                if (
                  userMessage &&
                  this.normalizePromptForMatching(userMessage).includes(
                    promptPrefix
                  )
                ) {
                  return candidatePath; // Success - found matching log
                }
              }
            } catch (error) {
              Log.trace(
                `[CodexLogParser] Failed to read candidate log: ${error}`
              );
              continue;
            }
          }

          return null; // No match found, will retry
        },
        {
          signal,
          onRetry: (attempt, max, delay) => {
            if (attempt > 1) {
              Log.trace(
                `[CodexLogParser] Session log file not found (attempt ${attempt}/${max}), retrying in ${delay}ms...`
              );
            }
          },
        }
      );

      if (signal?.aborted) {
        return null;
      }

      if (result) {
        Log.debug(`[CodexLogParser] Found matching log: ${result}`);
        return result;
      }

      Log.debug("[CodexLogParser] No matching session log found");
      return null;
    } catch (error) {
      Log.warn(`[CodexLogParser] Session discovery failed: ${error}`);
      return null;
    }
  }

  /**
   * Extract session ID from Codex log events
   *
   * Searches for session_meta event and extracts the thread_xxx session ID.
   *
   * @param events - Array of parsed Codex log events
   * @returns Session ID (thread_xxx format), or null if not found
   *
   * @remarks
   * **Session ID Format:** `thread_abc123xyz789` or UUID
   *
   * **Event Structure:**
   * ```json
   * {
   *   "type": "session_meta",
   *   "payload": {
   *     "id": "thread_abc123xyz789",
   *     "model": "gpt-5.1-codex",
   *     "cli_version": "1.2.3"
   *   }
   * }
   * ```
   *
   * **Fallback:** If no session_meta in current events, returns cached value
   * from this.sessionMeta (populated during extractResponse).
   */
  extractSessionId(events: BaseCliEvent[]): string | null {
    for (const event of events as CodexProviderEvent[]) {
      if (event.type === CODEX_EVENT_TYPES.SESSION_META && event.payload?.id) {
        return event.payload.id;
      }
    }

    // Fallback to cached session metadata
    return this.sessionMeta?.id || null;
  }

  /**
   * Extract text content from a single Codex log event for streaming
   *
   * @param event - Single parsed Codex log event
   * @returns Text content to display, or undefined if no displayable content
   *
   * @remarks
   * **Codex Event Formats:**
   * - Direct content: `{ type: "text", content: "..." }`
   * - Nested payload: `{ payload: { type: "input_text" | "output_text", text: "..." } }`
   * - Response items: `{ type: "response_item", payload: { content: [...] } }`
   */
  extractContentFromEvent(event: BaseCliEvent): string | undefined {
    // Provider-specific nested property access
    const e = event as CodexProviderEvent;

    // Direct content field
    if (e.type === CODEX_EVENT_TYPES.TEXT && e.content) {
      return e.content as string;
    }

    // Nested payload with text
    if (
      (e.payload?.type === CODEX_CONTENT_BLOCK_TYPES.INPUT_TEXT ||
        e.payload?.type === CODEX_CONTENT_BLOCK_TYPES.OUTPUT_TEXT) &&
      e.payload.text
    ) {
      return e.payload.text;
    }

    // response_item with assistant role and content array
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.role === CODEX_MESSAGE_ROLES.ASSISTANT &&
      e.payload?.content
    ) {
      const textParts = e.payload.content
        .filter(
          (c: any) =>
            (c.type === CODEX_CONTENT_BLOCK_TYPES.INPUT_TEXT ||
              c.type === CODEX_CONTENT_BLOCK_TYPES.OUTPUT_TEXT) &&
            c.text
        )
        .map((c: any) => c.text);
      return textParts.length > 0 ? textParts.join("") : undefined;
    }

    // response_item with content array (no role check - alternate format variant)
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.content &&
      Array.isArray(e.payload.content)
    ) {
      const textParts = e.payload.content
        .filter(
          (c: any) =>
            (c.type === CODEX_CONTENT_BLOCK_TYPES.INPUT_TEXT ||
              c.type === CODEX_CONTENT_BLOCK_TYPES.OUTPUT_TEXT) &&
            c.text
        )
        .map((c: any) => c.text);
      if (textParts.length > 0) {
        return textParts.join("");
      }
    }

    // event_msg:agent_message - Complete agent response
    if (
      e.type === CODEX_EVENT_TYPES.EVENT_MSG &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.AGENT_MESSAGE &&
      e.payload.message
    ) {
      return e.payload.message;
    }

    return undefined;
  }

  /**
   * Extract structured CliEvents from a single Codex log event for streaming
   *
   * Overrides the base class default to emit richer events: tool call initiation
   * and completion pairs, thinking blocks, and text — mirroring extractResponse()
   * event-by-event.  Uses the parent's {@link CodexStreamState} (not
   * extractResponse()'s per-call state) so the two paths never interfere.
   * It is reset at each turn start, so an interrupted turn cannot leak held
   * or pending state into the next step's stream.
   *
   * @param event - Single parsed Codex log event
   * @returns Array of CliEvents to emit; empty if event produces no output
   */
  extractStructuredEventsFromEvent(event: BaseCliEvent): CliEvent[] {
    const e = event as CodexProviderEvent;
    this.reportEffectiveReasoningEffort(e);
    // The parent thread ID locates subagent rollouts, so a live tail must
    // record it too, not only extractResponse(). A child's own header names
    // its parent and must not replace the parent's.
    if (
      e.type === CODEX_EVENT_TYPES.SESSION_META &&
      e.payload &&
      !("parent_thread_id" in e.payload && e.payload.parent_thread_id)
    ) {
      this.recordParentSessionMeta(e.payload as CodexSessionMetaPayload);
    }
    this.observeSubagentActivity(e);
    return this.mapStreamRecord(e, this.parentStream);
  }

  private effectiveReasoningEffortListener?: (level: string) => void;

  setEffectiveReasoningEffortListener(
    listener: ((level: string) => void) | undefined
  ): void {
    this.effectiveReasoningEffortListener = listener;
  }

  /** A `configuration_update` without an effort is ignored, never an error. */
  private reportEffectiveReasoningEffort(event: CodexProviderEvent): void {
    const listener = this.effectiveReasoningEffortListener;
    const payload: unknown = event.payload;
    if (
      !listener ||
      event.type !== CODEX_EVENT_TYPES.RESPONSE_ITEM ||
      !isRecord(payload) ||
      payload.type !== CODEX_PAYLOAD_TYPES.CONFIGURATION_UPDATE
    ) {
      return;
    }
    const reasoning = payload[CODEX_CONFIGURATION_UPDATE_KEYS.REASONING];
    const effort = isRecord(reasoning)
      ? reasoning[CODEX_CONFIGURATION_UPDATE_KEYS.EFFORT]
      : undefined;
    if (typeof effort === "string" && effort) listener(effort);
  }

  /**
   * App-server rollouts record agent start/completion as SubAgentActivity
   * items. Older exec rollouts expose the spawned task name in a function-call
   * result instead; both routes register the same child rollout source.
   */
  private observeSubagentActivity(event: CodexProviderEvent): void {
    if (
      event.type !== CODEX_EVENT_TYPES.EVENT_MSG ||
      event.payload?.type !== CODEX_PAYLOAD_TYPES.ITEM_COMPLETED ||
      event.payload.item?.type !== CODEX_ITEM_TYPES.SUBAGENT_ACTIVITY
    ) {
      return;
    }

    const item = event.payload.item;
    if (typeof item.agent_path !== "string" || !item.agent_path) return;

    if (
      item.kind === CODEX_SUBAGENT_ACTIVITY_KINDS.STARTED &&
      typeof item.id === "string" &&
      this.pendingSubagentSpawns.has(item.id)
    ) {
      this.registerCodexSubagent(item.id, item.agent_path);
    } else if (item.kind === CODEX_SUBAGENT_ACTIVITY_KINDS.COMPLETED) {
      this.subagentFollower.markChildComplete(item.agent_path);
    }
  }

  /**
   * Cache the parent session's metadata. A different parent thread starts a
   * new set of subagent spawns, so the previous session's spawn cards, task
   * paths and registration guards are dropped: a reused task name then
   * resolves to this session's spawn, and the maps stay bounded. The same
   * thread (a resumed turn, or extractResponse() re-reading a log the live
   * tail already saw) keeps them, so a child is never registered twice.
   */
  private recordParentSessionMeta(meta: CodexSessionMetaPayload): void {
    if (this.sessionMeta?.id !== meta.id) {
      this.pendingSubagentSpawns.clear();
      this.subagentPathByTask.clear();
      this.registeredSubagentTasks.clear();
    }
    this.sessionMeta = meta;
  }

  private subagentRegistrationKey(
    parentThreadId: string,
    taskName: string
  ): string {
    return `codex:${parentThreadId}:${taskName}`;
  }

  /** Map one record of a streamed rollout using that rollout's own state. */
  private mapStreamRecord(
    e: CodexProviderEvent,
    stream: CodexStreamState
  ): CliEvent[] {
    if (
      e.type === CODEX_EVENT_TYPES.EVENT_MSG &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.TASK_STARTED
    ) {
      stream.reasoning.reset();
      stream.pendingCalls.clear();
    }
    return stream.reasoning.accept(
      e,
      this.mapStreamingEvent(e, stream.pendingCalls)
    );
  }

  private buildSubagentSpawnEvent(
    params: Record<string, unknown>,
    callId: string | undefined,
    timestamp: number
  ): CliEvent {
    const description =
      typeof params.task_name === "string" ? params.task_name : undefined;
    return {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      timestamp,
      data: {
        name: CODEX_TOOL_NAMES.SPAWN_AGENT,
        id: callId,
        parameters: {},
        subagentSpawn: {
          description,
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        } satisfies SubagentSpawn,
      },
    };
  }

  private parseTaskName(output: unknown): string | undefined {
    if (typeof output !== "string") return undefined;
    try {
      const parsed: unknown = JSON.parse(output);
      if (
        parsed &&
        typeof parsed === "object" &&
        "task_name" in parsed &&
        typeof parsed.task_name === "string"
      )
        return parsed.task_name;
    } catch {
      /* output may be a non-JSON tool response */
    }
    return undefined;
  }

  private parseAgentPath(taskName: string): string {
    return taskName.startsWith("/root/") ? taskName : `/root/${taskName}`;
  }

  private registerCodexSubagent(
    parentToolCallId: string,
    taskName: string
  ): void {
    const agentPath = this.parseAgentPath(taskName);
    this.subagentPathByTask.set(taskName, agentPath);
    const parentThreadId = this.sessionMeta?.id;
    if (!parentThreadId) return;
    const registrationKey = this.subagentRegistrationKey(
      parentThreadId,
      taskName
    );
    if (this.registeredSubagentTasks.has(registrationKey)) return;
    const sessionsRoot = path.join(getCodexHomeDir(), "sessions");
    const parentPath = this.findSessionFileRecursive(
      sessionsRoot,
      parentThreadId
    );
    if (!parentPath) return;
    const directory = path.dirname(parentPath);
    let childPath: string | undefined;
    let childNickname: string | undefined;
    let replaySkipped = false;
    let cumulativeUsage:
      | {
          inputTokens: number;
          outputTokens: number;
          cacheReadInputTokens: number;
          reasoningOutputTokens: number;
        }
      | undefined;
    let usageRecordNumber = 0;
    let childModel: string | undefined;
    const childStream = createCodexStreamState();
    const source: SubagentChildSource<CodexProviderEvent> = {
      key: registrationKey,
      attribution: { parentToolCallId, agentId: taskName },
      read: async (fromOffset) => {
        if (!childPath) {
          try {
            for (const filename of await fs.promises.readdir(directory)) {
              if (
                !filename.startsWith(CODEX_ROLLOUT_FILE_PREFIX) ||
                !filename.endsWith(CODEX_ROLLOUT_FILE_SUFFIX)
              )
                continue;
              const candidate = path.join(directory, filename);
              try {
                // Codex 0.16x embeds base_instructions in session_meta, so
                // this line is tens of kilobytes; read the whole line.
                const raw = await readFirstJsonlRecord(candidate);
                if (
                  !raw ||
                  typeof raw !== "object" ||
                  !("type" in raw) ||
                  raw.type !== CODEX_EVENT_TYPES.SESSION_META ||
                  !("payload" in raw)
                )
                  continue;
                const meta = raw.payload;
                if (!meta || typeof meta !== "object") continue;
                const sourceInfo = "source" in meta ? meta.source : undefined;
                const subagent =
                  sourceInfo &&
                  typeof sourceInfo === "object" &&
                  "subagent" in sourceInfo
                    ? sourceInfo.subagent
                    : undefined;
                const threadSpawn =
                  subagent &&
                  typeof subagent === "object" &&
                  "thread_spawn" in subagent
                    ? subagent.thread_spawn
                    : undefined;
                if (
                  "parent_thread_id" in meta &&
                  meta.parent_thread_id === parentThreadId &&
                  "agent_path" in meta &&
                  meta.agent_path === agentPath
                ) {
                  childPath = candidate;
                  if ("model" in meta && typeof meta.model === "string")
                    childModel = meta.model;
                  if (
                    threadSpawn &&
                    typeof threadSpawn === "object" &&
                    "agent_nickname" in threadSpawn &&
                    typeof threadSpawn.agent_nickname === "string"
                  )
                    childNickname = threadSpawn.agent_nickname;
                  const spawnEvent =
                    this.pendingSubagentSpawns.get(parentToolCallId);
                  const data = spawnEvent?.data;
                  if (data && "subagentSpawn" in data && data.subagentSpawn)
                    data.subagentSpawn.children = [
                      { agentId: taskName, label: childNickname },
                    ];
                  break;
                }
              } catch {
                // Candidate may be incomplete or malformed; try the next first line.
              }
            }
          } catch {
            return { records: [], nextOffset: fromOffset };
          }
        }
        if (!childPath) return { records: [], nextOffset: fromOffset };
        const result = await readIncrementalJsonl(
          childPath,
          fromOffset,
          isCodexProviderEvent
        );
        const records: CodexProviderEvent[] = [];
        for (const record of result.records) {
          if (!replaySkipped) {
            if (
              record.type !== CODEX_EVENT_TYPES.EVENT_MSG ||
              record.payload?.type !== CODEX_PAYLOAD_TYPES.TASK_STARTED ||
              !record.payload.turn_attribution?.initiating_agent_path
            )
              continue;
            replaySkipped = true;
          }
          records.push(record);
        }
        return { ...result, records };
      },
      map: (record) => {
        const events = this.mapStreamRecord(record, childStream);
        for (const event of events)
          event.subagent = { parentToolCallId, agentId: taskName };
        return events;
      },
      usage: (record) => {
        if (
          record.type !== CODEX_EVENT_TYPES.EVENT_MSG ||
          record.payload?.type !== CODEX_PAYLOAD_TYPES.TOKEN_COUNT
        )
          return undefined;
        const payload = record.payload;
        const info = payload.info;
        const total = info?.total_token_usage;
        const model =
          typeof info?.model === "string"
            ? info.model
            : (childModel ?? this.sessionMeta?.model);
        if (!model || !total) return undefined;
        const next = {
          inputTokens: total.input_tokens ?? 0,
          outputTokens: total.output_tokens ?? 0,
          cacheReadInputTokens: total.cached_input_tokens ?? 0,
          reasoningOutputTokens: total.reasoning_output_tokens ?? 0,
        };
        const previous = cumulativeUsage;
        cumulativeUsage = next;
        usageRecordNumber += 1;
        return {
          recordId: `${taskName}:token-count:${usageRecordNumber}`,
          model,
          inputTokens: Math.max(
            0,
            next.inputTokens - (previous?.inputTokens ?? 0)
          ),
          outputTokens: Math.max(
            0,
            next.outputTokens - (previous?.outputTokens ?? 0)
          ),
          cacheReadInputTokens: Math.max(
            0,
            next.cacheReadInputTokens - (previous?.cacheReadInputTokens ?? 0)
          ),
          reasoningOutputTokens: Math.max(
            0,
            next.reasoningOutputTokens - (previous?.reasoningOutputTokens ?? 0)
          ),
        };
      },
      isComplete: (record) =>
        record.type === CODEX_EVENT_TYPES.EVENT_MSG &&
        record.payload?.type === CODEX_PAYLOAD_TYPES.TASK_COMPLETE,
    };
    this.registeredSubagentTasks.add(registrationKey);
    this.subagentFollower.register(source);
  }

  /**
   * The built-in web tool's `response_item`. Newer Codex also writes the same
   * call as an `item_completed` `WebSearch` item; only this record is read, so
   * each call becomes one row in every Codex version.
   */
  private mapWebSearchCall(
    e: CodexProviderEvent,
    timestamp: number
  ): CliEvent | undefined {
    return e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.WEB_SEARCH_CALL
      ? CodexToolBuilder.buildWebSearchCallEvent(e.payload, timestamp)
      : undefined;
  }

  /** Map one log event to CliEvents, before reasoning grouping. */
  private mapStreamingEvent(
    e: CodexProviderEvent,
    pendingCalls: Map<string, CodexTrackedToolCall>
  ): CliEvent[] {
    const timestamp = e.timestamp
      ? new Date(e.timestamp).getTime()
      : Date.now();
    const results: CliEvent[] = [];

    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.AGENT_MESSAGE &&
      e.payload?.author &&
      typeof e.payload.author === "string" &&
      typeof e.payload.content === "string" &&
      e.payload.content.includes(CODEX_AGENT_MESSAGE_MARKERS.FINAL_ANSWER)
    ) {
      const answerAuthor = e.payload.author;
      const answerContent = e.payload.content;
      const agentPath = [...this.subagentPathByTask.values()].find(
        (candidate) => candidate === answerAuthor
      );
      const parentToolCallId = [...this.pendingSubagentSpawns.entries()].find(
        ([callId, spawn]) => {
          const data = spawn.data;
          return (
            agentPath ===
              this.parseAgentPath(
                data && "subagentSpawn" in data
                  ? (data.subagentSpawn?.description ?? "")
                  : ""
              ) &&
            callId &&
            data &&
            "subagentSpawn" in data &&
            data.subagentSpawn?.description
          );
        }
      )?.[0];
      const spawn = parentToolCallId
        ? this.pendingSubagentSpawns.get(parentToolCallId)
        : undefined;
      if (
        spawn?.data &&
        "subagentSpawn" in spawn.data &&
        spawn.data.subagentSpawn
      ) {
        spawn.data.subagentSpawn.state = SUBAGENT_SPAWN_STATES.COMPLETED;
        const payloadStart = answerContent.indexOf("Payload:");
        spawn.data.result = {
          success: true,
          output:
            payloadStart >= 0
              ? answerContent.slice(payloadStart + "Payload:".length).trim()
              : answerContent,
        };
        results.push({ ...spawn, timestamp });
        return results;
      }
    }

    if (
      e.type === CODEX_EVENT_TYPES.EVENT_MSG &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.ITEM_COMPLETED &&
      e.payload.item?.type === CODEX_ITEM_TYPES.MCP_TOOL_CALL
    ) {
      const item = e.payload.item;
      const server = item.server;
      const tool = item.tool;
      const parameters = item.arguments;
      const alreadyParsed = [...pendingCalls.values()].some(
        ({ initiatedEvents }) =>
          (initiatedEvents ?? []).some((initiated) => {
            if (initiated.type !== CLI_EVENT_TYPES.MCP_TOOL_CALL) {
              return false;
            }
            const data = initiated.data as McpToolCallData;
            return (
              data.server === server &&
              data.tool === tool &&
              JSON.stringify(data.parameters ?? {}) ===
                JSON.stringify(parameters)
            );
          })
      );
      if (
        !alreadyParsed &&
        typeof server === "string" &&
        typeof tool === "string" &&
        parameters &&
        typeof parameters === "object" &&
        !Array.isArray(parameters)
      ) {
        const result = item.result as
          | { content?: Array<{ text?: unknown }>; isError?: boolean }
          | undefined;
        const output = result?.content
          ?.map((part) => part.text)
          .filter((part): part is string => typeof part === "string")
          .join("\n");
        results.push({
          type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
          timestamp,
          data: {
            server,
            tool,
            toolCallId: typeof item.id === "string" ? item.id : undefined,
            parameters: parameters as Record<string, unknown>,
            result: { success: !result?.isError, output: output ?? "" },
          } as McpToolCallData,
        });
      }
      return results;
    }

    // event_msg:patch_apply_end - Correct apply_patch diff line numbers in place
    // on the pending (streaming) tool call so the COMPLETED event renders the
    // diff at the right file offset. Emits no event of its own.
    if (
      e.type === CODEX_EVENT_TYPES.EVENT_MSG &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.PATCH_APPLY_END
    ) {
      this.applyPatchApplyEndPositions(e.payload, pendingCalls);
      return results;
    }

    const webSearch = this.mapWebSearchCall(e, timestamp);
    if (webSearch) {
      results.push(webSearch);
      return results;
    }

    // event_msg:agent_message is a duplicate of response_item:role=assistant:output_text.
    // Skipped here; text is captured below when response_item arrives.

    // response_item with role="assistant" content array
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.role === CODEX_MESSAGE_ROLES.ASSISTANT
    ) {
      const content = e.payload.content;
      if (Array.isArray(content)) {
        for (const item of content) {
          if (
            (item.type === CODEX_CONTENT_BLOCK_TYPES.INPUT_TEXT ||
              item.type === CODEX_CONTENT_BLOCK_TYPES.OUTPUT_TEXT) &&
            item.text
          ) {
            results.push({
              type: CLI_EVENT_TYPES.TEXT,
              timestamp,
              data: { text: item.text } as TextData,
            });
          }

          if (item.type === CODEX_CONTENT_BLOCK_TYPES.TOOL_USE) {
            const toolName = item.name?.toLowerCase() || "";
            const params = (item.input || {}) as Record<string, unknown>;
            const callId = item.id as string | undefined;
            const toolEvents = CodexToolBuilder.buildLogToolInitiatedEvents(
              toolName,
              params,
              callId,
              timestamp
            );
            if (
              callId &&
              toolEvents.length > 0 &&
              toolEvents.every((toolEvent) =>
                CodexToolBuilder.needsCompletionTracking(toolEvent.type)
              )
            ) {
              pendingCalls.set(callId, {
                type: toolEvents[0].type,
                toolName,
                initiatedEvents: toolEvents,
              });
            }
            results.push(...toolEvents);
          }

          if (item.type === CODEX_CONTENT_BLOCK_TYPES.THINKING && item.text) {
            results.push({
              type: CLI_EVENT_TYPES.THINKING,
              timestamp,
              data: { text: item.text, label: "Thinking" } as ThinkingBlock,
            });
          }
        }
      }
      return results;
    }

    // response_item:todo_list - Codex's structured plan item
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.TODO_LIST
    ) {
      results.push(...this.buildTodoListEvents(e.payload.items, timestamp));
      return results;
    }

    // response_item:reasoning → THINKING
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.REASONING
    ) {
      const reasoning = buildCodexReasoningBlock(e.payload);
      if (reasoning) {
        results.push({
          type: CLI_EVENT_TYPES.THINKING,
          timestamp,
          data: reasoning,
        });
      }
      return results;
    }

    // response_item:function_call → INITIATED
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.FUNCTION_CALL
    ) {
      let params: Record<string, unknown> =
        e.payload.arguments || e.payload.input || {};
      if (typeof params === "string") {
        try {
          params = JSON.parse(params);
        } catch {
          params = { raw: params };
        }
      }
      const functionName = e.payload.name?.toLowerCase() || "";
      const callId = (e.payload.call_id ?? e.payload.id) as string | undefined;
      if (
        functionName === CODEX_TOOL_NAMES.SPAWN_AGENT &&
        e.payload.namespace === CODEX_COLLABORATION_NAMESPACES.COLLABORATION
      ) {
        const spawnEvent = this.buildSubagentSpawnEvent(
          params,
          callId,
          timestamp
        );
        if (callId) this.pendingSubagentSpawns.set(callId, spawnEvent);
        results.push(spawnEvent);
        return results;
      }
      const toolEvents = CodexToolBuilder.buildLogToolInitiatedEvents(
        functionName,
        params,
        callId,
        timestamp
      );
      if (
        callId &&
        toolEvents.length > 0 &&
        toolEvents.every((toolEvent) =>
          CodexToolBuilder.needsCompletionTracking(toolEvent.type)
        )
      ) {
        pendingCalls.set(callId, {
          type: toolEvents[0].type,
          toolName: functionName,
          initiatedEvents: toolEvents,
        });
      }
      results.push(...toolEvents);
      return results;
    }

    // response_item:function_call_output → TOOL_RESULT COMPLETED
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.FUNCTION_CALL_OUTPUT
    ) {
      const callId = e.payload.call_id as string | undefined;
      const taskName = this.parseTaskName(e.payload.output);
      if (callId && taskName) this.registerCodexSubagent(callId, taskName);
      const toolInfo = callId ? pendingCalls.get(callId) : undefined;
      const isBash = toolInfo?.type === CLI_EVENT_TYPES.BASH_COMMAND;
      results.push(
        CodexToolBuilder.buildFunctionCallOutputCompletedEvent(
          isBash,
          e.payload.output || "",
          callId,
          timestamp,
          toolInfo?.initiatedEvents?.[0]
        )
      );
      if (callId) {
        pendingCalls.delete(callId);
      }
      return results;
    }

    // response_item:custom_tool_call → INITIATED
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.CUSTOM_TOOL_CALL
    ) {
      const toolName = e.payload.name?.toLowerCase() || "";
      const input = e.payload.input;
      const callId = e.payload.call_id as string | undefined;
      const toolEvents = this.buildCustomToolCallInitiatedEvents(
        toolName,
        input,
        callId,
        timestamp
      );
      if (
        callId &&
        toolEvents.length > 0 &&
        toolEvents.every((toolEvent) =>
          CodexToolBuilder.needsCompletionTracking(toolEvent.type)
        )
      ) {
        pendingCalls.set(callId, {
          type: toolEvents[0].type,
          toolName,
          initiatedEvents: toolEvents,
        });
      }
      results.push(...toolEvents);
      return results;
    }

    // response_item:custom_tool_call_output → TOOL_RESULT COMPLETED
    if (
      e.type === CODEX_EVENT_TYPES.RESPONSE_ITEM &&
      e.payload?.type === CODEX_PAYLOAD_TYPES.CUSTOM_TOOL_CALL_OUTPUT
    ) {
      const callId = e.payload.call_id as string | undefined;
      const toolInfo = callId ? pendingCalls.get(callId) : undefined;
      const { outputText, exitCode } = this.parseCustomToolCallOutput(
        e.payload.output
      );
      const success = exitCode === 0 || exitCode === undefined;
      if (toolInfo) {
        results.push(
          ...CodexToolBuilder.buildCustomToolCallCompletedEvents(
            toolInfo,
            exitCode,
            success,
            outputText,
            callId,
            timestamp,
            toolInfo.initiatedEvents
          )
        );
        pendingCalls.delete(callId!);
      } else {
        results.push({
          type: CLI_EVENT_TYPES.TOOL_RESULT,
          timestamp,
          data: {
            toolCallId: callId,
            result: { success, output: outputText },
          } as ToolResultData,
        });
      }
      return results;
    }

    // compacted → context window compaction event (streaming path)
    if (e.type === CODEX_EVENT_TYPES.COMPACTED) {
      results.push({
        type: CLI_EVENT_TYPES.COMPACTION,
        timestamp,
        data: {
          trigger: COMPACTION_TRIGGERS.AUTO,
        } as CompactionData,
      });
      return results;
    }

    return results;
  }

  /**
   * Format Codex metadata into statistics string
   *
   * @param metadata - Metadata from extractResponse() (sessionId, model, usage)
   * @returns Formatted statistics string
   *
   * @example
   * ```typescript
   * const metadata = {
   *   sessionId: "thread_abc123",
   *   model: "gpt-5.1-codex",
   *   usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 }
   * };
   * const stats = parser.formatStatistics(metadata);
   * // "Session: thread_abc | Model: gpt-5.1-codex | Tokens: 100 in / 50 out"
   * ```
   */
  formatStatistics(metadata: BaseCliEvent): string {
    return this.buildCommonStatisticsParts(metadata, 12).join(" | ");
  }

  /**
   * Build INITIATED events for a Codex `custom_tool_call`, handling both the
   * legacy discrete-tool format and the newer `exec` wrapper (gpt-5.x), where
   * `input` is a JavaScript snippet. Shared by the full-response and streaming
   * parse paths so the unwrapping logic is single-sourced.
   */
  private buildCustomToolCallInitiatedEvents(
    toolName: string,
    input: unknown,
    callId: string | undefined,
    timestamp: number
  ): CliEvent[] {
    if (
      toolName === CODEX_TOOL_NAMES.TODO_LIST ||
      toolName === CODEX_TOOL_NAMES.UPDATE_PLAN
    ) {
      const parsed = this.parseTodoListInput(input);
      return this.buildTodoListEvents(parsed, timestamp);
    }

    // Newer Codex models wrap every action in an `exec` tool whose input is a
    // JavaScript snippet driving sandbox helpers (shell_command / apply_patch).
    if (toolName === CODEX_TOOL_NAMES.EXEC && typeof input === "string") {
      return CodexToolBuilder.buildExecInitiatedEvents(
        input,
        callId,
        timestamp
      );
    }

    // Legacy format: input is a plain value or a JSON string of tool arguments.
    let params: Record<string, unknown> =
      typeof input === "string"
        ? { input }
        : (input as Record<string, unknown>) || {};
    if (typeof input === "string") {
      try {
        params = JSON.parse(input) as Record<string, unknown>;
      } catch {
        params = { input };
      }
    }

    return CodexToolBuilder.buildLogToolInitiatedEvents(
      toolName,
      params,
      callId,
      timestamp
    );
  }

  /** Normalize the structured plan shapes used by Codex log versions. */
  private parseTodoListInput(input: unknown): unknown {
    if (typeof input !== "string") {
      return input;
    }
    try {
      return JSON.parse(input);
    } catch {
      return undefined;
    }
  }

  /** Build the same compact todo-list text used by the former stdout parser. */
  private buildTodoListEvents(items: unknown, timestamp: number): CliEvent[] {
    const list = Array.isArray(items)
      ? items
      : items && typeof items === "object"
        ? (items as { items?: unknown[] }).items
        : undefined;
    if (!Array.isArray(list)) {
      return [];
    }

    const todoText = list
      .map((item, index) => {
        const todo = item as { text?: unknown; completed?: unknown };
        return `${index + 1}. [${todo.completed ? "x" : " "}] ${String(todo.text ?? "")}`;
      })
      .join("\n");
    return [
      {
        type: CLI_EVENT_TYPES.TEXT,
        timestamp,
        data: { text: `Todo List:\n${todoText}` } as TextData,
      },
    ];
  }

  /**
   * Normalize a Codex `custom_tool_call_output` payload into display text and an
   * exit code. Handles all observed output shapes:
   * - Legacy: a JSON string with `output` / `metadata.exit_code`.
   * - gpt-5.x `exec` wrapper, `text(r.output)`: an array of `{type, text}` parts
   *   whose text carries a `Exit code: N` line and an `Output:\n<content>` body
   *   that is already the command's raw stdout.
   * - gpt-5.x `exec` wrapper, `text(JSON.stringify(r))`: the same
   *   `Output:\n<content>` body, but `<content>` is itself a JSON object
   *   (`{chunk_id, session_id, exit_code?, output}`) from the sandbox's
   *   `exec_command`/`write_stdin` helpers — unwrap it one level further so the
   *   displayed text is the real command output, not the whole metadata blob.
   */
  private parseCustomToolCallOutput(output: unknown): {
    outputText: string;
    exitCode: number | undefined;
  } {
    const raw = CodexToolBuilder.flattenCustomToolOutput(output);
    let outputText = raw;
    let exitCode: number | undefined;

    try {
      const parsed = JSON.parse(raw) as Record<string, any>;
      outputText = (parsed.output as string) ?? raw;
      exitCode = parsed.metadata?.exit_code as number | undefined;
    } catch {
      // Newer format: extract exit code and strip the Codex shell wrapper so the
      // displayed output is just the command's actual stdout.
      const exitMatch = raw.match(/Exit code:\s*(\d+)/);
      if (exitMatch) {
        exitCode = parseInt(exitMatch[1], 10);
      }
      const outIdx = raw.lastIndexOf("Output:\n");
      if (outIdx >= 0) {
        outputText = raw.slice(outIdx + "Output:\n".length);
      }

      // The sandbox's exec_command/write_stdin helpers return a result object;
      // when the model forwards it via JSON.stringify(r) instead of r.output,
      // that object shows up here as JSON text instead of plain stdout — unwrap
      // it so the user sees the command's actual output.
      try {
        const inner = JSON.parse(outputText) as Record<string, any>;
        if (typeof inner.output === "string") {
          outputText = inner.output;
          exitCode = (inner.exit_code as number | undefined) ?? exitCode;
        }
      } catch {
        // Not a JSON-wrapped result — outputText is already the raw stdout.
      }
    }

    return { outputText, exitCode };
  }

  /**
   * Rewrite tracked apply_patch FILE_EDIT hunks with correct line numbers from
   * a Codex `patch_apply_end` event.
   *
   * Codex's `apply_patch` tool payload encodes hunks with bare `@@` markers (no
   * line numbers), so {@link ApplyPatchParser} can only assign positions starting
   * at line 1 — making every Codex diff render at the top of the file. The
   * `patch_apply_end` event reports a real unified diff per changed file
   * (`@@ -482,2 +482,9 @@`) with accurate offsets.
   *
   * The INITIATED FILE_EDIT events are stored by reference in the tracking map
   * (and already pushed to the output list), and the COMPLETED event copies its
   * structuredPatch from them, so mutating `structuredPatch` here corrects both
   * the INITIATED and COMPLETED renders.
   *
   * @param payload     - The `patch_apply_end` payload (has `call_id` and `changes`)
   * @param trackingMap - Active tool-call map (toolCallMap or a stream's pendingCalls)
   */
  private applyPatchApplyEndPositions(
    payload: Record<string, any>,
    trackingMap: Map<string, CodexTrackedToolCall>
  ): void {
    const changes = payload.changes as
      Record<string, { unified_diff?: string; content?: string }> | undefined;
    if (!changes) {
      return;
    }

    // Index corrected bodies by normalized path so file-path case and separator
    // differences between the patch header and patch_apply_end don't break matching.
    const correctedByPath = new Map<
      string,
      { hunks?: UnifiedDiffHunk[]; content?: string }
    >();
    for (const [changePath, change] of Object.entries(changes)) {
      const hunks =
        typeof change?.unified_diff === "string"
          ? CliParseUtils.parseUnifiedDiff(change.unified_diff)
          : undefined;
      const content =
        typeof change?.content === "string" ? change.content : undefined;
      if (hunks?.length || content !== undefined) {
        correctedByPath.set(CodexLogParser.normalizePath(changePath), {
          hunks,
          content,
        });
      }
    }
    if (correctedByPath.size === 0) {
      return;
    }

    // Correlate to the originating apply_patch call. Older Codex builds reuse the
    // tool's call_id here; newer builds (gpt-5.x exec) emit a separate
    // `exec-<uuid>` call_id that does NOT match the tool call. When the direct
    // lookup fails, fall back to matching every tracked FILE_EDIT call by path —
    // the `changes` keys are file paths, so this stays correct regardless of id.
    const callId = payload.call_id as string | undefined;
    const direct = callId ? trackingMap.get(callId) : undefined;
    const targets =
      direct &&
      CodexToolBuilder.needsCompletionTracking(direct.type) &&
      direct.initiatedEvents
        ? [direct]
        : [...trackingMap.values()].filter(
            (info) =>
              CodexToolBuilder.needsCompletionTracking(info.type) &&
              info.initiatedEvents
          );

    for (const toolInfo of targets) {
      for (const initiatedEvent of toolInfo.initiatedEvents!) {
        const data = initiatedEvent.data as
          FileEditData | FileWriteData | undefined;
        if (!data?.path) {
          continue;
        }
        const corrected = correctedByPath.get(
          CodexLogParser.normalizePath(data.path)
        );
        if (!corrected) {
          continue;
        }
        if (initiatedEvent.type === CLI_EVENT_TYPES.FILE_EDIT) {
          if (corrected.hunks?.length) {
            (data as FileEditData).structuredPatch = corrected.hunks;
          }
        } else if (
          initiatedEvent.type === CLI_EVENT_TYPES.FILE_WRITE &&
          corrected.content !== undefined
        ) {
          (data as FileWriteData).content = corrected.content;
        }
      }
    }
  }

  /** Normalize log paths for matching patch bodies to initiated file events. */
  private static normalizePath(filePath: string): string {
    return filePath.replace(/\\/g, "/").toLowerCase();
  }

  /**
   * Find session file recursively by session ID
   *
   * Searches base sessions directory recursively for rollout-*-<sessionId>.jsonl file.
   * Handles date-based directory structure (YYYY/MM/DD) without requiring specific date.
   *
   * @param basePath - Base sessions directory (~/.codex/sessions)
   * @param sessionId - Session ID to search for
   * @returns Absolute path to log file, or null if not found
   *
   * @remarks
   * **Search Strategy:**
   * - Recursively traverses all subdirectories
   * - Matches files ending with `-${sessionId}.jsonl`
   * - Returns first match found (should be unique)
   *
   * **Use Case:**
   * Fast path for session resume when we know the session ID.
   * Avoids needing to know or check if date directory exists.
   */
  private findSessionFileRecursive(
    basePath: string,
    sessionId: string
  ): string | null {
    try {
      if (!fs.existsSync(basePath)) {
        return null;
      }

      const searchDir = (dir: string): string | null => {
        try {
          const entries = fs.readdirSync(dir, { withFileTypes: true });

          for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);

            if (entry.isDirectory()) {
              // Recurse into subdirectories
              const found = searchDir(fullPath);
              if (found) {
                return found;
              }
            } else if (
              entry.isFile() &&
              entry.name.endsWith(`-${sessionId}.jsonl`)
            ) {
              // Found matching file
              return fullPath;
            }
          }

          return null;
        } catch (error) {
          // Skip directories we can't read
          return null;
        }
      };

      return searchDir(basePath);
    } catch (error) {
      Log.trace(`[CodexLogParser] Error searching for session file: ${error}`);
      return null;
    }
  }
}
