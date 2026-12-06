import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, suiteSetup, suiteTeardown, teardown, test } from "mocha";
import {
  clampQwenApprovalTimeoutMs,
  getRequestedQwenModel,
  QwenHarnessAdapter,
} from "../../core/harness/qwen/QwenHarnessAdapter";
import { applyPreparedMutations } from "../../core/harness/shared/interfaces/PreparedMutation";
import { TEMP_FILE_CATEGORIES } from "../../types/DashboardConstants";
import { Log } from "../../utils/Log";
import type {
  McpServerConfig,
  PromptStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import type { ResolvedProperties } from "../../utils/SettingsPropertyResolver";

async function createTempWorkspace(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-qwen-provider-"));
}

async function removeTempWorkspace(workspaceRoot: string): Promise<void> {
  await fs.rm(workspaceRoot, { recursive: true, force: true });
}

function parseMcpConfig(args: string[]): Record<string, unknown> {
  assert.deepStrictEqual(args.slice(0, 1), ["--mcp-config"]);
  assert.strictEqual(args.length, 2);
  return JSON.parse(args[1]) as Record<string, unknown>;
}

// ============================================================================

suite("QwenHarnessAdapter", () => {
  test("overrides inherited statusline variables when tracking is disabled", () => {
    const keys = [
      "CTRLYOKE_QWEN_STATUSLINE_TOKEN",
      "CTRLYOKE_QWEN_STATUSLINE_DIR",
      "CTRLYOKE_STATUSLINE_WORKSPACE_ROOT",
    ];
    const original = Object.fromEntries(
      keys.map((key) => [key, process.env[key]])
    );
    try {
      for (const key of keys) process.env[key] = "outer-value";
      const provider = new QwenHarnessAdapter();
      const childEnv = { ...process.env, ...provider.getHeadlessSpawnEnv() };
      for (const key of keys) assert.strictEqual(childEnv[key], undefined);
    } finally {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
  // Launching checks the model against Qwen's settings files, so point every
  // test at an empty Qwen home instead of the developer's real one.
  const isolatedQwenEnvKeys = [
    "QWEN_HOME",
    "QWEN_CODE_SYSTEM_SETTINGS_PATH",
    "QWEN_CODE_SYSTEM_DEFAULTS_PATH",
  ] as const;
  let realQwenEnv: Partial<
    Record<(typeof isolatedQwenEnvKeys)[number], string>
  > = {};
  let emptyQwenHome: string;

  suiteSetup(async () => {
    realQwenEnv = Object.fromEntries(
      isolatedQwenEnvKeys.map((key) => [key, process.env[key]])
    );
    emptyQwenHome = await createTempWorkspace();
    process.env.QWEN_HOME = emptyQwenHome;
    process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH = path.join(
      emptyQwenHome,
      "no-system.json"
    );
    process.env.QWEN_CODE_SYSTEM_DEFAULTS_PATH = path.join(
      emptyQwenHome,
      "no-defaults.json"
    );
  });

  suiteTeardown(async () => {
    for (const key of isolatedQwenEnvKeys) {
      if (realQwenEnv[key] === undefined) delete process.env[key];
      else process.env[key] = realQwenEnv[key];
    }
    await removeTempWorkspace(emptyQwenHome);
  });

  test("recognizes Qwen's missing saved session message from stdout", () => {
    const provider = new QwenHarnessAdapter();

    assert.strictEqual(
      provider.isRecoverableSessionError({
        stdout:
          'No saved session found with title "00000000-0000-0000-0000-000000000000".',
      }),
      true
    );
    assert.strictEqual(
      provider.isRecoverableSessionError({
        stderr: "invalid session: session not found",
      }),
      true
    );
    assert.strictEqual(
      provider.isRecoverableSessionError({ stdout: "Another Qwen error" }),
      false
    );
  });

  test("caps approval waits to the Qwen version's can-use-tool limit", () => {
    assert.strictEqual(clampQwenApprovalTimeoutMs(300_000, "0.15.5"), 60_000);
    assert.strictEqual(clampQwenApprovalTimeoutMs(300_000, "0.16.0"), 300_000);
    assert.strictEqual(clampQwenApprovalTimeoutMs(900_000, "0.27.4"), 600_000);
    assert.strictEqual(clampQwenApprovalTimeoutMs(300_000, undefined), 60_000);
  });

  test("formats file references with spaces for the current platform", () => {
    const provider = new QwenHarnessAdapter();
    const originalPlatform = Object.getOwnPropertyDescriptor(
      process,
      "platform"
    );

    try {
      Object.defineProperty(process, "platform", { value: "linux" });
      assert.strictEqual(
        provider.formatFileReference('"docs/Design Notes.md"'),
        "@docs/Design\\ Notes.md"
      );
      assert.strictEqual(
        provider.formatFileReference("docs/readme.md"),
        "@docs/readme.md"
      );

      Object.defineProperty(process, "platform", { value: "win32" });
      assert.strictEqual(
        provider.formatFileReference('"docs/Design Notes.md"'),
        '"docs/Design Notes.md"'
      );
      assert.strictEqual(
        provider.formatFileReference(
          '"C:/Users/test/workspace root/.ctrlyoke/temp/prompt.md"',
          {
            tempFileCategory: TEMP_FILE_CATEGORIES.PROMPT,
          }
        ),
        'Read the file at "C:/Users/test/workspace root/.ctrlyoke/temp/prompt.md" and follow its instructions.'
      );
      assert.strictEqual(
        provider.formatFileReference(
          '"C:/Users/test/workspace root/.ctrlyoke/temp/agent.md"',
          {
            tempFileCategory: TEMP_FILE_CATEGORIES.AGENT,
          }
        ),
        'Read the file at "C:/Users/test/workspace root/.ctrlyoke/temp/agent.md" and follow its instructions.'
      );
      assert.strictEqual(
        provider.formatFileReference(
          '"C:/Users/test/workspace root/.ctrlyoke/temp/skills.md"',
          {
            tempFileCategory: TEMP_FILE_CATEGORIES.SKILLS,
          }
        ),
        'Read the file at "C:/Users/test/workspace root/.ctrlyoke/temp/skills.md" and follow its instructions.'
      );
      assert.strictEqual(
        provider.formatFileReference("docs/readme.md", {
          tempFileCategory: TEMP_FILE_CATEGORIES.PROMPT,
        }),
        "@docs/readme.md"
      );
    } finally {
      if (originalPlatform) {
        Object.defineProperty(process, "platform", originalPlatform);
      }
    }
  });

  test("opts into inline stdin prompts and escapes Qwen @ syntax", () => {
    const provider = new QwenHarnessAdapter();
    assert.strictEqual(provider.config.inlinesGeneratedPromptOnStdin, true);
    assert.strictEqual(provider.requiresNonSlashInlinePromptPrefix, true);
    assert.strictEqual(
      provider.transformInlinedGeneratedPrompt("literal @mention"),
      "literal \\@mention"
    );
  });

  test("requires absolute file references", () => {
    assert.strictEqual(
      new QwenHarnessAdapter().requiresAbsoluteFileReferences,
      true
    );
  });

  test("converts user hook timeout seconds to native milliseconds", () => {
    const provider = new QwenHarnessAdapter();
    const hooks = (provider as any).buildUserHooksSection([
      { event: "stop", command: "node slow.js", timeoutSec: 2.5 },
    ]);
    assert.strictEqual(hooks.Stop[0].hooks[0].timeout, 2500);
  });

  suite("hook registration", () => {
    /** A provider whose "real" system settings live in the temp workspace. */
    function providerWithSystemSettings(workspaceRoot: string) {
      const basePath = path.join(workspaceRoot, "system", "settings.json");
      return { basePath, provider: new QwenHarnessAdapter(basePath) };
    }

    test("removes orphaned ctrlyoke groups from .qwen/settings.json and keeps user groups", async () => {
      const workspaceRoot = await createTempWorkspace();
      const settingsPath = path.join(workspaceRoot, ".qwen", "settings.json");
      await fs.mkdir(path.dirname(settingsPath), { recursive: true });
      const userGroup = {
        hooks: [{ type: "command", command: "node user-hook.js" }],
      };
      await fs.writeFile(
        settingsPath,
        JSON.stringify({
          hooks: {
            SessionStart: [
              {
                hooks: [
                  {
                    type: "command",
                    command:
                      "node /old/extension/out/scripts/ctrlyoke-qwen-hook.js old-notifications",
                  },
                ],
              },
              userGroup,
            ],
          },
        })
      );
      const { provider } = providerWithSystemSettings(workspaceRoot);
      const workflowPath = path.join(workspaceRoot, "workflow.yaml");

      try {
        await provider.buildNotificationHookArgs(
          "extension",
          workspaceRoot,
          0,
          workflowPath,
          undefined,
          []
        );

        const settings = JSON.parse(
          await fs.readFile(settingsPath, "utf-8")
        ) as { hooks: { SessionStart: unknown[] } };
        assert.deepStrictEqual(settings.hooks.SessionStart, [userGroup]);
      } finally {
        await provider.cleanupWorkspaceArtifacts(workspaceRoot, workflowPath);
        await removeTempWorkspace(workspaceRoot);
      }
    });

    test("deletes stale-only settings and ctrlyoke gitignore", async () => {
      const workspaceRoot = await createTempWorkspace();
      const settingsDir = path.join(workspaceRoot, ".qwen");
      const settingsPath = path.join(settingsDir, "settings.json");
      const gitignorePath = path.join(settingsDir, ".gitignore");
      await fs.mkdir(settingsDir, { recursive: true });
      await fs.writeFile(
        settingsPath,
        JSON.stringify({
          hooks: {
            Stop: [
              {
                hooks: [
                  {
                    type: "command",
                    command:
                      "node /old/extension/ctrlyoke-qwen-hook.js old-notifications",
                  },
                ],
              },
            ],
          },
        })
      );
      await fs.writeFile(
        gitignorePath,
        "# ctrlyoke temp files (auto-managed, do not commit)\nsettings.json\n.gitignore\n"
      );
      const { provider } = providerWithSystemSettings(workspaceRoot);
      const workflowPath = path.join(workspaceRoot, "workflow.yaml");

      try {
        await provider.buildNotificationHookArgs(
          "extension",
          workspaceRoot,
          0,
          workflowPath,
          undefined,
          []
        );

        await assert.rejects(fs.access(settingsPath), /ENOENT/);
        await assert.rejects(fs.access(gitignorePath), /ENOENT/);
      } finally {
        await provider.cleanupWorkspaceArtifacts(workspaceRoot, workflowPath);
        await removeTempWorkspace(workspaceRoot);
      }
    });

    test("writes hooks to a per-launch system settings file passed through the environment", async () => {
      const workspaceRoot = await createTempWorkspace();
      const { basePath, provider } = providerWithSystemSettings(workspaceRoot);
      const adminGroup = {
        hooks: [{ type: "command", command: "node admin-audit.js" }],
      };
      await fs.mkdir(path.dirname(basePath), { recursive: true });
      await fs.writeFile(
        basePath,
        `// managed by IT\n${JSON.stringify({
          security: { folderTrust: { enabled: true } },
          hooks: { Stop: [adminGroup] },
        })}`
      );
      const workflowPath = path.join(workspaceRoot, "workflow.yaml");

      try {
        await provider.buildNotificationHookArgs(
          "C:\\extension",
          workspaceRoot,
          0,
          workflowPath,
          [{ event: "stop", command: "node user-stop.js" }],
          ["notification"]
        );

        const settingsPath =
          provider.getInteractiveSpawnEnv().QWEN_CODE_SYSTEM_SETTINGS_PATH;
        assert.ok(settingsPath, "interactive launch gets the settings path");
        assert.strictEqual(
          provider.getHeadlessSpawnEnv().QWEN_CODE_SYSTEM_SETTINGS_PATH,
          settingsPath
        );
        const settings = JSON.parse(
          await fs.readFile(settingsPath, "utf-8")
        ) as {
          security?: unknown;
          hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
        };
        // The administrator's settings and hooks are kept, ahead of ctrlyoke's.
        assert.deepStrictEqual(settings.security, {
          folderTrust: { enabled: true },
        });
        assert.deepStrictEqual(settings.hooks.Stop[0], adminGroup);
        const stopCommands = settings.hooks.Stop.map(
          (group) => group.hooks[0].command
        );
        assert.ok(
          stopCommands.some((c) => c.includes("ctrlyoke-qwen-hook.js"))
        );
        assert.ok(stopCommands.includes("node user-stop.js"));
        assert.ok(settings.hooks.Notification);
        // Nothing is written to the project settings Qwen gates.
        await assert.rejects(
          fs.access(path.join(workspaceRoot, ".qwen", "settings.json")),
          /ENOENT/
        );
        assert.ok(
          provider
            .getAdditionalCleanupFilePaths(workspaceRoot)
            .includes(settingsPath)
        );

        await provider.cleanupWorkspaceArtifacts(workspaceRoot, workflowPath);
        await assert.rejects(fs.access(settingsPath), /ENOENT/);
        assert.strictEqual(
          provider.getHeadlessSpawnEnv().QWEN_CODE_SYSTEM_SETTINGS_PATH,
          undefined
        );
      } finally {
        await provider.cleanupWorkspaceArtifacts(workspaceRoot, workflowPath);
        await removeTempWorkspace(workspaceRoot);
      }
    });

    test("passes no settings path to a headless launch without hooks", async () => {
      const workspaceRoot = await createTempWorkspace();
      const { provider } = providerWithSystemSettings(workspaceRoot);
      try {
        const preparation = await provider.planHeadlessUserHookArgs(
          "extension",
          workspaceRoot,
          0,
          undefined,
          undefined,
          []
        );
        assert.ok(
          preparation.mutations.every(
            (mutation) => !mutation.path?.includes("qwen-system-settings")
          )
        );
        assert.strictEqual(
          provider.getHeadlessSpawnEnv().QWEN_CODE_SYSTEM_SETTINGS_PATH,
          undefined
        );
      } finally {
        await removeTempWorkspace(workspaceRoot);
      }
    });

    test("refuses to launch when the real system settings cannot be parsed", async () => {
      const workspaceRoot = await createTempWorkspace();
      const { basePath, provider } = providerWithSystemSettings(workspaceRoot);
      await fs.mkdir(path.dirname(basePath), { recursive: true });
      await fs.writeFile(basePath, "{ not json");
      try {
        await assert.rejects(
          provider.planNotificationHookArgs(
            "extension",
            workspaceRoot,
            0,
            undefined,
            undefined,
            []
          ),
          /Cannot read Qwen system settings/
        );
      } finally {
        await removeTempWorkspace(workspaceRoot);
      }
    });
  });

  suite("MCP configuration", () => {
    test("no MCP input returns no inline argument and does not mutate the workspace", async () => {
      const provider = new QwenHarnessAdapter();
      const workspaceRoot = await createTempWorkspace();

      try {
        const preparation = await provider.planMcpConfigArgs(
          undefined,
          workspaceRoot
        );
        await applyPreparedMutations(preparation.mutations);
        assert.deepStrictEqual(preparation.cliArgs, []);
        assert.deepStrictEqual(await fs.readdir(workspaceRoot), []);
      } finally {
        await removeTempWorkspace(workspaceRoot);
      }
    });

    test("serializes dynamic, local, remote, and environment MCP values using Qwen's settings shape", async () => {
      const provider = new QwenHarnessAdapter();
      const workspaceRoot = "C:\\workspace\\project";
      const workingFilePath = "C:\\workspace\\workflow.yaml";
      const localServer: McpServerConfig = {
        id: "local",
        command: "node",
        args: ["server.js"],
        env: { LOCAL_API_KEY: "local-secret" },
        autoApprove: true,
      };
      const remoteServer: McpServerConfig = {
        id: "remote",
        url: "https://mcp.example.test/sse",
        transport: "sse",
        headers: { Authorization: "Bearer remote-secret" },
      };
      const streamableServer: McpServerConfig = {
        id: "streamable",
        url: "https://mcp.example.test/mcp",
      };

      const preparation = await provider.planMcpConfigArgs(
        "C:\\extension\\out\\mcp-server.js",
        workspaceRoot,
        workingFilePath,
        {
          CTRLYOKE_MAX_STEPS: "10",
          CTRLYOKE_DIAGNOSTIC_LOGS: "true",
          CTRLYOKE_API_KEY: "dynamic-secret",
        },
        [localServer, remoteServer, streamableServer]
      );
      await applyPreparedMutations(preparation.mutations);
      const args = preparation.cliArgs;

      assert.ok(args);
      assert.deepStrictEqual(parseMcpConfig(args), {
        mcpServers: {
          ctrlyoke: {
            command: "node",
            args: ["C:/extension/out/mcp-server.js"],
            env: {
              CTRLYOKE_WORKSPACE: "C:/workspace/project",
              CTRLYOKE_WORKING_FILE: "C:/workspace/workflow.yaml",
              CTRLYOKE_MAX_STEPS: "10",
              CTRLYOKE_DIAGNOSTIC_LOGS: "true",
              CTRLYOKE_API_KEY: "dynamic-secret",
              CTRLYOKE_EXECUTION_ROOT: "C:/workspace/project",
            },
            trust: true,
          },
          local: {
            command: "node",
            args: ["server.js"],
            env: { LOCAL_API_KEY: "local-secret" },
            trust: true,
          },
          remote: {
            url: "https://mcp.example.test/sse",
            headers: { Authorization: "Bearer remote-secret" },
          },
          streamable: { httpUrl: "https://mcp.example.test/mcp" },
        },
      });
    });

    test("substitutes resolved secret values into process-local MCP config", async () => {
      const provider = new QwenHarnessAdapter();
      const secret = "qwen-test-secret-value";
      const preparation = await provider.planMcpConfigArgs(
        undefined,
        "C:\\workspace\\project",
        undefined,
        undefined,
        [
          {
            id: "secret-server",
            command: "node",
            env: { API_TOKEN: "prefix-${secret:API_TOKEN}" },
          },
        ],
        undefined,
        { API_TOKEN: secret }
      );
      await applyPreparedMutations(preparation.mutations);
      const args = preparation.cliArgs;

      assert.ok(args);
      const config = parseMcpConfig(args) as {
        mcpServers: Record<string, { env: Record<string, string> }>;
      };
      assert.strictEqual(
        config.mcpServers["secret-server"].env.API_TOKEN,
        `prefix-${secret}`
      );
      assert.ok(!JSON.stringify(config).includes("${secret:"));
    });

    test("provider instances keep independent inline MCP argument values", async () => {
      const workspaceRoot = await createTempWorkspace();
      const firstProvider = new QwenHarnessAdapter();
      const secondProvider = new QwenHarnessAdapter();

      try {
        const firstPreparation = await firstProvider.planMcpConfigArgs(
          undefined,
          workspaceRoot,
          undefined,
          undefined,
          [{ id: "first", command: "first-server" }]
        );
        await applyPreparedMutations(firstPreparation.mutations);
        const secondPreparation = await secondProvider.planMcpConfigArgs(
          undefined,
          workspaceRoot,
          undefined,
          undefined,
          [{ id: "second", command: "second-server" }]
        );
        await applyPreparedMutations(secondPreparation.mutations);
        const firstArgs = firstPreparation.cliArgs;
        const secondArgs = secondPreparation.cliArgs;

        assert.deepStrictEqual(parseMcpConfig(firstArgs!), {
          mcpServers: { first: { command: "first-server" } },
        });
        assert.deepStrictEqual(parseMcpConfig(secondArgs!), {
          mcpServers: { second: { command: "second-server" } },
        });
        assert.deepStrictEqual(await fs.readdir(workspaceRoot), []);
      } finally {
        await removeTempWorkspace(workspaceRoot);
      }
    });
  });

  suite("cleanupWorkspaceArtifacts", () => {
    test("leaves existing Qwen settings, backups, and a missing Qwen directory untouched", async () => {
      const provider = new QwenHarnessAdapter();
      const existingWorkspace = await createTempWorkspace();
      const missingWorkspace = await createTempWorkspace();
      const qwenDirectory = path.join(existingWorkspace, ".qwen");
      const settingsPath = path.join(qwenDirectory, "settings.json");
      const backupPath = path.join(qwenDirectory, "settings.json.orig");
      const settingsContent = JSON.stringify({ hooks: { Stop: [] } });
      const backupContent = "user-owned backup";

      try {
        await fs.mkdir(qwenDirectory);
        await fs.writeFile(settingsPath, settingsContent, "utf-8");
        await fs.writeFile(backupPath, backupContent, "utf-8");

        await provider.cleanupWorkspaceArtifacts(existingWorkspace, "existing");
        await provider.cleanupWorkspaceArtifacts(missingWorkspace, "missing");

        assert.strictEqual(
          await fs.readFile(settingsPath, "utf-8"),
          settingsContent
        );
        assert.strictEqual(
          await fs.readFile(backupPath, "utf-8"),
          backupContent
        );
        await assert.rejects(fs.access(path.join(missingWorkspace, ".qwen")));
      } finally {
        await removeTempWorkspace(existingWorkspace);
        await removeTempWorkspace(missingWorkspace);
      }
    });
  });

  suite("buildCliArgs", () => {
    test("keeps inline MCP as two base tokens and redacts its complete value in trace output", async () => {
      const provider = new QwenHarnessAdapter();
      const workspaceRoot = await createTempWorkspace();
      const traceMessages: string[] = [];
      const originalTrace = Log.trace;
      (Log as unknown as { trace(message: string): void }).trace = (message) =>
        traceMessages.push(message);

      const inlineServer: McpServerConfig = {
        id: "private-server",
        command: "private-server",
        env: { API_KEY: "do-not-log-this" },
      };
      const prompt: PromptStep = { prompt: "do the thing" };
      const allPrompts: WorkflowStep[] = [prompt];
      const resolvedProperties = {
        model: "qwen-test-model",
        resumeSession: false,
        additionalArgs: "--extra value",
        mcpServers: [inlineServer],
      } as ResolvedProperties;

      try {
        const args = await provider.buildCliArgs(
          prompt,
          false,
          "C:\\extension",
          workspaceRoot,
          undefined,
          {
            promptIndex: 0,
            allPrompts,
            resolvedProperties,
            workingFilePath: path.join(workspaceRoot, "workflow.yaml"),
          }
        );

        assert.strictEqual(args[0], "--mcp-config");
        assert.notStrictEqual(args[1], "[REDACTED]");
        assert.strictEqual(args[2], "--model");
        assert.strictEqual(args[4], "--extra");
        assert.strictEqual(args[5], "value");
        assert.ok(
          traceMessages.some((message) =>
            message.includes('Qwen CLI arguments: ["--mcp-config","[REDACTED]"')
          )
        );
        assert.ok(!traceMessages.some((message) => message.includes(args[1])));
        assert.ok(
          !traceMessages.some((message) => message.includes("do-not-log-this"))
        );
      } finally {
        (Log as unknown as { trace: typeof Log.trace }).trace = originalTrace;
        await removeTempWorkspace(workspaceRoot);
      }
    });
  });

  suite("buildHeadlessArgs", () => {
    const provider = new QwenHarnessAdapter();

    test("uses stream-json input and output without a positional prompt", () => {
      const result = provider.buildHeadlessArgs(["--base"], "do the thing");
      assert.deepStrictEqual(result, [
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--base",
      ]);
    });
  });

  suite("buildInteractiveArgs", () => {
    const provider = new QwenHarnessAdapter();

    test("does not add --output-format/--input-format (interactive mode never hits the non-interactive gate)", () => {
      const result = provider.buildInteractiveArgs(["--base"], "do the thing");
      assert.deepStrictEqual(result, ["-i", "do the thing", "--base"]);
    });
  });

  suite("model check before launch", () => {
    const envKeys = [
      "QWEN_HOME",
      "QWEN_CODE_SYSTEM_SETTINGS_PATH",
      "QWEN_CODE_SYSTEM_DEFAULTS_PATH",
    ] as const;
    let savedEnv: Partial<Record<(typeof envKeys)[number], string>>;
    let qwenHome: string;
    let workspaceRoot: string;

    /** Write Qwen user settings listing `ids` under one provider. */
    const writeUserModels = (ids: string[]) =>
      fs.writeFile(
        path.join(qwenHome, "settings.json"),
        JSON.stringify({
          modelProviders: { openai: ids.map((id) => ({ id })) },
        })
      );

    const launch = (resolvedProperties: Partial<ResolvedProperties>) => {
      const prompt: PromptStep = { prompt: "do the thing" };
      return new QwenHarnessAdapter().buildCliArgs(
        prompt,
        false,
        "C:\\extension",
        workspaceRoot,
        undefined,
        {
          promptIndex: 0,
          allPrompts: [prompt],
          resolvedProperties: resolvedProperties as ResolvedProperties,
        }
      );
    };

    setup(async () => {
      savedEnv = Object.fromEntries(
        envKeys.map((key) => [key, process.env[key]])
      );
      qwenHome = await createTempWorkspace();
      workspaceRoot = await createTempWorkspace();
      process.env.QWEN_HOME = qwenHome;
      process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH = path.join(
        qwenHome,
        "no-system.json"
      );
      process.env.QWEN_CODE_SYSTEM_DEFAULTS_PATH = path.join(
        qwenHome,
        "no-defaults.json"
      );
    });

    teardown(async () => {
      for (const key of envKeys) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
      }
      await removeTempWorkspace(qwenHome);
      await removeTempWorkspace(workspaceRoot);
    });

    test("reads the last --model, -m or --model= in the argv", () => {
      assert.strictEqual(getRequestedQwenModel(["-y"]), undefined);
      assert.strictEqual(
        getRequestedQwenModel(["--model", "a", "--extra", "-m", "b"]),
        "b"
      );
      assert.strictEqual(
        getRequestedQwenModel(["--model", "a", "--model=c"]),
        "c"
      );
    });

    test("fails before launch for a model Qwen's settings do not list, even from additionalArgs", async () => {
      await writeUserModels(["qwen3.6-plus"]);
      await assert.rejects(
        launch({ model: "none", additionalArgs: "--model cy-no-such-model" }),
        /"cy-no-such-model" is not listed under modelProviders/
      );
    });

    test("launches a listed model, and checks nothing without --model", async () => {
      await writeUserModels(["qwen3.6-plus"]);
      const args = await launch({ model: "qwen3.6-plus" });
      assert.ok(args.includes("qwen3.6-plus"));
      const noModel = await launch({ model: "none" });
      assert.ok(!noModel.includes("--model"));
    });

    test("counts a model listed only in the workspace's .qwen/settings.json", async () => {
      await writeUserModels(["qwen3.6-plus"]);
      await fs.mkdir(path.join(workspaceRoot, ".qwen"));
      await fs.writeFile(
        path.join(workspaceRoot, ".qwen", "settings.json"),
        JSON.stringify({
          modelProviders: { openai: [{ id: "qwen3.5-flash" }] },
        })
      );
      await launch({ model: "qwen3.5-flash" });
    });

    test("checks nothing when Qwen's settings list no models", async () => {
      const args = await launch({ model: "cy-no-such-model" });
      assert.ok(args.includes("cy-no-such-model"));
    });
  });
});
