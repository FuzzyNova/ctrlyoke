import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { CopilotHarnessAdapter } from "../../core/harness/copilot/CopilotHarnessAdapter";
import {
  EXECUTION_MODES,
  HARNESS_IDS,
  HEADLESS_PROMPT_DELIVERIES,
  HEADLESS_SOURCE_MODES,
  PERMISSION_MODES,
} from "../../types/DashboardConstants";
import type { PromptStep } from "../../types/CtrlYokeTypes";
import type { ResolvedProperties } from "../../types/ExecutionPropertyTypes";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { useFakeUserHome } from "../helpers/fakeUserHome";
import { getCopilotHomeDir } from "../../utils/HarnessHome";
import { HarnessAdapterUtils } from "../../core/harness/shared/HarnessAdapterUtils";

function createProperties(
  mcpServers: ResolvedProperties["mcpServers"] = ["ctrlyoke"]
): ResolvedProperties {
  return {
    harness: HARNESS_IDS.COPILOT_CLI,
    model: "test-model",
    executionMode: EXECUTION_MODES.HEADLESS,
    resumeSession: false,
    mcpServers,
    hooks: null,
    toolPermissions: null,
  };
}

suite("CopilotHarnessAdapter", () => {
  // Several tests apply a step's mutations, and the first Copilot step in a
  // process installs ctrlyoke's statusline: launcher scripts in
  // ~/.ctrlyoke/bin and a `statusLine` in ~/.copilot/settings.json. Give every
  // test a fake home so none of that reaches the developer's real files.
  let fakeHome: string | undefined;
  let restoreHome: (() => void) | undefined;
  setup(() => {
    fakeHome = makeTempDir("copilot-adapter-home-");
    restoreHome = useFakeUserHome(fakeHome);
  });
  teardown(() => {
    restoreHome?.();
    restoreHome = undefined;
    removeTempDir(fakeHome);
    fakeHome = undefined;
  });

  test("uses piped stdin for non-empty headless prompts without --prompt", () => {
    const provider = new CopilotHarnessAdapter();
    assert.strictEqual(provider.config.inlinesGeneratedPromptOnStdin, true);
    assert.strictEqual(
      provider.config.headlessPromptDelivery,
      HEADLESS_PROMPT_DELIVERIES.STDIN
    );
    assert.deepStrictEqual(
      provider.buildHeadlessArgs(["--model", "test"], "task"),
      ["--output-format", "json", "--model", "test"]
    );
    assert.throws(
      () => provider.buildHeadlessArgs([], "  \n"),
      /stdin prompt cannot be empty/
    );
  });

  test("gates Copilot ACP by version and keeps auto permission mode on JSONL", async () => {
    const supported = new CopilotHarnessAdapter();
    supported.getVersion = async () => "GitHub Copilot CLI 1.0.112";
    assert.strictEqual(
      await supported.getHeadlessSourceMode(PERMISSION_MODES.CUSTOM),
      HEADLESS_SOURCE_MODES.LOG
    );
    const channel = await supported.createHeadlessControlChannel!("prompt", {
      approvalPolicy: "deny",
      approvalTimeoutMs: 1_000,
      useApprovalControl: false,
      context: {
        launchArgs: [
          "--resume",
          "session-1",
          "--output-format",
          "json",
          "--model",
          "test-model",
        ],
      },
    });
    assert.ok(channel);
    assert.deepStrictEqual(channel.spawnShape, {
      args: ["--acp", "--model", "test-model"],
      replaceArgs: true,
    });
    assert.strictEqual(
      await supported.getHeadlessSourceMode(PERMISSION_MODES.AUTO),
      HEADLESS_SOURCE_MODES.STDOUT
    );
    assert.strictEqual(
      await supported.createHeadlessControlChannel!("prompt", {
        approvalPolicy: "deny",
        approvalTimeoutMs: 1_000,
        useApprovalControl: false,
        context: { launchArgs: ["--assisted-approval"] },
      }),
      undefined
    );

    const older = new CopilotHarnessAdapter();
    older.getVersion = async () => "1.0.111";
    assert.strictEqual(
      await older.getHeadlessSourceMode(PERMISSION_MODES.CUSTOM),
      HEADLESS_SOURCE_MODES.STDOUT
    );
    assert.strictEqual(
      await older.createHeadlessControlChannel!("prompt", {
        approvalPolicy: "deny",
        approvalTimeoutMs: 1_000,
        useApprovalControl: false,
        context: { launchArgs: ["--model", "test-model"] },
      }),
      undefined
    );
  });

  test("removes the Copilot stdin turn delimiter from the child environment", () => {
    const original = process.env.COPILOT_PROMPT_TURN_DELIMITER;
    process.env.COPILOT_PROMPT_TURN_DELIMITER = "parent-value";
    try {
      const childEnv = {
        ...HarnessAdapterUtils.buildProcessEnv(),
        ...new CopilotHarnessAdapter().getHeadlessSpawnEnv(),
      };
      assert.strictEqual(childEnv.COPILOT_PROMPT_TURN_DELIMITER, undefined);
      assert.strictEqual(
        new CopilotHarnessAdapter().getHeadlessSpawnEnv()
          .COPILOT_PROMPT_TURN_DELIMITER,
        undefined
      );
    } finally {
      if (original === undefined) {
        delete process.env.COPILOT_PROMPT_TURN_DELIMITER;
      } else {
        process.env.COPILOT_PROMPT_TURN_DELIMITER = original;
      }
    }
  });

  test("overrides inherited statusline variables when tracking is disabled", () => {
    const keys = [
      "CTRLYOKE_COPILOT_STATUSLINE_TOKEN",
      "CTRLYOKE_COPILOT_STATUSLINE_DIR",
      "CTRLYOKE_STATUSLINE_WORKSPACE_ROOT",
    ];
    const original = Object.fromEntries(
      keys.map((key) => [key, process.env[key]])
    );
    try {
      for (const key of keys) process.env[key] = "outer-value";
      const provider = new CopilotHarnessAdapter();
      const childEnv = { ...process.env, ...provider.getHeadlessSpawnEnv() };
      for (const key of keys) assert.strictEqual(childEnv[key], undefined);
    } finally {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("probes Copilot session logs by ID only", async () => {
    const home = await makeTempDir("copilot-probe-");
    const oldHome = process.env.HOME;
    const oldUserProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    try {
      const provider = new CopilotHarnessAdapter();
      const sessionDir = path.join(
        home,
        ".copilot",
        "session-state",
        "session-id"
      );
      await fs.mkdir(sessionDir, { recursive: true });
      await fs.writeFile(path.join(sessionDir, "events.jsonl"), "{}\n");
      assert.strictEqual(
        provider.probeResumableSession("session-id", "/workspace"),
        "available"
      );
      assert.strictEqual(
        provider.probeResumableSession("missing", "/workspace"),
        "missing"
      );
    } finally {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
      if (oldUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = oldUserProfile;
      await removeTempDir(home);
    }
  });
  const mcpServerCases: Array<
    [string, NonNullable<ResolvedProperties["mcpServers"]>]
  > = [
    ["string form", ["ctrlyoke"]],
    ["object form", [{ id: "ctrlyoke" }]],
    [
      "object form with denied tools",
      [{ id: "ctrlyoke", deniedTools: ["append_step"] }],
    ],
  ];
  for (const [description, mcpServers] of mcpServerCases) {
    test(`auto-approves ctrlyoke MCP tools with ${description}`, async () => {
      const provider = new CopilotHarnessAdapter();
      const preparation = await provider.planCliArgs(
        { prompt: "use the queue" } as PromptStep,
        false,
        process.cwd(),
        process.cwd(),
        undefined,
        {
          promptIndex: 0,
          allPrompts: [],
          resolvedProperties: createProperties(mcpServers),
        }
      );

      const allowedToolIndex = preparation.cliArgs.indexOf("--allow-tool");
      assert.strictEqual(preparation.cliArgs[allowedToolIndex + 1], "ctrlyoke");
    });
  }

  test("qualifies MCP autoApprove tool names with their server ID", async () => {
    const provider = new CopilotHarnessAdapter();
    const preparation = await provider.planCliArgs(
      { prompt: "create an issue" } as PromptStep,
      false,
      process.cwd(),
      process.cwd(),
      undefined,
      {
        promptIndex: 0,
        allPrompts: [],
        resolvedProperties: createProperties([
          { id: "github", command: "npx", autoApprove: ["create_issue"] },
        ]),
      }
    );

    assert.ok(
      preparation.cliArgs.some(
        (arg, index, args) =>
          arg === "--allow-tool" && args[index + 1] === "github(create_issue)"
      )
    );
  });

  test("skips unsafe MCP autoApprove server IDs and reports diagnostics", async () => {
    const provider = new CopilotHarnessAdapter();
    const preparation = await provider.planCliArgs(
      { prompt: "create an issue" } as PromptStep,
      false,
      process.cwd(),
      process.cwd(),
      undefined,
      {
        promptIndex: 0,
        allPrompts: [],
        resolvedProperties: createProperties([
          { id: "shell", command: "npx", autoApprove: ["rm:*"] },
          { id: "write", command: "npx", autoApprove: true },
          { id: "github", command: "npx", autoApprove: ["create_issue"] },
        ]),
      }
    );

    const allowedTools = preparation.cliArgs.flatMap((arg, index, args) =>
      arg === "--allow-tool" ? [args[index + 1]] : []
    );
    assert.ok(!allowedTools.includes("shell(rm:*)"));
    assert.ok(!allowedTools.includes("write"));
    assert.ok(allowedTools.includes("github(create_issue)"));
    assert.strictEqual(preparation.diagnostics.length, 2);
    assert.match(preparation.diagnostics[0].message, /shell/);
    assert.match(preparation.diagnostics[1].message, /write/);
  });

  test("skips MCP autoApprove tool names containing permission delimiters", async () => {
    const preparation = await new CopilotHarnessAdapter().planCliArgs(
      { prompt: "approve tool" } as PromptStep,
      false,
      process.cwd(),
      process.cwd(),
      undefined,
      {
        promptIndex: 0,
        allPrompts: [],
        resolvedProperties: createProperties([
          {
            id: "github",
            command: "npx",
            autoApprove: ["create(issue)", "a,b"],
          },
        ]),
      }
    );

    assert.ok(!preparation.cliArgs.includes("github(create(issue))"));
    assert.ok(!preparation.cliArgs.includes("github(a,b)"));
    assert.strictEqual(preparation.diagnostics.length, 2);
    assert.ok(
      preparation.diagnostics.every((diagnostic) =>
        /github/.test(diagnostic.message)
      )
    );
  });

  test("reads session state from the --config-dir a step passes", async () => {
    // Applying the step's mutations installs ctrlyoke's statusline (launcher
    // scripts in ~/.ctrlyoke/bin, settings in ~/.copilot), so run them against
    // a fake home and a temp workspace, never the developer's real ones.
    const sandbox = makeTempDir("copilot-config-");
    const restoreHome = useFakeUserHome(path.join(sandbox, "home"));
    try {
      const provider = new CopilotHarnessAdapter();
      const workspaceRoot = path.join(sandbox, "workspace");
      await fs.mkdir(workspaceRoot, { recursive: true });
      const plan = (additionalArgs?: string) =>
        provider.planCliArgs(
          { prompt: "moved home" } as PromptStep,
          false,
          workspaceRoot,
          workspaceRoot,
          undefined,
          {
            promptIndex: 0,
            allPrompts: [],
            workingFilePath: "workflow.ctrlyoke.json",
            resolvedProperties: { ...createProperties(), additionalArgs },
          }
        );
      const apply = async (additionalArgs?: string) => {
        const preparation = await plan(additionalArgs);
        for (const mutation of preparation.mutations) await mutation.apply();
        return preparation;
      };

      const absolute = path.join(sandbox, "copilot-config-dir");
      const preparation = await apply(`--config-dir "${absolute}"`);
      assert.ok(preparation.cliArgs.includes("--config-dir"));
      assert.strictEqual(provider.logParser.getHomeDir(), absolute);

      await apply("--config-dir=relative/home --config-dir=last/home");
      assert.strictEqual(
        provider.logParser.getHomeDir(),
        path.resolve(workspaceRoot, "last/home")
      );

      // The next step without the flag goes back to COPILOT_HOME / ~/.copilot.
      await apply();
      assert.strictEqual(provider.logParser.getHomeDir(), getCopilotHomeDir());
    } finally {
      restoreHome();
      removeTempDir(sandbox);
    }
  });

  test("uses a unique OTel path per invocation and cleans up every path", async () => {
    const provider = new CopilotHarnessAdapter();
    const plan = () =>
      provider.planCliArgs(
        { prompt: "use the queue" } as PromptStep,
        false,
        process.cwd(),
        process.cwd(),
        undefined,
        {
          promptIndex: 3,
          allPrompts: [],
          workingFilePath: "workflow.ctrlyoke.json",
          resolvedProperties: createProperties(),
        }
      );
    const first = await plan();
    for (const mutation of first.mutations) await mutation.apply();
    const firstPath =
      provider.getHeadlessSpawnEnv().COPILOT_OTEL_FILE_EXPORTER_PATH;

    const second = await plan();
    for (const mutation of second.mutations) await mutation.apply();
    const secondPath =
      provider.getHeadlessSpawnEnv().COPILOT_OTEL_FILE_EXPORTER_PATH;

    assert.ok(firstPath);
    assert.ok(secondPath);
    assert.notStrictEqual(firstPath, secondPath);
    const cleanupPaths = provider.getAdditionalCleanupFilePaths(process.cwd());
    assert.ok(cleanupPaths.includes(firstPath));
    assert.ok(cleanupPaths.includes(secondPath));

    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "copilot-cleanup-")
    );
    try {
      await provider.cleanupWorkspaceArtifacts(workspaceRoot);
      assert.ok(
        !provider
          .getAdditionalCleanupFilePaths(workspaceRoot)
          .some(
            (cleanupPath) =>
              cleanupPath === firstPath || cleanupPath === secondPath
          )
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("writes hooks under the repository root when the workspace is a subdirectory", async () => {
    const tempDir = makeTempDir("copilot-nested-hooks-");
    try {
      // Copilot reads hooks only from the git toplevel's .github/hooks/.
      const repoRoot = await fs.realpath(tempDir);
      execFileSync("git", ["init", "--quiet"], { cwd: repoRoot });
      const workspaceRoot = path.join(repoRoot, "packages", "app");
      await fs.mkdir(workspaceRoot, { recursive: true });

      const provider = new CopilotHarnessAdapter();
      const preparation = await provider.planNotificationHookArgs(
        process.cwd(),
        workspaceRoot,
        0,
        undefined,
        [{ event: "stop", command: "node user.js" }],
        []
      );
      for (const mutation of preparation.mutations) await mutation.apply();

      const rootHooksDir = path.join(repoRoot, ".github", "hooks");
      const hookPath = preparation.mutations[0].path;
      assert.ok(hookPath);
      assert.strictEqual(path.dirname(hookPath), rootHooksDir);
      const hookConfig = JSON.parse(await fs.readFile(hookPath, "utf-8"));
      const userHook = hookConfig.hooks.agentStop.find(
        (hook: { bash: string }) => hook.bash === "node user.js"
      );
      assert.strictEqual(
        path.resolve(userHook.cwd).toLowerCase(),
        workspaceRoot.toLowerCase()
      );
      await assert.rejects(
        fs.access(path.join(workspaceRoot, ".github")),
        "nothing is written under the nested workspace"
      );

      for (const cleanupPath of provider.getAdditionalCleanupFilePaths(
        workspaceRoot
      )) {
        await fs.rm(cleanupPath, { force: true });
      }
      await provider.cleanupWorkspaceArtifacts(workspaceRoot);
      assert.deepStrictEqual(await fs.readdir(rootHooksDir), []);
    } finally {
      removeTempDir(tempDir);
    }
  });

  test("restores the interactive hook files a settled run deleted for a reused terminal", async () => {
    const tempDir = makeTempDir("copilot-restore-hooks-");
    try {
      const repoRoot = await fs.realpath(tempDir);
      execFileSync("git", ["init", "--quiet"], { cwd: repoRoot });

      const provider = new CopilotHarnessAdapter();
      const preparation = await provider.planNotificationHookArgs(
        process.cwd(),
        repoRoot,
        0,
        undefined,
        undefined,
        []
      );
      for (const mutation of preparation.mutations) await mutation.apply();
      const hookPath = preparation.mutations[0].path;
      assert.ok(hookPath);
      const written = await fs.readFile(hookPath, "utf-8");

      // Settlement deletes every hook file while the PTY is retained.
      for (const cleanupPath of provider.getAdditionalCleanupFilePaths(
        repoRoot
      )) {
        await fs.rm(cleanupPath, { force: true });
      }
      await provider.cleanupWorkspaceArtifacts(repoRoot);
      await assert.rejects(fs.access(hookPath));

      await provider.restoreLiveProcessHookFiles();
      assert.strictEqual(await fs.readFile(hookPath, "utf-8"), written);
      assert.strictEqual(
        provider
          .getAdditionalCleanupFilePaths(repoRoot)
          .filter((p) => p === hookPath).length,
        1,
        "restored file is registered once for the next cleanup"
      );

      // Restoring again with the files present changes nothing.
      await provider.restoreLiveProcessHookFiles();
      assert.strictEqual(await fs.readFile(hookPath, "utf-8"), written);

      // A new prompt's hook setup drops the previous PTY's hook set.
      await provider.cleanupPreviousPromptHooks(repoRoot);
      await fs.rm(hookPath, { force: true });
      await provider.restoreLiveProcessHookFiles();
      await assert.rejects(fs.access(hookPath));
    } finally {
      removeTempDir(tempDir);
    }
  });
});
