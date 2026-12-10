import { CLI_EVENT_TYPES, MCP_SERVER_IDS } from "../types/DashboardConstants";
import type {
  CliEvent,
  McpToolCallData,
  ToolResultData,
} from "../types/CliOutputTypes";

/**
 * How a refused ctrlyoke MCP mutation (`append_step`, `edit_step`,
 * `remove_step`, `reorder_steps`) is recognized by the host that runs the
 * calling step.
 *
 * The MCP server process is not allowed to write the run's timeline (the
 * executing host is its single writer), so the refusal text itself is the
 * channel: the server starts every such refusal with this prefix, and the host
 * finds it in the step's tool results. Node-only on purpose, so `mcp-server.ts`
 * can import it.
 */
export const MCP_MUTATION_REFUSAL_PREFIX = "[ctrlyoke refused] ";

/** A refusal found in a tool result. */
export interface McpMutationRefusal {
  /** The refused tool, e.g. `append_step`. */
  tool: string;
  /** Why it was refused, as the server worded it. */
  reason: string;
}

/** Build the refusal text a mutation tool returns to the run's own harness. */
export function buildMcpMutationRefusalMessage(
  tool: string,
  reason: string
): string {
  return `${MCP_MUTATION_REFUSAL_PREFIX}${tool}: ${reason}`;
}

/**
 * What a harness may put before the server's text when it reports a tool
 * error: a short plain-text label such as `Error: MCP tool error: `. Anything
 * else in front of the prefix (JSON, a numbered file line, log output) means
 * the text merely quotes an old refusal, as a shell or file-read result can.
 */
const REFUSAL_WRAPPER = /^[A-Za-z0-9 _:.()-]{0,80}$/;

/** The refusal in `text`, if it carries one; a harness may wrap the server's text. */
export function parseMcpMutationRefusal(
  text: string | undefined
): McpMutationRefusal | undefined {
  if (!text) return undefined;
  const start = text.indexOf(MCP_MUTATION_REFUSAL_PREFIX);
  if (start < 0) return undefined;
  if (!REFUSAL_WRAPPER.test(text.slice(0, start).trimStart())) return undefined;
  const body = text.slice(start + MCP_MUTATION_REFUSAL_PREFIX.length);
  const separator = body.indexOf(": ");
  if (separator <= 0) return undefined;
  const tool = body.slice(0, separator);
  if (!/^[a-z_]+$/.test(tool)) return undefined;
  const reason = body.slice(separator + 2).trim();
  return { tool, reason };
}

function resultText(
  result: { output?: string; error?: string } | undefined
): string | undefined {
  return result?.error ?? result?.output;
}

/**
 * Refusals in a batch of streamed events: ctrlyoke MCP calls that carry their
 * result, and standalone tool results (harnesses report either shape). `key`
 * identifies the call so a call seen again with its result is counted once.
 */
export function findMcpMutationRefusals(
  events: readonly CliEvent[]
): Array<McpMutationRefusal & { key: string }> {
  const found: Array<McpMutationRefusal & { key: string }> = [];
  for (const event of events) {
    let text: string | undefined;
    let key: string | undefined;
    if (event.type === CLI_EVENT_TYPES.MCP_TOOL_CALL) {
      const data = event.data as McpToolCallData;
      if (data.server !== MCP_SERVER_IDS.CTRLYOKE) continue;
      text = resultText(data.result);
      key = data.toolCallId;
    } else if (event.type === CLI_EVENT_TYPES.TOOL_RESULT) {
      const data = event.data as ToolResultData;
      text = resultText(data.result);
      key = data.toolCallId;
    }
    const refusal = parseMcpMutationRefusal(text);
    if (!refusal) continue;
    found.push({ ...refusal, key: key ?? `${refusal.tool}|${refusal.reason}` });
  }
  return found;
}
