import * as assert from "assert";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { parse } from "smol-toml";
import { configService } from "../../config/CtrlYokeConfigService";
import { ExternalRootsTrustStore } from "../../config/ExternalRootsTrustStore";
import { AntigravityHarnessAdapter } from "../../core/harness/antigravity/AntigravityHarnessAdapter";
import { ClaudeHarnessAdapter } from "../../core/harness/claude/ClaudeHarnessAdapter";
import { CodexHarnessAdapter } from "../../core/harness/codex/CodexHarnessAdapter";
import { OpenCodeHarnessAdapter } from "../../core/harness/opencode/OpenCodeHarnessAdapter";
import { QwenHarnessAdapter } from "../../core/harness/qwen/QwenHarnessAdapter";
import { CopilotHarnessAdapter } from "../../core/harness/copilot/CopilotHarnessAdapter";
import { CliMcpConfigGenerator } from "../../core/harness/shared/CliMcpConfigGenerator";
import { HarnessAdapterUtils } from "../../core/harness/shared/HarnessAdapterUtils";
import { resolveWorkflowTrustSourcePath } from "../../utils/WorkflowTrustIdentity";
import { canonicalizeDriveLetter } from "../../utils/PathCasing";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";

function parseInlineTomlEnv(toml: string): Record<string, string> {
  const parsed = parse(toml) as {
    mcp_servers: { ctrlyoke: { env: Record<string, string> } };
  };
  return { ...parsed.mcp_servers.ctrlyoke.env };
}

suite("HarnessAdapterUtils", () => {
  setup(() => {
    configService.setCliOverlay({});
  });

  teardown(() => {
    configService.setCliOverlay({});
    configService.setUserBackend({
      getAll: () => ({}),
      set: async () => ({}),
    });
  });

  test("includes every workspace-folder root exactly once for --add-dir", () => {
    const primaryRoot = path.join(os.tmpdir(), "ctrlyoke-workspace-primary");
    const secondaryRoot = path.join(
      os.tmpdir(),
      "ctrlyoke-workspace-secondary"
    );

    const result = HarnessAdapterUtils.getWorkspaceDirs(primaryRoot, [
      primaryRoot,
      secondaryRoot,
      secondaryRoot,
    ]);

    assert.deepStrictEqual(result, [
      path.resolve(primaryRoot),
      path.resolve(secondaryRoot),
    ]);
  });

  test("appends every effective approved external root after workspace roots", () => {
    const primaryRoot = path.join(os.tmpdir(), "ctrlyoke-workspace-primary");
    const externalRoot = path.join(os.tmpdir(), "ctrlyoke-external-root");
    // User-scope trustedExternalRoots is trusted immediately (no
    // trust-store decision needed) — read via getScoped(..., "user"), which
    // only sees the user/workspace backends, not the CLI overlay.
    configService.setUserBackend({
      getAll: () => ({
        permissions: { trustedExternalRoots: [externalRoot] },
      }),
      set: async () => ({}),
    });

    const result = HarnessAdapterUtils.getWorkspaceDirs(primaryRoot, []);

    assert.deepStrictEqual(result, [
      path.resolve(primaryRoot),
      path.resolve(externalRoot),
    ]);
  });

  test("canonicalizes a lowercase drive letter for --add-dir on Windows", function () {
    if (process.platform !== "win32") {
      this.skip();
      return;
    }
    const root = path.join(os.tmpdir(), "ctrlyoke-workspace-primary");
    const lowerRoot = root.charAt(0).toLowerCase() + root.slice(1);
    const expected = canonicalizeDriveLetter(path.resolve(root));

    const result = HarnessAdapterUtils.getWorkspaceDirs(lowerRoot, []);

    assert.deepStrictEqual(result, [expected]);
  });

  test("dedups a directory regardless of drive-letter casing", function () {
    if (process.platform !== "win32") {
      this.skip();
      return;
    }
    const root = path.join(os.tmpdir(), "ctrlyoke-workspace-primary");
    const lowerRoot = root.charAt(0).toLowerCase() + root.slice(1);
    const expected = canonicalizeDriveLetter(path.resolve(root));

    const result = HarnessAdapterUtils.getWorkspaceDirs(root, [lowerRoot]);

    assert.deepStrictEqual(result, [expected]);
  });

  test("uses the workflow replacement set for --add-dir roots", async () => {
    const primaryRoot = path.join(os.tmpdir(), "ctrlyoke-workspace-primary");
    const inheritedRoot = path.join(os.tmpdir(), "ctrlyoke-inherited-root");
    const workflowRoot = path.join(os.tmpdir(), "ctrlyoke-workflow-root");
    const workflowFile = path.join(primaryRoot, "workflow.ctrlyoke.json");
    const original = ConfigurationUtils.getAgentExternalRoots;
    let receivedWorkflow:
      | { identity?: string; declaredRoots: string[] | null | undefined }
      | undefined;

    ConfigurationUtils.getAgentExternalRoots = (
      _workspaceIdentity,
      workflow
    ) => {
      receivedWorkflow = workflow;
      return workflow?.declaredRoots === null
        ? []
        : (workflow?.declaredRoots ?? [inheritedRoot]);
    };

    try {
      const workflowContext = {
        filePath: workflowFile,
        stateRoot: primaryRoot,
        workflowFile: { trustedExternalRoots: [workflowRoot] },
      };
      const result = HarnessAdapterUtils.getWorkspaceDirs(
        primaryRoot,
        [],
        [inheritedRoot],
        workflowContext
      );

      assert.deepStrictEqual(result, [
        path.resolve(primaryRoot),
        path.resolve(workflowRoot),
      ]);
      assert.strictEqual(receivedWorkflow?.declaredRoots?.[0], workflowRoot);

      for (const provider of [
        new ClaudeHarnessAdapter(),
        new CodexHarnessAdapter(),
        new CopilotHarnessAdapter(),
        new AntigravityHarnessAdapter(),
      ]) {
        const args = await provider.buildCliArgs(
          { prompt: "prompt" },
          false,
          "extension",
          primaryRoot,
          undefined,
          {
            promptIndex: 0,
            allPrompts: [],
            ...workflowContext,
          },
          []
        );
        const addDirValues = args.flatMap((arg, index) =>
          arg === "--add-dir" ? [args[index + 1]] : []
        );
        assert.ok(addDirValues.includes(path.resolve(workflowRoot)));
        assert.ok(!addDirValues.includes(path.resolve(inheritedRoot)));
      }

      const disabled = HarnessAdapterUtils.getWorkspaceDirs(
        primaryRoot,
        [],
        [inheritedRoot],
        {
          filePath: workflowFile,
          stateRoot: primaryRoot,
          workflowFile: { trustedExternalRoots: null },
        }
      );
      assert.deepStrictEqual(disabled, [path.resolve(primaryRoot)]);
    } finally {
      ConfigurationUtils.getAgentExternalRoots = original;
    }
  });

  suite("defaults.trustedExternalRoots", () => {
    const workspace = path.join(os.tmpdir(), "ctrlyoke-default-ws");
    const trusted = path.join(os.tmpdir(), "ctrlyoke-default-trusted");
    const shared = path.join(os.tmpdir(), "ctrlyoke-default-shared");

    function useDefault(value?: "all" | string[] | null): void {
      configService.setUserBackend({
        getAll: () => ({
          permissions: { trustedExternalRoots: [trusted] },
          ...(value === undefined
            ? {}
            : { defaults: { trustedExternalRoots: value } }),
        }),
        set: async () => ({}),
      });
    }

    function externalDirs(
      declared: string[] | null | undefined,
      filePath?: string
    ): string[] {
      return HarnessAdapterUtils.getWorkspaceDirs(workspace, [], undefined, {
        filePath,
        stateRoot: workspace,
        workflowFile: { trustedExternalRoots: declared },
      }).slice(1);
    }

    const cases = [
      { name: "all", value: "all" as const, inherited: [trusted] },
      { name: "a list", value: [shared], inherited: [shared] },
      { name: "null", value: null, inherited: [] },
    ];
    for (const { name, value, inherited } of cases) {
      test(`with ${name}, applies to a workflow with no source path`, () => {
        useDefault(value);
        const expected = inherited.map((root) => path.resolve(root));
        for (const filePath of [undefined, "<untitled>"]) {
          assert.deepStrictEqual(externalDirs(undefined, filePath), expected);
          assert.deepStrictEqual(externalDirs(null, filePath), []);
          // Only the listed folders the default already gives.
          assert.deepStrictEqual(
            externalDirs([trusted, shared], filePath),
            expected
          );
        }
      });
    }

    test("a changed default reaches the next call of the same workflow", () => {
      const filePath = path.join(workspace, "workflow.ctrlyoke.json");
      useDefault();
      assert.deepStrictEqual(externalDirs(undefined, filePath), [
        path.resolve(trusted),
      ]);
      useDefault([shared]);
      assert.deepStrictEqual(externalDirs(undefined, filePath), [
        path.resolve(shared),
      ]);
      useDefault(null);
      assert.deepStrictEqual(externalDirs(undefined, filePath), []);
      assert.deepStrictEqual(
        HarnessAdapterUtils.getWorkspaceDirs(workspace).slice(1),
        []
      );
    });
  });

  test("keys workflow trust by the authored file, not the run's working copy", () => {
    const primaryRoot = path.join(os.tmpdir(), "ctrlyoke-workspace-primary");
    const authoredFile = path.join(primaryRoot, "workflow.ctrlyoke.yaml");
    const runWorkingCopy = path.join(
      os.tmpdir(),
      "ctrlyoke-state",
      ".runs",
      "workflow",
      "run-20261105",
      "workflow.ctrlyoke.json"
    );
    const workflowFile = { trustedExternalRoots: ["/shared"] };

    const duringRun = HarnessAdapterUtils.getWorkflowExternalRootsContext(
      primaryRoot,
      {
        filePath: runWorkingCopy,
        sourceDefinitionPath: authoredFile,
        stateRoot: primaryRoot,
        workflowFile,
      }
    );
    const asApproved = ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
      primaryRoot,
      authoredFile
    );
    assert.strictEqual(duringRun?.identity, asApproved);

    // No authored file (a workflow loaded only from its working copy).
    const workingCopyOnly = HarnessAdapterUtils.getWorkflowExternalRootsContext(
      primaryRoot,
      { filePath: runWorkingCopy, stateRoot: primaryRoot, workflowFile }
    );
    assert.strictEqual(
      workingCopyOnly?.identity,
      ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
        primaryRoot,
        runWorkingCopy
      )
    );

    // An explicit identity (an inline child's inherited one) wins over both,
    // through the same rule `WorkflowInstance.getWorkflowTrustSourcePath` uses.
    const inheritedIdentity = path.join(primaryRoot, "Review loop");
    const source = {
      workflowTrustSourcePath: inheritedIdentity,
      sourceDefinitionPath: authoredFile,
      filePath: runWorkingCopy,
    };
    assert.strictEqual(
      resolveWorkflowTrustSourcePath(source),
      inheritedIdentity
    );
    assert.strictEqual(
      HarnessAdapterUtils.getWorkflowExternalRootsContext(primaryRoot, {
        ...source,
        stateRoot: primaryRoot,
        workflowFile,
      })?.identity,
      ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
        primaryRoot,
        inheritedIdentity
      )
    );
  });

  test("runs and caches help output while retrying failed help commands", async () => {
    const [firstResult, coalescedResult] = await Promise.all([
      HarnessAdapterUtils.runHelpCommand("node --help"),
      HarnessAdapterUtils.runHelpCommand("node --help"),
    ]);

    assert.match(firstResult, /Usage: node/u);
    assert.strictEqual(coalescedResult, firstResult);

    const missingCommand = `ctrlyoke-missing-help-${Date.now()} --help`;
    await assert.rejects(
      HarnessAdapterUtils.runHelpCommand(missingCommand),
      /not found|cannot find|ENOENT|resolve/u
    );
    await assert.rejects(
      HarnessAdapterUtils.runHelpCommand(missingCommand),
      /not found|cannot find|ENOENT|resolve/u
    );
  });

  test("keeps provider-specific references in settings MCP env and headers", () => {
    const entries = HarnessAdapterUtils.buildSettingsJsonMcpEntries(
      undefined,
      "/workspace",
      undefined,
      undefined,
      [
        {
          id: "api",
          command: "node",
          env: { API_TOKEN: "${secret:API_TOKEN}" },
        },
        {
          id: "remote",
          url: "https://example.test/mcp",
          headers: { Authorization: "Bearer ${secret:API_TOKEN}" },
        },
      ],
      undefined,
      undefined,
      HarnessAdapterUtils.createMcpSecretConfigOptions(
        (name) => `{env:${name}}`
      )
    );

    assert.strictEqual(
      (entries.api as { env: Record<string, string> }).env.API_TOKEN,
      "{env:API_TOKEN}"
    );
    assert.strictEqual(
      (entries.remote as { headers: Record<string, string> }).headers
        .Authorization,
      "Bearer {env:API_TOKEN}"
    );
  });

  test("emits the same ctrlyoke env through JSON, TOML, and settings JSON", () => {
    const serverPath = String.raw`C:\extension\out\mcp-server.js`;
    const workspaceRoot = String.raw`C:\workspace\execution`;
    const stateRoot = String.raw`C:\workspace\state`;
    const workingFilePath = String.raw`C:\workspace\state\workflow.json`;
    const additionalEnv = {
      CTRLYOKE_MAX_STEPS: "25",
      CTRLYOKE_CUSTOM_FLAG: "enabled",
    };

    const jsonEntry = (
      JSON.parse(
        CliMcpConfigGenerator.generateJsonConfig(
          serverPath,
          workspaceRoot,
          undefined,
          workingFilePath,
          additionalEnv,
          stateRoot
        )
      ) as { mcpServers: { ctrlyoke: { env: Record<string, string> } } }
    ).mcpServers.ctrlyoke;
    const tomlEnv = parseInlineTomlEnv(
      CliMcpConfigGenerator.generateInlineTomlConfig(
        "ctrlyoke",
        serverPath,
        workspaceRoot,
        workingFilePath,
        additionalEnv,
        stateRoot
      )
    );
    const settingsEntry = HarnessAdapterUtils.buildSettingsJsonMcpEntries(
      serverPath,
      workspaceRoot,
      workingFilePath,
      additionalEnv,
      undefined,
      undefined,
      stateRoot
    ).ctrlyoke as { env: Record<string, string> };

    assert.deepStrictEqual(settingsEntry.env, jsonEntry.env);
    assert.deepStrictEqual(tomlEnv, jsonEntry.env);
  });

  test("creates a restrictive substitution strategy for non-expanding providers", () => {
    const options = HarnessAdapterUtils.createMcpSecretConfigOptions(
      undefined,
      {
        API_TOKEN: "secret-value",
      }
    );
    assert.deepStrictEqual(options, {
      mode: "substitute",
      resolvedValues: { API_TOKEN: "secret-value" },
      restrictivePermissions: true,
    });
  });

  suite("step target in the ctrlyoke MCP server env", () => {
    const STEP_TARGET = "CTRLYOKE_STEP_TARGET";
    const workspaceRoot = path.join(os.tmpdir(), "ctrlyoke-step-target-ws");
    const stepEnv = { [STEP_TARGET]: "step-abc" };

    async function planText(
      adapter: {
        planMcpConfigArgs(
          ...args: Parameters<CodexHarnessAdapter["planMcpConfigArgs"]>
        ): ReturnType<CodexHarnessAdapter["planMcpConfigArgs"]>;
      },
      extra: () => string
    ): Promise<string> {
      const preparation = await adapter.planMcpConfigArgs(
        "mcp-server.js",
        workspaceRoot,
        undefined,
        stepEnv
      );
      for (const mutation of preparation.mutations) {
        if (adapter instanceof OpenCodeHarnessAdapter) await mutation.apply();
      }
      return [
        ...preparation.cliArgs,
        ...preparation.mutations.map((m) => m.intendedContent ?? ""),
        extra(),
      ].join("\n");
    }

    test("reaches the server env for claude, copilot, codex, opencode and qwen", async () => {
      const opencode = new OpenCodeHarnessAdapter();
      const texts = [
        await planText(new ClaudeHarnessAdapter(), () => ""),
        await planText(new CopilotHarnessAdapter(), () => ""),
        await planText(new CodexHarnessAdapter(), () => ""),
        await planText(new QwenHarnessAdapter(), () => ""),
        await planText(
          opencode,
          () => opencode.getHeadlessSpawnEnv().OPENCODE_CONFIG_CONTENT ?? ""
        ),
      ];
      for (const text of texts) {
        assert.ok(text.includes(STEP_TARGET), text);
        assert.ok(text.includes("step-abc"), text);
      }
    });

    test("planMcpConfigBlock adds the target only when the context has one", async () => {
      const seen: Array<Record<string, string> | undefined> = [];
      const plan = (stepTarget?: string) =>
        HarnessAdapterUtils.planMcpConfigBlock(
          {
            promptIndex: 0,
            allPrompts: [],
            stepTarget,
            resolvedProperties: { mcpServers: ["ctrlyoke"] } as never,
          },
          workspaceRoot,
          "/ext",
          async (_p, _w, _f, additionalEnv) => {
            seen.push(additionalEnv);
            return { cliArgs: [], mutations: [], diagnostics: [] };
          }
        );
      await plan("final:2");
      await plan(undefined);
      assert.strictEqual(seen[0]?.[STEP_TARGET], "final:2");
      assert.ok(seen[1] && !(STEP_TARGET in seen[1]));
    });

    test("antigravity's shared config file never carries it", () => {
      assert.deepStrictEqual(
        HarnessAdapterUtils.withoutStepTarget({ ...stepEnv, KEEP: "1" }),
        { KEEP: "1" }
      );
      assert.strictEqual(
        HarnessAdapterUtils.withoutStepTarget(undefined),
        undefined
      );
    });

    test("file configs use distinct paths per target and the old path without one", () => {
      const workingFile = path.join(workspaceRoot, "wf.ctrlyoke.json");
      for (const adapter of [
        new ClaudeHarnessAdapter(),
        new CopilotHarnessAdapter(),
      ]) {
        const legacy = adapter.getMcpConfigFilePath(workingFile, workspaceRoot);
        const a = adapter.getMcpConfigFilePath(
          workingFile,
          workspaceRoot,
          "final:1"
        );
        const b = adapter.getMcpConfigFilePath(
          workingFile,
          workspaceRoot,
          "final:2"
        );
        assert.notStrictEqual(a, b);
        assert.notStrictEqual(a, legacy);
        assert.ok(
          path
            .basename(a)
            .startsWith(path.basename(legacy).replace(/\.json$/, ""))
        );
        assert.ok(/^[\w.-]+$/.test(path.basename(a)));
      }
    });

    test("the written config path equals the cleanup path", async () => {
      const workingFile = path.join(workspaceRoot, "wf.ctrlyoke.json");
      const adapter = new ClaudeHarnessAdapter();
      const preparation = await adapter.planMcpConfigArgs(
        "mcp-server.js",
        workspaceRoot,
        workingFile,
        stepEnv
      );
      assert.strictEqual(
        preparation.mutations[0].path,
        adapter.getMcpConfigFilePath(workingFile, workspaceRoot, "step-abc")
      );
    });
  });
});
