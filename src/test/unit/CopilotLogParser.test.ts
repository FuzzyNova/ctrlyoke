import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { CopilotLogParser } from "../../core/harness/copilot/CopilotLogParser";
import {
  CLI_EVENT_TYPES,
  INLINE_GENERATED_PROMPT_ROOT_TAG,
  INLINE_GENERATED_PROMPT_USER_SECTION_TAG,
} from "../../types/DashboardConstants";
import { HARNESS_HOME_ENV_VARS } from "../../utils/HarnessHome";

/** Run `body` against an empty Copilot home, aborting discovery after 5 s. */
async function withCopilotSessions(
  body: (sessionStateDir: string, signal: AbortSignal) => Promise<void>
): Promise<void> {
  const home = makeTempDir("copilot-discovery-");
  const previousHome = process.env[HARNESS_HOME_ENV_VARS.COPILOT_HOME];
  process.env[HARNESS_HOME_ENV_VARS.COPILOT_HOME] = home;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 5_000);
  try {
    const sessionStateDir = path.join(home, "session-state");
    fs.mkdirSync(sessionStateDir);
    await body(sessionStateDir, timeout.signal);
  } finally {
    clearTimeout(timer);
    if (previousHome === undefined) {
      delete process.env[HARNESS_HOME_ENV_VARS.COPILOT_HOME];
    } else {
      process.env[HARNESS_HOME_ENV_VARS.COPILOT_HOME] = previousHome;
    }
    removeTempDir(home);
  }
}

function writeCopilotSession(
  sessionStateDir: string,
  sessionId: string,
  prompt: string
): string {
  // Copilot writes an open-ended number of startup events before the prompt.
  const events = [
    { type: "session.start", data: { sessionId } },
    ...Array.from({ length: 200 }, () => ({
      type: "instruction.update",
      data: {},
    })),
    { type: "user.message", data: { content: "", source: "system" } },
    { type: "user.message", data: { content: prompt } },
  ];
  const directory = path.join(sessionStateDir, sessionId);
  fs.mkdirSync(directory, { recursive: true });
  const logPath = path.join(directory, "events.jsonl");
  fs.writeFileSync(
    logPath,
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
  );
  return logPath;
}

suite("CopilotLogParser", () => {
  test("discovery finds a known session's log created after the first check", async () => {
    await withCopilotSessions(async (sessionStateDir, signal) => {
      const prompt = "just say hi";
      // Another session given the same prompt must not be picked instead.
      writeCopilotSession(sessionStateDir, "other", prompt);
      const discovery = new CopilotLogParser().discoverSessionLog(
        prompt,
        new Date(),
        "mine",
        signal
      );
      const writeTimer = setTimeout(
        () => writeCopilotSession(sessionStateDir, "mine", prompt),
        50
      );
      try {
        assert.strictEqual(
          await discovery,
          path.join(sessionStateDir, "mine", "events.jsonl")
        );
      } finally {
        clearTimeout(writeTimer);
      }
    });
  });

  test("prompt-text discovery finds a prompt written after Copilot's startup events", async () => {
    await withCopilotSessions(async (sessionStateDir, signal) => {
      const logPath = writeCopilotSession(
        sessionStateDir,
        "session",
        "just say hi"
      );
      assert.strictEqual(
        await new CopilotLogParser().discoverSessionLog(
          "just say hi",
          new Date(),
          undefined,
          signal
        ),
        logPath
      );
    });
  });

  test("reports reasoning effort from session.start", () => {
    const parser = new CopilotLogParser();
    const levels: string[] = [];
    parser.setEffectiveReasoningEffortListener((level) => levels.push(level));

    parser.extractStructuredEventsFromEvent({
      type: "session.start",
      data: { reasoningEffort: "high" },
    });

    assert.deepStrictEqual(levels, ["high"]);
  });

  test("does not report missing or empty reasoning effort", () => {
    const parser = new CopilotLogParser();
    const levels: string[] = [];
    parser.setEffectiveReasoningEffortListener((level) => levels.push(level));

    parser.extractStructuredEventsFromEvent({
      type: "session.start",
      data: {},
    });
    parser.extractStructuredEventsFromEvent({
      type: "session.start",
      data: { reasoningEffort: "" },
    });
    parser.extractStructuredEventsFromEvent({
      type: "session.start",
      data: { reasoningEffort: 42 },
    });

    assert.deepStrictEqual(levels, []);
  });

  test("does not report reasoning effort when the listener is unbound", () => {
    const parser = new CopilotLogParser();
    parser.setEffectiveReasoningEffortListener(() => assert.fail("unbound"));
    parser.setEffectiveReasoningEffortListener(undefined);

    assert.doesNotThrow(() =>
      parser.extractStructuredEventsFromEvent({
        type: "session.start",
        data: { reasoningEffort: "high" },
      })
    );
  });

  test("classifies an echoed inline prompt as the dispatched prompt", () => {
    const root = INLINE_GENERATED_PROMPT_ROOT_TAG;
    const user = INLINE_GENERATED_PROMPT_USER_SECTION_TAG;
    const dispatched = `<${root}>\n<agentInstructions>${"Generated instructions.".repeat(10)}</agentInstructions>\n<${user}>\nReview the project.\n</${user}>\n</${root}>`;
    assert.strictEqual(
      new CopilotLogParser().classifyUserEvent(
        {
          type: "user.message",
          data: {
            content: `<${root}>\n<agentInstructions>Different generated content.</agentInstructions>\n<${user}>\nReview the project.\n</${user}>\n</${root}>`,
          },
        },
        { dispatchedPromptText: dispatched }
      ),
      "injected-prompt"
    );
  });

  test("extracts session.error metadata while preserving its visible text event", () => {
    const fixture = path.resolve(
      __dirname,
      "../../../src/test/fixtures/harness-errors/copilot/headless-session-error.jsonl"
    );
    const events = fs
      .readFileSync(fixture, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const output = new CopilotLogParser().extractResponse(events);
    assert.match(
      output.metadata.error ?? "",
      /Could not connect to local model provider/
    );
    assert.strictEqual(output.metadata.errorType, "query");
    assert.ok(
      output.events.some(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          String((event.data as { text?: string }).text).includes(
            "Could not connect"
          )
      )
    );
  });

  test("does not report a subagent's session.error as the session error", () => {
    const output = new CopilotLogParser().extractResponse([
      {
        type: "session.error",
        timestamp: "2026-12-03T21:21:23.202Z",
        agentId: "toolu_subagent",
        data: {
          errorType: "query",
          message: "400 reasoning_effort was provided",
        },
      },
    ] as never);
    assert.strictEqual(output.metadata.error, undefined);
    assert.strictEqual(output.metadata.errorType, undefined);
    assert.ok(
      output.events.some(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          String((event.data as { text?: string }).text).includes(
            "reasoning_effort"
          )
      )
    );
  });

  test("maps an applied session.compaction_complete to a COMPACTION event", () => {
    const events = new CopilotLogParser().extractStructuredEventsFromEvent({
      type: "session.compaction_complete",
      timestamp: Date.parse("2026-11-28T14:55:00.000Z"),
      data: {
        success: true,
        outcome: "applied",
        trigger: "threshold",
        preCompactionTokens: 168828,
        postCompactionTokens: 72281,
        summaryContent: "<overview>summary</overview>",
        attemptMetrics: { durationMs: 87846 },
      },
    });
    assert.deepStrictEqual(
      events.map((event) => [event.type, event.data]),
      [
        [
          CLI_EVENT_TYPES.COMPACTION,
          {
            trigger: "auto",
            preTokens: 168828,
            postTokens: 72281,
            durationMs: 87846,
            summary: "<overview>summary</overview>",
          },
        ],
      ]
    );
  });

  test("does not report a compaction that was not applied", () => {
    const parser = new CopilotLogParser();
    for (const data of [
      { success: false, outcome: "failed" },
      { success: true, outcome: "skipped" },
    ]) {
      assert.deepStrictEqual(
        parser.extractStructuredEventsFromEvent({
          type: "session.compaction_complete",
          data,
        }),
        []
      );
    }
  });
});
