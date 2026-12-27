import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  PERMISSION_MODES,
  STATUS_LINE_HARNESS_IDS,
} from "../../types/DashboardConstants";
import { COMPATIBILITY_DIAGNOSTIC_CODES } from "../../types/CompatibilityTypes";
import type { ConfigBackend } from "../../config/CtrlYokeConfigService";
import { AntigravityHarnessAdapter } from "../../core/harness/antigravity/AntigravityHarnessAdapter";
import { HarnessSettingsJsonStore } from "../../core/harness/shared/HarnessSettingsJsonStore";
import { Log } from "../../utils/Log";
import { DEFAULT_STATUS_LINE_FORMAT } from "../../utils/StatuslineFormat";
import { removeTempDir } from "../helpers/tempWorkspace";
import {
  packageStatuslineDirectory,
  statuslineScriptFileName,
} from "../../core/harness/shared/StatuslineLauncher";
import type { PartialCtrlYokeSettings } from "../../types/CtrlYokeSettings";
import { writeStatuslinePackage } from "../helpers/statuslinePackage";

function makeBackend(data: PartialCtrlYokeSettings): ConfigBackend {
  return {
    getAll: () => data,
    set: async (settingPath, value) => {
      const before = JSON.parse(
        JSON.stringify(data)
      ) as PartialCtrlYokeSettings;
      const parts = settingPath.split(".");
      let current = data as Record<string, unknown>;
      for (const part of parts.slice(0, -1)) {
        const next = current[part];
        if (!next || typeof next !== "object" || Array.isArray(next)) {
          current[part] = {};
        }
        current = current[part] as Record<string, unknown>;
      }
      const leaf = parts[parts.length - 1];
      if (value === undefined) {
        delete current[leaf];
      } else {
        current[leaf] = value;
      }
      return before;
    },
  };
}

suite("AntigravityHarnessAdapter", () => {
  test("probes Antigravity transcripts by conversation ID only", async () => {
    const provider = new AntigravityHarnessAdapter();
    const transcript = path.join(
      tempHome,
      ".gemini",
      "antigravity-cli",
      "brain",
      "session-id",
      ".system_generated",
      "logs",
      "transcript_full.jsonl"
    );
    await fs.mkdir(path.dirname(transcript), { recursive: true });
    await fs.writeFile(transcript, "{}\n");
    assert.strictEqual(
      provider.probeResumableSession("session-id", workspaceRoot),
      "available"
    );
    assert.strictEqual(
      provider.probeResumableSession("missing", workspaceRoot),
      "missing"
    );
  });

  let tempHome: string;
  let workspaceRoot: string;
  let originalHome: string | undefined;
  let originalUserProfile: string | undefined;
  let originalStatuslineEnv: Record<string, string | undefined>;
  let extensionPath: string;

  setup(async () => {
    originalStatuslineEnv = Object.fromEntries(
      [
        "CTRLYOKE_AGY_STATUSLINE_TOKEN",
        "CTRLYOKE_AGY_STATUSLINE_DIR",
        "CTRLYOKE_STATUSLINE_WORKSPACE_ROOT",
      ].map((key) => [key, process.env[key]])
    );
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "agy-provider-home-"));
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "agy-provider-workspace-")
    );
    originalHome = process.env.HOME;
    originalUserProfile = process.env.USERPROFILE;
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
    extensionPath = await writeStatuslinePackage(
      path.join(tempHome, "extension root")
    );
    await fs.mkdir(path.join(tempHome, ".gemini", "config"), {
      recursive: true,
    });
    await fs.mkdir(path.join(tempHome, ".gemini", "antigravity-cli"), {
      recursive: true,
    });
    configService.setUserBackend(makeBackend({}));
    configService.setWorkspaceBackend(makeBackend({}));
    HarnessSettingsJsonStore.resetAll();
  });

  teardown(async () => {
    for (const [key, value] of Object.entries(originalStatuslineEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    HarnessSettingsJsonStore.resetAll();
    configService.setUserBackend(makeBackend({}));
    configService.setWorkspaceBackend(makeBackend({}));
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    if (originalUserProfile === undefined) {
      delete process.env.USERPROFILE;
    } else {
      process.env.USERPROFILE = originalUserProfile;
    }
    removeTempDir(tempHome);
    removeTempDir(workspaceRoot);
  });

  /** The unquoted command agy's naive whitespace split requires. */
  function expectedStatusLineCommand(): string {
    return `node ${path
      .join(
        packageStatuslineDirectory(extensionPath),
        statuslineScriptFileName(STATUS_LINE_HARNESS_IDS.ANTIGRAVITY)
      )
      .replace(/\\/g, "/")}`;
  }

  function settingsPath(): string {
    return path.join(tempHome, ".gemini", "antigravity-cli", "settings.json");
  }

  function hooksPath(): string {
    return path.join(tempHome, ".gemini", "config", "hooks.json");
  }

  suite("planMcpConfigArgs", () => {
    test("writes dotted server ids sanitized and preserves hyphenated ids", async () => {
      const provider = new AntigravityHarnessAdapter();
      const preparation = await provider.planMcpConfigArgs(
        undefined,
        workspaceRoot,
        undefined,
        undefined,
        [
          { id: "opencode.probe", command: "probe" },
          { id: "ctrlyoke-probe", command: "probe" },
        ]
      );

      await Promise.all(
        preparation.mutations.map((mutation) => mutation.apply())
      );
      const settings = JSON.parse(
        await fs.readFile(
          path.join(workspaceRoot, ".agents", "mcp_config.json"),
          "utf8"
        )
      ) as { mcpServers: Record<string, unknown> };

      assert.ok("opencode_probe" in settings.mcpServers);
      assert.ok("ctrlyoke-probe" in settings.mcpServers);
      assert.ok(
        preparation.diagnostics.some(
          (diagnostic) =>
            diagnostic.code ===
            COMPATIBILITY_DIAGNOSTIC_CODES.MCP_SERVER_ID_SANITIZED
        )
      );
    });

    test("reports collisions between sanitized server ids", async () => {
      const provider = new AntigravityHarnessAdapter();
      const preparation = await provider.planMcpConfigArgs(
        undefined,
        workspaceRoot,
        undefined,
        undefined,
        [
          { id: "opencode.probe", command: "first" },
          { id: "opencode_probe", command: "second" },
        ]
      );

      assert.ok(
        preparation.diagnostics.some(
          (diagnostic) =>
            diagnostic.code ===
              COMPATIBILITY_DIAGNOSTIC_CODES.MCP_SERVER_ID_COLLISION &&
            diagnostic.severity === "warning"
        )
      );
    });
  });

  function hookOwnersPath(): string {
    return path.join(
      tempHome,
      ".gemini",
      "config",
      "ctrlyoke-hooks-owners.json"
    );
  }

  async function buildArgs(provider: AntigravityHarnessAdapter) {
    return provider.buildCliArgs(
      {} as never,
      false,
      extensionPath,
      workspaceRoot,
      undefined,
      {
        promptIndex: 0,
        allPrompts: [],
        workingFilePath: path.join(workspaceRoot, "workflow.md"),
      }
    );
  }

  function stubRunSessionId(
    provider: AntigravityHarnessAdapter,
    sessionId: string
  ) {
    const calls = { log: 0 };
    provider.logParser.readRunSessionId = async () => {
      calls.log += 1;
      return sessionId;
    };
    return calls;
  }

  test("gives every launch its own log file, unless additionalArgs names one", async () => {
    const provider = new AntigravityHarnessAdapter();
    const logFileOf = (args: string[]) => args[args.indexOf("--log-file") + 1];

    const first = logFileOf(await buildArgs(provider));
    const second = logFileOf(await buildArgs(provider));

    assert.notStrictEqual(first, second);
    for (const logPath of [first, second]) {
      assert.strictEqual(
        path.dirname(logPath),
        path.join(workspaceRoot, ".ctrlyoke", "temp")
      );
      assert.ok(provider.getLiveProcessFilePaths().includes(logPath));
      assert.ok(
        provider.getAdditionalCleanupFilePaths(workspaceRoot).includes(logPath)
      );
    }

    const custom = await provider.planCliArgs(
      {} as never,
      false,
      extensionPath,
      workspaceRoot,
      undefined,
      {
        promptIndex: 0,
        allPrompts: [],
        resolvedProperties: {
          additionalArgs: "--log-file=logs/mine.log",
        } as never,
      }
    );
    assert.deepStrictEqual(
      custom.cliArgs.filter((arg) => arg.startsWith("--log-file")),
      ["--log-file=logs/mine.log"]
    );
    for (const mutation of custom.mutations) await mutation.apply();
    const userLog = path.join(workspaceRoot, "logs", "mine.log");
    await fs.mkdir(path.dirname(userLog), { recursive: true });
    await fs.writeFile(userLog, "");
    assert.strictEqual(
      await provider.logParser.discoverSessionLog("prompt", new Date()),
      userLog
    );
    assert.ok(
      !provider.getAdditionalCleanupFilePaths(workspaceRoot).includes(userLog)
    );
  });

  async function publishSnapshot(
    provider: AntigravityHarnessAdapter,
    conversationId: string,
    writtenAt: number,
    contextWindow?: Record<string, unknown>,
    quota?: Record<string, unknown>
  ) {
    const env = provider.getHeadlessSpawnEnv();
    const token = env.CTRLYOKE_AGY_STATUSLINE_TOKEN;
    const directory = env.CTRLYOKE_AGY_STATUSLINE_DIR;
    assert.ok(token);
    assert.ok(directory);
    assert.strictEqual(env.CTRLYOKE_STATUSLINE_WORKSPACE_ROOT, workspaceRoot);

    const snapshotPath = path.join(directory, `agy-statusline-${token}.json`);
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(
      snapshotPath,
      JSON.stringify({
        conversation_id: conversationId,
        ...(contextWindow ? { context_window: contextWindow } : {}),
        ...(quota ? { quota } : {}),
        _ctrlyoke: { sequence: 1, writtenAt },
      })
    );
  }

  async function waitForSnapshot(provider: AntigravityHarnessAdapter) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (provider.getLatestStatuslineSnapshot()) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("statusline snapshot was not observed by the sidecar");
  }

  test("retains hook artifacts while its process can receive sent turns", () => {
    const provider = new AntigravityHarnessAdapter();

    assert.strictEqual(provider.shouldRetainWorkflowArtifactsForReuse(), true);
  });

  test("routes headless output through the transcript log parser", () => {
    const provider = new AntigravityHarnessAdapter();

    assert.strictEqual(provider.headlessSource, "log");
    assert.ok(provider.logParser);
    assert.ok(provider.extractSessionIdFromLogs);
  });

  test("reads a headless API error from the stream-json result event", async () => {
    const stdout = await fs.readFile(
      path.resolve(
        __dirname,
        "../../../src/test/fixtures/harness-errors/antigravity/headless-stream-json-error.jsonl"
      ),
      "utf8"
    );
    const provider = new AntigravityHarnessAdapter();

    assert.strictEqual(
      provider.extractErrorFromStdout(stdout),
      "agent executor error: generating and executing: Error 401, Message: stub: API key not valid. Please pass a valid API key., Status: UNAUTHENTICATED, Details: []"
    );
    assert.strictEqual(
      provider.extractErrorFromStdout(
        '{"event":"result","result":{"status":"DONE","response":"hi","error":""}}\n'
      ),
      undefined
    );
    assert.strictEqual(provider.extractErrorFromStdout(""), undefined);
  });

  test("requires absolute file references", () => {
    assert.strictEqual(
      new AntigravityHarnessAdapter().requiresAbsoluteFileReferences,
      true
    );
  });

  test("uses stdin print mode for headless arguments and prompt args for interactive mode", () => {
    const provider = new AntigravityHarnessAdapter();

    assert.deepStrictEqual(
      provider.buildHeadlessArgs(
        ["--model", "gemini-3.6-flash-low", "--conversation", "session-1"],
        "ignored prompt"
      ),
      [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--model",
        "gemini-3.6-flash-low",
        "--conversation",
        "session-1",
      ]
    );
    assert.strictEqual(provider.config.headlessPromptDelivery, "stdin");
    assert.strictEqual(provider.config.inlinesGeneratedPromptOnStdin, true);
    assert.strictEqual(provider.requiresNonSlashInlinePromptPrefix, true);
    assert.deepStrictEqual(
      provider.buildInteractiveArgs(
        ["--model", "gemini-3.6-flash-low"],
        "prompt"
      ),
      ["--prompt-interactive", "prompt", "--model", "gemini-3.6-flash-low"]
    );
  });

  suite("extractSessionIdFromStdout", () => {
    const initEvent = JSON.stringify({
      event: "init",
      conversation_id: "73b9d054-1234-5678-9abc-0123456789ab",
      init: {
        model: "gemini-3.6-flash-low",
        cwd: "C:/workspace",
        tools: ["run_command"],
        permission_mode: "default",
      },
    });

    test("returns the init event conversation ID", () => {
      const provider = new AntigravityHarnessAdapter();
      const capturedAgentResponseEvent =
        '{"event":"step_update","step_update":{"conversation_id":"73b9d054-...","step_index":2,"state":"DONE","step_type":"agent_response","text_delta":"\\n","duration_seconds":0.7197045,"usage":{"input_tokens":17831,"output_tokens":1,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":17832}}}';

      assert.strictEqual(
        provider.extractSessionIdFromStdout?.(
          `${capturedAgentResponseEvent}\n${initEvent}`
        ),
        "73b9d054-1234-5678-9abc-0123456789ab"
      );
    });

    test("returns undefined for a truncated JSON line", () => {
      const provider = new AntigravityHarnessAdapter();

      assert.strictEqual(
        provider.extractSessionIdFromStdout?.(initEvent.slice(0, -4)),
        undefined
      );
    });

    test("tolerates interleaved non-JSON noise", () => {
      const provider = new AntigravityHarnessAdapter();

      assert.strictEqual(
        provider.extractSessionIdFromStdout?.(
          `warning from agy\nnot-json\n${initEvent}\nprogress`
        ),
        "73b9d054-1234-5678-9abc-0123456789ab"
      );
    });
  });

  test("regenerates the token for every prompt and forwards it to both spawn modes", async () => {
    const provider = new AntigravityHarnessAdapter();
    const inheritedKey = "CTRLYOKE_AGY_PROVIDER_TEST_ENV";
    process.env[inheritedKey] = "preserve-me";

    try {
      await buildArgs(provider);
      const firstHeadless = provider.getHeadlessSpawnEnv();
      const firstInteractive = provider.getInteractiveSpawnEnv();
      await buildArgs(provider);
      const secondHeadless = provider.getHeadlessSpawnEnv();

      assert.ok(firstHeadless.CTRLYOKE_AGY_STATUSLINE_TOKEN);
      assert.ok(firstHeadless.CTRLYOKE_AGY_STATUSLINE_DIR);
      assert.strictEqual(
        firstInteractive.CTRLYOKE_AGY_STATUSLINE_TOKEN,
        firstHeadless.CTRLYOKE_AGY_STATUSLINE_TOKEN
      );
      assert.strictEqual(firstInteractive[inheritedKey], "preserve-me");
      assert.ok(secondHeadless.CTRLYOKE_AGY_STATUSLINE_TOKEN);
      assert.notStrictEqual(
        secondHeadless.CTRLYOKE_AGY_STATUSLINE_TOKEN,
        firstHeadless.CTRLYOKE_AGY_STATUSLINE_TOKEN
      );
    } finally {
      delete process.env[inheritedKey];
      await provider.cleanupWorkspaceArtifacts(
        workspaceRoot,
        path.join(workspaceRoot, "workflow.md")
      );
    }
  });

  test("never points agy at a statusline script that does not exist", async () => {
    await fs.mkdir(path.dirname(settingsPath()), { recursive: true });
    const original = JSON.stringify({
      statusLine: { type: "command", command: "node user-statusline.js" },
    });
    await fs.writeFile(settingsPath(), original);
    const provider = new AntigravityHarnessAdapter();

    try {
      await provider.buildCliArgs(
        {} as never,
        false,
        "extension",
        workspaceRoot,
        undefined,
        {
          promptIndex: 0,
          allPrompts: [],
          workingFilePath: path.join(workspaceRoot, "workflow.md"),
        }
      );

      assert.strictEqual(await fs.readFile(settingsPath(), "utf8"), original);
      assert.strictEqual(
        provider.consumeStatuslineInstallResult()?.kind,
        "no-op"
      );
      assert.strictEqual(
        provider.getHeadlessSpawnEnv().CTRLYOKE_AGY_STATUSLINE_TOKEN,
        undefined
      );
    } finally {
      await provider.cleanupWorkspaceArtifacts(
        workspaceRoot,
        path.join(workspaceRoot, "workflow.md")
      );
    }
  });

  test("captures the baseline once and keeps the install through cleanup", async () => {
    await fs.mkdir(path.dirname(settingsPath()), { recursive: true });
    await fs.writeFile(
      settingsPath(),
      JSON.stringify({
        statusLine: { type: "command", command: "node user-statusline.js" },
        theme: "dark",
      })
    );
    const provider = new AntigravityHarnessAdapter();

    try {
      await buildArgs(provider);
      const settings = JSON.parse(await fs.readFile(settingsPath(), "utf8"));
      assert.strictEqual(
        settings.statusLine.command,
        expectedStatusLineCommand()
      );
      assert.ok(!settings.statusLine.command.includes('"'));
      assert.strictEqual(
        provider.getHeadlessSpawnEnv().CTRLYOKE_AGY_STATUSLINE_FORWARD,
        undefined
      );
      assert.strictEqual(
        provider.getHeadlessSpawnEnv()
          .CTRLYOKE_AGY_STATUSLINE_USE_CTRLYOKE_STYLE,
        undefined
      );
    } finally {
      await provider.cleanupWorkspaceArtifacts(
        workspaceRoot,
        path.join(workspaceRoot, "workflow.md")
      );
    }

    const persisted = JSON.parse(await fs.readFile(settingsPath(), "utf8"));
    assert.strictEqual(
      persisted.statusLine.command,
      expectedStatusLineCommand()
    );
  });

  test("does not write settings or statusline env when tracking is disabled", async () => {
    process.env.CTRLYOKE_AGY_STATUSLINE_TOKEN = "outer-token";
    process.env.CTRLYOKE_AGY_STATUSLINE_DIR = "outer-directory";
    process.env.CTRLYOKE_STATUSLINE_WORKSPACE_ROOT = "outer-workspace";
    const original = { theme: "dark" };
    await fs.mkdir(path.dirname(settingsPath()), { recursive: true });
    await fs.writeFile(settingsPath(), JSON.stringify(original));
    configService.setUserBackend(
      makeBackend({
        permissions: {},
        statusLine: {
          byHarness: {
            "antigravity-cli": {
              enabled: false,
              customCommand: "",
              useCtrlyokeStyle: true,
            },
          },
        },
      })
    );
    const provider = new AntigravityHarnessAdapter();

    await buildArgs(provider);

    assert.deepStrictEqual(
      JSON.parse(await fs.readFile(settingsPath(), "utf8")),
      original
    );
    assert.strictEqual(
      provider.getHeadlessSpawnEnv().CTRLYOKE_AGY_STATUSLINE_TOKEN,
      undefined
    );
    assert.strictEqual(
      provider.getInteractiveSpawnEnv().CTRLYOKE_AGY_STATUSLINE_DIR,
      undefined
    );
    assert.strictEqual(
      provider.getHeadlessSpawnEnv().CTRLYOKE_STATUSLINE_WORKSPACE_ROOT,
      undefined
    );

    provider.observeHeadlessStdout(
      '{"event":"step_update","step_update":{"step_type":"agent_response","usage":{"input_tokens":1,"output_tokens":2,"thinking_tokens":3,"total_tokens":3}}}\n'
    );
    assert.strictEqual(
      provider.logParser.extractResponse([
        { type: "response.text", line: "answer" },
      ]).metadata.usage,
      undefined
    );
  });

  test("serializes two first-install hosts without recapturing ctrlyoke", async () => {
    await fs.mkdir(path.dirname(settingsPath()), { recursive: true });
    await fs.writeFile(
      settingsPath(),
      JSON.stringify({
        statusLine: { type: "command", command: "node user-statusline.js" },
      })
    );
    const first = new AntigravityHarnessAdapter();
    const second = new AntigravityHarnessAdapter();

    await Promise.all([buildArgs(first), buildArgs(second)]);

    const settings = JSON.parse(await fs.readFile(settingsPath(), "utf8"));
    assert.strictEqual(
      settings.statusLine.command,
      expectedStatusLineCommand()
    );
    const installResults = [
      first.consumeStatuslineInstallResult()?.captured,
      second.consumeStatuslineInstallResult()?.captured,
    ].sort();
    assert.deepStrictEqual(installResults, [false, true]);
    assert.strictEqual(
      configService.get("statusLine").byHarness[
        STATUS_LINE_HARNESS_IDS.ANTIGRAVITY
      ].customCommand,
      "node user-statusline.js"
    );

    await first.cleanupWorkspaceArtifacts(workspaceRoot);
    await second.cleanupWorkspaceArtifacts(workspaceRoot);
    assert.ok(
      (await fs.readFile(settingsPath(), "utf8")).includes("statusLine")
    );
  });

  test("updates an older ctrlyoke wrapper without capturing it as custom", async () => {
    await fs.mkdir(path.dirname(settingsPath()), { recursive: true });
    await fs.writeFile(
      settingsPath(),
      JSON.stringify({
        statusLine: {
          type: "command",
          command:
            "node C:/old-extension/out/scripts/ctrlyoke-antigravity-statusline.js",
        },
      })
    );
    const provider = new AntigravityHarnessAdapter();

    await buildArgs(provider);

    const harnessSettings = JSON.parse(
      await fs.readFile(settingsPath(), "utf8")
    );
    assert.strictEqual(
      harnessSettings.statusLine.command,
      expectedStatusLineCommand()
    );
    assert.deepStrictEqual(provider.consumeStatuslineInstallResult(), {
      kind: "written",
      captured: false,
      alreadyCtrlyoke: true,
    });
    assert.deepStrictEqual(
      configService.get("statusLine").byHarness[
        STATUS_LINE_HARNESS_IDS.ANTIGRAVITY
      ],
      {
        enabled: true,
        customCommand: "",
        useCtrlyokeStyle: true,
        format: DEFAULT_STATUS_LINE_FORMAT,
      }
    );
  });

  test("reports preserved custom output when refreshing an older wrapper", async () => {
    configService.setUserBackend(
      makeBackend({
        permissions: {},
        statusLine: {
          byHarness: {
            "antigravity-cli": {
              enabled: true,
              customCommand: "node user-statusline.js",
              useCtrlyokeStyle: false,
            },
          },
        },
      })
    );
    await fs.mkdir(path.dirname(settingsPath()), { recursive: true });
    await fs.writeFile(
      settingsPath(),
      JSON.stringify({
        statusLine: {
          type: "command",
          command:
            "node C:/old-extension/out/scripts/ctrlyoke-antigravity-statusline.js",
        },
      })
    );
    const provider = new AntigravityHarnessAdapter();

    await buildArgs(provider);

    assert.deepStrictEqual(provider.consumeStatuslineInstallResult(), {
      kind: "written",
      captured: true,
      alreadyCtrlyoke: true,
    });
    assert.strictEqual(
      configService.get("statusLine").byHarness[
        STATUS_LINE_HARNESS_IDS.ANTIGRAVITY
      ].customCommand,
      "node user-statusline.js"
    );
  });

  test("preserves a live style override when nothing is captured", async () => {
    configService.setUserBackend(
      makeBackend({
        permissions: {},
        statusLine: {
          byHarness: {
            "antigravity-cli": {
              enabled: true,
              customCommand: "",
              useCtrlyokeStyle: false,
            },
          },
        },
      })
    );
    const provider = new AntigravityHarnessAdapter();
    await buildArgs(provider);

    assert.strictEqual(
      provider.getHeadlessSpawnEnv().CTRLYOKE_AGY_STATUSLINE_USE_CTRLYOKE_STYLE,
      undefined
    );
  });

  test("flushes an unterminated final stream-json record when stdout ends", () => {
    const provider = new AntigravityHarnessAdapter();
    const streamEvent =
      '{"event":"step_update","step_update":{"step_type":"agent_response","usage":{"input_tokens":1,"output_tokens":2,"thinking_tokens":3,"total_tokens":3}}}';

    provider.observeHeadlessStdout(streamEvent);
    assert.strictEqual(
      provider.logParser.extractResponse([
        { type: "response.text", line: "answer" },
      ]).metadata.usage,
      undefined
    );

    provider.finishHeadlessStdout();
    assert.strictEqual(
      provider.logParser.extractResponse([
        { type: "response.text", line: "answer" },
      ]).metadata.usage?.reasoningOutputTokens,
      3
    );
  });

  test("resets stream-json usage for each prompt", async () => {
    const provider = new AntigravityHarnessAdapter();
    const streamEvent =
      '{"event":"step_update","step_update":{"step_type":"agent_response","usage":{"input_tokens":1,"output_tokens":2,"thinking_tokens":3,"total_tokens":3}}}\n';

    provider.observeHeadlessStdout(streamEvent);
    assert.strictEqual(
      provider.logParser.extractResponse([
        { type: "response.text", line: "answer" },
      ]).metadata.usage?.reasoningOutputTokens,
      3
    );

    try {
      await buildArgs(provider);
      assert.strictEqual(
        provider.logParser.extractResponse([
          { type: "response.text", line: "next answer" },
        ]).metadata.usage,
        undefined
      );
    } finally {
      await provider.cleanupWorkspaceArtifacts(
        workspaceRoot,
        path.join(workspaceRoot, "workflow.md")
      );
    }
  });

  suite("augmentParsedOutput", () => {
    test("patches missing completed-response usage from the latest snapshot", async () => {
      const provider = new AntigravityHarnessAdapter();
      try {
        await buildArgs(provider);
        const sidecar = provider.startExecutionSidecar({
          workspaceRoot,
          model: "gemini-3.6-flash-low",
          onStreamingEvents: () => {},
          onContextWindowUpdate: () => {},
        });
        assert.ok(sidecar);
        await publishSnapshot(provider, "snapshot-session-id", 2_000, {
          total_input_tokens: 1_000,
          total_output_tokens: 200,
          context_window_size: 10_000,
          current_usage: {
            input_tokens: 120,
            output_tokens: 7,
            cache_creation_input_tokens: 40,
            cache_read_input_tokens: 30,
          },
        });
        await waitForSnapshot(provider);

        const output = await provider.augmentParsedOutput({
          events: [],
          metadata: { model: "gemini-3.6-flash-low" },
        });

        assert.strictEqual(output.metadata.usage?.inputTokens, 120);
        assert.strictEqual(output.metadata.usage?.outputTokens, 200);
        assert.strictEqual(output.metadata.usage?.cachedInputTokens, 30);
        assert.strictEqual(output.metadata.usage?.cacheCreatedTokens, 40);
        assert.strictEqual(
          output.metadata.usage?.contextWindowUsedTokens,
          1_200
        );
        assert.strictEqual(output.metadata.usage?.contextWindowSize, 10_000);
        sidecar.stop();
      } finally {
        await provider.cleanupWorkspaceArtifacts(
          workspaceRoot,
          path.join(workspaceRoot, "workflow.md")
        );
      }
    });

    test("does not overwrite usage values already produced by the parser", async () => {
      const provider = new AntigravityHarnessAdapter();
      try {
        await buildArgs(provider);
        const sidecar = provider.startExecutionSidecar({
          workspaceRoot,
          model: "gemini-3.6-flash-low",
          onStreamingEvents: () => {},
          onContextWindowUpdate: () => {},
        });
        assert.ok(sidecar);
        await publishSnapshot(provider, "snapshot-session-id", 2_000, {
          total_input_tokens: 1_000,
          total_output_tokens: 200,
          context_window_size: 10_000,
          current_usage: {
            input_tokens: 120,
            output_tokens: 7,
            cache_creation_input_tokens: 40,
            cache_read_input_tokens: 30,
          },
        });
        await waitForSnapshot(provider);

        const existingUsage = {
          inputTokens: 8,
          outputTokens: 9,
          totalTokens: 17,
          cachedInputTokens: 10,
          cacheCreatedTokens: 11,
          contextWindowUsedTokens: 12,
          contextWindowSize: 13,
        };
        const output = await provider.augmentParsedOutput({
          events: [],
          metadata: { usage: existingUsage },
        });

        assert.deepStrictEqual(output.metadata.usage, existingUsage);
        sidecar.stop();
      } finally {
        await provider.cleanupWorkspaceArtifacts(
          workspaceRoot,
          path.join(workspaceRoot, "workflow.md")
        );
      }
    });
  });

  test("threads provider-live quota updates from the execution sidecar", async () => {
    const provider = new AntigravityHarnessAdapter();
    const updates: Array<{ id: string; percentUsed?: number }> = [];
    try {
      await buildArgs(provider);
      const sidecar = provider.startExecutionSidecar({
        workspaceRoot,
        model: "gemini-3.6-flash-low",
        onStreamingEvents: () => {},
        onContextWindowUpdate: () => {},
        onProviderUsageUpdate: (quota) =>
          updates.push({
            id: quota.windows[0]?.id ?? "",
            percentUsed: quota.windows[0]?.percentUsed,
          }),
      });
      assert.ok(sidecar);

      await publishSnapshot(provider, "quota-session-id", 2_000, undefined, {
        "custom-weekly": { remaining_fraction: 0.2 },
      });
      for (
        let attempt = 0;
        attempt < 50 && updates.length === 0;
        attempt += 1
      ) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      assert.deepStrictEqual(updates, [
        { id: "custom-weekly", percentUsed: 80 },
      ]);
      sidecar.stop();
    } finally {
      await provider.cleanupWorkspaceArtifacts(
        workspaceRoot,
        path.join(workspaceRoot, "workflow.md")
      );
    }
  });

  suite("extractSessionIdFromLogs", () => {
    test("returns a fresh snapshot conversation ID before recovery", async () => {
      const provider = new AntigravityHarnessAdapter();
      const calls = stubRunSessionId(provider, "log-id");

      try {
        await buildArgs(provider);
        const currentSidecar = provider.startExecutionSidecar({
          workspaceRoot,
          model: "gemini-3.6-flash-low",
          onStreamingEvents: () => {},
          onContextWindowUpdate: () => {},
        });
        assert.ok(currentSidecar);
        const startTime = new Date(1_000);
        await publishSnapshot(provider, "snapshot-session-id", 2_000);
        await waitForSnapshot(provider);

        const result = await provider.extractSessionIdFromLogs(
          "prompt",
          startTime
        );

        assert.strictEqual(result, "snapshot-session-id");
        assert.deepStrictEqual(calls, { log: 0 });
        currentSidecar.stop();
      } finally {
        await provider.cleanupWorkspaceArtifacts(
          workspaceRoot,
          path.join(workspaceRoot, "workflow.md")
        );
      }
    });

    test("falls back to the launch's own log when no snapshot is available", async () => {
      const provider = new AntigravityHarnessAdapter();
      const calls = stubRunSessionId(provider, "log-session-id");

      try {
        await buildArgs(provider);
        const sidecar = provider.startExecutionSidecar({
          workspaceRoot,
          model: "gemini-3.6-flash-low",
          onStreamingEvents: () => {},
          onContextWindowUpdate: () => {},
        });
        assert.ok(sidecar);

        const result = await provider.extractSessionIdFromLogs(
          "prompt",
          new Date(1_000)
        );

        assert.strictEqual(result, "log-session-id");
        assert.deepStrictEqual(calls, { log: 1 });
        sidecar.stop();
      } finally {
        await provider.cleanupWorkspaceArtifacts(
          workspaceRoot,
          path.join(workspaceRoot, "workflow.md")
        );
      }
    });

    test("rejects a snapshot written before execution and uses recovery", async () => {
      const provider = new AntigravityHarnessAdapter();
      const calls = stubRunSessionId(provider, "log-session-id");

      try {
        await buildArgs(provider);
        const sidecar = provider.startExecutionSidecar({
          workspaceRoot,
          model: "gemini-3.6-flash-low",
          onStreamingEvents: () => {},
          onContextWindowUpdate: () => {},
        });
        assert.ok(sidecar);
        await publishSnapshot(provider, "stale-session-id", 2_000);
        await waitForSnapshot(provider);

        const result = await provider.extractSessionIdFromLogs(
          "prompt",
          new Date(3_000)
        );

        assert.strictEqual(result, "log-session-id");
        assert.deepStrictEqual(calls, { log: 1 });
        sidecar.stop();
      } finally {
        await provider.cleanupWorkspaceArtifacts(
          workspaceRoot,
          path.join(workspaceRoot, "workflow.md")
        );
      }
    });

    test("does not consult the snapshot when tracking is disabled", async () => {
      configService.setUserBackend(
        makeBackend({
          permissions: {},
          statusLine: {
            byHarness: {
              "antigravity-cli": {
                enabled: false,
                customCommand: "",
                useCtrlyokeStyle: true,
              },
            },
          },
        })
      );
      const provider = new AntigravityHarnessAdapter();
      const calls = stubRunSessionId(provider, "log-session-id");
      let snapshotConsulted = false;
      provider.getLatestStatuslineSnapshot = () => {
        snapshotConsulted = true;
        return undefined;
      };

      try {
        await buildArgs(provider);
        const result = await provider.extractSessionIdFromLogs(
          "prompt",
          new Date(1_000)
        );

        assert.strictEqual(result, "log-session-id");
        assert.strictEqual(snapshotConsulted, false);
        assert.deepStrictEqual(calls, { log: 1 });
      } finally {
        await provider.cleanupWorkspaceArtifacts(
          workspaceRoot,
          path.join(workspaceRoot, "workflow.md")
        );
      }
    });
  });

  test("keeps the installed statusline during cleanup", async () => {
    const provider = new AntigravityHarnessAdapter();
    await buildArgs(provider);
    assert.ok(
      (await fs.readFile(settingsPath(), "utf8")).includes("statusLine")
    );

    await provider.cleanupWorkspaceArtifacts(
      workspaceRoot,
      path.join(workspaceRoot, "workflow.md")
    );

    assert.ok(
      (await fs.readFile(settingsPath(), "utf8")).includes("statusLine")
    );
    assert.strictEqual(
      provider
        .getAdditionalCleanupFilePaths(workspaceRoot)
        .filter((file) => path.basename(file).startsWith("agy-statusline-"))
        .length,
      1
    );
  });

  test("retains permission settings for the live process and detects user rule changes", async () => {
    const provider = new AntigravityHarnessAdapter();
    const initialIdentity = provider.getExternalPermissionIdentity();
    await fs.writeFile(
      settingsPath(),
      JSON.stringify({ permissions: { allow: ["command(*)"], deny: [] } })
    );
    assert.notStrictEqual(
      provider.getExternalPermissionIdentity(),
      initialIdentity
    );

    const application = await provider.prepareToolPermissions(
      { mode: PERMISSION_MODES.CUSTOM, allowedTools: [], deniedTools: [] },
      { workspaceRoot, environment: process.env, isInteractive: true }
    );
    const settingsMutation = application.mutations?.[0];
    assert.ok(settingsMutation?.path);
    await settingsMutation!.apply();
    assert.ok(
      provider
        .getAdditionalCleanupFilePaths(workspaceRoot)
        .includes(settingsMutation!.path!)
    );
    assert.ok(
      provider.getLiveProcessFilePaths().includes(settingsMutation!.path!)
    );
    await fs.unlink(settingsMutation!.path!);
  });

  test("does not replace invalid global hooks JSON when starting", async () => {
    const provider = new AntigravityHarnessAdapter();
    const invalidContent = '{"user-hook": { trailing comma, }}';
    await fs.writeFile(hooksPath(), invalidContent, "utf8");

    await assert.rejects(
      provider.buildNotificationHookArgs(
        extensionPath,
        workspaceRoot,
        0,
        path.join(workspaceRoot, "workflow.md"),
        undefined,
        ["stop"]
      ),
      new RegExp(`Cannot safely update .*${path.basename(hooksPath())}`)
    );

    assert.strictEqual(await fs.readFile(hooksPath(), "utf8"), invalidContent);
  });

  test("reclaims dead and unowned groups on the next hook write", async () => {
    const provider = new AntigravityHarnessAdapter();
    const deadGroup = "ctrlyoke-dead-owner";
    const unownedGroup = "ctrlyoke-no-owner";
    const liveGroup = "ctrlyoke-live-owner";
    const userGroup = "user-hooks";
    await fs.writeFile(
      hooksPath(),
      JSON.stringify({
        [deadGroup]: {},
        [unownedGroup]: {},
        [liveGroup]: {},
        [userGroup]: {},
      }),
      "utf8"
    );
    await fs.writeFile(
      hookOwnersPath(),
      JSON.stringify({
        [deadGroup]: {
          pid: 2_147_483_647,
          ownerToken: "dead-token",
          workspaceRoot,
          writtenAt: Date.now(),
        },
        [liveGroup]: {
          pid: process.pid,
          ownerToken: "live-token",
          workspaceRoot,
          writtenAt: Date.now(),
        },
      }),
      "utf8"
    );

    await provider.buildNotificationHookArgs(
      extensionPath,
      workspaceRoot,
      0,
      path.join(workspaceRoot, "workflow.md"),
      undefined,
      ["stop"]
    );

    const hooks = JSON.parse(await fs.readFile(hooksPath(), "utf8")) as Record<
      string,
      unknown
    >;
    const owners = JSON.parse(
      await fs.readFile(hookOwnersPath(), "utf8")
    ) as Record<string, { pid: number; workspaceRoot: string }>;
    assert.ok(!(deadGroup in hooks));
    assert.ok(!(unownedGroup in hooks));
    assert.ok(liveGroup in hooks);
    assert.ok(userGroup in hooks);
    assert.strictEqual(
      Object.keys(hooks).filter((name) => name.startsWith("ctrlyoke-")).length,
      2
    );
    assert.strictEqual(owners[liveGroup]?.pid, process.pid);
    assert.strictEqual(owners[liveGroup]?.workspaceRoot, workspaceRoot);
  });

  test("creates the global hooks directory when it does not exist yet", async () => {
    const provider = new AntigravityHarnessAdapter();
    await fs.rm(path.dirname(hooksPath()), { recursive: true, force: true });

    await provider.buildNotificationHookArgs(
      extensionPath,
      workspaceRoot,
      0,
      path.join(workspaceRoot, "workflow.md"),
      undefined,
      ["stop"]
    );

    const hooks = JSON.parse(await fs.readFile(hooksPath(), "utf8")) as Record<
      string,
      unknown
    >;
    assert.strictEqual(
      Object.keys(hooks).filter((name) => name.startsWith("ctrlyoke-")).length,
      1
    );
  });

  test("logs invalid global hooks JSON during cleanup and resolves", async () => {
    const provider = new AntigravityHarnessAdapter();
    const invalidContent = "not json";
    const warnings: string[] = [];
    const originalWarn = Log.warn;
    Log.warn = (message: string) => warnings.push(message);
    await fs.writeFile(hooksPath(), invalidContent, "utf8");

    try {
      await provider.cleanupWorkspaceArtifacts(
        workspaceRoot,
        path.join(workspaceRoot, "workflow.md")
      );
    } finally {
      Log.warn = originalWarn;
    }

    assert.strictEqual(await fs.readFile(hooksPath(), "utf8"), invalidContent);
    assert.ok(
      warnings.some((warning) => warning.includes("Cannot safely update"))
    );
  });
});
