import * as assert from "assert";
import { suite, test } from "mocha";
import {
  MCP_MUTATION_REFUSAL_PREFIX,
  buildMcpMutationRefusalMessage,
  findMcpMutationRefusals,
  parseMcpMutationRefusal,
} from "../../utils/McpMutationRefusal";
import {
  CLI_EVENT_TYPES,
  MCP_SERVER_IDS,
} from "../../types/DashboardConstants";
import type { CliEvent } from "../../types/CliOutputTypes";

const REFUSAL = buildMcpMutationRefusalMessage(
  "append_step",
  "the attached ctrlyoke workflow run is no longer executing (state: stopped), so nothing was changed."
);

function mcpCall(
  server: string,
  error: string | undefined,
  toolCallId = "call-1"
): CliEvent {
  return {
    type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
    data: {
      server,
      tool: "append_step",
      toolCallId,
      result: error === undefined ? undefined : { success: false, error },
    },
  };
}

suite("McpMutationRefusal", () => {
  test("round-trips the tool and reason through the prefixed message", () => {
    assert.ok(REFUSAL.startsWith(MCP_MUTATION_REFUSAL_PREFIX));
    assert.deepStrictEqual(parseMcpMutationRefusal(REFUSAL), {
      tool: "append_step",
      reason:
        "the attached ctrlyoke workflow run is no longer executing (state: stopped), so nothing was changed.",
    });
  });

  test("finds the prefix when a harness wraps the server's text", () => {
    const wrapped = `Error: MCP tool error: ${REFUSAL}`;
    assert.strictEqual(parseMcpMutationRefusal(wrapped)?.tool, "append_step");
  });

  test("ignores a tool result that only quotes an earlier refusal", () => {
    // A shell or file read of a timeline or log that contains a refusal.
    const jsonLine = JSON.stringify({ result: { error: REFUSAL } });
    assert.strictEqual(parseMcpMutationRefusal(jsonLine), undefined);
    assert.strictEqual(
      parseMcpMutationRefusal(`     12\u2192${REFUSAL}`),
      undefined
    );
    assert.strictEqual(
      parseMcpMutationRefusal(`first line\n${REFUSAL}`),
      undefined
    );
  });

  test("ignores ordinary errors and missing text", () => {
    assert.strictEqual(parseMcpMutationRefusal(undefined), undefined);
    assert.strictEqual(
      parseMcpMutationRefusal("append_step: index out of range"),
      undefined
    );
  });

  test("finds refusals in ctrlyoke MCP calls and standalone tool results only", () => {
    const events: CliEvent[] = [
      mcpCall(MCP_SERVER_IDS.CTRLYOKE, REFUSAL),
      // Another server that happens to quote the text is not ours.
      mcpCall("someone-else", REFUSAL, "call-2"),
      mcpCall(MCP_SERVER_IDS.CTRLYOKE, undefined, "call-3"),
      {
        type: CLI_EVENT_TYPES.TOOL_RESULT,
        data: {
          toolCallId: "call-4",
          result: { success: false, error: REFUSAL },
        },
      },
    ];
    const found = findMcpMutationRefusals(events);
    assert.deepStrictEqual(
      found.map((refusal) => refusal.key),
      ["call-1", "call-4"]
    );
    assert.ok(found.every((refusal) => refusal.tool === "append_step"));
  });
});
