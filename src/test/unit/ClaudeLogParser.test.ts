import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { CLI_EVENT_TYPES } from "../../types/DashboardConstants";
import { ClaudeLogParser } from "../../core/harness/claude/ClaudeLogParser";
import { claudeContextWindows } from "../../core/harness/claude/ClaudeContextWindowRegistry";
import { BaseCliEvent } from "../../core/harness/shared/interfaces/ILogParser";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { useFakeUserHome } from "../helpers/fakeUserHome";

suite("ClaudeLogParser", () => {
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  let testHome: string | undefined;

  teardown(() => {
    claudeContextWindows.clear();
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    if (testHome) {
      removeTempDir(testHome);
      testHome = undefined;
    }
  });

  suite("effective reasoning effort", () => {
    const assistant = (extra: Record<string, unknown>): BaseCliEvent => ({
      type: "assistant",
      message: { content: [{ type: "text", text: "hi" }] },
      ...extra,
    });

    test("reports a record's perTurnEffort to the bound listener", () => {
      const parser = new ClaudeLogParser();
      const levels: string[] = [];
      parser.setEffectiveReasoningEffortListener((level) => levels.push(level));
      parser.extractStructuredEventsFromEvent(
        assistant({ perTurnEffort: "low" })
      );
      assert.deepStrictEqual(levels, ["low"]);
    });

    test("ignores a missing, null, empty or non-string perTurnEffort", () => {
      const parser = new ClaudeLogParser();
      const levels: string[] = [];
      parser.setEffectiveReasoningEffortListener((level) => levels.push(level));
      for (const extra of [
        {},
        { perTurnEffort: null },
        { perTurnEffort: "" },
        { perTurnEffort: 3 },
      ]) {
        parser.extractStructuredEventsFromEvent(assistant(extra));
      }
      assert.deepStrictEqual(levels, []);
    });

    suite("readEffectiveReasoningEffort", () => {
      const sessionId = "11111111-2222-3333-4444-555555555555";
      let home: string;
      let restoreHome: () => void;

      setup(() => {
        home = makeTempDir("claude-effort-home-");
        restoreHome = useFakeUserHome(home);
      });
      teardown(() => {
        restoreHome();
        removeTempDir(home);
      });

      const writeSession = (records: unknown[], rawSuffix = ""): void => {
        const dir = path.join(home, ".claude", "projects", "-some-workspace");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, `${sessionId}.jsonl`),
          records.map((record) => JSON.stringify(record)).join("\n") +
            "\n" +
            rawSuffix
        );
      };

      test("returns the last assistant record's perTurnEffort", async () => {
        writeSession([
          assistant({ perTurnEffort: "low" }),
          { type: "user", message: { content: "next" } },
          assistant({ perTurnEffort: "high" }),
          { type: "user", message: { content: "tool result" } },
        ]);
        assert.strictEqual(
          await new ClaudeLogParser().readEffectiveReasoningEffort(sessionId),
          "high"
        );
      });

      test("lets the last assistant record decide, even when it names none", async () => {
        writeSession([
          assistant({ perTurnEffort: "high" }),
          assistant({ perTurnEffort: null }),
        ]);
        assert.strictEqual(
          await new ClaudeLogParser().readEffectiveReasoningEffort(sessionId),
          undefined
        );
      });

      test("ignores a missing, empty or non-string perTurnEffort and a torn last line", async () => {
        for (const extra of [{}, { perTurnEffort: "" }, { perTurnEffort: 3 }]) {
          writeSession([assistant(extra)], '{"type":"assis');
          assert.strictEqual(
            await new ClaudeLogParser().readEffectiveReasoningEffort(sessionId),
            undefined
          );
        }
      });

      test("returns undefined when the session file does not exist", async () => {
        assert.strictEqual(
          await new ClaudeLogParser().readEffectiveReasoningEffort(sessionId),
          undefined
        );
      });
    });

    test("reports nothing once the listener is unbound", () => {
      const parser = new ClaudeLogParser();
      const levels: string[] = [];
      parser.setEffectiveReasoningEffortListener((level) => levels.push(level));
      parser.setEffectiveReasoningEffortListener(undefined);
      parser.extractStructuredEventsFromEvent(
        assistant({ perTurnEffort: "high" })
      );
      assert.deepStrictEqual(levels, []);
    });
  });

  test("ignores synthetic assistant usage when computing step context", () => {
    const parser = new ClaudeLogParser();
    const events: BaseCliEvent[] = [
      {
        type: "assistant",
        message: {
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 1000,
            cache_read_input_tokens: 150000,
            cache_creation_input_tokens: 0,
            output_tokens: 200,
          },
          content: [{ type: "text", text: "A real response." }],
        },
      },
      {
        type: "assistant",
        message: {
          model: "<synthetic>",
          usage: {
            input_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 0,
          },
          stop_reason: "stop_sequence",
          content: [
            {
              type: "text",
              text: "API Error: Server error mid-response. The response above may be incomplete.",
            },
          ],
        },
      },
    ];

    const result = parser.extractResponse(events);

    assert.strictEqual(result.metadata.model, "claude-opus-4-6");
    assert.strictEqual(result.metadata.usage?.contextWindowUsedTokens, 151000);
    assert.ok(
      result.events.some(
        (event) =>
          event.type === CLI_EVENT_TYPES.TEXT &&
          "text" in event.data &&
          event.data.text.includes("API Error: Server error mid-response")
      )
    );
  });

  test("does not resolve the model from a leading synthetic assistant event", () => {
    const parser = new ClaudeLogParser();
    const events: BaseCliEvent[] = [
      {
        type: "assistant",
        message: {
          model: "<synthetic>",
          usage: {
            input_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 0,
          },
          content: [{ type: "text", text: "API Error." }],
        },
      },
      {
        type: "assistant",
        message: {
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 1000,
            cache_read_input_tokens: 150000,
            cache_creation_input_tokens: 0,
            output_tokens: 200,
          },
          content: [{ type: "text", text: "A real response." }],
        },
      },
    ];

    const result = parser.extractResponse(events);

    assert.strictEqual(result.metadata.model, "claude-opus-4-6");
  });

  test("ignores synthetic assistant usage in live context updates", () => {
    const parser = new ClaudeLogParser();
    const result = parser.extractLiveContextWindow(
      {
        type: "assistant",
        message: {
          model: "<synthetic>",
          usage: {
            input_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            output_tokens: 0,
          },
        },
      },
      "claude-opus-4-6"
    );

    assert.strictEqual(result, null);
  });

  test("takes the context window from Claude's result instead of guessing from the model name", () => {
    // "haiku-4" reads as a 200k model by name; Claude says this one is 1M.
    const model = "claude-haiku-4-5-window-test";
    const parser = new ClaudeLogParser();
    const events: BaseCliEvent[] = [
      {
        type: "assistant",
        message: {
          model,
          usage: {
            input_tokens: 10,
            cache_read_input_tokens: 5000,
            cache_creation_input_tokens: 0,
            output_tokens: 20,
          },
          content: [{ type: "text", text: "Hi." }],
        },
      },
      {
        type: "result",
        subtype: "success",
        modelUsage: {
          [model]: {
            inputTokens: 10,
            outputTokens: 20,
            contextWindow: 1_000_000,
          },
        },
      },
    ];

    const result = parser.extractResponse(events);

    assert.strictEqual(result.metadata.usage?.contextWindowSize, 1_000_000);
    assert.deepStrictEqual(parser.extractLiveContextWindow(events[0], model), {
      used: 5010,
      size: 1_000_000,
    });
  });

  test("discovers sessions from the default managed-worktree path", async () => {
    testHome = makeTempDir("ctrlyoke-claude-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;

    const workspaceRoot = path.win32.join(
      "C:\\",
      "dev",
      "ctrlyoke.worktrees",
      "change-landing-page-tagline-b0aaa9879c27"
    );
    const sessionId = "40a07a85-bc76-47d7-a044-070fa9fcfa9f";
    const projectDirectory = path.join(
      testHome,
      ".claude",
      "projects",
      "C--dev-ctrlyoke-worktrees-change-landing-page-tagline-b0aaa9879c27"
    );
    const sessionPath = path.join(projectDirectory, `${sessionId}.jsonl`);
    fs.mkdirSync(projectDirectory, { recursive: true });
    fs.writeFileSync(sessionPath, '{"type":"user"}\n', "utf8");

    const parser = new ClaudeLogParser();
    parser.setWorkspaceRoot(workspaceRoot);

    assert.strictEqual(
      await parser.discoverSessionLog(
        "prompt",
        new Date(Date.now() - 1_000),
        sessionId
      ),
      sessionPath
    );
  });

  test("prompt-text discovery finds a prompt after any number of startup events", async () => {
    testHome = makeTempDir("ctrlyoke-claude-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;

    const projectDirectory = path.join(
      testHome,
      ".claude",
      "projects",
      "C--dev-ctrlyoke"
    );
    fs.mkdirSync(projectDirectory, { recursive: true });
    const sessionPath = path.join(projectDirectory, "session.jsonl");
    const events = [
      ...Array.from({ length: 200 }, () => ({ type: "attachment" })),
      { type: "user", message: { content: "just say hi" } },
    ];
    fs.writeFileSync(
      sessionPath,
      `${events.map((event) => JSON.stringify(event)).join("\n")}\n`
    );

    const parser = new ClaudeLogParser();
    parser.setWorkspaceRoot(path.win32.join("C:\\", "dev", "ctrlyoke"));
    assert.strictEqual(
      await parser.discoverSessionLog(
        "just say hi",
        new Date(Date.now() - 1_000)
      ),
      sessionPath
    );
  });

  test("discovers a resumed session in its original worktree project", async () => {
    testHome = makeTempDir("ctrlyoke-claude-home-");
    process.env.HOME = testHome;
    process.env.USERPROFILE = testHome;

    const sessionId = "85a2a7e7-5665-4b50-b5a3-be46d146abab";
    const originalProjectDirectory = path.join(
      testHome,
      ".claude",
      "projects",
      "C--dev-ctrlyoke-worktrees-bug-fix"
    );
    const sessionPath = path.join(
      originalProjectDirectory,
      `${sessionId}.jsonl`
    );
    fs.mkdirSync(originalProjectDirectory, { recursive: true });
    fs.writeFileSync(sessionPath, '{"type":"user"}\n', "utf8");

    const parser = new ClaudeLogParser();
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
