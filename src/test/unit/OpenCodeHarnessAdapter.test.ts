import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import { OpenCodeHarnessAdapter } from "../../core/harness/opencode/OpenCodeHarnessAdapter";
import {
  resolveOpenCodePermissionCollisionContext,
  type OpenCodePermissionCollisionContext,
} from "../../core/harness/opencode/OpenCodeInlineConfig";
import { OpenCodeLogParser } from "../../core/harness/opencode/OpenCodeLogParser";
import {
  OPENCODE_CLI_FLAGS,
  OPENCODE_RESUME_PROMPT_ENV,
} from "../../core/harness/opencode/OpenCodeProtocolConstants";
import { CliResponseCollector } from "../../core/harness/shared/CliResponseCollector";
import { applyPreparedMutations } from "../../core/harness/shared/interfaces/PreparedMutation";
import type { BaseCliEvent } from "../../core/harness/shared/interfaces/ILogParser";
import { Log } from "../../utils/Log";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import {
  RunSecretRedactor,
  secretRedactionService,
} from "../../utils/SecretRedactionService";
import {
  CLI_EVENT_TYPES,
  PERMISSION_MODES,
} from "../../types/DashboardConstants";

suite("OpenCodeHarnessAdapter", () => {
  test("does not pass a fallback model when the OpenCode default is none", async () => {
    const original = ConfigurationUtils.getOpenCodeCliModel;
    ConfigurationUtils.getOpenCodeCliModel = () => "none";
    try {
      for (const model of ["claude-sonnet-4-6", undefined, ""]) {
        const preparation = await new OpenCodeHarnessAdapter().planCliArgs(
          {} as never,
          false,
          process.cwd(),
          process.cwd(),
          undefined,
          {
            promptIndex: 0,
            allPrompts: [],
            resolvedProperties: { model } as never,
          }
        );
        assert.ok(!preparation.cliArgs.includes("-m"), String(model));
      }
    } finally {
      ConfigurationUtils.getOpenCodeCliModel = original;
    }
  });

  test("uses bracketed paste and avoids terminal reuse for any exclamation mark", () => {
    const provider = new OpenCodeHarnessAdapter();

    assert.strictEqual(
      provider.canSendPromptToRunningTerminal("thanks!"),
      false
    );
    assert.strictEqual(
      provider.canSendPromptToRunningTerminal("! echo hello"),
      false
    );
    assert.strictEqual(
      provider.canSendPromptToRunningTerminal("please continue"),
      true
    );
    assert.strictEqual(
      provider.wrapTerminalPromptForPaste("hello!"),
      "\x1b[200~hello!\x1b[201~"
    );
  });

  test("probes OpenCode export by exact session ID and recognizes its missing-session error", async () => {
    const parser = new OpenCodeLogParser(
      () => undefined,
      async (id, workspaceRoot) => {
        assert.strictEqual(workspaceRoot, "/workspace");
        if (id === "gone") throw new Error("Error: Session not found");
        if (id === "bad-json") return "not json";
        return JSON.stringify({ info: { id }, messages: [] });
      }
    );
    assert.strictEqual(
      await parser.probeSessionId("present", "/workspace"),
      "available"
    );
    assert.strictEqual(
      await parser.probeSessionId("gone", "/workspace"),
      "missing"
    );
    assert.strictEqual(
      await parser.probeSessionId("bad-json", "/workspace"),
      "unknown"
    );
    const provider = new OpenCodeHarnessAdapter();
    assert.strictEqual(
      provider.isRecoverableSessionError("Error: Session not found"),
      true
    );
    assert.strictEqual(
      provider.isRecoverableSessionError("authentication failed"),
      false
    );
  });
  function collisionContext(
    topLevelKeys: string[],
    nestedKeysByTool: Record<string, string[]> = {}
  ): OpenCodePermissionCollisionContext {
    return {
      topLevelKeys: new Set(topLevelKeys),
      nestedKeysByTool: new Map(
        Object.entries(nestedKeysByTool).map(([tool, keys]) => [
          tool,
          new Set(keys),
        ])
      ),
    };
  }

  test("builds the inline config shape for every permission mode", () => {
    const provider = new OpenCodeHarnessAdapter();
    const extensionPath = path.join(os.tmpdir(), "opencode-inline-extension");
    const pluginPath = path.resolve(
      extensionPath,
      "out",
      "scripts",
      "ctrlyoke-opencode-plugin.ts"
    );

    for (const mode of Object.values(PERMISSION_MODES)) {
      const config = provider.buildInlineConfig({
        extensionPath,
        toolPermissions: {
          mode,
          allowedTools: ["write"],
          deniedTools: ["shell(rm:*)"],
        },
      });

      assert.deepStrictEqual(config.plugin, [pluginPath]);
      if (
        mode === PERMISSION_MODES.NONE ||
        mode === PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL
      ) {
        assert.strictEqual("permission" in config, false);
      } else if (mode === PERMISSION_MODES.ALLOW_ALL) {
        assert.deepStrictEqual(config.permission, {
          "*": "allow",
          bash: { "rm *": "deny" },
        });
      } else {
        assert.deepStrictEqual(config.permission, {
          "*": "ask",
          read: "allow",
          glob: "allow",
          grep: "allow",
          lsp: "allow",
          edit: "allow",
          bash: { "rm *": "deny" },
        });
      }
    }
  });

  test("resolves plugin assets beside the bundled CLI platform directory", async () => {
    const packageRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-cli-plugin-path-")
    );
    try {
      const pluginPath = path.join(
        packageRoot,
        "out",
        "scripts",
        "ctrlyoke-opencode-plugin-v2"
      );
      await fs.mkdir(path.join(pluginPath), { recursive: true });
      const platformDirectory = path.join(packageRoot, "out", "platform");
      await fs.mkdir(platformDirectory, { recursive: true });

      assert.strictEqual(
        OpenCodeHarnessAdapter.pluginEntryPath(platformDirectory, true),
        pluginPath
      );
    } finally {
      await fs.rm(packageRoot, { recursive: true, force: true });
    }
  });

  test("rewrites colliding top-level and nested keys until they are novel", () => {
    const provider = new OpenCodeHarnessAdapter();
    const config = provider.buildInlineConfig({
      extensionPath: "extension",
      permissionCollisionContext: collisionContext(
        ["*", "bash", "bash*", "bash**"],
        { bash: ["foo *", "foo **"] }
      ),
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(foo:*)"],
        deniedTools: [],
      },
    });

    assert.deepStrictEqual(config.permission, {
      "**": "ask",
      read: "allow",
      glob: "allow",
      grep: "allow",
      lsp: "allow",
      "bash***": { "foo ***": "allow" },
    });
  });

  test("avoids scalar/object type mismatches by rewriting the tool key", () => {
    const provider = new OpenCodeHarnessAdapter();
    const config = provider.buildInlineConfig({
      extensionPath: "extension",
      permissionCollisionContext: collisionContext(["*", "bash"]),
      toolPermissions: {
        mode: PERMISSION_MODES.ALLOW_ALL,
        allowedTools: [],
        deniedTools: ["shell"],
      },
    });

    assert.strictEqual(config.permission?.bash, undefined);
    assert.strictEqual(config.permission?.["bash*"], "deny");
  });

  test("skips a rule and emits a diagnostic when collision rewriting is exhausted", () => {
    const takenKeys = Array.from({ length: 1001 }, (_, index) =>
      "*".repeat(index + 1)
    );
    const provider = new OpenCodeHarnessAdapter();
    const config = provider.buildInlineConfig({
      extensionPath: "extension",
      permissionCollisionContext: collisionContext(takenKeys),
      toolPermissions: {
        mode: PERMISSION_MODES.ALLOW_ALL,
        allowedTools: [],
        deniedTools: [],
      },
    });

    assert.deepStrictEqual(config.permission, {});
  });

  test("does not pass OpenCode substitution tokens through permission or MCP values", () => {
    const provider = new OpenCodeHarnessAdapter();
    const config = provider.buildInlineConfig({
      extensionPath: "extension",
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(echo {env:SECRET} *)"],
        deniedTools: [],
      },
      userServers: [
        {
          id: "unsafe",
          url: "https://example.test/{file:secret.txt}",
          headers: { Authorization: "Bearer {env:TOKEN}" },
        },
        {
          id: "safe",
          command: "node",
          args: ["server.js"],
          env: { SAFE: "value" },
        },
      ],
    });

    const serialized = JSON.stringify(config);
    assert.ok(!serialized.includes("{env:"));
    assert.ok(!serialized.includes("{file:"));
    assert.deepStrictEqual(config.mcp?.safe, {
      type: "local",
      command: ["node", "server.js"],
      environment: { SAFE: "value" },
    });
    assert.strictEqual(config.mcp?.unsafe, undefined);
  });

  test("passes prepared MCP server ids to the execution log parser", async () => {
    const provider = new OpenCodeHarnessAdapter();
    const preparation = await provider.planMcpConfigArgs(
      "mcp-server.js",
      "workspace",
      undefined,
      undefined,
      [{ id: "ctrlyoke-commit", command: "node", args: ["server.js"] }]
    );
    for (const mutation of preparation.mutations) {
      await mutation.apply();
    }

    assert.deepStrictEqual([...provider.getAttachedMcpServerIds()].sort(), [
      "ctrlyoke",
      "ctrlyoke-commit",
    ]);
    const events = provider.logParser.extractStructuredEventsFromEvent({
      type: "tool_use",
      part: {
        tool: "ctrlyoke-commit_claim_paths",
        callID: "call_provider_mcp",
        state: { status: "completed", input: {}, output: "ok" },
      },
    } as unknown as BaseCliEvent);

    assert.strictEqual(events.length, 1);
    assert.strictEqual(events[0].type, CLI_EVENT_TYPES.MCP_TOOL_CALL);
    assert.deepStrictEqual(events[0].data, {
      server: "ctrlyoke-commit",
      tool: "claim_paths",
      toolCallId: "call_provider_mcp",
      parameters: {},
      result: { success: true, output: "ok" },
    });
  });

  test("refuses to expose an oversized inline config", async () => {
    const provider = new OpenCodeHarnessAdapter();
    await provider.prepareToolPermissions(
      {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: [],
        deniedTools: Array.from(
          { length: 2500 },
          (_, index) => `shell(command-${index}:*)`
        ),
      },
      { workspaceRoot: "workspace" }
    );

    assert.throws(
      () => provider.getHeadlessSpawnEnv(),
      /exceeds the 32768-byte defensive limit/
    );
  });

  test("resolves project permission keys before preparing inline permissions", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-inline-collision-")
    );
    const provider = new OpenCodeHarnessAdapter();
    try {
      await fs.writeFile(
        path.join(workspaceRoot, "opencode.json"),
        JSON.stringify({ permission: { bash: { "foo *": "allow" } } }),
        "utf8"
      );
      await provider.buildCliArgs(
        { prompt: "test" },
        false,
        path.join(workspaceRoot, "extension"),
        workspaceRoot,
        undefined,
        { promptIndex: 0, allPrompts: [] }
      );
      await provider.prepareToolPermissions(
        {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: [],
          deniedTools: ["shell(foo:*)"],
        },
        { workspaceRoot }
      );

      const config = JSON.parse(
        provider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!
      );
      assert.deepStrictEqual(config.permission, {
        "*": "ask",
        read: "allow",
        glob: "allow",
        grep: "allow",
        lsp: "allow",
        "bash*": { "foo **": "deny" },
      });
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("resolves the OPENCODE_CONFIG file alongside global and project layers", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-inline-config-layers-")
    );
    const configuredPath = path.join(workspaceRoot, "configured.json");
    const previousConfiguredPath = process.env.OPENCODE_CONFIG;
    try {
      await fs.writeFile(
        configuredPath,
        JSON.stringify({
          permission: {
            "config-layer-tool": { "from config": "allow" },
          },
        }),
        "utf8"
      );
      await fs.writeFile(
        path.join(workspaceRoot, "opencode.json"),
        JSON.stringify({
          permission: {
            "config-layer-tool": { "from project": "deny" },
          },
        }),
        "utf8"
      );
      process.env.OPENCODE_CONFIG = configuredPath;

      const context =
        await resolveOpenCodePermissionCollisionContext(workspaceRoot);
      assert.ok(context.topLevelKeys.has("config-layer-tool"));
      assert.deepStrictEqual(
        [...context.nestedKeysByTool.get("config-layer-tool")!].sort(),
        ["from config", "from project"]
      );
    } finally {
      if (previousConfiguredPath === undefined) {
        delete process.env.OPENCODE_CONFIG;
      } else {
        process.env.OPENCODE_CONFIG = previousConfiguredPath;
      }
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("renames permission keys found in every discovered OpenCode config layer", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-permission-discovery-")
    );
    const globalConfigDir = path.join(workspaceRoot, "global", "opencode");
    const repositoryRoot = path.join(workspaceRoot, "repo");
    const projectRoot = path.join(repositoryRoot, "packages", "app");
    const cases = [
      {
        file: path.join(projectRoot, "opencode.jsonc"),
        environment: { XDG_CONFIG_HOME: path.join(workspaceRoot, "global") },
      },
      {
        file: path.join(globalConfigDir, "config.json"),
        environment: { XDG_CONFIG_HOME: path.join(workspaceRoot, "global") },
      },
      {
        file: path.join(repositoryRoot, "opencode.json"),
        environment: { XDG_CONFIG_HOME: path.join(workspaceRoot, "global") },
      },
      {
        file: path.join(repositoryRoot, ".opencode", "opencode.json"),
        environment: { XDG_CONFIG_HOME: path.join(workspaceRoot, "global") },
      },
    ];
    try {
      await fs.mkdir(path.join(repositoryRoot, ".git"), { recursive: true });
      for (const { file, environment } of cases) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, '{"permission":{"bash":"ask"}}', "utf8");
        const context = await resolveOpenCodePermissionCollisionContext(
          projectRoot,
          environment
        );
        const config = new OpenCodeHarnessAdapter().buildInlineConfig({
          extensionPath: workspaceRoot,
          toolPermissions: {
            mode: PERMISSION_MODES.ALLOW_ALL,
            allowedTools: [],
            deniedTools: ["bash"],
          },
          permissionCollisionContext: context,
        });
        assert.ok(context.topLevelKeys.has("bash"), file);
        assert.ok(config.permission && "bash*" in config.permission, file);
        await fs.unlink(file);
      }
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("reads the home .opencode folder, OPENCODE_CONFIG_DIR and commented jsonc", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-home-layers-")
    );
    const home = path.join(root, "home");
    const workspaceRoot = path.join(root, "workspace");
    const configDir = path.join(root, "config-dir");
    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;
    try {
      await fs.mkdir(path.join(home, ".opencode"), { recursive: true });
      await fs.mkdir(path.join(workspaceRoot, ".git"), { recursive: true });
      await fs.mkdir(configDir, { recursive: true });
      await fs.writeFile(
        path.join(home, ".opencode", "opencode.json"),
        '{"permission":{"home-tool":"ask"}}',
        "utf8"
      );
      await fs.writeFile(
        path.join(configDir, "opencode.jsonc"),
        '{\n  // comment\n  "permission": {"dir-tool": "ask",},\n}',
        "utf8"
      );
      process.env.HOME = home;
      process.env.USERPROFILE = home;

      const context = await resolveOpenCodePermissionCollisionContext(
        workspaceRoot,
        {
          XDG_CONFIG_HOME: path.join(root, "empty-global"),
          OPENCODE_CONFIG_DIR: configDir,
        }
      );
      assert.ok(context.topLevelKeys.has("home-tool"));
      assert.ok(context.topLevelKeys.has("dir-tool"));
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = previousUserProfile;
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("resolves a relative OPENCODE_CONFIG from the workspace root", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-relative-config-")
    );
    try {
      await fs.writeFile(
        path.join(workspaceRoot, "custom.json"),
        '{"permission":{"relative-config-tool":"ask"}}',
        "utf8"
      );
      const context = await resolveOpenCodePermissionCollisionContext(
        workspaceRoot,
        {
          XDG_CONFIG_HOME: path.join(workspaceRoot, "empty-global"),
          OPENCODE_CONFIG: "custom.json",
        }
      );
      assert.ok(context.topLevelKeys.has("relative-config-tool"));
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("builds MCP entries for inline delivery without writing a workspace file", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-inline-mcp-")
    );
    const extensionPath = path.join(workspaceRoot, "extension");
    const mcpServerPath = path.join(extensionPath, "mcp-server.js");
    const workingFilePath = path.join(workspaceRoot, "workflow.ctrlyoke.yaml");
    const additionalEnv = { CTRLYOKE_TEST: "true" };
    const userServers = [
      {
        id: "local-server",
        command: "node",
        args: ["local-server.js"],
        env: { LOCAL_TOKEN: "token" },
      },
      {
        id: "remote-server",
        url: "https://mcp.example.test/server",
        headers: { Authorization: "Bearer token" },
      },
    ];
    const provider = new OpenCodeHarnessAdapter();
    try {
      const inlineConfig = provider.buildInlineConfig({
        extensionPath,
        mcpServerPath,
        workspaceRoot,
        workingFilePath,
        additionalEnv,
        userServers,
      });

      const preparation = await provider.planMcpConfigArgs(
        mcpServerPath,
        workspaceRoot,
        workingFilePath,
        additionalEnv,
        userServers
      );
      await applyPreparedMutations(preparation.mutations);

      assert.deepStrictEqual(preparation.cliArgs, []);
      assert.deepStrictEqual(
        JSON.parse(provider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!),
        { mcp: inlineConfig.mcp, plugin: [] }
      );
      assert.deepStrictEqual(await fs.readdir(workspaceRoot), []);
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("redacts echoed inline config and MCP credentials from stderr", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-redact-")
    );
    const extensionPath = path.join(workspaceRoot, "extension");
    try {
      const provider = new OpenCodeHarnessAdapter();
      const preparation = await provider.planMcpConfigArgs(
        undefined,
        workspaceRoot,
        undefined,
        undefined,
        [
          {
            id: "local-server",
            command: "node",
            args: ["server.js"],
            env: { API_KEY: "sk-super-secret-value" },
          },
          {
            id: "remote-server",
            url: "https://mcp.example.test/server",
            headers: { Authorization: "Bearer remote-secret" },
          },
        ]
      );
      await applyPreparedMutations(preparation.mutations);
      const configContent =
        provider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!;

      const redactor = new RunSecretRedactor();
      const release = secretRedactionService.register(redactor);
      redactor.addResolvedValues({
        API_KEY: "sk-super-secret-value",
        AUTHORIZATION: "Bearer remote-secret",
      });
      const redacted = secretRedactionService.redactText(
        `JSONC parse error in OPENCODE_CONFIG_CONTENT\n${configContent}\n` +
          `env leak: sk-super-secret-value / Bearer remote-secret`
      );
      release();

      assert.ok(!redacted.includes("sk-super-secret-value"));
      assert.ok(!redacted.includes("Bearer remote-secret"));
      assert.ok(!redacted.includes(configContent));
      // The surrounding diagnostic must survive — suppressing all stderr would
      // leave every ordinary OpenCode failure undiagnosable.
      assert.ok(redacted.includes("JSONC parse error"));
      assert.ok(redacted.includes("env leak:"));
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
      assert.ok(extensionPath);
    }
  });

  test("maps headless stdout like interactive export output without invoking export", async () => {
    const sessionId = "ses_golden";
    const stdoutEvents = [
      {
        type: "text",
        sessionID: sessionId,
        timestamp: 1000,
        part: { text: "The answer" },
      },
      {
        type: "tool_use",
        sessionID: sessionId,
        timestamp: 1002,
        part: {
          tool: "write",
          callID: "call_write",
          state: {
            status: "completed",
            input: { filePath: "src/generated.ts", content: "export {};" },
            output: "",
            time: { start: 1002, end: 1003 },
          },
        },
      },
      {
        type: "step_finish",
        sessionID: sessionId,
        timestamp: 1004,
        part: {
          reason: "stop",
          tokens: {
            input: 120,
            output: 30,
            total: 150,
            cache: { read: 10 },
          },
        },
      },
    ];
    const interactiveExport = {
      info: { id: sessionId },
      messages: [
        {
          info: { role: "assistant", time: { created: 1000 } },
          parts: [
            {
              type: "text",
              id: "part_text",
              sessionID: sessionId,
              messageID: "message_1",
              text: "The answer",
              time: { start: 1000, end: 1001 },
            },
            {
              type: "tool",
              id: "part_write",
              sessionID: sessionId,
              messageID: "message_1",
              tool: "write",
              callID: "call_write",
              state: {
                status: "completed",
                input: {
                  filePath: "src/generated.ts",
                  content: "export {};",
                },
                output: "",
                time: { start: 1002, end: 1003 },
              },
            },
            {
              type: "step-finish",
              id: "part_finish",
              sessionID: sessionId,
              messageID: "message_1",
              reason: "stop",
              tokens: {
                input: 120,
                output: 30,
                total: 150,
                cache: { read: 10 },
              },
            },
          ],
        },
      ],
    };

    let exportCalls = 0;
    const logParser = new OpenCodeLogParser(
      () => 200000,
      async () => {
        exportCalls += 1;
        return JSON.stringify({ info: { id: sessionId }, messages: [] });
      }
    );
    const provider = new OpenCodeHarnessAdapter();
    Object.defineProperty(provider, "logParser", { value: logParser });
    const collector = new CliResponseCollector({
      provider,
      hostCallbacks: {
        logResponse: () => {},
        onResponseComplete: () => {},
      },
    });

    const collected = await collector.collectHeadlessResponse({
      stdout: [
        "OpenCode JSONL",
        ...stdoutEvents.map((event) => JSON.stringify(event)),
      ].join("\n"),
      stderr: "",
      exitCode: 0,
      promptForSessionLog: "golden prompt",
      executionStartTime: new Date(1000),
    });
    const interactiveEvents = (logParser as any).extractNewEventsFromExport(
      interactiveExport
    );
    const interactiveOutput = logParser.extractResponse(interactiveEvents);

    assert.deepStrictEqual(collected.parsedOutput, interactiveOutput);
    assert.strictEqual(provider.headlessSource, "stdout");
    assert.strictEqual(
      provider.extractSessionIdFromStdout?.(
        stdoutEvents.map((event) => JSON.stringify(event)).join("\n")
      ),
      sessionId
    );
    assert.strictEqual(exportCalls, 0);
  });

  test("passes user hooks through env and leaves both spawn workspaces unchanged", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-provider-")
    );
    const extensionPath = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-extension-")
    );
    const pluginSourcePath = path.join(
      extensionPath,
      "out",
      "scripts",
      "ctrlyoke-opencode-plugin.ts"
    );
    const hooks = [
      { event: "stop", command: "node ./stop-hook.js", timeoutSec: 12 },
      { event: "permissionRequest", command: "node ./permission-hook.js" },
      { event: "notification", command: "node ./notification-hook.js" },
    ];

    try {
      await fs.mkdir(path.dirname(pluginSourcePath), { recursive: true });
      await fs.writeFile(pluginSourcePath, "export default {};\n", "utf8");

      for (const isInteractive of [false, true]) {
        const provider = new OpenCodeHarnessAdapter();
        await provider.buildCliArgs(
          { prompt: "test" },
          isInteractive,
          extensionPath,
          workspaceRoot,
          undefined,
          {
            promptIndex: 0,
            allPrompts: [],
            resolvedProperties: { hooks },
          } as any
        );

        const expectedHooks = JSON.stringify(hooks.slice(0, 2));
        const env = isInteractive
          ? provider.getInteractiveSpawnEnv()
          : provider.getHeadlessSpawnEnv();
        assert.strictEqual(env.CTRLYOKE_OPENCODE_HOOKS, expectedHooks);
        assert.strictEqual(
          JSON.parse(env.OPENCODE_CONFIG_CONTENT!).plugin[0],
          path.resolve(pluginSourcePath)
        );
      }

      assert.deepStrictEqual(await fs.readdir(workspaceRoot), []);
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
      await fs.rm(extensionPath, { recursive: true, force: true });
    }
  });

  test("keeps the completion plugin when notification is the only unsupported user hook", async () => {
    const provider = new OpenCodeHarnessAdapter();
    const extensionPath = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-notification-extension-")
    );
    const pluginSourcePath = path.join(
      extensionPath,
      "out",
      "scripts",
      "ctrlyoke-opencode-plugin.ts"
    );

    try {
      await fs.mkdir(path.dirname(pluginSourcePath), { recursive: true });
      await fs.writeFile(pluginSourcePath, "export default {};\n", "utf8");
      await provider.buildCliArgs(
        { prompt: "test" },
        false,
        extensionPath,
        undefined,
        undefined,
        {
          promptIndex: 0,
          allPrompts: [],
          resolvedProperties: {
            hooks: [{ event: "notification", command: "node notify.js" }],
          },
        } as any
      );

      const env = provider.getHeadlessSpawnEnv();
      assert.strictEqual(env.CTRLYOKE_OPENCODE_HOOKS, undefined);
      assert.deepStrictEqual(JSON.parse(env.OPENCODE_CONFIG_CONTENT!), {
        plugin: [path.resolve(pluginSourcePath)],
      });
    } finally {
      await fs.rm(extensionPath, { recursive: true, force: true });
    }
  });

  test("warns and deploys the minimal workspace fallback when the external plugin fails to load", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-fallback-workspace-")
    );
    const extensionPath = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-fallback-extension-")
    );
    const sourcePath = path.join(
      extensionPath,
      "out",
      "scripts",
      "ctrlyoke-opencode-plugin.ts"
    );
    const provider = new OpenCodeHarnessAdapter();
    const warnings: string[] = [];
    const originalWarn = Log.warn;

    try {
      await fs.mkdir(path.dirname(sourcePath), { recursive: true });
      await fs.writeFile(sourcePath, "export default {};\n", "utf8");
      Log.warn = (message: string) => warnings.push(message);
      Object.defineProperty(provider, "pluginPathIsReadable", {
        value: async () => {
          throw new Error("simulated plugin-load failure");
        },
      });

      await provider.buildCliArgs(
        { prompt: "test" },
        true,
        extensionPath,
        workspaceRoot,
        undefined,
        {
          promptIndex: 0,
          allPrompts: [],
          resolvedProperties: {
            hooks: [{ event: "stop", command: "echo fallback" }],
          },
        } as any
      );

      assert.ok(
        warnings.some((warning) =>
          warning.includes("falling back to .opencode/plugin")
        )
      );
      assert.deepStrictEqual(
        JSON.parse(
          await fs.readFile(
            path.join(
              workspaceRoot,
              ".opencode",
              "plugin",
              "ctrlyoke-hooks.json"
            ),
            "utf8"
          )
        ),
        [{ event: "stop", command: "echo fallback" }]
      );
      assert.deepStrictEqual(
        JSON.parse(provider.getInteractiveSpawnEnv().OPENCODE_CONFIG_CONTENT!),
        { plugin: [] }
      );
      // The host reports fallback files once, for the home-directory warning.
      assert.deepStrictEqual(provider.consumeLateWorkspaceConfigWrites(), [
        path.join(
          workspaceRoot,
          ".opencode",
          "plugin",
          "ctrlyoke-completion-hook.ts"
        ),
        path.join(workspaceRoot, ".opencode", "plugin", "ctrlyoke-hooks.json"),
      ]);
      assert.deepStrictEqual(provider.consumeLateWorkspaceConfigWrites(), []);

      await provider.cleanupWorkspaceArtifacts(workspaceRoot);
      await assert.rejects(
        fs.access(
          path.join(
            workspaceRoot,
            ".opencode",
            "plugin",
            "ctrlyoke-completion-hook.ts"
          )
        ),
        /ENOENT/
      );
    } finally {
      Log.warn = originalWarn;
      await fs.rm(workspaceRoot, { recursive: true, force: true });
      await fs.rm(extensionPath, { recursive: true, force: true });
    }
  });

  test("delivers the same inline config to headless and interactive spawns", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-inline-env-")
    );
    const extensionPath = path.join(workspaceRoot, "extension");
    const workingFilePath = path.join(workspaceRoot, "workflow.ctrlyoke.yaml");
    const workflowContext = {
      promptIndex: 0,
      allPrompts: [],
      workingFilePath,
      resolvedProperties: {
        mcpServers: [
          { id: "temporary", command: "node", args: ["temporary.js"] },
        ],
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["write", "shell(git:*)"],
          deniedTools: ["shell(rm:*)"],
        },
      },
    } as any;

    try {
      const headlessProvider = new OpenCodeHarnessAdapter();
      await headlessProvider.buildCliArgs(
        { prompt: "headless" },
        false,
        extensionPath,
        workspaceRoot,
        undefined,
        workflowContext
      );
      await headlessProvider.prepareToolPermissions(
        workflowContext.resolvedProperties.toolPermissions,
        { workspaceRoot, workingFilePath }
      );

      const interactiveProvider = new OpenCodeHarnessAdapter();
      await interactiveProvider.buildCliArgs(
        { prompt: "interactive" },
        true,
        extensionPath,
        workspaceRoot,
        undefined,
        workflowContext
      );
      await interactiveProvider.prepareToolPermissions(
        workflowContext.resolvedProperties.toolPermissions,
        { workspaceRoot, workingFilePath }
      );

      assert.strictEqual(
        headlessProvider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT,
        interactiveProvider.getInteractiveSpawnEnv().OPENCODE_CONFIG_CONTENT
      );
      const config = JSON.parse(
        headlessProvider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!
      );
      assert.deepStrictEqual(config.permission, {
        "*": "ask",
        read: "allow",
        glob: "allow",
        grep: "allow",
        lsp: "allow",
        edit: "allow",
        bash: { "git *": "allow", "rm *": "deny" },
      });
      assert.deepStrictEqual(config.mcp.temporary, {
        type: "local",
        command: ["node", "temporary.js"],
      });
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("resets inline config between consecutive steps", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-inline-reset-")
    );
    const provider = new OpenCodeHarnessAdapter();
    const extensionPath = path.join(workspaceRoot, "extension");
    const firstContext = {
      promptIndex: 0,
      allPrompts: [],
      resolvedProperties: {
        mcpServers: [{ id: "first", command: "node", args: ["first.js"] }],
      },
    } as any;

    try {
      await provider.buildCliArgs(
        { prompt: "first" },
        false,
        extensionPath,
        workspaceRoot,
        undefined,
        firstContext
      );
      await provider.prepareToolPermissions(
        {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["write"],
          deniedTools: [],
        },
        { workspaceRoot }
      );
      const firstConfig = JSON.parse(
        provider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!
      );
      assert.ok(firstConfig.mcp.first);
      assert.ok(firstConfig.permission);

      await provider.buildCliArgs(
        { prompt: "second" },
        false,
        extensionPath,
        undefined,
        undefined,
        {
          promptIndex: 1,
          allPrompts: [],
          resolvedProperties: { mcpServers: [] },
        } as any
      );
      const secondConfig = JSON.parse(
        provider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!
      );
      assert.strictEqual("mcp" in secondConfig, false);
      assert.strictEqual("permission" in secondConfig, false);
      assert.deepStrictEqual(secondConfig.plugin, firstConfig.plugin);
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  // OpenCode's TUI ignores --prompt when --session is also given
  // (anomalyco/opencode#21829), so the plugin submits a resumed prompt.
  test("hands a resumed interactive prompt to the plugin instead of --prompt", () => {
    const provider = new OpenCodeHarnessAdapter();
    const baseArgs = [
      OPENCODE_CLI_FLAGS.MODEL,
      "opencode/big-pickle#high",
      OPENCODE_CLI_FLAGS.SESSION,
      "ses_resumed",
    ];

    assert.deepStrictEqual(
      provider.buildInteractiveArgs(baseArgs, "second step"),
      baseArgs
    );
    const env = provider.getInteractiveSpawnEnv();
    assert.strictEqual(env[OPENCODE_RESUME_PROMPT_ENV.PROMPT], "second step");
    assert.strictEqual(env[OPENCODE_RESUME_PROMPT_ENV.SESSION], "ses_resumed");
    assert.strictEqual(
      env[OPENCODE_RESUME_PROMPT_ENV.MODEL],
      "opencode/big-pickle"
    );
    assert.strictEqual(env[OPENCODE_RESUME_PROMPT_ENV.VARIANT], "high");
  });

  test("omits the resumed prompt variant when no effort is sent", () => {
    const provider = new OpenCodeHarnessAdapter();
    provider.buildInteractiveArgs(
      [
        OPENCODE_CLI_FLAGS.MODEL,
        "opencode/big-pickle",
        OPENCODE_CLI_FLAGS.SESSION,
        "ses_resumed",
      ],
      "second step"
    );

    assert.strictEqual(
      provider.getInteractiveSpawnEnv()[OPENCODE_RESUME_PROMPT_ENV.VARIANT],
      undefined
    );
  });

  test("passes --prompt for a new session and drops a previous resumed prompt", () => {
    const provider = new OpenCodeHarnessAdapter();
    provider.buildInteractiveArgs(
      [OPENCODE_CLI_FLAGS.SESSION, "ses_resumed"],
      "second step"
    );

    assert.deepStrictEqual(
      provider.buildInteractiveArgs(
        [OPENCODE_CLI_FLAGS.MODEL, "opencode/big-pickle"],
        "first step"
      ),
      [
        OPENCODE_CLI_FLAGS.PROMPT,
        "first step",
        OPENCODE_CLI_FLAGS.MODEL,
        "opencode/big-pickle",
      ]
    );
    const env = provider.getInteractiveSpawnEnv();
    for (const name of Object.values(OPENCODE_RESUME_PROMPT_ENV)) {
      assert.strictEqual(env[name], undefined, name);
    }
  });

  test("does not create opencode.json or other inline config files in the workspace", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "opencode-inline-files-")
    );
    const provider = new OpenCodeHarnessAdapter();

    try {
      await provider.buildCliArgs(
        { prompt: "file-free" },
        false,
        path.join(workspaceRoot, "extension"),
        workspaceRoot,
        undefined,
        {
          promptIndex: 0,
          allPrompts: [],
          resolvedProperties: {
            mcpServers: [
              { id: "temporary", command: "node", args: ["server.js"] },
            ],
          },
        } as any
      );
      await provider.prepareToolPermissions(
        {
          mode: PERMISSION_MODES.ALLOW_ALL,
          allowedTools: [],
          deniedTools: ["write"],
        },
        { workspaceRoot }
      );

      assert.deepStrictEqual(await fs.readdir(workspaceRoot), []);
      assert.ok(
        JSON.parse(provider.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT!).mcp
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("formatFileReference drops the @ prefix so the TUI cannot reinterpret it as an agent mention", () => {
    const provider = new OpenCodeHarnessAdapter();

    assert.strictEqual(
      provider.formatFileReference(".ctrlyoke/temp/prompt.md"),
      ".ctrlyoke/temp/prompt.md"
    );
    assert.strictEqual(
      provider.formatFileReference('"path with space/a.ts"'),
      '"path with space/a.ts"'
    );
  });

  test("builds native file arguments only for headless image attachments", () => {
    const provider = new OpenCodeHarnessAdapter();
    assert.deepStrictEqual(
      provider.buildImageAttachmentArgs(
        ["shots/one.png", "shots/two.jpg"],
        false
      ),
      ["--file", "shots/one.png", "--file", "shots/two.jpg"]
    );
    assert.deepStrictEqual(
      provider.buildImageAttachmentArgs(["shots/one.png"], true),
      []
    );
  });

  test("attaches generated prompt files with --file only in headless runs", () => {
    const provider = new OpenCodeHarnessAdapter();
    assert.deepStrictEqual(
      provider.buildPromptFileAttachmentArgs(
        ["temp/a.skills.md", "temp/a.prompt.md"],
        false
      ),
      ["--file", "temp/a.skills.md", "--file", "temp/a.prompt.md"]
    );
    assert.deepStrictEqual(
      provider.buildPromptFileAttachmentArgs(["temp/a.prompt.md"], true),
      []
    );
  });
});
