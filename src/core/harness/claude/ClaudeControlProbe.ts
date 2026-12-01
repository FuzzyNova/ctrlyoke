import { resolveCliCommand } from "../shared/CliLauncherResolver";
import {
  defaultStdioProbeSpawn,
  runStdioProbe,
  StdioProbeTimeoutError,
  type StdioProbeSession,
  type StdioProbeSpawn,
} from "../shared/StdioProbe";

/**
 * Claude Code has no `models` or `context` command, but the stream-json
 * control protocol the Agent SDK speaks answers control requests with no user
 * message sent: no turn, no tokens, and nothing to persist.
 */
const CLAUDE_STREAM_JSON_ARGS = [
  "-p",
  "--input-format",
  "stream-json",
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--strict-mcp-config",
];

/**
 * Skips the user's hooks, plugins and MCP servers while keeping auth and
 * model settings. Newer than ctrlyoke's minimum Claude Code, so an older CLI
 * that rejects it is asked again without it.
 */
const CLAUDE_SAFE_MODE_ARG = "--safe-mode";

const CLAUDE_MODEL_ARG = "--model";

export interface ClaudeControlProbeOptions {
  spawnProcess?: StdioProbeSpawn;
  resolveCommand?: typeof resolveCliCommand;
  timeoutMs: number;
  /** Passed as `--model`, for answers that depend on the session's model. */
  model?: string;
  signal?: AbortSignal;
}

/**
 * Run `body` against a short-lived, read-only `claude` control-protocol
 * session. Rejects when Claude Code is missing or times out; callers fall back
 * to a static answer.
 */
export async function runClaudeControlProbe<T>(
  options: ClaudeControlProbeOptions,
  body: (session: StdioProbeSession) => Promise<T>
): Promise<T> {
  const baseArgs = options.model
    ? [...CLAUDE_STREAM_JSON_ARGS, CLAUDE_MODEL_ARG, options.model]
    : CLAUDE_STREAM_JSON_ARGS;
  const run = (args: string[]) =>
    runStdioProbe(
      {
        label: "Claude Code",
        commandName: "claude",
        args,
        timeoutMs: options.timeoutMs,
        spawnProcess: options.spawnProcess ?? defaultStdioProbeSpawn,
        resolveCommand: options.resolveCommand ?? resolveCliCommand,
        signal: options.signal,
      },
      body
    );

  try {
    return await run([...baseArgs, CLAUDE_SAFE_MODE_ARG]);
  } catch (error) {
    if (options.signal?.aborted || error instanceof StdioProbeTimeoutError) {
      throw error;
    }
    // Most likely a Claude Code too old to know --safe-mode.
    return run(baseArgs);
  }
}
