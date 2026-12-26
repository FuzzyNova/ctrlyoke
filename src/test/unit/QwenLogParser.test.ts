import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { QwenLogParser } from "../../core/harness/qwen/QwenLogParser";
import { sanitizeQwenProjectPath } from "../../core/harness/qwen/QwenLogParser";
import type { BaseCliEvent } from "../../core/harness/shared/interfaces/ILogParser";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { normalizeCliEvents } from "../../utils/CliEventNormalizer";
import {
  CLI_EVENT_TYPES,
  INLINE_GENERATED_PROMPT_ROOT_TAG,
  INLINE_GENERATED_PROMPT_USER_SECTION_TAG,
} from "../../types/DashboardConstants";

const FIXTURE_ROOT = path.resolve(__dirname, "../../../src/test/fixtures/qwen");
const HARNESS_ERROR_ROOT = path.resolve(
  __dirname,
  "../../../src/test/fixtures/harness-errors/qwen"
);

function readHarnessErrorFixture(name: string): BaseCliEvent[] {
  return fs
    .readFileSync(path.join(HARNESS_ERROR_ROOT, name), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as BaseCliEvent);
}

/** Every failure signal over a captured log, as CliLogMonitor would see it. */
function sessionErrors(events: BaseCliEvent[]) {
  const parser = new QwenLogParser();
  return events.flatMap((event, index) => {
    const signal = parser.getSessionError(event);
    return signal ? [{ index, ...signal }] : [];
  });
}

suite("Qwen model fallback warning", () => {
  const answer = (model: string): BaseCliEvent => ({
    type: "assistant",
    model,
    message: { role: "model", parts: [{ text: "ok" }] },
  });

  test("warns, without failing, when Qwen answered on another model", () => {
    const parser = new QwenLogParser();
    parser.setLaunchModel("qwen3.5-plus");
    const output = parser.extractResponse([answer("qwen3.6-plus")]);
    assert.strictEqual(output.metadata.error, undefined);
    assert.strictEqual(output.metadata.model, "qwen3.6-plus");
    assert.strictEqual(output.metadata.warnings?.length, 1);
    assert.ok(
      output.metadata.warnings[0].includes("Qwen ran qwen3.6-plus"),
      output.metadata.warnings[0]
    );
    assert.strictEqual(
      parser.getSessionError(answer("qwen3.6-plus")),
      undefined
    );
  });

  test("judges by the first answer, so a later /model switch is not flagged", () => {
    const parser = new QwenLogParser();
    parser.setLaunchModel("qwen3.5-plus");
    const output = parser.extractResponse([
      answer("qwen3.5-plus"),
      answer("qwen3.7-plus"),
    ]);
    assert.strictEqual(output.metadata.warnings, undefined);
  });

  test("warns about nothing when Qwen chose its own model", () => {
    const parser = new QwenLogParser();
    parser.setLaunchModel(undefined);
    assert.strictEqual(
      parser.extractResponse([answer("qwen3.6-plus")]).metadata.warnings,
      undefined
    );
  });
});

suite("Qwen inline prompt echo", () => {
  test("classifies the first inline message by its user prompt section", () => {
    const parser = new QwenLogParser();
    const root = INLINE_GENERATED_PROMPT_ROOT_TAG;
    const user = INLINE_GENERATED_PROMPT_USER_SECTION_TAG;
    const dispatched = `<${root}>\n<agentInstructions>${"Generated @file text.".repeat(10)}</agentInstructions>\n<${user}>\nPlease inspect this file.\n</${user}>\n</${root}>`;
    const event: BaseCliEvent = {
      type: "user",
      message: {
        parts: [
          {
            text: `<${root}>\n<agentInstructions>Different generated @content.</agentInstructions>\n<${user}>\nPlease inspect this file.\n</${user}>\n</${root}>`,
          },
        ],
      },
    };

    assert.strictEqual(
      parser.classifyUserEvent(event, { dispatchedPromptText: dispatched }),
      "injected-prompt"
    );
  });
});

function apiError(uiEvent: Record<string, unknown>): BaseCliEvent {
  return {
    type: "system",
    subtype: "ui_telemetry",
    systemPayload: {
      uiEvent: { "event.name": "qwen-code.api_error", ...uiEvent },
    },
  };
}

suite("Qwen session API errors", () => {
  test("fails a captured 401 on the api_error with the provider's message", () => {
    assert.deepStrictEqual(
      sessionErrors(
        readHarnessErrorFixture("interactive-401-lifecycle-session-log.jsonl")
      ),
      [{ index: 1, message: "401 stub: Incorrect API key provided" }]
    );
  });

  test("fails the original DashScope capture, which has no prompt id or lifecycle", () => {
    assert.deepStrictEqual(
      sessionErrors(
        readHarnessErrorFixture("interactive-session-log.jsonl")
      ).map((signal) => signal.message),
      [
        "401 Invalid API-key provided. For details, see: https://www.alibabacloud.com/help/en/model-studio/error-code#apikey-error",
      ]
    );
  });

  test("never fails a 429 that Qwen's outer retry recovers", () => {
    assert.deepStrictEqual(
      sessionErrors(
        readHarnessErrorFixture(
          "interactive-outer-retried-429-session-log.jsonl"
        )
      ),
      []
    );
  });

  test("never fails a 429 retried inside the SDK", () => {
    assert.deepStrictEqual(
      sessionErrors(
        readHarnessErrorFixture("interactive-sdk-retried-429-session-log.jsonl")
      ),
      []
    );
  });

  test("leaves retryable and status-less api_errors to process exit or timeout", () => {
    for (const uiEvent of [
      { prompt_id: "s########0", status_code: 429, error_message: "rate" },
      { prompt_id: "s########0", status_code: 503, error_message: "busy" },
      { prompt_id: "s########0", status_code: 400, error_message: "bad" },
      { prompt_id: "s########0", status_code: 404, error_message: "no body" },
      { prompt_id: "s########0", error_message: "socket hang up" },
    ]) {
      assert.deepStrictEqual(
        sessionErrors([apiError(uiEvent)]),
        [],
        JSON.stringify(uiEvent)
      );
    }
  });

  test("ignores a subagent's 401", () => {
    assert.deepStrictEqual(
      sessionErrors([
        apiError({
          prompt_id: "s#managed-auto-memory-extractor-dfe33c71#0",
          status_code: 401,
          error_message: "internal failure",
        }),
        apiError({
          prompt_id: "s########0",
          subagentId: "managed-auto-memory-extractor-dfe33c71",
          status_code: 401,
          error_message: "internal failure",
        }),
      ]),
      []
    );
  });

  test("falls back to the error type, then a fixed message", () => {
    assert.deepStrictEqual(
      sessionErrors([
        apiError({
          prompt_id: "s########1",
          status_code: 403,
          error_type: "PermissionDenied",
        }),
        apiError({ prompt_id: "s########2", status_code: 403 }),
      ]).map((signal) => signal.message),
      ["PermissionDenied", "Qwen API request failed"]
    );
  });
});

function readFixture(name: string): BaseCliEvent[] {
  return fs
    .readFileSync(path.join(FIXTURE_ROOT, name), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as BaseCliEvent);
}

function functionCall(
  id: string,
  name: string,
  args: Record<string, unknown> = {}
): BaseCliEvent {
  return {
    type: "assistant",
    message: { role: "model", parts: [{ functionCall: { id, name, args } }] },
  };
}

function toolResult(id: string, name: string, output: string): BaseCliEvent {
  return {
    type: "tool_result",
    message: {
      role: "user",
      parts: [{ functionResponse: { id, name, response: { output } } }],
    },
  };
}

function taskNotification(taskId: string, status: string): string {
  return `<task-notification>\n<task-id>${taskId}</task-id>\n<status>${status}</status>\n</task-notification>`;
}

/** Qwen stamps `deliveredTurn: true` on a sent turn and omits it otherwise. */
function notification(texts: string[], delivered = true): BaseCliEvent {
  return {
    type: "user",
    subtype: "notification",
    provenance: "system",
    ...(delivered ? { deliveredTurn: true } : {}),
    message: { role: "user", parts: texts.map((text) => ({ text })) },
  };
}

const TURN_END: BaseCliEvent = {
  type: "assistant",
  message: { role: "model", parts: [{ text: "Done for now." }] },
};

function track(parser: QwenLogParser, ...events: BaseCliEvent[]): void {
  for (const event of events) {
    parser.trackBackgroundWorkState(event);
  }
}

suite("QwenLogParser background work", () => {
  test("holds a real interactive capture until the last task's resumed turn ends", () => {
    const events = readFixture("interactive-background-shells.session.jsonl");
    const parser = new QwenLogParser();
    const turnEnds = events
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => parser.isComplete(event))
      .map(({ index }) => index);
    assert.strictEqual(turnEnds.length, 4, "launch turn + one per task");

    const pendingAfter = events.map((event) => {
      parser.trackBackgroundWorkState(event);
      return parser.hasPendingBackgroundWork();
    });

    // The launch turn and the first two resumed turns end while tasks remain.
    for (const index of turnEnds.slice(0, 3)) {
      assert.strictEqual(pendingAfter[index], true, `turn end #${index}`);
    }
    // Completion is released exactly at the final resumed turn's end.
    const lastTurnEnd = turnEnds[3];
    assert.strictEqual(pendingAfter.indexOf(false, turnEnds[0]), lastTurnEnd);
    assert.strictEqual(pendingAfter[pendingAfter.length - 1], false);
  });

  test("names each pending shell from its launching call", () => {
    const events = readFixture("interactive-background-shells.session.jsonl");
    const parser = new QwenLogParser();
    const firstTurnEnd = events.findIndex((event) => parser.isComplete(event));
    track(parser, ...events.slice(0, firstTurnEnd + 1));

    const snapshot = parser.getBackgroundWorkHoldSnapshot();
    assert.deepStrictEqual(
      snapshot.pendingTasks.map((task) => [task.taskId, task.toolName]),
      [
        ["bg_432af12a", "run_shell_command"],
        ["bg_f8bfeca0", "run_shell_command"],
        ["bg_dc65fe97", "run_shell_command"],
      ]
    );
    assert.match(
      snapshot.pendingTasks[2].command ?? "",
      /Start-Sleep -Seconds 30/
    );
    assert.ok(snapshot.pendingTasks[2].description);
    assert.strictEqual(snapshot.awaitingResumedTurn, false);
  });

  test("classifies task notifications as resume signals, not human steers", () => {
    const events = readFixture("interactive-background-shells.session.jsonl");
    const parser = new QwenLogParser();
    const userEvents = events.filter((event) => event.type === "user");
    const prompt = parser.extractUserSteerText(userEvents[0]);

    assert.deepStrictEqual(
      userEvents.map((event) =>
        parser.classifyUserEvent(event, { dispatchedPromptText: prompt })
      ),
      ["injected-prompt", "resume-signal", "resume-signal", "resume-signal"]
    );
  });

  test("classifies cron prompts and agent messages as non-human input", () => {
    const parser = new QwenLogParser();
    const text = { role: "user", parts: [{ text: "check the build" }] };

    assert.strictEqual(
      parser.classifyUserEvent(
        { type: "user", subtype: "cron", provenance: "system", message: text },
        {}
      ),
      "resume-signal"
    );
    assert.strictEqual(
      parser.classifyUserEvent(
        {
          type: "user",
          subtype: "agent_message",
          provenance: "external_agent",
          message: text,
        },
        {}
      ),
      "other"
    );
    assert.strictEqual(
      parser.classifyUserEvent(
        { type: "user", provenance: "real_user", message: text },
        { dispatchedPromptText: "something else" }
      ),
      "human-steer"
    );
  });

  test("preserves dispatched-prompt echo matching behavior", () => {
    const parser = new QwenLogParser();
    const dispatchedPromptText = "Please inspect the workflow parser";
    const cases = [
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
        expected: "human-steer",
      },
      {
        name: "leading extra text",
        loggedText: `Copied from a previous turn: ${dispatchedPromptText}`,
        dispatchedPromptText,
        expected: "human-steer",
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
        dispatchedPromptText: undefined,
        expected: "human-steer",
      },
    ];

    for (const testCase of cases) {
      assert.strictEqual(
        parser.classifyUserEvent(
          {
            type: "user",
            provenance: "real_user",
            message: { role: "user", parts: [{ text: testCase.loggedText }] },
          },
          { dispatchedPromptText: testCase.dispatchedPromptText }
        ),
        testCase.expected,
        testCase.name
      );
    }
  });

  test("tracks background agents and a backlog drained into one turn", () => {
    const parser = new QwenLogParser();
    track(
      parser,
      functionCall("call-agent", "agent", { description: "Audit the docs" }),
      toolResult(
        "call-agent",
        "agent",
        "Background agent launched successfully.\ntask_id: general-purpose-a1b2 (internal ID — do not mention to the user.)"
      ),
      functionCall("call-shell", "run_shell_command", { command: "npm test" }),
      toolResult(
        "call-shell",
        "run_shell_command",
        "Background shell started.\nid: bg_12345678\npid: 1"
      ),
      TURN_END
    );
    assert.deepStrictEqual(
      parser
        .getBackgroundWorkHoldSnapshot()
        .pendingTasks.map((task) => task.description ?? task.command),
      ["Audit the docs", "npm test"]
    );

    track(
      parser,
      notification([
        `${taskNotification("general-purpose-a1b2", "completed")}\n${taskNotification("bg_12345678", "failed")}`,
      ])
    );
    assert.strictEqual(
      parser.getBackgroundWorkHoldSnapshot().pendingTasks.length,
      0
    );
    assert.strictEqual(
      parser.hasPendingBackgroundWork(),
      true,
      "resumed turn open"
    );

    track(parser, TURN_END);
    assert.strictEqual(parser.hasPendingBackgroundWork(), false);
  });

  test("keeps a monitor pending through running pulses until task_stop cancels it", () => {
    const parser = new QwenLogParser();
    track(
      parser,
      functionCall("call-monitor", "monitor", { command: "npm run watch" }),
      toolResult(
        "call-monitor",
        "monitor",
        "Monitor started.\nid: mon_1\ncommand: npm run watch"
      ),
      TURN_END,
      notification([taskNotification("mon_1", "running")]),
      TURN_END
    );
    assert.strictEqual(parser.hasPendingBackgroundWork(), true);

    // Qwen cancels a monitor with notify: false, so no notification follows.
    track(
      parser,
      functionCall("call-stop", "task_stop", { task_id: "mon_1" }),
      toolResult(
        "call-stop",
        "task_stop",
        'Monitor "mon_1" cancelled. Status is visible via /tasks.'
      ),
      TURN_END
    );
    assert.strictEqual(parser.hasPendingBackgroundWork(), false);
  });

  test("a stopped shell stays pending until its own terminal notification", () => {
    const parser = new QwenLogParser();
    track(
      parser,
      toolResult(
        "call-shell",
        "run_shell_command",
        "Background shell started.\nid: bg_aaaa\n"
      ),
      toolResult(
        "call-stop",
        "task_stop",
        'Cancellation requested for background shell "bg_aaaa".'
      ),
      TURN_END
    );
    assert.strictEqual(parser.hasPendingBackgroundWork(), true);

    track(
      parser,
      notification([taskNotification("bg_aaaa", "cancelled")]),
      TURN_END
    );
    assert.strictEqual(parser.hasPendingBackgroundWork(), false);
  });

  test("an undelivered notification copy clears its task without awaiting a turn", () => {
    const parser = new QwenLogParser();
    track(
      parser,
      toolResult(
        "call-shell",
        "run_shell_command",
        "Background shell started.\nid: bg_bbbb\n"
      ),
      TURN_END,
      notification([taskNotification("bg_bbbb", "completed")], false)
    );
    assert.strictEqual(parser.hasPendingBackgroundWork(), false);

    // A later delivered copy of the same notification is a no-op.
    track(parser, notification([taskNotification("bg_bbbb", "completed")]));
    assert.strictEqual(parser.hasPendingBackgroundWork(), false);
  });

  test("ignores failed launches and unrelated notifications", () => {
    const parser = new QwenLogParser();
    track(
      parser,
      {
        type: "tool_result",
        message: {
          role: "user",
          parts: [
            {
              functionResponse: {
                id: "call-shell",
                name: "run_shell_command",
                response: { error: "Background shell started.\nid: bg_cccc" },
              },
            },
          ],
        },
      },
      notification([taskNotification("bg_unknown", "completed")]),
      TURN_END
    );
    assert.strictEqual(parser.hasPendingBackgroundWork(), false);
  });

  test("resets background state at session discovery", async () => {
    const parser = new QwenLogParser();
    parser.setWorkspaceRoot(path.join(os.tmpdir(), "qwen-no-such-workspace"));
    track(
      parser,
      toolResult(
        "call-shell",
        "run_shell_command",
        "Background shell started.\nid: bg_dddd\n"
      )
    );
    assert.strictEqual(parser.hasPendingBackgroundWork(), true);

    await parser.discoverSessionLog("prompt", new Date());
    assert.strictEqual(parser.hasPendingBackgroundWork(), false);
  });
});

suite("QwenLogParser session discovery", () => {
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  let testHome: string | undefined;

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

  test("prompt-text discovery has no event limit but stops at the model's reply", async () => {
    testHome = makeTempDir("ctrlyoke-qwen-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;

    const parser = new QwenLogParser();
    parser.setWorkspaceRoot(path.join(testHome, "workspace"));
    const chats = path.join(
      testHome,
      ".qwen",
      "projects",
      sanitizeQwenProjectPath(path.join(testHome, "workspace")),
      "chats"
    );
    fs.mkdirSync(chats, { recursive: true });
    const user = (text: string) => ({
      type: "user",
      message: { parts: [{ text }, { text: "expanded file content" }] },
    });
    const startup = Array.from({ length: 200 }, () => ({ type: "system" }));
    const write = (name: string, events: unknown[]) => {
      const logPath = path.join(chats, `${name}.jsonl`);
      fs.writeFileSync(
        logPath,
        `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
      );
      return logPath;
    };
    const startTime = new Date(Date.now() - 1_000);

    write("later-turn", [
      user("something else"),
      { type: "assistant" },
      user("just say hi"),
    ]);
    assert.strictEqual(
      await parser.discoverSessionLog("just say hi", startTime),
      null
    );

    const expected = write("match", [...startup, user("just say hi")]);
    assert.strictEqual(
      await parser.discoverSessionLog("just say hi", startTime),
      expected
    );
  });

  test("discovers a resumed session in its original worktree project", async () => {
    testHome = makeTempDir("ctrlyoke-qwen-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;

    const sessionId = "qwen-session-from-original-worktree";
    const originalChatsDirectory = path.join(
      testHome,
      ".qwen",
      "projects",
      "c--dev-ctrlyoke-worktrees-bug-fix",
      "chats"
    );
    const sessionPath = path.join(originalChatsDirectory, `${sessionId}.jsonl`);
    fs.mkdirSync(originalChatsDirectory, { recursive: true });
    fs.writeFileSync(sessionPath, '{"type":"user"}\n', "utf8");

    const parser = new QwenLogParser();
    parser.setWorkspaceRoot(path.win32.join("C:\\", "dev", "ctrlyoke"));

    assert.strictEqual(
      await parser.discoverSessionLog(
        "prompt",
        new Date(Date.now() - 1_000),
        sessionId
      ),
      sessionPath
    );
  });
});

suite("QwenLogParser web search", () => {
  test("pairs web_search with its result text by call id", () => {
    const output =
      'Web search results for "vitest version" (via DashScope):\n\n1. **Vitest**\n   Source: https://vitest.dev';
    const events = new QwenLogParser().extractResponse([
      functionCall("call_ws", "web_search", { query: "vitest version" }),
      toolResult("call_ws", "web_search", output),
    ]).events;

    const searches = normalizeCliEvents(events).filter(
      (event) => event.type === CLI_EVENT_TYPES.WEB_SEARCH
    );
    assert.strictEqual(searches.length, 1);
    assert.deepStrictEqual(searches[0].data, {
      query: "vitest version",
      toolCallId: "call_ws",
      output,
      success: true,
      error: undefined,
    });
  });
});
