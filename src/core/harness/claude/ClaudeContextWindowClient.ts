import { isRecord } from "../../../utils/JsonTypeGuards";
import type { resolveCliCommand } from "../shared/CliLauncherResolver";
import type { StdioProbeSpawn } from "../shared/StdioProbe";
import { runClaudeControlProbe } from "./ClaudeControlProbe";
import { CLAUDE_CONTROL } from "./ClaudeProtocolConstants";

const CLAUDE_CONTEXT_WINDOW_TIMEOUT_MS = 10_000;

const CLAUDE_CONTEXT_USAGE_REQUEST_ID = "ctrlyoke-context-window";

export interface ClaudeContextWindowClientOptions {
  spawnProcess?: StdioProbeSpawn;
  resolveCommand?: typeof resolveCliCommand;
  timeoutMs?: number;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;
}

/**
 * Pull the model's context window out of a stream-json line if it is the
 * reply to our `get_context_usage` request. Returns `undefined` for every
 * other line and throws when Claude reports the request failed.
 *
 * Claude reports both `rawMaxTokens` and `maxTokens` (equal on every model
 * probed on Claude Code 2.1.333: 1M for haiku/sonnet, 200k for Haiku 4.5).
 * The raw figure is read first as the model's own window.
 */
export function selectClaudeContextUsageWindow(
  message: unknown
): number | undefined {
  if (!isRecord(message) || message.type !== CLAUDE_CONTROL.RESPONSE_TYPE) {
    return undefined;
  }
  const response = isRecord(message.response) ? message.response : undefined;
  if (response?.request_id !== CLAUDE_CONTEXT_USAGE_REQUEST_ID) {
    return undefined;
  }
  if (response.subtype === CLAUDE_CONTROL.ERROR_SUBTYPE) {
    throw new Error("Claude Code rejected the get_context_usage request");
  }
  const payload = isRecord(response.response) ? response.response : undefined;
  const size =
    positiveInteger(payload?.rawMaxTokens) ??
    positiveInteger(payload?.maxTokens);
  if (size === undefined) {
    throw new Error("Claude Code returned no context window");
  }
  return size;
}

/**
 * Short-lived, read-only client that asks Claude Code how large a model's
 * context window is. The question is a control request to a session started
 * with `--model`: no turn runs and no tokens are spent.
 */
export class ClaudeContextWindowClient {
  private readonly spawnProcess: StdioProbeSpawn | undefined;
  private readonly resolveCommand: typeof resolveCliCommand | undefined;
  private readonly timeoutMs: number;

  constructor(options: ClaudeContextWindowClientOptions = {}) {
    this.spawnProcess = options.spawnProcess;
    this.resolveCommand = options.resolveCommand;
    this.timeoutMs = options.timeoutMs ?? CLAUDE_CONTEXT_WINDOW_TIMEOUT_MS;
  }

  /**
   * `model` is whatever `claude --model` takes: an alias or a pinned ID.
   * Rejects when Claude Code is missing, times out or does not know the
   * model; callers fall back to a static estimate.
   */
  async getContextWindow(model: string, signal?: AbortSignal): Promise<number> {
    return runClaudeControlProbe(
      {
        spawnProcess: this.spawnProcess,
        resolveCommand: this.resolveCommand,
        timeoutMs: this.timeoutMs,
        model,
        signal,
      },
      (session) => {
        const reply = session.awaitMessage(selectClaudeContextUsageWindow);
        session.send({
          type: CLAUDE_CONTROL.REQUEST_TYPE,
          request_id: CLAUDE_CONTEXT_USAGE_REQUEST_ID,
          request: { subtype: CLAUDE_CONTROL.GET_CONTEXT_USAGE_SUBTYPE },
        });
        return reply;
      }
    );
  }
}
