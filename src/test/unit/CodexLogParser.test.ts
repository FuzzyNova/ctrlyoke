import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { CodexLogParser } from "../../core/harness/codex/CodexLogParser";
import {
  CODEX_COLLABORATION_NAMESPACES,
  CODEX_CONTENT_BLOCK_TYPES,
  CODEX_EVENT_TYPES,
  CODEX_MESSAGE_ROLES,
  CODEX_PAYLOAD_TYPES,
  CODEX_ROLLOUT_FILE_PREFIX,
  CODEX_ROLLOUT_FILE_SUFFIX,
  CODEX_ITEM_TYPES,
  CODEX_SUBAGENT_ACTIVITY_KINDS,
  CODEX_TOOL_NAMES,
} from "../../core/harness/codex/CodexProtocolConstants";
import { CLI_EVENT_TYPES } from "../../types/DashboardConstants";
import { HARNESS_HOME_ENV_VARS } from "../../utils/HarnessHome";
import type { BaseCliEvent } from "../../core/harness/shared/interfaces/ILogParser";

function writeRollout(
  directory: string,
  sessionId: string,
  events: unknown[]
): void {
  fs.writeFileSync(
    path.join(
      directory,
      `${CODEX_ROLLOUT_FILE_PREFIX}2026-11-16T00-00-00-${sessionId}${CODEX_ROLLOUT_FILE_SUFFIX}`
    ),
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
  );
}

suite("CodexLogParser", () => {
  test("prompt-text discovery finds a prompt written after Codex's startup messages", async () => {
    // Codex 0.172 writes session metadata, developer instructions, skills,
    // multi-agent role and AGENTS.md before the prompt, and later releases may
    // add more, so discovery must not depend on how many there are.
    const home = makeTempDir("codex-prompt-discovery-");
    const previousCodexHome = process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME];
    process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME] = home;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 10_000);
    try {
      const directory = path.join(home, "sessions", "2026", "12", "07");
      fs.mkdirSync(directory, { recursive: true });
      const startTime = new Date(Date.now() - 1000);
      const prompt = "Implement the engine half of stage 1 of the plan";
      const userMessage = (text: string) => ({
        type: CODEX_EVENT_TYPES.RESPONSE_ITEM,
        payload: {
          type: "message",
          role: CODEX_MESSAGE_ROLES.USER,
          content: [{ type: CODEX_CONTENT_BLOCK_TYPES.INPUT_TEXT, text }],
        },
      });
      const preamble = Array.from({ length: 200 }, (_, index) =>
        index === 0
          ? { type: CODEX_EVENT_TYPES.SESSION_META, payload: { id: "late" } }
          : index === 7
            ? userMessage("# AGENTS.md instructions for the workspace")
            : {
                type: CODEX_EVENT_TYPES.RESPONSE_ITEM,
                payload: { type: "message", role: "developer", content: [] },
              }
      );
      writeRollout(directory, "late", [
        ...preamble,
        userMessage(`<ctrlyokePrompt>${prompt}</ctrlyokePrompt>`),
      ]);

      const found = await new CodexLogParser().discoverSessionLog(
        prompt,
        startTime,
        undefined,
        timeout.signal
      );

      assert.ok(
        found?.endsWith(`late${CODEX_ROLLOUT_FILE_SUFFIX}`),
        String(found)
      );
    } finally {
      clearTimeout(timer);
      if (previousCodexHome === undefined) {
        delete process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME];
      } else {
        process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME] = previousCodexHome;
      }
      removeTempDir(home);
    }
  });

  test("inline prompt echoes match the user's prompt section", () => {
    const parser = new CodexLogParser();
    const dispatchedPromptText =
      "<ctrlyokePrompt>\n<agentInstructions>generated rules</agentInstructions>\n<userPrompt>\nPlease inspect the workflow parser\n</userPrompt>\n</ctrlyokePrompt>";
    const event = {
      type: CODEX_EVENT_TYPES.EVENT_MSG,
      line: "user_message",
      payload: {
        type: CODEX_PAYLOAD_TYPES.USER_MESSAGE,
        message: dispatchedPromptText,
      },
    };

    assert.strictEqual(
      parser.classifyUserEvent(event, { dispatchedPromptText }),
      "injected-prompt"
    );
    assert.strictEqual(
      parser.classifyUserEvent(
        {
          ...event,
          payload: {
            ...event.payload,
            message: dispatchedPromptText.replace(
              "Please inspect the workflow parser",
              "Please inspect another workflow"
            ),
          },
        },
        { dispatchedPromptText }
      ),
      "human-steer"
    );
  });

  suite("completed UserMessage items", () => {
    const steer = "Also update the tests";
    const completedItem = (
      content: object[],
      itemType: string = CODEX_ITEM_TYPES.USER_MESSAGE
    ) => ({
      type: CODEX_EVENT_TYPES.EVENT_MSG,
      line: CODEX_PAYLOAD_TYPES.ITEM_COMPLETED,
      payload: {
        type: CODEX_PAYLOAD_TYPES.ITEM_COMPLETED,
        item: { type: itemType, id: "item-1", content },
      },
    });

    test("a message typed into a running session is a human steer", () => {
      const parser = new CodexLogParser();
      const event = completedItem([
        { type: "text", text: steer, text_elements: [] },
        { type: "local_image", path: "/tmp/screenshot.png" },
      ]);

      assert.strictEqual(
        parser.classifyUserEvent(event, {
          dispatchedPromptText: "Please update src/app.ts",
        }),
        "human-steer"
      );
      assert.strictEqual(parser.extractUserSteerText(event), steer);
    });

    test("the dispatched prompt's echo is not a steer", () => {
      assert.strictEqual(
        new CodexLogParser().classifyUserEvent(
          completedItem([{ type: "text", text: steer }]),
          { dispatchedPromptText: steer }
        ),
        "injected-prompt"
      );
    });

    test("an image-only message and other completed items are not steers", () => {
      const parser = new CodexLogParser();
      const imageOnly = completedItem([
        { type: "local_image", path: "/tmp/screenshot.png" },
      ]);
      const mcpCall = completedItem(
        [{ type: "text", text: steer }],
        CODEX_ITEM_TYPES.MCP_TOOL_CALL
      );

      for (const event of [imageOnly, mcpCall]) {
        assert.strictEqual(parser.classifyUserEvent(event, {}), "other");
        assert.strictEqual(parser.extractUserSteerText(event), undefined);
      }
    });
  });

  test("registers app-server subagents and follows their rollout logs", async () => {
    const home = makeTempDir("codex-app-server-subagent-");
    const previousCodexHome = process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME];
    process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME] = home;
    try {
      const directory = path.join(home, "sessions", "2026", "11", "16");
      fs.mkdirSync(directory, { recursive: true });

      const parentThreadId = "parent-thread";
      const childThreadId = "child-thread";
      const parentToolCallId = "spawn-call";
      writeRollout(directory, parentThreadId, [
        {
          type: CODEX_EVENT_TYPES.SESSION_META,
          payload: {
            id: parentThreadId,
            model: "test-model",
            cli_version: "0.169.0",
          },
        },
      ]);
      writeRollout(directory, childThreadId, [
        {
          type: CODEX_EVENT_TYPES.SESSION_META,
          payload: {
            id: childThreadId,
            parent_thread_id: parentThreadId,
            agent_path: "/root/alpha",
            source: {
              subagent: {
                thread_spawn: { agent_nickname: "Alpha" },
              },
            },
          },
        },
        {
          type: CODEX_EVENT_TYPES.EVENT_MSG,
          payload: {
            type: CODEX_PAYLOAD_TYPES.TASK_STARTED,
            turn_attribution: { initiating_agent_path: null },
          },
        },
        {
          type: CODEX_EVENT_TYPES.EVENT_MSG,
          payload: {
            type: CODEX_PAYLOAD_TYPES.TASK_STARTED,
            turn_attribution: { initiating_agent_path: "/root" },
          },
        },
        {
          type: CODEX_EVENT_TYPES.RESPONSE_ITEM,
          payload: {
            type: CODEX_PAYLOAD_TYPES.CUSTOM_TOOL_CALL,
            name: CODEX_TOOL_NAMES.EXEC,
            call_id: "child-exec",
            input:
              'const r = await tools.exec_command({cmd:"echo codex-app-server-child"}); text(r.output);',
          },
        },
        {
          type: CODEX_EVENT_TYPES.EVENT_MSG,
          payload: { type: CODEX_PAYLOAD_TYPES.TASK_COMPLETE },
        },
      ]);

      const parser = new CodexLogParser();
      const parentEvents: BaseCliEvent[] = [
        {
          type: CODEX_EVENT_TYPES.SESSION_META,
          payload: { id: parentThreadId },
        },
        {
          type: CODEX_EVENT_TYPES.RESPONSE_ITEM,
          payload: {
            type: CODEX_PAYLOAD_TYPES.FUNCTION_CALL,
            name: CODEX_TOOL_NAMES.SPAWN_AGENT,
            namespace: CODEX_COLLABORATION_NAMESPACES.COLLABORATION,
            call_id: parentToolCallId,
            arguments: { task_name: "alpha" },
          },
        },
        {
          type: CODEX_EVENT_TYPES.EVENT_MSG,
          payload: {
            type: CODEX_PAYLOAD_TYPES.ITEM_COMPLETED,
            item: {
              type: CODEX_ITEM_TYPES.SUBAGENT_ACTIVITY,
              id: parentToolCallId,
              kind: CODEX_SUBAGENT_ACTIVITY_KINDS.STARTED,
              agent_thread_id: childThreadId,
              agent_path: "/root/alpha",
            },
          },
        },
      ];
      for (const event of parentEvents) {
        parser.extractStructuredEventsFromEvent(event);
      }

      const drained = await parser.getSubagentFollower().drainToEof(1_000);
      const command = drained.events.find(
        (event) =>
          event.type === CLI_EVENT_TYPES.BASH_COMMAND &&
          JSON.stringify(event.data).includes("codex-app-server-child")
      );
      assert.ok(command, "the child rollout's command was not mapped");
      assert.strictEqual(command.subagent?.parentToolCallId, parentToolCallId);
      assert.strictEqual(command.subagent?.agentId, "/root/alpha");
    } finally {
      if (previousCodexHome === undefined) {
        delete process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME];
      } else {
        process.env[HARNESS_HOME_ENV_VARS.CODEX_HOME] = previousCodexHome;
      }
      removeTempDir(home);
    }
  });
  suite("rollout configuration_update effort", () => {
    const update = (reasoning?: unknown) => ({
      type: CODEX_EVENT_TYPES.RESPONSE_ITEM,
      payload: {
        type: CODEX_PAYLOAD_TYPES.CONFIGURATION_UPDATE,
        ...(reasoning === undefined ? {} : { reasoning }),
      },
    });

    function reported(records: unknown[]): string[] {
      const parser = new CodexLogParser();
      const levels: string[] = [];
      parser.setEffectiveReasoningEffortListener((level) => levels.push(level));
      for (const record of records) {
        parser.extractStructuredEventsFromEvent(record as BaseCliEvent);
      }
      return levels;
    }

    test("reports the effort of each configuration_update in order", () => {
      assert.deepStrictEqual(
        reported([update({ effort: "low" }), update({ effort: "high" })]),
        ["low", "high"]
      );
    });

    test("ignores a configuration_update without an effort", () => {
      assert.deepStrictEqual(
        reported([
          update(),
          update({}),
          update({ effort: "" }),
          update({ effort: 3 }),
        ]),
        []
      );
    });

    test("ignores other records and an unbound listener", () => {
      const parser = new CodexLogParser();
      parser.setEffectiveReasoningEffortListener(() => assert.fail("bound"));
      parser.setEffectiveReasoningEffortListener(undefined);
      assert.doesNotThrow(() =>
        parser.extractStructuredEventsFromEvent(
          update({ effort: "low" }) as BaseCliEvent
        )
      );
      assert.deepStrictEqual(
        reported([
          {
            type: CODEX_EVENT_TYPES.EVENT_MSG,
            payload: { type: CODEX_PAYLOAD_TYPES.CONFIGURATION_UPDATE },
          },
        ]),
        []
      );
    });
  });
});
