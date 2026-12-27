import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { AntigravityLogParser } from "../../core/harness/antigravity/AntigravityLogParser";
import { AntigravityTranscriptReader } from "../../core/harness/antigravity/AntigravityTranscriptReader";
import { AntigravityToolEventBuilder } from "../../core/harness/antigravity/AntigravityToolEventBuilder";
import { ANTIGRAVITY_TOOL_NAMES } from "../../core/harness/antigravity/AntigravityProtocolConstants";
import {
  ANTIGRAVITY_ENTRY_TYPES,
  ANTIGRAVITY_FILE_EDIT_KINDS,
  ANTIGRAVITY_FILE_EDIT_LINE_OPS,
  ANTIGRAVITY_WIRE_VALUES,
} from "../../core/harness/antigravity/AntigravityProtocolConstants";
import type { AntigravityTranscriptRecord } from "../../core/harness/antigravity/AntigravityTranscriptReader";
import {
  editLines,
  encodeFileEditPayload,
  writeAntigravityStepDatabase,
} from "../helpers/antigravityStepDatabase";
import {
  CLI_EVENT_TYPES,
  HARNESS_IDS,
  OPERATION_STATUS,
  TOKEN_TOTAL_CONFIDENCE,
} from "../../types/DashboardConstants";
import type {
  AskUserQuestionData,
  FileEditData,
  FileReadData,
  FileWriteData,
} from "../../types/CliOutputTypes";
import type { BaseCliEvent } from "../../core/harness/shared/interfaces/ILogParser";

async function withTemporaryHome<T>(
  run: (homeDir: string) => Promise<T> | T
): Promise<T> {
  const tempHome = makeTempDir("ctrlyoke-agy-home-");
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;

  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;

  try {
    return await run(tempHome);
  } finally {
    process.env.HOME = previousHome;
    process.env.USERPROFILE = previousUserProfile;
    removeTempDir(tempHome);
  }
}

interface AntigravityTranscriptSession {
  parser: AntigravityLogParser;
  logPath: string;
  transcriptPath: string;
  appendTranscript: (...entries: unknown[]) => void;
}

async function withAntigravityTranscriptSession<T>(
  initialEntries: unknown[],
  run: (session: AntigravityTranscriptSession) => Promise<T> | T
): Promise<T> {
  return withTemporaryHome(async (homeDir) => {
    const parser = new AntigravityLogParser();
    const sessionId = "99999999-9999-4999-8999-999999999999";
    const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
    const transcriptDir = path.join(
      homeDir,
      ".gemini",
      "antigravity-cli",
      "brain",
      sessionId,
      ".system_generated",
      "logs"
    );
    const logPath = path.join(logDir, "cli-20260705_120000.log");
    const transcriptPath = path.join(transcriptDir, "transcript_full.jsonl");

    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      logPath,
      `Starting conversation update stream for ${sessionId}\n`,
      "utf8"
    );
    await parser.readNewLines(logPath);
    fs.mkdirSync(transcriptDir, { recursive: true });

    const appendTranscript = (...entries: unknown[]) => {
      fs.appendFileSync(
        transcriptPath,
        entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
        "utf8"
      );
    };
    appendTranscript(...initialEntries);
    await parser.readNewLines(logPath);

    return run({ parser, logPath, transcriptPath, appendTranscript });
  });
}

function backgroundLaunch(taskId: string): Record<string, unknown> {
  // Real agy output types every tool result "GENERIC" (never a per-tool type
  // like "RUN_COMMAND"), so launch detection keys on status alone.
  return {
    source: "MODEL",
    type: "GENERIC",
    status: "RUNNING",
    content: `Tool is running as a background task with task id: ${taskId}.`,
  };
}

function backgroundCompletion(
  taskId: string,
  result = "completed"
): Record<string, unknown> {
  return {
    source: "SYSTEM",
    type: "SYSTEM_MESSAGE",
    status: "DONE",
    content: `Task id "${taskId}" finished with result: ${result}`,
  };
}

function terminalPlannerResponse(
  content = "The resumed task is complete."
): Record<string, unknown> {
  return {
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    content,
  };
}

suite("AntigravityLogParser", () => {
  test("extracts session SYSTEM ERROR_MESSAGE as failure metadata and visible text", () => {
    // Synthetic: agy 1.5.3 was not observed writing ERROR_MESSAGE to its
    // transcript for an API error (see fixtures/harness-errors/antigravity).
    const entry = {
      source: ANTIGRAVITY_WIRE_VALUES.SYSTEM,
      type: ANTIGRAVITY_ENTRY_TYPES.ERROR_MESSAGE,
      content: "The model request was rejected by the service.",
    };
    const output = new AntigravityLogParser().extractResponse([
      {
        type: "transcript.error",
        line: entry.content,
        transcriptEntry: entry,
        timestamp: Date.now(),
      } as any,
    ]);
    assert.strictEqual(output.metadata.error, entry.content);
    assert.ok(
      output.events.some(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          (event.data as { text?: string }).text === entry.content
      )
    );
  });

  test("preserves dispatched-prompt echo matching behavior", () => {
    const parser = new AntigravityLogParser();
    const dispatchedPromptText = "Please inspect the workflow parser";
    const cases = [
      {
        name: "exact echo",
        loggedText: dispatchedPromptText,
        dispatchedPromptText,
        expected: "injected-prompt",
      },
      {
        name: "inline echo matches only the user's prompt section",
        loggedText:
          "<ctrlyokePrompt>\n<agentInstructions>generated rules</agentInstructions>\n<userPrompt>\nPlease inspect the workflow parser\n</userPrompt>\n</ctrlyokePrompt>",
        dispatchedPromptText:
          "<ctrlyokePrompt>\n<agentInstructions>generated rules</agentInstructions>\n<userPrompt>\nPlease inspect the workflow parser\n</userPrompt>\n</ctrlyokePrompt>",
        expected: "injected-prompt",
      },
      {
        name: "trailing extra text",
        loggedText: `${dispatchedPromptText} [attachment metadata]`,
        dispatchedPromptText,
        expected: "injected-prompt",
      },
      {
        name: "leading extra text",
        loggedText: `Copied from a previous turn: ${dispatchedPromptText}`,
        dispatchedPromptText,
        expected: "injected-prompt",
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
          { type: "user_input", line: testCase.loggedText },
          { dispatchedPromptText: testCase.dispatchedPromptText }
        ),
        testCase.expected,
        testCase.name
      );
    }
  });

  suite("readNewLines", () => {
    test("parses session and completion markers from plain text logs", async () => {
      const parser = new AntigravityLogParser();
      const tempDir = makeTempDir("ctrlyoke-agy-log-");
      const logPath = path.join(tempDir, "cli-20260705_120000.log");
      const sessionId = "11111111-1111-1111-1111-111111111111";

      try {
        fs.writeFileSync(
          logPath,
          [
            `Starting conversation update stream for ${sessionId}`,
            "regular log line",
            "clearing ResponsePending",
          ].join("\n") + "\n",
          "utf8"
        );

        const events = await parser.readNewLines(logPath);

        assert.strictEqual(events.length, 3);
        assert.strictEqual(events[0].type, "session.created");
        assert.strictEqual(events[1].type, "log.line");
        assert.strictEqual(events[2].type, "response.completed");
        assert.strictEqual(parser.extractSessionId(events), sessionId);
        assert.strictEqual(parser.isComplete(events[2]), true);
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("buffers split session and completion lines until their newline arrives", async () => {
      const parser = new AntigravityLogParser();
      const tempDir = makeTempDir("ctrlyoke-agy-partial-");
      const logPath = path.join(tempDir, "cli-20261014_120000.log");
      const sessionId = "11111111-2222-3333-4444-555555555555";
      try {
        fs.writeFileSync(
          logPath,
          "Starting conversation update stream for 11111111-2222-3333-",
          "utf8"
        );
        assert.deepStrictEqual(await parser.readNewLines(logPath), []);
        fs.appendFileSync(logPath, "4444-555555555555\n", "utf8");
        const sessionEvents = await parser.readNewLines(logPath);
        assert.strictEqual(
          sessionEvents.filter((event) => event.type === "session.created")
            .length,
          1
        );
        assert.strictEqual(parser.extractSessionId(sessionEvents), sessionId);

        fs.appendFileSync(logPath, "Stream completed, clearing Respon", "utf8");
        assert.deepStrictEqual(await parser.readNewLines(logPath), []);
        fs.appendFileSync(logPath, "sePending\n", "utf8");
        const completionEvents = await parser.readNewLines(logPath);
        assert.strictEqual(
          completionEvents.filter(
            (event) => event.type === "response.completed"
          ).length,
          1
        );
        assert.deepStrictEqual(await parser.readNewLines(logPath), []);
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("decodes a UTF-8 character split across appends", async () => {
      const parser = new AntigravityLogParser();
      const tempDir = makeTempDir("ctrlyoke-agy-utf8-");
      const logPath = path.join(tempDir, "cli-20261014_120000.log");
      const character = "€";
      const bytes = Buffer.from(`value ${character}\n`, "utf8");
      try {
        fs.writeFileSync(logPath, bytes.subarray(0, 8));
        await parser.readNewLines(logPath);
        fs.appendFileSync(logPath, bytes.subarray(8));
        const events = await parser.readNewLines(logPath);
        assert.strictEqual(
          (events[0] as BaseCliEvent & { line?: string }).line,
          `value ${character}`
        );
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("tails follow-ups from the transcript when the discovered Go log stays stale", async () => {
      await withAntigravityTranscriptSession(
        [terminalPlannerResponse("The workflow response.")],
        async ({ parser, logPath, appendTranscript }) => {
          const originalLogSize = fs.statSync(logPath).size;
          const observed: BaseCliEvent[] = [];
          const watcher = parser.watchLogFile(
            logPath,
            (event) => observed.push(event),
            new Date(0)
          );

          try {
            appendTranscript(
              {
                source: "USER_EXPLICIT",
                type: "USER_INPUT",
                status: "DONE",
                content:
                  "<USER_REQUEST>\nDid the first MCP call fail?\n</USER_REQUEST>",
              },
              terminalPlannerResponse("Yes, then the MCP call succeeded.")
            );

            const deadline = Date.now() + 2_000;
            while (
              observed.filter((event) => event.type !== "log.line").length <
                2 &&
              Date.now() < deadline
            ) {
              await new Promise((resolve) => setTimeout(resolve, 10));
            }

            assert.strictEqual(
              fs.statSync(logPath).size,
              originalLogSize,
              "the discovered Go log must remain untouched"
            );
            assert.deepStrictEqual(
              observed.map((event) => event.type),
              ["user_input", "transcript.planner"]
            );
            assert.strictEqual(
              parser.extractUserSteerText(observed[0]),
              "Did the first MCP call fail?"
            );
            assert.strictEqual(
              (
                parser.extractStructuredEventsFromEvent(observed[1])[0]
                  .data as {
                  text: string;
                }
              ).text,
              "Yes, then the MCP call succeeded."
            );
          } finally {
            watcher.close();
          }
        }
      );
    });

    test("uses transcript_full as the sole authoritative user-input source", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const sessionId = "55555555-5555-5555-5555-555555555555";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const transcriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          sessionId,
          ".system_generated",
          "logs"
        );
        const logPath = path.join(logDir, "cli-20260705_120000.log");
        const fullPath = path.join(transcriptDir, "transcript_full.jsonl");
        const compactPath = path.join(transcriptDir, "transcript.jsonl");
        const injected =
          "<USER_REQUEST>\nFollow instructions in c:/workspace/request.prompt.md\n</USER_REQUEST>\n" +
          "<ADDITIONAL_METADATA>ignored wrapper</ADDITIONAL_METADATA>";

        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          logPath,
          `Starting conversation update stream for ${sessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);

        fs.mkdirSync(transcriptDir, { recursive: true });
        fs.writeFileSync(
          fullPath,
          [
            JSON.stringify({
              source: "USER_EXPLICIT",
              type: "USER_INPUT",
              status: "DONE",
              content: injected,
            }),
            JSON.stringify({
              source: "USER_EXPLICIT",
              type: "USER_INPUT",
              status: "DONE",
              content: "please inspect the generated file",
            }),
          ].join("\n") + "\n",
          "utf8"
        );
        fs.writeFileSync(
          compactPath,
          JSON.stringify({
            source: "USER_EXPLICIT",
            type: "USER_INPUT",
            status: "DONE",
            content: "this compact-only duplicate must not appear",
          }) + "\n",
          "utf8"
        );

        const events = await parser.readNewLines(logPath);
        assert.deepStrictEqual(
          events.map((event) => event.line),
          [
            "Follow instructions in c:/workspace/request.prompt.md",
            "please inspect the generated file",
          ]
        );
        assert.strictEqual(
          parser.classifyUserEvent(events[0], {
            dispatchedPromptText:
              "Follow instructions in c:/workspace/request.prompt.md",
          }),
          "injected-prompt"
        );
        assert.strictEqual(
          parser.classifyUserEvent(events[1], {
            dispatchedPromptText:
              "Follow instructions in c:/workspace/request.prompt.md",
          }),
          "human-steer"
        );
      });
    });

    test("falls back to transcript.jsonl only when transcript_full.jsonl is absent", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const sessionId = "66666666-6666-6666-6666-666666666666";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const transcriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          sessionId,
          ".system_generated",
          "logs"
        );
        const logPath = path.join(logDir, "cli-20260705_120000.log");
        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          logPath,
          `Starting conversation update stream for ${sessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);
        fs.mkdirSync(transcriptDir, { recursive: true });
        fs.writeFileSync(
          path.join(transcriptDir, "transcript.jsonl"),
          JSON.stringify({
            source: "USER_EXPLICIT",
            type: "USER_INPUT",
            status: "DONE",
            content: "legacy compact prompt",
          }) + "\n",
          "utf8"
        );

        const events = await parser.readNewLines(logPath);
        assert.strictEqual(events.length, 1);
        assert.strictEqual(events[0].line, "legacy compact prompt");
      });
    });

    test("emits catch-up transcript entries before Go completion and resumes after partial appends", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const sessionId = "88888888-8888-8888-8888-888888888888";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const transcriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          sessionId,
          ".system_generated",
          "logs"
        );
        const logPath = path.join(logDir, "cli-20260705_120000.log");
        const transcriptPath = path.join(
          transcriptDir,
          "transcript_full.jsonl"
        );
        const launch = {
          source: "MODEL",
          type: "GENERIC",
          status: "RUNNING",
          content:
            "Tool is running as a background task with task id: session/task-2.",
        };
        const completion = {
          source: "SYSTEM",
          type: "SYSTEM_MESSAGE",
          status: "DONE",
          content: 'Task id "session/task-2" finished with result: completed',
        };
        const initial = {
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Initial assistant output",
        };
        const resumed = {
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          status: "DONE",
          content: "Resumed assistant output",
        };

        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          logPath,
          `Starting conversation update stream for ${sessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);
        fs.mkdirSync(transcriptDir, { recursive: true });
        fs.writeFileSync(
          transcriptPath,
          JSON.stringify(launch) + "\n" + JSON.stringify(initial) + "\n",
          "utf8"
        );
        const initialEvents = await parser.readNewLines(logPath);
        assert.strictEqual(parser.hasPendingBackgroundWork(), true);

        fs.appendFileSync(
          transcriptPath,
          JSON.stringify(completion) + "\n" + JSON.stringify(resumed) + "\n",
          "utf8"
        );
        fs.appendFileSync(logPath, "clearing ResponsePending\n", "utf8");
        const catchUpEvents = await parser.readNewLines(logPath);
        assert.deepStrictEqual(
          catchUpEvents.map((event) => event.type),
          ["transcript.tool", "transcript.planner", "response.completed"]
        );
        assert.strictEqual(parser.hasPendingBackgroundWork(), false);

        const partialLine = JSON.stringify({
          ...resumed,
          content: "Partial resumed output",
        });
        fs.appendFileSync(transcriptPath, partialLine.slice(0, -3), "utf8");
        assert.deepStrictEqual(await parser.readNewLines(logPath), []);
        fs.appendFileSync(transcriptPath, partialLine.slice(-3) + "\n", "utf8");
        const resumedEvents = await parser.readNewLines(logPath);
        assert.deepStrictEqual(
          resumedEvents.map((event) => event.type),
          ["transcript.planner"]
        );

        const response = parser.extractResponse([
          ...initialEvents,
          ...catchUpEvents,
          ...resumedEvents,
        ]);
        assert.deepStrictEqual(
          response.events
            .filter((event) => event.type === CLI_EVENT_TYPES.TEXT)
            .map((event) => (event.data as { text: string }).text),
          [
            "Initial assistant output",
            "Resumed assistant output",
            "Partial resumed output",
          ]
        );
      });
    });

    test("tracks overlapping tasks independently and keeps the resume latch through failures", async () => {
      await withAntigravityTranscriptSession(
        [
          backgroundLaunch("session/task-1"),
          backgroundLaunch("session/task-2"),
        ],
        async ({ parser, appendTranscript }) => {
          assert.strictEqual(parser.hasPendingBackgroundWork(), true);

          appendTranscript(backgroundCompletion("session/task-1", "failed"));
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), true);

          appendTranscript(backgroundCompletion("session/task-2", "failed"));
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), true);

          appendTranscript(terminalPlannerResponse());
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), false);
        }
      );
    });

    test("ignores unmatched system notifications and only consumes the matching task", async () => {
      await withAntigravityTranscriptSession(
        [
          backgroundLaunch("session/task-1"),
          backgroundLaunch("session/task-2"),
        ],
        async ({ parser, appendTranscript }) => {
          appendTranscript(backgroundCompletion("session/unknown"));
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), true);

          appendTranscript(backgroundCompletion("session/task-1"));
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), true);
        }
      );
    });

    test("unblocks immediately once a catch-up read consumes both the notification and the resumed terminal response", async () => {
      // Antigravity runs no stale-stop guard: its transcript watcher polls
      // independently of Stop-hook timing, so once a single catch-up read
      // has consumed the notification and the terminal planner response,
      // completion is no longer blocked — there is no extra check to wait
      // out for a follow-up Stop hook that a finished agy turn never emits.
      await withAntigravityTranscriptSession(
        [backgroundLaunch("session/task-1")],
        async ({ parser, appendTranscript }) => {
          appendTranscript(
            backgroundCompletion("session/task-1"),
            terminalPlannerResponse()
          );
          const events = await parser.readNewLines("unused.log");
          assert.deepStrictEqual(
            events.map((event) => event.type),
            ["transcript.tool", "transcript.planner"]
          );
          assert.strictEqual(parser.hasPendingBackgroundWork(), false);
        }
      );
    });

    test("keeps a new launch pending while the resumed turn is still active", async () => {
      await withAntigravityTranscriptSession(
        [backgroundLaunch("session/task-1")],
        async ({ parser, appendTranscript }) => {
          appendTranscript(
            backgroundCompletion("session/task-1"),
            {
              source: "MODEL",
              type: "PLANNER_RESPONSE",
              status: "DONE",
              content: "I will start another background task.",
              tool_calls: [{ name: "run_command", args: {} }],
            },
            backgroundLaunch("session/task-2")
          );
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), true);

          appendTranscript(backgroundCompletion("session/task-2"));
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), true);

          appendTranscript(terminalPlannerResponse());
          await parser.readNewLines("unused.log");
          assert.strictEqual(parser.hasPendingBackgroundWork(), false);
        }
      );
    });

    test("clears provider background state when a new session is discovered", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const firstSessionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        const secondSessionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const firstTranscriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          firstSessionId,
          ".system_generated",
          "logs"
        );
        const secondTranscriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          secondSessionId,
          ".system_generated",
          "logs"
        );
        const logPath = path.join(logDir, "cli-20260705_120000.log");
        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          logPath,
          `Starting conversation update stream for ${firstSessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);
        fs.mkdirSync(firstTranscriptDir, { recursive: true });
        fs.writeFileSync(
          path.join(firstTranscriptDir, "transcript_full.jsonl"),
          JSON.stringify(backgroundLaunch("session/task-1")) + "\n",
          "utf8"
        );
        await parser.readNewLines(logPath);
        assert.strictEqual(parser.hasPendingBackgroundWork(), true);

        fs.mkdirSync(secondTranscriptDir, { recursive: true });
        // A new conversation in the same process is logged as "Created".
        fs.appendFileSync(
          logPath,
          `Created conversation ${secondSessionId} (backend=BACKEND_TYPE_UNSPECIFIED)\nStarting conversation update stream for ${secondSessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);
        assert.strictEqual(parser.hasPendingBackgroundWork(), false);
      });
    });

    test("keeps the main session when a workspace path or a subagent conversation shows a UUID", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const pathId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        const mainId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        const childId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const transcriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          mainId,
          ".system_generated",
          "logs"
        );
        const logPath = path.join(logDir, "cli-20261107_073112.log");
        fs.mkdirSync(logDir, { recursive: true });
        fs.mkdirSync(transcriptDir, { recursive: true });
        // agy 1.5.2: the workspace path comes first, the child's update
        // stream after the parent's own markers.
        fs.writeFileSync(
          logPath,
          [
            `E1107 07:31:12.322526 1 errorreport.go:273] failed to get git info for workspace C:\\tmp\\${pathId}\\ws: reference not found`,
            `I1107 07:31:13.441069 1 server.go:1233] Created conversation ${mainId} (backend=BACKEND_TYPE_UNSPECIFIED)`,
            `I1107 07:31:13.442625 1 server.go:1251] Starting conversation update stream for ${mainId}`,
            `I1107 07:31:13.442625 1 session.go:201] Print mode: conversation=${mainId}, sending message`,
            "",
          ].join("\n"),
          "utf8"
        );
        fs.writeFileSync(
          path.join(transcriptDir, "transcript_full.jsonl"),
          JSON.stringify(backgroundLaunch("session/task-1")) + "\n",
          "utf8"
        );
        const first = await parser.readNewLines(logPath);
        assert.strictEqual(parser.extractSessionId(first), mainId);
        assert.strictEqual(parser.hasPendingBackgroundWork(), true);

        fs.appendFileSync(
          logPath,
          `I1107 07:31:20.268747 335 server.go:1251] Starting conversation update stream for ${childId}\n`,
          "utf8"
        );
        const later = await parser.readNewLines(logPath);
        // The child did not take over: the parent's state is intact.
        assert.strictEqual(parser.extractSessionId(later), mainId);
        assert.strictEqual(parser.hasPendingBackgroundWork(), true);
      });
    });
  });

  suite("AntigravityTranscriptReader", () => {
    function entry(content: string, step_index: number) {
      return {
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        step_index,
        content,
      };
    }

    test("emits appended entries once and preserves file order", async () => {
      const tempDir = makeTempDir("ctrlyoke-agy-tail-");
      const transcriptPath = path.join(tempDir, "transcript_full.jsonl");
      const reader = new AntigravityTranscriptReader();
      try {
        fs.writeFileSync(
          transcriptPath,
          JSON.stringify(entry("first", 3)) + "\n",
          "utf8"
        );
        assert.deepStrictEqual(
          (await reader.readRecords(transcriptPath)).map(
            (record) => record.entry.content
          ),
          ["first"]
        );
        fs.appendFileSync(
          transcriptPath,
          JSON.stringify(entry("second", 2)) + "\n",
          "utf8"
        );
        assert.deepStrictEqual(
          (await reader.readRecords(transcriptPath)).map(
            (record) => record.entry.content
          ),
          ["second"]
        );
        assert.deepStrictEqual(await reader.readRecords(transcriptPath), []);
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("emits each entry once when reads overlap", async () => {
      const tempDir = makeTempDir("ctrlyoke-agy-race-");
      const transcriptPath = path.join(tempDir, "transcript_full.jsonl");
      const reader = new AntigravityTranscriptReader();
      try {
        fs.writeFileSync(
          transcriptPath,
          [entry("first", 1), entry("second", 2)]
            .map((item) => JSON.stringify(item))
            .join("\n") + "\n",
          "utf8"
        );

        // CliLogMonitor drives readNewLines from the fs.watch callback, the
        // initial/catch-up reads and the drain loop without awaiting between
        // them; overlapping reads must not replay the same byte range.
        const batches = await Promise.all([
          reader.readRecords(transcriptPath),
          reader.readRecords(transcriptPath),
          reader.readRecords(transcriptPath),
        ]);

        const contents = batches.flatMap((batch) =>
          batch.map((record) => record.entry.content)
        );
        assert.deepStrictEqual(contents, ["first", "second"]);

        const lineNumbers = batches.flatMap((batch) =>
          batch.map((record) => record.lineNumber)
        );
        assert.deepStrictEqual(lineNumbers, [0, 1]);

        fs.appendFileSync(
          transcriptPath,
          JSON.stringify(entry("third", 3)) + "\n",
          "utf8"
        );
        const appended = await Promise.all([
          reader.readRecords(transcriptPath),
          reader.readRecords(transcriptPath),
        ]);
        assert.deepStrictEqual(
          appended.flat().map((record) => record.entry.content),
          ["third"]
        );
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("preserves incremental read offset when the retained prefix splits a multi-byte character", async () => {
      const tempDir = makeTempDir("ctrlyoke-agy-utf8-");
      const transcriptPath = path.join(tempDir, "transcript_full.jsonl");
      const reader = new AntigravityTranscriptReader();
      try {
        // Long enough that the 128-byte prefix window lands mid-character:
        // '•' and '↩' are 3 bytes each, '🚀' is 4.
        const utf8Content = "• UTF-8 ↩ 🚀 ".repeat(12);
        fs.writeFileSync(
          transcriptPath,
          JSON.stringify(entry(utf8Content, 1)) + "\n",
          "utf8"
        );
        const firstBatch = await reader.readRecords(transcriptPath);
        assert.strictEqual(firstBatch.length, 1);
        assert.strictEqual(firstBatch[0].entry.content, utf8Content);

        // Appending must not look like a rewrite to the prefix check.
        fs.appendFileSync(
          transcriptPath,
          JSON.stringify(entry("second entry", 2)) + "\n",
          "utf8"
        );
        const secondBatch = await reader.readRecords(transcriptPath);
        assert.strictEqual(secondBatch.length, 1);
        assert.strictEqual(secondBatch[0].entry.content, "second entry");

        assert.deepStrictEqual(await reader.readRecords(transcriptPath), []);
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("holds a partial trailing line until the next append", async () => {
      const tempDir = makeTempDir("ctrlyoke-agy-tail-");
      const transcriptPath = path.join(tempDir, "transcript_full.jsonl");
      const reader = new AntigravityTranscriptReader();
      const serialized = JSON.stringify(entry("partial", 1));
      try {
        fs.writeFileSync(transcriptPath, serialized.slice(0, -4), "utf8");
        assert.deepStrictEqual(await reader.readRecords(transcriptPath), []);
        fs.appendFileSync(transcriptPath, serialized.slice(-4) + "\n", "utf8");
        const entries = await reader.readRecords(transcriptPath);
        assert.strictEqual(entries.length, 1);
        assert.strictEqual(entries[0].entry.content, "partial");
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("restarts from the beginning when a transcript is replaced or truncated", async () => {
      const tempDir = makeTempDir("ctrlyoke-agy-tail-");
      const transcriptPath = path.join(tempDir, "transcript_full.jsonl");
      const reader = new AntigravityTranscriptReader();
      try {
        fs.writeFileSync(
          transcriptPath,
          JSON.stringify(entry("original", 1)) + "\n",
          "utf8"
        );
        assert.strictEqual(
          (await reader.readRecords(transcriptPath)).length,
          1
        );
        fs.writeFileSync(
          transcriptPath,
          JSON.stringify(entry("replacement", 1)) + "\n",
          "utf8"
        );
        const replacement = await reader.readRecords(transcriptPath);
        assert.strictEqual(replacement.length, 1);
        assert.strictEqual(replacement[0].entry.content, "replacement");
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("skips malformed and unknown transcript variants safely", async () => {
      const tempDir = makeTempDir("ctrlyoke-agy-tail-");
      const transcriptPath = path.join(tempDir, "transcript_full.jsonl");
      const reader = new AntigravityTranscriptReader();
      try {
        fs.writeFileSync(
          transcriptPath,
          [
            "not json",
            JSON.stringify({ source: "MODEL", type: "UNKNOWN" }),
            JSON.stringify(entry("valid", 4)),
          ].join("\n") + "\n",
          "utf8"
        );
        const entries = await reader.readRecords(transcriptPath);
        assert.strictEqual(entries.length, 1);
        assert.strictEqual(entries[0].entry.content, "valid");
      } finally {
        removeTempDir(tempDir);
      }
    });
  });

  suite("transcript mapping", () => {
    test("does not infer non-command success from exit-code text in content", () => {
      const fileRead = AntigravityToolEventBuilder.build({
        call: { name: "view_file", args: { AbsolutePath: "log.txt" } },
        result: {
          source: "MODEL",
          type: "GENERIC",
          status: "DONE",
          content: "log output: exit code: 1",
        },
        timestamp: 1,
      });
      assert.strictEqual(fileRead[0].type, CLI_EVENT_TYPES.FILE_READ);
      assert.strictEqual(
        (fileRead[0].data as { status: string }).status,
        OPERATION_STATUS.COMPLETED
      );

      const command = AntigravityToolEventBuilder.build({
        call: { name: "run_command", args: { CommandLine: "false" } },
        result: {
          source: "MODEL",
          type: "GENERIC",
          status: "DONE",
          content: "Exit code: 1\nOutput:\n",
        },
        timestamp: 2,
      });
      assert.strictEqual(command[0].type, CLI_EVENT_TYPES.BASH_COMMAND);
      assert.strictEqual(
        (command[0].data as { status: string }).status,
        OPERATION_STATUS.FAILED
      );

      const loggedFailure = AntigravityToolEventBuilder.build({
        call: { name: "run_command", args: { CommandLine: "cat ci.log" } },
        result: {
          source: "MODEL",
          type: "GENERIC",
          status: "DONE",
          content: "Exit code: 0\nOutput:\nExit code: 1\n",
        },
        timestamp: 3,
      });
      assert.strictEqual(
        (loggedFailure[0].data as { status: string }).status,
        OPERATION_STATUS.COMPLETED
      );
    });

    test("attributes a server-only resource call to that server", () => {
      const events = AntigravityToolEventBuilder.build({
        call: { name: "list_resources", args: { ServerName: "ctrlyoke" } },
        result: {
          source: "MODEL",
          type: "GENERIC",
          status: "DONE",
          content: "MCP server ctrlyoke does not have any resources",
        },
        timestamp: 1,
      });
      assert.strictEqual(events[0].type, CLI_EVENT_TYPES.MCP_TOOL_CALL);
      const data = events[0].data as { server: string; tool: string };
      assert.deepStrictEqual(
        { server: data.server, tool: data.tool },
        { server: "ctrlyoke", tool: "list_resources" }
      );
    });

    test("maps text, thinking, user messages, and checkpoints in arrival order", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const sessionId = "77777777-7777-7777-7777-777777777777";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const transcriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          sessionId,
          ".system_generated",
          "logs"
        );
        const logPath = path.join(logDir, "cli-20260705_120000.log");
        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          logPath,
          `Starting conversation update stream for ${sessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);
        fs.mkdirSync(transcriptDir, { recursive: true });
        const transcriptPath = path.join(
          transcriptDir,
          "transcript_full.jsonl"
        );
        fs.writeFileSync(
          transcriptPath,
          [
            {
              source: "USER_EXPLICIT",
              type: "USER_INPUT",
              status: "DONE",
              content:
                "<USER_REQUEST>\nFollow instructions in request.prompt.md\n</USER_REQUEST>",
            },
            {
              source: "USER_EXPLICIT",
              type: "USER_INPUT",
              status: "DONE",
              content: "please also inspect the output",
            },
            {
              step_index: 8,
              source: "MODEL",
              type: "PLANNER_RESPONSE",
              status: "DONE",
              content: "I will inspect the output.",
              thinking: "First I need to inspect the output carefully.",
              tool_calls: [
                {
                  name: "view_file",
                  args: { AbsolutePath: "C:/workspace/output.txt" },
                },
              ],
            },
            {
              // Baseline scaffold every conversation gets — never a compaction.
              step_index: 2,
              source: "SYSTEM",
              type: "CHECKPOINT",
              status: "DONE",
              content: "{{ CHECKPOINT 0 }}",
            },
            {
              step_index: 10,
              source: "SYSTEM",
              type: "CHECKPOINT",
              status: "DONE",
              content: "{{ CHECKPOINT 1 }}",
            },
            {
              source: "MODEL",
              type: "PLANNER_RESPONSE",
              status: "RUNNING",
              content: "must be ignored",
            },
            {
              source: "MODEL",
              type: "UNRECOGNIZED_VARIANT",
              status: "DONE",
              content: "must also be ignored",
            },
          ]
            .map((entry) => JSON.stringify(entry))
            .join("\n") + "\n",
          "utf8"
        );

        const events = await parser.readNewLines(logPath);
        assert.deepStrictEqual(
          events.map((event) => event.type),
          [
            "user_input",
            "user_input",
            "transcript.planner",
            "transcript.checkpoint",
          ]
        );
        assert.strictEqual(
          parser.classifyUserEvent(events[0], {
            dispatchedPromptText: "Follow instructions in request.prompt.md",
          }),
          "injected-prompt"
        );
        assert.strictEqual(
          parser.classifyUserEvent(events[1], {
            dispatchedPromptText: "Follow instructions in request.prompt.md",
          }),
          "human-steer"
        );

        const planner = events[2] as BaseCliEvent & {
          eventId: string;
          plannerToolCalls: Array<{ name: string }>;
        };
        assert.ok(planner.eventId.includes("transcript_full.jsonl"));
        assert.strictEqual(planner.plannerToolCalls[0].name, "view_file");

        const mappedPlanner = parser.extractStructuredEventsFromEvent(
          events[2]
        );
        assert.deepStrictEqual(
          mappedPlanner.map((event) => event.type),
          [CLI_EVENT_TYPES.TEXT, CLI_EVENT_TYPES.THINKING]
        );
        assert.strictEqual(
          (mappedPlanner[0].data as { text: string }).text,
          "I will inspect the output."
        );
        assert.strictEqual(
          (mappedPlanner[1].data as { text: string }).text,
          "First I need to inspect the output carefully."
        );
        const checkpoint = parser.extractStructuredEventsFromEvent(events[3]);
        assert.strictEqual(checkpoint[0].type, CLI_EVENT_TYPES.COMPACTION);
        assert.strictEqual(
          (checkpoint[0].data as { summary?: string }).summary,
          "{{ CHECKPOINT 1 }}"
        );

        assert.deepStrictEqual(await parser.readNewLines(logPath), []);
        fs.appendFileSync(
          transcriptPath,
          JSON.stringify({
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            status: "DONE",
            content: "A later response",
          }) + "\n",
          "utf8"
        );
        const appended = await parser.readNewLines(logPath);
        assert.strictEqual(appended.length, 1);
        assert.notStrictEqual(
          (appended[0] as BaseCliEvent & { eventId: string }).eventId,
          planner.eventId
        );
      });
    });

    test("maps ask_question calls and answers into a semantic question event", async () => {
      await withAntigravityTranscriptSession(
        [],
        async ({ parser, logPath, appendTranscript }) => {
          appendTranscript(
            {
              source: "MODEL",
              type: "PLANNER_RESPONSE",
              status: "DONE",
              created_at: "2026-08-13T21:54:12Z",
              tool_calls: [
                {
                  name: "ask_question",
                  args: {
                    questions: [
                      {
                        is_multi_select: false,
                        question: "What's your favorite animal?",
                        options: [
                          "(Recommended) dog - Loyal and playful companion.\nASCII Art:\n / \\__",
                          "cat - Curious and independent.\nASCII Art:\n /\\_/\\\n( o.o )",
                          "snake - Sleek and quiet reptile.\nASCII Art:\n  ~~\\",
                          {
                            label: "bird",
                            description: "A colorful flyer.",
                            preview: " /\\",
                          },
                          {
                            label: "fox",
                            description: 42,
                            preview: false,
                          },
                          7,
                        ],
                      },
                    ],
                  },
                },
              ],
            },
            {
              source: "MODEL",
              type: "ASK_QUESTION",
              status: "DONE",
              created_at: "2026-08-13T21:54:43Z",
              content:
                "Created At: 2026-08-13T21:54:14-05:00\n" +
                "Completed At: 2026-08-13T21:54:43-05:00\n" +
                "A1: snake - Sleek and quiet reptile.\n" +
                "ASCII Art:\n" +
                "  ~~\\",
            }
          );
          const events = await parser.readNewLines(logPath);
          const structured = events.flatMap((event) =>
            parser.extractStructuredEventsFromEvent(event)
          );

          assert.deepStrictEqual(
            structured.map((event) => event.type),
            [
              CLI_EVENT_TYPES.ASK_USER_QUESTION,
              CLI_EVENT_TYPES.ASK_USER_QUESTION,
            ]
          );

          const initiated = structured[0].data as AskUserQuestionData;
          assert.strictEqual(initiated.status, OPERATION_STATUS.INITIATED);
          assert.strictEqual(
            initiated.questions[0].question,
            "What's your favorite animal?"
          );
          assert.deepStrictEqual(
            initiated.questions[0].options.map((option) => option.label),
            ["dog", "cat", "snake", "bird", "fox", ""]
          );
          assert.deepStrictEqual(initiated.questions[0].options[3], {
            label: "bird",
            description: "A colorful flyer.",
            preview: " /\\",
          });
          assert.deepStrictEqual(initiated.questions[0].options[4], {
            label: "fox",
            description: undefined,
            preview: undefined,
          });
          assert.deepStrictEqual(initiated.questions[0].options[5], {
            label: "",
          });
          assert.strictEqual(
            initiated.questions[0].options[1].description,
            "Curious and independent."
          );
          assert.strictEqual(
            initiated.questions[0].options[1].preview,
            " /\\_/\\\n( o.o )"
          );

          const completed = structured[1].data as AskUserQuestionData;
          assert.strictEqual(completed.status, OPERATION_STATUS.COMPLETED);
          assert.strictEqual(completed.questions[0].answer, "snake");
          assert.strictEqual(completed.questions[0].answerPreview, "  ~~\\");

          const output = parser.extractResponse(events);
          assert.strictEqual(
            output.events.filter(
              (event) => event.type === CLI_EVENT_TYPES.ASK_USER_QUESTION
            ).length,
            2
          );
          assert.strictEqual(
            output.events.filter(
              (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
            ).length,
            0
          );
        }
      );
    });

    test("maps view_file line-range reads and confirms them from the rendered summary", async () => {
      await withAntigravityTranscriptSession(
        [],
        async ({ parser, logPath, appendTranscript }) => {
          appendTranscript(
            {
              source: "MODEL",
              type: "PLANNER_RESPONSE",
              status: "DONE",
              created_at: "2026-09-01T14:44:09Z",
              tool_calls: [
                {
                  name: "view_file",
                  args: {
                    AbsolutePath: "C:/workspace/src/index.ts",
                    StartLine: 384,
                    EndLine: 428,
                  },
                },
              ],
            },
            {
              source: "MODEL",
              type: "GENERIC",
              status: "DONE",
              created_at: "2026-09-01T14:44:11Z",
              content:
                "File Path: `file:///C:/workspace/src/index.ts`\n" +
                "Total Lines: 488\n" +
                "Total Bytes: 15343\n" +
                "Showing lines 384 to 428\n" +
                "384: export const FileReadOutput = () => {",
            }
          );

          const events = await parser.readNewLines(logPath);
          const output = parser.extractResponse(events);
          const read = output.events.find(
            (event) => event.type === CLI_EVENT_TYPES.FILE_READ
          );
          assert.ok(read);
          assert.strictEqual(
            (read?.data as { lineStart?: number }).lineStart,
            384
          );
          assert.strictEqual((read?.data as { lineEnd?: number }).lineEnd, 428);
        }
      );
    });

    test("does not surface a line range for a whole-file view_file read", async () => {
      await withAntigravityTranscriptSession(
        [],
        async ({ parser, logPath, appendTranscript }) => {
          appendTranscript(
            {
              source: "MODEL",
              type: "PLANNER_RESPONSE",
              status: "DONE",
              created_at: "2026-09-01T14:44:08Z",
              tool_calls: [
                {
                  name: "view_file",
                  args: { AbsolutePath: "C:/workspace/small.txt" },
                },
              ],
            },
            {
              source: "MODEL",
              type: "GENERIC",
              status: "DONE",
              created_at: "2026-09-01T14:44:09Z",
              content:
                "File Path: `file:///C:/workspace/small.txt`\n" +
                "Total Lines: 1\n" +
                "Total Bytes: 306\n" +
                "Showing lines 1 to 1\n" +
                "1: hello world",
            }
          );

          const events = await parser.readNewLines(logPath);
          const output = parser.extractResponse(events);
          const read = output.events.find(
            (event) => event.type === CLI_EVENT_TYPES.FILE_READ
          );
          assert.ok(read);
          assert.strictEqual(
            (read?.data as { lineStart?: number }).lineStart,
            undefined
          );
          assert.strictEqual(
            (read?.data as { lineEnd?: number }).lineEnd,
            undefined
          );
        }
      );
    });

    test("maps agy 1.5 read_file/edit_file/write_file calls to file operations", async () => {
      // Shapes captured from agy 1.5.20 (identical in print and interactive
      // mode); only the paths are anonymized.
      const timing =
        "Created At: 2026-11-30T10:42:10-06:00\n" +
        "Completed At: 2026-11-30T10:42:10-06:00\n" +
        "Created At: 2026-11-30T10:42:10-06:00\n" +
        "Completed At: 2026-11-30T10:42:10-06:00\n";
      const failureTiming =
        "Created At: 2026-11-30T10:42:21-06:00\n" +
        "Completed At: 2026-11-30T10:42:21-06:00\n";
      const file = "/workspace/sample.txt";
      const created = "/workspace/created.txt";
      const call = (name: string, args: Record<string, unknown>) => ({
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-11-30T16:42:08Z",
        tool_calls: [{ name, args }],
      });
      const done = (content: string) => ({
        source: "MODEL",
        type: "GENERIC",
        status: "DONE",
        created_at: "2026-11-30T16:42:10Z",
        content: timing + content,
      });
      const failed = (error: string) => ({
        source: "MODEL",
        type: "GENERIC",
        status: "ERROR",
        error,
        created_at: "2026-11-30T16:42:21Z",
        content: `${failureTiming}Encountered error in step execution: ${error}`,
      });

      await withAntigravityTranscriptSession(
        [],
        async ({ parser, logPath, appendTranscript }) => {
          appendTranscript(
            call("read_file", { Path: file }),
            done("Showing lines 1-40 of 40\n1: line 1\n2: line 2"),
            call("read_file", { EndLine: 15, Path: file, StartLine: 10 }),
            done("Showing lines 10-15 of 40\n10: line 10\n15: line 15"),
            call("edit_file", {
              Path: file,
              Replacement: "line twelve",
              Target: "line 12",
            }),
            done(
              `Made 1 replacement in ${file} starting at line 12 (+1/-1 lines).`
            ),
            call("edit_file", {
              Path: file,
              Replacement: "x",
              Target: "this text does not exist",
            }),
            failed(
              "target content not found in the file; the Target must exactly match existing file text, including whitespace"
            ),
            call("edit_file", { Path: file, Replacement: "", Target: "x" }),
            done(
              `Made 2 replacements in ${file} starting at line 2 (+0/-2 lines).`
            ),
            call("read_file", { Path: "/workspace/missing-file.txt" }),
            failed("file does not exist"),
            call("write_file", { Content: "hello\nworld", Path: created }),
            done("Created file."),
            call("write_file", {
              Content: "replaced",
              Overwrite: true,
              Path: created,
            }),
            done("Created file."),
            call("write_file", {
              Append: true,
              Content: "second",
              Path: created,
            }),
            done("Created file.")
          );

          const events = await parser.readNewLines(logPath);
          const output = parser.extractResponse(events);
          const fileEvents = output.events.filter(
            (event) =>
              event.type === CLI_EVENT_TYPES.FILE_READ ||
              event.type === CLI_EVENT_TYPES.FILE_EDIT ||
              event.type === CLI_EVENT_TYPES.FILE_WRITE
          );
          assert.strictEqual(
            output.events.filter(
              (event) => event.type === CLI_EVENT_TYPES.TOOL_CALL
            ).length,
            0,
            "no file tool may fall back to a generic tool call"
          );
          assert.deepStrictEqual(
            fileEvents.map((event) => event.type),
            [
              CLI_EVENT_TYPES.FILE_READ,
              CLI_EVENT_TYPES.FILE_READ,
              CLI_EVENT_TYPES.FILE_EDIT,
              CLI_EVENT_TYPES.FILE_EDIT,
              CLI_EVENT_TYPES.FILE_EDIT,
              CLI_EVENT_TYPES.FILE_READ,
              CLI_EVENT_TYPES.FILE_WRITE,
              CLI_EVENT_TYPES.FILE_WRITE,
              CLI_EVENT_TYPES.FILE_EDIT,
            ]
          );
          const [
            wholeRead,
            rangeRead,
            edit,
            failedEdit,
            deletion,
            failedRead,
            create,
            overwrite,
            append,
          ] = fileEvents.map((event) => event.data as unknown);

          assert.deepStrictEqual(
            {
              ...(wholeRead as FileReadData),
              content: undefined,
            },
            {
              path: file,
              content: undefined,
              success: true,
              error: undefined,
              status: OPERATION_STATUS.COMPLETED,
            }
          );
          assert.strictEqual(
            (wholeRead as FileReadData).content,
            "Showing lines 1-40 of 40\n1: line 1\n2: line 2",
            "timing headers are stripped from read content"
          );
          assert.strictEqual((rangeRead as FileReadData).lineStart, 10);
          assert.strictEqual((rangeRead as FileReadData).lineEnd, 15);

          assert.strictEqual((edit as FileEditData).path, file);
          assert.strictEqual((edit as FileEditData).oldContent, "line 12");
          assert.strictEqual((edit as FileEditData).newContent, "line twelve");
          assert.strictEqual(
            (edit as FileEditData).status,
            OPERATION_STATUS.COMPLETED
          );

          assert.strictEqual(
            (failedEdit as FileEditData).status,
            OPERATION_STATUS.FAILED
          );
          assert.match(
            (failedEdit as FileEditData).error ?? "",
            /^target content not found/
          );

          // No step database exists in this home, so the transcript's
          // Target/Replacement stay the only diff source.
          assert.strictEqual((edit as FileEditData).structuredPatch, undefined);
          assert.strictEqual((edit as FileEditData).replaceAll, false);

          assert.strictEqual((deletion as FileEditData).oldContent, "x");
          assert.strictEqual((deletion as FileEditData).newContent, "");
          assert.strictEqual((deletion as FileEditData).replaceAll, true);

          assert.strictEqual(
            (failedRead as FileReadData).path,
            "/workspace/missing-file.txt"
          );
          assert.strictEqual(
            (failedRead as FileReadData).status,
            OPERATION_STATUS.FAILED
          );
          assert.strictEqual(
            (failedRead as FileReadData).error,
            "file does not exist"
          );

          assert.strictEqual((create as FileWriteData).path, created);
          assert.strictEqual((create as FileWriteData).content, "hello\nworld");
          assert.strictEqual((overwrite as FileWriteData).content, "replaced");

          assert.strictEqual((append as FileEditData).path, created);
          assert.strictEqual((append as FileEditData).oldContent, "");
          assert.strictEqual((append as FileEditData).newContent, "second");
          assert.strictEqual(
            (append as FileEditData).structuredPatch,
            undefined
          );
        }
      );
    });

    suite("step-database diffs (agy 1.5+)", () => {
      const sessionId = "99999999-9999-4999-8999-999999999999";
      const file = "/workspace/sample.txt";
      const { ADDED, UNCHANGED } = ANTIGRAVITY_FILE_EDIT_LINE_OPS;
      const sampleLines = Array.from(
        { length: 40 },
        (_value, index) => `line ${index + 1}`
      );

      const record = (
        entry: Record<string, unknown>,
        lineNumber: number
      ): AntigravityTranscriptRecord => ({
        entry: {
          source: "MODEL",
          status: "DONE",
          created_at: "2026-11-30T16:42:10Z",
          ...entry,
        } as AntigravityTranscriptRecord["entry"],
        eventId: `event-${lineNumber}`,
        lineNumber,
      });
      /** A planner call plus its result at `stepIndex`, as agy writes them. */
      const callAndResult = (
        stepIndex: number,
        name: string,
        args: Record<string, unknown>,
        content: string,
        status = "DONE"
      ): AntigravityTranscriptRecord[] => [
        record(
          {
            type: "PLANNER_RESPONSE",
            step_index: stepIndex - 1,
            tool_calls: [{ name, args }],
          },
          stepIndex * 2
        ),
        record(
          { type: "GENERIC", status, step_index: stepIndex, content },
          stepIndex * 2 + 1
        ),
      ];
      const editPayload = (
        changes: ReadonlyMap<number, string>,
        filePath = file
      ) =>
        encodeFileEditPayload({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
          path: filePath,
          lines: editLines(sampleLines, changes),
        });
      const fileEvents = (
        parser: AntigravityLogParser,
        records: AntigravityTranscriptRecord[]
      ) =>
        parser
          .parseTranscriptRecords(records, sessionId)
          .flatMap((event) => parser.extractStructuredEventsFromEvent(event))
          .filter(
            (event) =>
              event.type === CLI_EVENT_TYPES.FILE_EDIT ||
              event.type === CLI_EVENT_TYPES.FILE_WRITE
          );

      test("edit_file and an append get real hunks from the step database", async () => {
        await withTemporaryHome((homeDir) => {
          writeAntigravityStepDatabase(homeDir, sessionId, [
            {
              idx: 2,
              payload: editPayload(
                new Map([
                  [11, "line twelve"],
                  [29, "line twelve"],
                ])
              ),
            },
            {
              idx: 4,
              payload: encodeFileEditPayload({
                kind: ANTIGRAVITY_FILE_EDIT_KINDS.WRITE,
                path: file,
                lines: [
                  ...sampleLines.map((line) => [line, UNCHANGED] as const),
                  ["second", ADDED],
                  ["", UNCHANGED],
                ],
              }),
            },
          ]);
          const parser = new AntigravityLogParser();
          const [edit, append] = fileEvents(parser, [
            ...callAndResult(
              2,
              "edit_file",
              { Path: file, Target: "line 12", Replacement: "line twelve" },
              `Made 2 replacements in ${file} starting at line 12 (+2/-2 lines).`
            ),
            ...callAndResult(
              4,
              "write_file",
              { Path: file, Content: "second\n", Append: true },
              "Created file."
            ),
          ]);

          assert.strictEqual(edit.type, CLI_EVENT_TYPES.FILE_EDIT);
          const editData = edit.data as FileEditData;
          assert.deepStrictEqual(
            editData.structuredPatch?.map((hunk) => [
              hunk.oldStart,
              hunk.newStart,
              hunk.lines.filter((line) => /^[+-]/.test(line)),
            ]),
            [
              [9, 9, ["-line 12", "+line twelve"]],
              [27, 27, ["-line 30", "+line twelve"]],
            ]
          );
          assert.strictEqual(editData.replaceAll, true);
          assert.strictEqual(editData.oldContent, "line 12");
          assert.strictEqual(editData.newContent, "line twelve");

          assert.strictEqual(append.type, CLI_EVENT_TYPES.FILE_EDIT);
          assert.deepStrictEqual(
            (append.data as FileEditData).structuredPatch,
            [
              {
                oldStart: 38,
                oldLines: 3,
                newStart: 38,
                newLines: 4,
                lines: [" line 38", " line 39", " line 40", "+second"],
              },
            ]
          );
        });
      });

      test("falls back to the transcript for a missing row, corrupt blob, other file or failed step", async () => {
        await withTemporaryHome((homeDir) => {
          writeAntigravityStepDatabase(homeDir, sessionId, [
            { idx: 2, payload: Uint8Array.from([0xff, 0xff, 0xff]) },
            {
              idx: 4,
              payload: editPayload(
                new Map([[0, "changed"]]),
                "/workspace/other.txt"
              ),
            },
            // agy writes no FileEdit for a failed step, but a stale row must
            // not be used either.
            { idx: 8, payload: editPayload(new Map([[0, "changed"]])) },
          ]);
          const parser = new AntigravityLogParser();
          const editArgs = { Path: file, Target: "line 1", Replacement: "x" };
          const made = `Made 1 replacement in ${file} starting at line 1 (+1/-1 lines).`;
          const events = fileEvents(parser, [
            ...callAndResult(2, "edit_file", editArgs, made),
            ...callAndResult(4, "edit_file", editArgs, made),
            ...callAndResult(6, "edit_file", editArgs, made),
            ...callAndResult(8, "edit_file", editArgs, "error", "ERROR"),
          ]);

          assert.strictEqual(events.length, 4);
          for (const event of events) {
            const data = event.data as FileEditData;
            assert.strictEqual(event.type, CLI_EVENT_TYPES.FILE_EDIT);
            assert.strictEqual(data.structuredPatch, undefined);
            assert.strictEqual(data.oldContent, "line 1");
            assert.strictEqual(data.newContent, "x");
          }
        });
      });

      test("create and overwrite stay FILE_WRITE without reading the database", async () => {
        await withTemporaryHome((homeDir) => {
          writeAntigravityStepDatabase(homeDir, sessionId, [
            { idx: 2, payload: editPayload(new Map([[0, "changed"]])) },
          ]);
          const parser = new AntigravityLogParser();
          const [overwrite] = fileEvents(
            parser,
            callAndResult(
              2,
              "write_file",
              { Path: file, Content: "replaced", Overwrite: true },
              "Created file."
            )
          );
          assert.strictEqual(overwrite.type, CLI_EVENT_TYPES.FILE_WRITE);
          assert.strictEqual(
            (overwrite.data as FileWriteData).content,
            "replaced"
          );
        });
      });

      test("a subagent's edit reads the child's own database", async () => {
        await withTemporaryHome(async (homeDir) => {
          const childId = "11111111-1111-4111-8111-111111111111";
          const childDir = path.join(homeDir, "child");
          fs.mkdirSync(childDir, { recursive: true });
          fs.writeFileSync(
            path.join(childDir, "transcript_full.jsonl"),
            callAndResult(
              2,
              "edit_file",
              { Path: file, Target: "line 5", Replacement: "line five" },
              `Made 1 replacement in ${file} starting at line 5 (+1/-1 lines).`
            )
              .map(({ entry }) => JSON.stringify(entry))
              .join("\n") + "\n"
          );
          writeAntigravityStepDatabase(homeDir, childId, [
            { idx: 2, payload: editPayload(new Map([[4, "line five"]])) },
          ]);
          const parser = new AntigravityLogParser();
          parser.parseTranscriptRecords(
            [
              record(
                {
                  type: "PLANNER_RESPONSE",
                  tool_calls: [
                    {
                      name: "invoke_subagent",
                      args: {
                        Subagents: JSON.stringify([
                          { Role: "Editor", Model: "inherit" },
                        ]),
                      },
                    },
                  ],
                },
                1
              ),
              record(
                {
                  type: "GENERIC",
                  content: JSON.stringify({
                    conversationId: childId,
                    logAbsoluteUri: `file://${path.join(childDir, "transcript.jsonl")}`,
                  }),
                },
                2
              ),
            ],
            sessionId
          );

          const drain = await parser.getSubagentFollower().drainToEof(100);
          const edit = drain.events.find(
            (event) => event.type === CLI_EVENT_TYPES.FILE_EDIT
          );
          assert.ok(edit, "the child's edit is mapped");
          assert.deepStrictEqual(
            (edit.data as FileEditData).structuredPatch?.[0]?.lines,
            [
              " line 2",
              " line 3",
              " line 4",
              "-line 5",
              "+line five",
              " line 6",
              " line 7",
              " line 8",
            ]
          );
        });
      });
    });
  });

  suite("extractResponse", () => {
    test("returns transcript text output and session metadata", () => {
      const parser = new AntigravityLogParser();

      const result = parser.extractResponse([
        {
          type: "log.line",
          line: "first line",
          sessionId: "22222222-2222-2222-2222-222222222222",
        },
        {
          type: "response.text",
          line: "second line",
          sessionId: "22222222-2222-2222-2222-222222222222",
        },
      ]);

      assert.strictEqual(result.metadata.harness, HARNESS_IDS.ANTIGRAVITY_CLI);
      assert.strictEqual(
        result.metadata.sessionId,
        "22222222-2222-2222-2222-222222222222"
      );
      assert.strictEqual(result.events.length, 1);
      assert.strictEqual(result.events[0].type, CLI_EVENT_TYPES.TEXT);
      assert.strictEqual(
        (result.events[0].data as { text: string }).text,
        "second line"
      );
    });

    test("includes exact context window usage from parsed events when available", () => {
      const parser = new AntigravityLogParser();

      const result = parser.extractResponse([
        {
          type: "response.text",
          line: "answer",
          sessionId: "22222222-2222-2222-2222-222222222222",
          contextWindowUsedTokens: 42,
          contextWindowSize: 1_000_000,
          outputTokens: 3,
          currentUsage: {
            inputTokens: 17,
            outputTokens: 2,
            cacheCreationInputTokens: 5,
            cacheReadInputTokens: 11,
          },
        },
      ]);

      assert.strictEqual(result.metadata.usage?.contextWindowUsedTokens, 42);
      assert.strictEqual(result.metadata.usage?.contextWindowSize, 1_000_000);
      assert.strictEqual(result.metadata.usage?.inputTokens, 17);
      assert.strictEqual(result.metadata.usage?.outputTokens, 2);
      assert.strictEqual(result.metadata.usage?.totalTokens, 19);
      assert.strictEqual(result.metadata.usage?.cacheCreatedTokens, 5);
      assert.strictEqual(result.metadata.usage?.cachedInputTokens, 11);
    });

    test("uses the latest statusline snapshot when interactive events have no usage", () => {
      const parser = new AntigravityLogParser();

      parser.setStatuslineSnapshot({
        model: { id: "gemini-test" },
        context_window: {
          total_input_tokens: 1_000,
          total_output_tokens: 200,
          context_window_size: 10_000,
          current_usage: {
            input_tokens: 120,
            output_tokens: 7,
            cache_creation_input_tokens: 40,
            cache_read_input_tokens: 30,
          },
        },
      });

      const result = parser.extractResponse([
        { type: "response.text", line: "answer" },
      ]);

      assert.strictEqual(result.metadata.usage?.inputTokens, 120);
      assert.strictEqual(result.metadata.usage?.outputTokens, 7);
      assert.strictEqual(result.metadata.usage?.totalTokens, 127);
      assert.strictEqual(result.metadata.usage?.cachedInputTokens, 30);
      assert.strictEqual(result.metadata.usage?.cacheCreatedTokens, 40);
      assert.strictEqual(result.metadata.usage?.contextWindowUsedTokens, 1_200);
      assert.strictEqual(result.metadata.usage?.contextWindowSize, 10_000);
      assert.strictEqual(
        result.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.PARTIAL
      );
    });

    test("uses stream-json billing fields and statusline context fields", () => {
      const parser = new AntigravityLogParser();
      parser.setStatuslineSnapshot({
        model: { id: "gemini-test" },
        context_window: {
          total_input_tokens: 1_000,
          total_output_tokens: 200,
          context_window_size: 10_000,
          current_usage: {
            input_tokens: 120,
            output_tokens: 7,
          },
        },
      });
      parser.setStreamJsonUsage({
        latestStepUsage: {
          inputTokens: 800,
          outputTokens: 12,
          reasoningOutputTokens: 13,
          totalTokens: 812,
        },
        terminalUsage: {
          inputTokens: 900,
          outputTokens: 14,
          reasoningOutputTokens: 15,
          cachedInputTokens: 22,
          totalTokens: 914,
        },
      });

      const result = parser.extractResponse([
        { type: "response.text", line: "answer" },
      ]);

      assert.strictEqual(result.metadata.usage?.inputTokens, 900);
      assert.strictEqual(result.metadata.usage?.outputTokens, 14);
      assert.strictEqual(result.metadata.usage?.totalTokens, 914);
      assert.strictEqual(result.metadata.usage?.cachedInputTokens, 22);
      assert.strictEqual(result.metadata.usage?.contextWindowUsedTokens, 1_200);
      assert.strictEqual(result.metadata.usage?.contextWindowSize, 10_000);
      assert.strictEqual(result.metadata.usage?.reasoningOutputTokens, 15);
      assert.strictEqual(
        result.metadata.usage?.totalConfidence,
        TOKEN_TOTAL_CONFIDENCE.PROVIDER
      );
    });

    test("uses stream-json as the per-turn fallback without a statusline", () => {
      const parser = new AntigravityLogParser();
      parser.setStreamJsonUsage({
        latestStepUsage: {
          inputTokens: 99,
          outputTokens: 3,
          reasoningOutputTokens: 2,
          cachedInputTokens: 11,
          totalTokens: 102,
        },
      });

      const result = parser.extractResponse([
        { type: "response.text", line: "answer" },
      ]);

      assert.strictEqual(result.metadata.usage?.inputTokens, 99);
      assert.strictEqual(result.metadata.usage?.outputTokens, 3);
      assert.strictEqual(result.metadata.usage?.totalTokens, 102);
      assert.strictEqual(result.metadata.usage?.cachedInputTokens, 11);
      assert.strictEqual(result.metadata.usage?.reasoningOutputTokens, 2);
    });

    test("does not expose infrastructure log lines as response text", () => {
      const parser = new AntigravityLogParser();

      const result = parser.extractResponse([
        {
          type: "log.line",
          line: "I0706 11:27:16.479259 server.go:834] Starting conversation update stream",
          sessionId: "22222222-2222-2222-2222-222222222222",
        },
      ]);

      assert.strictEqual(result.events.length, 0);
      assert.strictEqual(
        result.metadata.sessionId,
        "22222222-2222-2222-2222-222222222222"
      );
    });
  });

  suite("rich transcript tool mapping", () => {
    test("pairs ERROR tool results with their calls and preserves failure output", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const sessionId = "55555555-5555-4555-8555-555555555555";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const logPath = path.join(logDir, "cli-20261002_120000.log");
        const transcriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          sessionId,
          ".system_generated",
          "logs"
        );
        const transcriptPath = path.join(
          transcriptDir,
          "transcript_full.jsonl"
        );
        const fixturePath = path.resolve(
          __dirname,
          "../../../src/test/fixtures/antigravity/transcript-error-tool-result.jsonl"
        );

        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          logPath,
          `Starting conversation update stream for ${sessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);
        fs.mkdirSync(transcriptDir, { recursive: true });
        fs.copyFileSync(fixturePath, transcriptPath);

        const rawEvents = await parser.readNewLines(logPath);
        const output = parser.extractResponse(rawEvents);
        const toolCalls = output.events
          .filter((event) => event.type === CLI_EVENT_TYPES.TOOL_CALL)
          .map((event) => {
            const data = event.data as {
              name: string;
              parameters: Record<string, unknown>;
              result?: { success?: boolean; output?: string };
            };
            return {
              ...data,
              result: data.result
                ? {
                    success: data.result.success,
                    output: data.result.output,
                  }
                : undefined,
            };
          });

        assert.deepStrictEqual(
          toolCalls.map(({ name, result }) => ({ name, result })),
          [
            {
              name: "first_custom_tool",
              result: {
                success: false,
                output: "post_note.text is required",
              },
            },
            {
              name: "second_custom_tool",
              result: { success: true, output: "README contents" },
            },
          ]
        );
        assert.deepStrictEqual(
          toolCalls.map(({ parameters }) => parameters),
          [{ request: "first" }, { request: "second" }]
        );
      });
    });

    test("maps adjacent calls/results in file order and preserves identities", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        const sessionId = "44444444-4444-4444-4444-444444444444";
        const logDir = path.join(homeDir, ".gemini", "antigravity-cli", "log");
        const logPath = path.join(logDir, "cli-20260705_120000.log");
        const transcriptDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "brain",
          sessionId,
          ".system_generated",
          "logs"
        );
        const transcriptPath = path.join(
          transcriptDir,
          "transcript_full.jsonl"
        );
        const fixturePath = path.resolve(
          __dirname,
          "../../../src/test/fixtures/antigravity/transcript-rich.jsonl"
        );

        fs.mkdirSync(logDir, { recursive: true });
        fs.writeFileSync(
          logPath,
          `Starting conversation update stream for ${sessionId}\n`,
          "utf8"
        );
        await parser.readNewLines(logPath);
        fs.mkdirSync(transcriptDir, { recursive: true });
        fs.copyFileSync(fixturePath, transcriptPath);

        const rawEvents = await parser.readNewLines(logPath);
        const output = parser.extractResponse(rawEvents);
        const types = output.events.map((event) => event.type);

        assert.ok(types.includes(CLI_EVENT_TYPES.THINKING));
        assert.ok(types.includes(CLI_EVENT_TYPES.BASH_COMMAND));
        assert.ok(types.includes(CLI_EVENT_TYPES.FILE_READ));
        assert.ok(types.includes(CLI_EVENT_TYPES.FILE_WRITE));
        assert.ok(types.includes(CLI_EVENT_TYPES.FILE_EDIT));
        assert.ok(types.includes(CLI_EVENT_TYPES.MCP_TOOL_CALL));
        assert.ok(types.includes(CLI_EVENT_TYPES.WEB_SEARCH));
        assert.ok(types.includes(CLI_EVENT_TYPES.COMPACTION));
        assert.ok(
          types.filter((type) => type === CLI_EVENT_TYPES.TOOL_CALL).length >= 3
        );

        const command = output.events.find(
          (event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND
        );
        assert.strictEqual(
          (command?.data as { command: string }).command,
          "npm test -- --runInBand"
        );
        assert.strictEqual(
          (command?.data as { exitCode?: number }).exitCode,
          1
        );
        assert.strictEqual(
          (command?.data as { status?: string }).status,
          "failed"
        );

        const read = output.events.find(
          (event) => event.type === CLI_EVENT_TYPES.FILE_READ
        );
        assert.strictEqual(
          (read?.data as { path: string }).path,
          "C:/workspace/src/index.ts"
        );
        assert.ok(
          (read?.data as { content?: string }).content?.includes("first line")
        );

        const write = output.events.find(
          (event) => event.type === CLI_EVENT_TYPES.FILE_WRITE
        );
        assert.strictEqual(
          (write?.data as { content: string }).content,
          "created content\n"
        );

        const edit = output.events.find(
          (event) => event.type === CLI_EVENT_TYPES.FILE_EDIT
        );
        assert.strictEqual(
          (edit?.data as { structuredPatch?: unknown[] }).structuredPatch
            ?.length,
          1
        );

        const mcp = output.events.find(
          (event) => event.type === CLI_EVENT_TYPES.MCP_TOOL_CALL
        );
        assert.deepStrictEqual(
          {
            server: (mcp?.data as { server: string }).server,
            tool: (mcp?.data as { tool: string }).tool,
          },
          { server: "ctrlyoke", tool: "queue_status" }
        );
        const search = output.events.find(
          (event) => event.type === CLI_EVENT_TYPES.WEB_SEARCH
        );
        assert.strictEqual(
          (search?.data as { query: string }).query,
          "Antigravity transcript parser"
        );
        assert.strictEqual(
          (search?.data as { output?: string }).output,
          "Summary text"
        );

        const launch = output.events.find(
          (event) =>
            event.type === CLI_EVENT_TYPES.TOOL_CALL &&
            (event.data as { name?: string }).name ===
              ANTIGRAVITY_TOOL_NAMES.RUN_COMMAND
        );
        assert.strictEqual(
          (launch?.data as { id?: string }).id,
          "session/task-1"
        );
        const completion = output.events.find(
          (event) =>
            event.type === CLI_EVENT_TYPES.TOOL_CALL &&
            (event.data as { name?: string }).name === "background_task"
        );
        assert.strictEqual(
          (completion?.data as { id?: string }).id,
          "session/task-1"
        );
        assert.strictEqual(
          (completion?.data as { result?: { output?: string } }).result?.output,
          'Task id "session/task-1" finished with result: failed (exit code 1)'
        );
        assert.strictEqual(
          (completion?.data as { result?: { success?: boolean } }).result
            ?.success,
          false
        );
        const unmatched = output.events.find(
          (event) =>
            event.type === CLI_EVENT_TYPES.TOOL_CALL &&
            (event.data as { name?: string }).name === "unknown_tool"
        );
        assert.deepStrictEqual(
          (unmatched?.data as { parameters?: Record<string, unknown> })
            .parameters,
          { value: 42 }
        );

        assert.deepStrictEqual(await parser.readNewLines(logPath), []);
      });
    });
  });

  suite("extractLiveContextWindow", () => {
    test("returns exact context usage from parsed events", () => {
      const parser = new AntigravityLogParser();

      const result = parser.extractLiveContextWindow(
        {
          type: "log.line",
          line: "future usage line",
          contextWindowUsedTokens: 17_000,
          contextWindowSize: 1_000_000,
        },
        "gemini-3.5-flash-low"
      );

      assert.deepStrictEqual(result, {
        used: 17_000,
        size: 1_000_000,
      });
    });

    test("returns null when Antigravity does not report exact context usage", () => {
      const parser = new AntigravityLogParser();

      const result = parser.extractLiveContextWindow(
        { type: "log.line", line: "heartbeat" },
        "gemini-3.5-flash-low"
      );

      assert.strictEqual(result, null);
    });
  });

  suite("discoverSessionLog", () => {
    const own = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";
    const createdLine = (id: string) =>
      `I1226 15:08:54.720487       1 server.go:1563] Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)\n`;

    test("waits for this launch's log and ignores another session's newer log", async () => {
      await withTemporaryHome(async (homeDir) => {
        const sharedDir = path.join(
          homeDir,
          ".gemini",
          "antigravity-cli",
          "log"
        );
        fs.mkdirSync(sharedDir, { recursive: true });
        fs.writeFileSync(
          path.join(sharedDir, "cli-20261226_150853.log"),
          createdLine(other)
        );
        const parser = new AntigravityLogParser();
        const runLog = path.join(homeDir, "run.log");
        parser.setRunLogPath(runLog);

        const discovery = parser.discoverSessionLog("prompt", new Date(), own);
        setTimeout(() => fs.writeFileSync(runLog, createdLine(own)), 100);

        assert.strictEqual(await discovery, runLog);
        assert.strictEqual(await parser.readRunSessionId(), own);
      });
    });

    test("returns null when aborted or when no launch was prepared", async () => {
      await withTemporaryHome(async (homeDir) => {
        const parser = new AntigravityLogParser();
        assert.strictEqual(
          await parser.discoverSessionLog("prompt", new Date()),
          null
        );
        parser.setRunLogPath(path.join(homeDir, "missing.log"));
        assert.strictEqual(
          await parser.discoverSessionLog(
            "prompt",
            new Date(),
            own,
            AbortSignal.timeout(20)
          ),
          null
        );
        assert.strictEqual(await parser.readRunSessionId(), undefined);
      });
    });

    test("a new launch drops the previous conversation's ID", () => {
      const parser = new AntigravityLogParser();
      parser.setRunLogPath("first.log");
      void parser.discoverSessionLog(
        "prompt",
        new Date(),
        own,
        AbortSignal.abort()
      );
      assert.strictEqual(parser.extractSessionId([]), own);
      parser.setRunLogPath("second.log");
      assert.strictEqual(parser.extractSessionId([]), null);
    });
  });
});
