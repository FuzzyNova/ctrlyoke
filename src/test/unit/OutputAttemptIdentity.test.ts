import * as assert from "assert";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
} from "../../types/DashboardConstants";
import type { CliEvent } from "../../types/CliOutputTypes";
import type { OutputActivityEntry } from "../../types/OutputHistoryTypes";
import { normalizeCliEventsWithSource } from "../../utils/CliEventNormalizer";
import {
  cliEntryIdentityKey,
  getCliEntryIdentity,
  normalizeStructuredActivityEvents,
} from "../../utils/OutputAttemptIdentity";

suite("OutputAttemptIdentity", () => {
  test("uses the aggregate run index fallback and default phase", () => {
    const entry = {
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 2 },
      attemptIndex: 3,
      cliOutput: { runIndex: 4 },
    } as Parameters<typeof getCliEntryIdentity>[0];
    assert.strictEqual(
      cliEntryIdentityKey(getCliEntryIdentity(entry)),
      "queue:2:4:3:prompt"
    );
  });

  const fixtures: Record<string, unknown[]> = {
    "tool call and later result": [
      {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: { name: "wait", id: "call-1", parameters: {} },
      },
      {
        type: CLI_EVENT_TYPES.TOOL_RESULT,
        data: {
          toolCallId: "call-1",
          result: { success: true, output: "done" },
        },
      },
    ],
    "bash streamed updates": [
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: {
          command: "npm test",
          status: OPERATION_STATUS.INITIATED,
          toolCallId: "bash-1",
        },
      },
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: {
          command: "npm test",
          status: OPERATION_STATUS.INITIATED,
          toolCallId: "bash-1",
          output: "running",
        },
      },
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: {
          command: "npm test",
          status: OPERATION_STATUS.COMPLETED,
          toolCallId: "bash-1",
          output: "passed",
          exitCode: 0,
        },
      },
    ],
    "file edit": [
      {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: {
          path: "src/example.ts",
          toolCallId: "edit-1",
          status: OPERATION_STATUS.INITIATED,
        },
      },
      {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: {
          path: "src/example.ts",
          toolCallId: "edit-1",
          status: OPERATION_STATUS.COMPLETED,
          structuredPatch: [],
        },
      },
    ],
    "MCP tool call": [
      {
        type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
        data: {
          server: "ctrlyoke",
          tool: "claim_paths",
          toolCallId: "mcp-1",
          parameters: { paths: ["a.ts"] },
        },
      },
      {
        type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
        data: {
          server: "ctrlyoke",
          tool: "claim_paths",
          toolCallId: "mcp-1",
          result: { success: true, output: "granted" },
        },
      },
    ],
    "interleaved text and thinking": [
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "hello" } },
      { type: CLI_EVENT_TYPES.THINKING, data: { text: "considering" } },
      { type: CLI_EVENT_TYPES.TEXT, data: { text: "done" } },
    ],
    "unfinished tool call": [
      {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: { name: "wait", id: "pending", parameters: {} },
      },
    ],
  };

  for (const [name, events] of Object.entries(fixtures)) {
    test(`normalizes ${name} only once per attempt`, () => {
      const slices: OutputActivityEntry[] = (events as CliEvent[]).map(
        (event, index) => ({
          timestampMs: index,
          sequence: index,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
          events: [event],
        })
      );
      const normalized = normalizeStructuredActivityEvents(slices);
      const flattened = slices.flatMap((slice) => normalized.get(slice) ?? []);
      assert.ok(flattened.length > 0);
      const renormalized = normalizeCliEventsWithSource(flattened).map(
        ({ event }) => event
      );
      if (name === "bash streamed updates") {
        // Three same-ID updates leave an initiated event beside the completed
        // event on the first pass; a second pass incorrectly merges those two.
        assert.strictEqual(flattened.length, 2);
        assert.strictEqual(renormalized.length, 1);
      } else {
        assert.deepStrictEqual(renormalized, flattened);
      }
      const marked = slices.map((slice) => ({
        ...slice,
        events: normalized.get(slice),
        eventsNormalized: true,
      }));
      const projected = normalizeStructuredActivityEvents(marked);
      assert.deepStrictEqual(
        marked.flatMap((slice) => projected.get(slice) ?? []),
        flattened
      );
    });
  }
});
