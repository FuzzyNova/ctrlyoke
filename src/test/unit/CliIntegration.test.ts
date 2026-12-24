import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { IntegrationFactory } from "../../core/IntegrationFactory";
import {
  makeTempDir,
  removeTempDir,
  testNotificationDirectory,
} from "../helpers/tempWorkspace";
import { suite, test, setup, teardown } from "mocha";
import { CliIntegration } from "../../core/harness/CliIntegration";
import { OpenCodeHarnessAdapter } from "../../core/harness/opencode/OpenCodeHarnessAdapter";
import { quoteReferenceField } from "../../utils/ContextReferenceBuilder";
import { HarnessStatus } from "../../core/HarnessIntegration";
import {
  CLI_EVENT_TYPES,
  CONTEXT_RESOLUTION_FAILURE_MODES,
  EXECUTION_MODES,
  FINAL_STEP_PHASES,
  INTERACTIVE_TERMINAL_MODES,
} from "../../types/DashboardConstants";
import { HEADLESS_EXECUTION_NOTE } from "../../core/harness/shared/CliPromptPreparer";
import {
  HARNESS_IDS,
  type HarnessId,
  HARNESS_VERSION_STATUSES,
  PERMISSION_MODES,
  PROMPT_DIAGNOSTIC_CODES,
} from "../../types/DashboardConstants";
import type { UniversalCliOutput } from "../../types/CliOutputTypes";
import { getTranscriptText } from "../../utils/StepOutputText";
import type { IHarnessAdapter } from "../../core/harness/shared/interfaces/IHarnessAdapter";
import type {
  BaseCliEvent,
  ILogParser,
} from "../../core/harness/shared/interfaces/ILogParser";
import { NodePlatformAdapter } from "../../platform/NodePlatformAdapter";
import {
  createNoWorktreeExecutionWorkspace,
  PlatformAdapter,
} from "../../platform/PlatformAdapter";
import type { McpServerConfig, PromptStep } from "../../types/CtrlYokeTypes";
import { configService } from "../../config/CtrlYokeConfigService";
import { CliExecutionSession } from "../../core/harness/shared/CliExecutionSession";
import type { RunningTerminalContext } from "../../core/harness/shared/CliExecutionRunner";
import type { ResolvedProperties } from "../../utils/SettingsPropertyResolver";
import type { CompatibilityDiagnostic } from "../../types/CompatibilityTypes";
import type {
  ExecutionWorkspace,
  WorkflowContext,
} from "../../types/WorkflowContextTypes";
import type { ManagedMcpServer } from "../../types/WebviewMessageTypes";
import { McpServerNormalizer } from "../../utils/McpServerNormalizer";
import type { TerminatePtySessionOptions } from "../../core/harness/shared/CliTransportCoordinator";
import {
  MockHarnessIntegration,
  TEST_VERSION_POLICY,
} from "../helpers/mockHarness";

class MockVsCodePlatform implements PlatformAdapter {
  readonly interactiveTerminal = INTERACTIVE_TERMINAL_MODES.EMBEDDED_PTY;
  constructor(private readonly workspaceRoot = process.cwd()) {}

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  getWorkspaceRoots(): string[] {
    return [this.workspaceRoot];
  }

  getNamedWorkspaceRoots() {
    return [{ name: "root", fsPath: this.workspaceRoot }];
  }

  getExtensionPath(): string {
    return process.cwd();
  }
}

class TestCliIntegration extends CliIntegration {
  public extractSlashCommand(text: string): string | null {
    return this.extractLeadingSlashCommand(text);
  }

  public configuredExecutionMode(): string {
    return this.getExecutionMode();
  }

  public canSendPromptToRunningTerminal(promptText: string): boolean {
    return super.canSendToRunningTerminal(promptText);
  }

  public formatRefs(
    agentRefs: string[],
    skillRefs: string[],
    directRefs: string[],
    contextRefs: string[],
    excerptRefs: string[],
    promptRefs: string[],
    secretRefs: string[] = []
  ): string {
    return this.formatCategorizedReferences(
      agentRefs,
      skillRefs,
      directRefs,
      contextRefs,
      excerptRefs,
      promptRefs,
      secretRefs
    );
  }
}

function createProvider(overrides?: Partial<IHarnessAdapter>): IHarnessAdapter {
  const provider = {
    config: {
      name: "test",
      displayName: "Test CLI",
      terminalName: "Test",
      installCommand: "",
      versionPolicy: TEST_VERSION_POLICY,
      shouldStreamHeadlessOutput: false,
    },
    parseHeadlessStdout: () => [],
    logParser: {
      extractResponse: () => ({
        events: [
          {
            type: "text",
            data: { text: "headless response" },
          },
        ],
        metadata: { sessionId: "session-from-output" },
      }),
    },
    notificationMonitor: {
      supportsSessionIdInFilename: true,
      supportsSessionStart: false,
      monitorForCompletion: async () => ({ completed: false }),
      buildHookConfig: () => ({ type: "none" as const }),
      getNotificationDirectory: () => testNotificationDirectory(),
    },
    toolPermissionMapper: {
      hasFullPermissions: () => true,
    },
    buildCliArgs: async () => ["--base"],
    buildHeadlessArgs: (baseArgs: string[], prompt: string) => [
      ...baseArgs,
      "--prompt",
      prompt,
    ],
    buildInteractiveArgs: (baseArgs: string[], promptText: string) => [
      "--prompt",
      promptText,
      ...baseArgs,
    ],
    checkAvailability: async () => true,
  } as unknown as IHarnessAdapter;

  return {
    ...provider,
    ...overrides,
    config: {
      ...provider.config,
      ...(overrides?.config ?? {}),
    },
    notificationMonitor: {
      ...provider.notificationMonitor,
      ...(overrides?.notificationMonitor ?? {}),
    },
    toolPermissionMapper: {
      ...provider.toolPermissionMapper,
      ...(overrides?.toolPermissionMapper ?? {}),
    },
  } as unknown as IHarnessAdapter;
}

function createHeadlessIntegration(
  overrides?: Partial<IHarnessAdapter>
): CliIntegration {
  return new CliIntegration(
    createProvider(overrides),
    new MockVsCodePlatform(),
    false
  );
}

function createTestIntegration(
  overrides?: Partial<IHarnessAdapter>
): TestCliIntegration {
  return new TestCliIntegration(
    createProvider(overrides),
    new MockVsCodePlatform(),
    false
  );
}

function createResolvedProperties(
  overrides: Partial<ResolvedProperties> = {}
): ResolvedProperties {
  return {
    harness: HARNESS_IDS.CLAUDE_CLI,
    model: "test-model",
    executionMode: EXECUTION_MODES.INTERACTIVE,
    resumeSession: true,
    mcpServers: null,
    hooks: null,
    toolPermissions: null,
    ...overrides,
  };
}

function createRunningTerminalContext(
  spawnedWith?: ResolvedProperties
): RunningTerminalContext {
  return {
    logPath: "session.log",
    sessionId: "session-existing",
    spawnedWith,
    spawnedWithSessionId: "session-existing",
  };
}

function getTerminalReuseIncompatibilityReason(
  ctx: RunningTerminalContext,
  curr: ResolvedProperties | undefined,
  currSessionId: string | undefined,
  parallelGroupId?: string,
  externalPermissionIdentity?: string
): string | null {
  return (CliIntegration as any).getTerminalReuseIncompatibilityReason(
    ctx,
    curr,
    currSessionId,
    parallelGroupId,
    externalPermissionIdentity
  );
}

function createPromptPreparationDiagnostic(
  code: string,
  message: string
): CompatibilityDiagnostic {
  return {
    code,
    severity: "warning",
    harnessId: HARNESS_IDS.CLAUDE_CLI,
    capability: "prompt",
    state: {
      fidelity: "partial",
      mechanism: "none",
      verification: "unknown",
    },
    message,
  };
}

suite("CliIntegration", () => {
  setup(() => {
    configService.setCliOverlay({
      defaults: { executionMode: EXECUTION_MODES.HEADLESS },
    });
  });

  teardown(() => {
    configService.setCliOverlay({});
  });

  suite("terminal reuse compatibility", () => {
    test("forces a restart when the spawnedWith snapshot is missing", () => {
      const reason = getTerminalReuseIncompatibilityReason(
        createRunningTerminalContext(),
        createResolvedProperties(),
        "session-existing"
      );

      assert.match(reason ?? "", /spawnedWith snapshot is missing/u);
    });

    test("forces a restart when current resolved properties are missing", () => {
      const reason = getTerminalReuseIncompatibilityReason(
        createRunningTerminalContext(createResolvedProperties()),
        undefined,
        "session-existing"
      );

      assert.match(reason ?? "", /current resolved properties are missing/u);
    });

    test("permits terminal reuse when the spawn-time snapshot fully matches", () => {
      const properties = createResolvedProperties();

      assert.strictEqual(
        getTerminalReuseIncompatibilityReason(
          createRunningTerminalContext(properties),
          properties,
          "session-existing"
        ),
        null
      );
    });

    test("restarts when external permission rules changed after spawn", () => {
      const properties = createResolvedProperties();
      assert.strictEqual(
        getTerminalReuseIncompatibilityReason(
          {
            ...createRunningTerminalContext(properties),
            externalPermissionIdentity: "before",
          },
          properties,
          "session-existing",
          undefined,
          "after"
        ),
        "external permission rules changed"
      );
    });

    test("forces a restart when secrets change", () => {
      const previous = createResolvedProperties({ secrets: ["API_TOKEN"] });
      const current = createResolvedProperties({ secrets: [] });

      assert.strictEqual(
        getTerminalReuseIncompatibilityReason(
          createRunningTerminalContext(previous),
          current,
          "session-existing"
        ),
        "secrets changed"
      );
    });

    suite("outside folders", () => {
      // Lists only: "all" would read the real trust store.
      const folder = (name: string) => path.join(os.tmpdir(), name);
      const A = folder("ctrlyoke-reuse-a");
      const B = folder("ctrlyoke-reuse-b");

      function giveAgents(roots: string[]): void {
        configService.setCliOverlay({
          defaults: { trustedExternalRoots: roots },
          execution: {
            reuseRunningTerminal: true,
            closeTerminalOnComplete: false,
          },
        });
      }

      function reuses(
        launched: string[],
        options: {
          harnessId?: HarnessId;
          trustedExternalRoots?: string[] | null;
        } = {}
      ): boolean {
        const { harnessId = HARNESS_IDS.CLAUDE_CLI } = options;
        const base = createProvider();
        const integration = createTestIntegration({
          config: { ...base.config, harnessId },
        });
        const properties = createResolvedProperties();
        const internal = integration as any;
        internal.executionRunner.getLastInteractiveContext = () => ({
          ...createRunningTerminalContext(properties),
          launchedExternalRoots: launched,
        });
        try {
          return internal.shouldReuseRunningTerminal(
            new CliExecutionSession({
              prompt: { prompt: "next" },
              resolvedProperties: properties,
              resolvedSessionId: "session-existing",
              workflowContext: {
                filePath: path.join(process.cwd(), "reuse.ctrlyoke.json"),
                promptIndex: 1,
                workflowFile: {
                  steps: [{ prompt: "first" }, { prompt: "next" }],
                  ...("trustedExternalRoots" in options
                    ? { trustedExternalRoots: options.trustedExternalRoots }
                    : {}),
                },
              } as unknown as WorkflowContext,
            })
          );
        } finally {
          integration.dispose();
        }
      }

      test("reuses the terminal for the same folders in any order", () => {
        giveAgents([A, B]);
        assert.strictEqual(reuses([A, B]), true);
        assert.strictEqual(reuses([B, `${A}${path.sep}`]), true);
      });

      test("starts a new process when a folder is removed or added", () => {
        giveAgents([A]);
        assert.strictEqual(reuses([A, B]), false);
        assert.strictEqual(reuses([]), false);
        assert.strictEqual(reuses([B]), false);
      });

      test("starts a new process when the workflow's own list changes", () => {
        giveAgents([A, B]);
        assert.strictEqual(
          reuses([A, B], { trustedExternalRoots: [A] }),
          false
        );
        assert.strictEqual(
          reuses([A, B], { trustedExternalRoots: null }),
          false
        );
        assert.strictEqual(reuses([A], { trustedExternalRoots: [A] }), true);
      });

      test("keeps a harness that never receives folders running", () => {
        giveAgents([A]);
        assert.strictEqual(
          reuses([A, B], { harnessId: HARNESS_IDS.QWEN_CLI }),
          true
        );
      });
    });

    test("forces a restart when the sandbox or its mode changes", () => {
      const reason = (
        previous: Partial<ResolvedProperties>,
        current: Partial<ResolvedProperties>
      ) =>
        getTerminalReuseIncompatibilityReason(
          createRunningTerminalContext(createResolvedProperties(previous)),
          createResolvedProperties(current),
          "session-existing"
        );
      assert.strictEqual(
        reason({ sandbox: false }, { sandbox: true }),
        "sandbox changed"
      );
      assert.strictEqual(
        reason({ sandbox: false }, { sandbox: null }),
        "sandbox changed"
      );
      assert.strictEqual(
        reason(
          { sandbox: true, sandboxMode: "workspace-write" },
          { sandbox: true, sandboxMode: "read-only" }
        ),
        "sandbox changed"
      );
      // The mode means nothing unless the sandbox is on.
      assert.strictEqual(
        reason(
          { sandbox: false, sandboxMode: "workspace-write" },
          { sandbox: false, sandboxMode: "read-only" }
        ),
        null
      );
    });

    test("permits terminal reuse when mcpServers changes from absent to null", () => {
      const previous = createResolvedProperties();
      delete (previous as Partial<ResolvedProperties>).mcpServers;

      assert.strictEqual(
        getTerminalReuseIncompatibilityReason(
          createRunningTerminalContext(previous),
          createResolvedProperties({ mcpServers: null }),
          "session-existing"
        ),
        null
      );
    });

    test("forces a restart when the prompt needs parallel-group identity", () => {
      const properties = createResolvedProperties();

      assert.strictEqual(
        getTerminalReuseIncompatibilityReason(
          createRunningTerminalContext(properties),
          properties,
          "session-existing",
          "group-1"
        ),
        "parallel-group identity requires a fresh process"
      );
    });

    test("retires the PTY when a queued MCP reference changes the normalized server set", async () => {
      const playwright: McpServerConfig = {
        id: "playwright",
        command: "node",
        args: ["playwright-server.js"],
      };
      const managedServers: ManagedMcpServer[] = [
        {
          id: playwright.id,
          displayName: "Playwright",
          config: playwright,
          locations: [],
        },
      ];
      const initial = await McpServerNormalizer.apply(
        createResolvedProperties({ mcpServers: [] }),
        managedServers,
        "plain prompt"
      );
      const queued = await McpServerNormalizer.apply(
        createResolvedProperties({ mcpServers: [] }),
        managedServers,
        "use /mcp:playwright for the UI"
      );

      assert.deepStrictEqual(initial.mcpServers, []);
      assert.deepStrictEqual(queued.mcpServers, [playwright]);
      assert.strictEqual(
        getTerminalReuseIncompatibilityReason(
          createRunningTerminalContext(initial),
          queued,
          "session-existing"
        ),
        "mcpServers changed"
      );
    });
  });

  test("does not classify ctrlyoke slash references as native commands", () => {
    const integration = createTestIntegration();

    assert.strictEqual(integration.extractSlashCommand("/commit"), "/commit");
    assert.strictEqual(
      integration.extractSlashCommand("/run-tests ui"),
      "/run-tests"
    );
    assert.strictEqual(
      integration.extractSlashCommand("/plugin:cmd x"),
      "/plugin:cmd"
    );
    assert.strictEqual(integration.extractSlashCommand("/mcp"), "/mcp");
    assert.strictEqual(integration.extractSlashCommand("/skill:commit"), null);
    assert.strictEqual(
      integration.extractSlashCommand("/mcp:playwright"),
      null
    );
  });

  test("should delegate retained artifact policy to the CLI provider", () => {
    assert.strictEqual(
      createHeadlessIntegration().shouldRetainWorkflowArtifactsForReuse(),
      false
    );
    assert.strictEqual(
      createHeadlessIntegration({
        shouldRetainWorkflowArtifactsForReuse: () => true,
      }).shouldRetainWorkflowArtifactsForReuse(),
      true
    );
  });

  test("should include install and sign-in guidance when unavailable", async () => {
    const integration = createHeadlessIntegration({
      config: {
        installCommand: "npm install -g test-cli",
      } as IHarnessAdapter["config"],
      checkAvailability: async () => false,
    });

    await integration.initialize();

    assert.strictEqual(
      integration.getDetailedStatus().message,
      "❌ Test CLI unavailable. Install via: npm install -g test-cli. Then sign in with the CLI before running a workflow."
    );
  });

  suite("version policy", () => {
    const versionPolicy = {
      minimum: "1.4.0",
      testedWith: "1.9.0",
      updateCommand: "test-cli update",
    };
    const createVersionedIntegration = (version: string | undefined) =>
      createHeadlessIntegration({
        config: {
          displayName: "Test CLI",
          installCommand: "npm install -g test-cli",
          versionPolicy,
        } as IHarnessAdapter["config"],
        checkAvailability: async () => true,
        getVersion: async () => version,
      });

    test("still launches a CLI below the minimum and repeats the update guidance on failure", async () => {
      const integration = createVersionedIntegration("test-cli 1.3.9");

      await integration.initialize();

      assert.strictEqual(integration.isIntegrationAvailable(), true);
      assert.strictEqual(
        integration.getInitializationStatus(),
        HarnessStatus.Ready
      );
      assert.deepStrictEqual(integration.getAvailabilityReport(), {
        available: true,
        installCommand: "npm install -g test-cli",
        version: {
          status: HARNESS_VERSION_STATUSES.BELOW_MINIMUM,
          installedVersion: "1.3.9",
          minimumVersion: "1.4.0",
          testedWithVersion: "1.9.0",
          updateCommand: "test-cli update",
        },
      });
      assert.strictEqual(
        integration.getLastFailureReason(),
        "Failed to send prompt (Test CLI 1.3.9 is older than the minimum supported version 1.4.0 and may not work correctly. Update with: test-cli update)"
      );
    });

    test("never warns about a CLI at or above the minimum, even below the tested version", async () => {
      const integration = createVersionedIntegration("1.5.0");

      await integration.initialize();

      assert.strictEqual(integration.isIntegrationAvailable(), true);
      assert.strictEqual(
        integration.getAvailabilityReport().version?.status,
        HARNESS_VERSION_STATUSES.SUPPORTED
      );
      assert.strictEqual(
        integration.getLastFailureReason(),
        "Failed to send prompt"
      );
    });

    test("does not lock out a CLI whose version output cannot be parsed", async () => {
      const integration = createVersionedIntegration("unexpected banner");

      await integration.initialize();

      assert.strictEqual(integration.isIntegrationAvailable(), true);
      assert.strictEqual(
        integration.getAvailabilityReport().version?.status,
        HARNESS_VERSION_STATUSES.UNKNOWN
      );
    });
  });

  test("should keep last result snapshot in sync after headless execution", async () => {
    const integration = createHeadlessIntegration();

    (integration as any).executionRunner.executeHeadless = async (session: {
      promptArgument: string;
      recordCommandPrepared(info: {
        promptArgument: string;
        cliCommand: string;
      }): void;
      recordHeadlessResponse(response: {
        success: boolean;
        parsedOutput: UniversalCliOutput;
        cliResult: {
          success: boolean;
          response: string;
          statistics: string;
        };
        extractedSessionId?: string;
      }): void;
    }) => {
      session.recordCommandPrepared({
        promptArgument: session.promptArgument,
        cliCommand: `test --prompt ${session.promptArgument}`,
      });
      session.recordHeadlessResponse({
        success: true,
        parsedOutput: {
          events: [
            {
              type: "text",
              data: { text: "headless response" },
            },
          ],
          metadata: { sessionId: "session-from-output" },
        },
        cliResult: {
          success: true,
          response: "headless response",
          statistics: "",
        },
        extractedSessionId: "session-from-output",
      });

      return true;
    };

    const success = await integration.sendPrompt({ prompt: "say hi" });

    assert.strictEqual(success, true);
    assert.strictEqual(
      getTranscriptText(integration.getLastParsedOutput()?.events ?? []),
      "headless response"
    );
    assert.strictEqual(
      integration.getLastParsedOutput()?.metadata.sessionId,
      "session-from-output"
    );
    assert.strictEqual(integration.getLastCliCommand(), "test --prompt say hi");
  });

  test("streams a log-sourced headless response in standalone CLI context", async function () {
    const workspaceRoot = makeTempDir("ctrlyoke-cli-standalone-");
    const rawLogEvents: BaseCliEvent[][] = [
      [],
      [{ type: "text", text: "standalone log response" }],
    ];
    const parser = {
      discoverSessionLog: async () => "standalone-session.log",
      readNewLines: async () => rawLogEvents.shift() ?? [],
      extractTimestamp: () => null,
      extractSessionId: () => "standalone-session",
      extractStructuredEventsFromEvent: (event: BaseCliEvent) =>
        event.type === CLI_EVENT_TYPES.TEXT
          ? [{ type: CLI_EVENT_TYPES.TEXT, data: { text: String(event.text) } }]
          : [],
      extractResponse: (events: BaseCliEvent[]) => ({
        events: events
          .filter((event) => event.type === CLI_EVENT_TYPES.TEXT)
          .map((event) => ({
            type: "text",
            data: { text: String(event.text) },
          })),
        metadata: { sessionId: "standalone-session" },
      }),
      isComplete: () => false,
      extractContentFromEvent: () => undefined,
      formatStatistics: () => "",
      watchLogFile: () => ({ close() {} }) as never,
    } as unknown as ILogParser;
    const provider = createProvider({
      config: {
        ...createProvider().config,
        harnessId: HARNESS_IDS.COPILOT_CLI,
      },
      headlessSource: "log",
      parseHeadlessStdout: undefined,
      logParser: parser,
    });
    const platform = new NodePlatformAdapter({
      cwd: workspaceRoot,

      verbose: false,
      quiet: true,
      json: false,
      cliExecutionMode: EXECUTION_MODES.HEADLESS,
      vars: {},
    });
    const integration = new CliIntegration(provider, platform, false);
    const streamed: string[] = [];
    let completed = 0;
    const streamingDisposable = integration.onStreamingEvents((events) => {
      streamed.push(
        ...events.map((event) => (event.data as { text: string }).text)
      );
    });
    const completeDisposable = integration.onResponseComplete(() => {
      completed++;
    });

    try {
      const processManager = (integration as any).processManager as {
        spawn: (
          command: string,
          args: string[],
          options: { onStdout?: (chunk: string) => void }
        ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
      };
      processManager.spawn = async (_command, _args, options) => {
        options.onStdout?.("standalone stdout clock\n");
        return { stdout: "", stderr: "", exitCode: 0 };
      };

      const success = await integration.sendPrompt({ prompt: "say hi" });

      assert.strictEqual(success, true);
      assert.deepStrictEqual(streamed, ["standalone log response"]);
      assert.strictEqual(completed, 1);
      assert.strictEqual(
        (integration as any).provider.logParser,
        parser,
        "the standalone path must use the provider's configured log parser"
      );
    } finally {
      streamingDisposable.dispose();
      completeDisposable.dispose();
      integration.dispose();
      removeTempDir(workspaceRoot);
    }
  });

  test("should use the session execution mode for dispatch over the global setting", async () => {
    const integration = createTestIntegration();
    let interactiveCalled = false;
    let headlessCalled = false;

    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: { executionMode: EXECUTION_MODES.INTERACTIVE },
      resolvedSessionId: undefined,
    });
    (integration as any).executionRunner.executeInteractive = async () => {
      interactiveCalled = true;
      return true;
    };
    (integration as any).executionRunner.executeHeadless = async () => {
      headlessCalled = true;
      return true;
    };

    const success = await integration.sendPrompt({ prompt: "interactive" });

    assert.strictEqual(success, true);
    assert.strictEqual(interactiveCalled, true);
    assert.strictEqual(headlessCalled, false);
  });

  test("routes runtime permission diagnostics through the workflow status callback", async () => {
    const diagnostic: CompatibilityDiagnostic = {
      code: "compatibility.permissions.deniedTools.notEnforced",
      severity: "warning",
      harnessId: HARNESS_IDS.CLAUDE_CLI,
      capability: "deniedTools",
      state: {
        fidelity: "unsupported",
        mechanism: "none",
        verification: "unknown",
      },
      message: "Denied tools are not enforced.",
    };
    const surfaced: CompatibilityDiagnostic[] = [];
    const integration = createHeadlessIntegration({
      prepareToolPermissions: async () => ({
        cliArgs: [],
        diagnostics: [diagnostic],
      }),
    });
    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: createResolvedProperties({
        executionMode: EXECUTION_MODES.HEADLESS,
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: [],
          deniedTools: ["mcp__ctrlyoke__append_queue"],
        },
      }),
      resolvedSessionId: undefined,
    });
    (integration as any).executionRunner.executeHeadless = async () => true;

    try {
      const success = await integration.sendPrompt({ prompt: "run" }, true, {
        promptIndex: 1,
        allPrompts: [{ prompt: "first" }, { prompt: "run" }],
        reportCompatibilityDiagnostics: (diagnostics) =>
          surfaced.push(...diagnostics),
      });

      assert.strictEqual(success, true);
      assert.strictEqual(surfaced.length, 1);
      assert.deepStrictEqual(surfaced[0].consumer, {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 1,
      });
    } finally {
      integration.dispose();
    }
  });

  test("skips the headless limited-permissions warning when the run suppresses it", async () => {
    const runWithContext = async (
      suppressHeadlessPermissionWarning: boolean
    ): Promise<string[]> => {
      const feedback: string[] = [];
      const integration = new CliIntegration(
        createProvider({
          prepareToolPermissions: async () => ({
            cliArgs: [],
            diagnostics: [],
          }),
          toolPermissionMapper: {
            hasFullPermissions: () => false,
          } as Partial<
            IHarnessAdapter["toolPermissionMapper"]
          > as IHarnessAdapter["toolPermissionMapper"],
        }),
        new MockVsCodePlatform(),
        false,
        { notify: ({ message }) => feedback.push(message) }
      );
      (integration as any).sessionResolverAdapter.resolve = () => ({
        resolvedProperties: createResolvedProperties({
          executionMode: EXECUTION_MODES.HEADLESS,
          toolPermissions: {
            mode: PERMISSION_MODES.CUSTOM,
            allowedTools: ["read"],
            deniedTools: [],
          },
        }),
        resolvedSessionId: undefined,
      });
      (integration as any).executionRunner.executeHeadless = async (
        session: any
      ) => {
        if (!session.workflowContext?.suppressHeadlessPermissionWarning) {
          (
            integration as any
          ).executionRunner.deps.hostCallbacks.onHeadlessPermissionWarning(
            session.resolvedProperties?.toolPermissions,
            false,
            false
          );
        }
        return true;
      };
      try {
        await integration.sendPrompt({ prompt: "run" }, true, {
          promptIndex: 0,
          allPrompts: [{ prompt: "run" }],
          suppressHeadlessPermissionWarning,
        });
      } finally {
        integration.dispose();
      }
      return feedback;
    };

    assert.ok(
      (await runWithContext(false)).some((message) =>
        /limited tool permissions/u.test(message)
      )
    );
    assert.deepStrictEqual(await runWithContext(true), []);
  });

  test("blocks resolution diagnostics before preparing the CLI session in fail mode", async () => {
    const cases = [
      {
        code: PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SKILL_REFERENCE,
        message:
          'Skill "missing" referenced by /skill:missing was not found among discovered skills.',
      },
      {
        code: PROMPT_DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE,
        message:
          'Reference "@missing.md" could not be attached: file was not found.',
      },
      {
        code: PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SECRET_REFERENCE,
        message:
          'Secret "MISSING" referenced by !MISSING is not available as a managed secret or environment variable.',
      },
    ];

    for (const currentCase of cases) {
      configService.setCliOverlay({
        execution: {
          contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
        },
      });
      const integration = createHeadlessIntegration();
      const prompt: PromptStep = { prompt: "run" };
      const surfaced: CompatibilityDiagnostic[] = [];
      let preparePromptCalls = 0;
      const session = (integration as any).createExecutionSession(
        prompt,
        {
          promptIndex: 0,
          allPrompts: [prompt],
          reportCompatibilityDiagnostics: (
            diagnostics: readonly CompatibilityDiagnostic[]
          ) => surfaced.push(...diagnostics),
        },
        createResolvedProperties({ executionMode: EXECUTION_MODES.HEADLESS }),
        undefined
      );
      const diagnostic = createPromptPreparationDiagnostic(
        currentCase.code,
        currentCase.message
      );
      (integration as any).promptPreparer.preparePrompt = async () => ({
        promptWithInstruction: prompt.prompt,
        tempFilePaths: [],
        diagnostics: [diagnostic],
      });
      session.preparePrompt = () => {
        preparePromptCalls += 1;
      };

      try {
        await assert.rejects(
          (integration as any).initializeExecutionSession(session, false),
          /Step blocked by execution\.contextResolutionFailure="fail"/u
        );
        assert.strictEqual(preparePromptCalls, 0);
        assert.strictEqual(surfaced.length, 1);
        assert.strictEqual(surfaced[0].code, currentCase.code);
      } finally {
        integration.dispose();
      }
    }
  });

  test("reports resolution diagnostics and prepares the session in warn mode", async () => {
    const cases = [
      PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SKILL_REFERENCE,
      PROMPT_DIAGNOSTIC_CODES.UNRESOLVED_REFERENCE,
      PROMPT_DIAGNOSTIC_CODES.UNKNOWN_SECRET_REFERENCE,
    ];

    for (const code of cases) {
      configService.setCliOverlay({
        execution: {
          contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
        },
      });
      const integration = createHeadlessIntegration();
      const prompt: PromptStep = { prompt: "run" };
      const surfaced: CompatibilityDiagnostic[] = [];
      let preparePromptCalls = 0;
      const session = (integration as any).createExecutionSession(
        prompt,
        {
          promptIndex: 0,
          allPrompts: [prompt],
          reportCompatibilityDiagnostics: (
            diagnostics: readonly CompatibilityDiagnostic[]
          ) => surfaced.push(...diagnostics),
        },
        createResolvedProperties({ executionMode: EXECUTION_MODES.HEADLESS }),
        undefined
      );
      const diagnostic = createPromptPreparationDiagnostic(
        code,
        `diagnostic for ${code}`
      );
      (integration as any).promptPreparer.preparePrompt = async () => ({
        promptWithInstruction: prompt.prompt,
        tempFilePaths: [],
        diagnostics: [diagnostic],
      });
      session.preparePrompt = () => {
        preparePromptCalls += 1;
      };

      try {
        await (integration as any).initializeExecutionSession(session, false);
        assert.strictEqual(preparePromptCalls, 1);
        assert.strictEqual(surfaced.length, 1);
        assert.strictEqual(surfaced[0].code, code);
      } finally {
        integration.dispose();
      }
    }
  });

  test("sends a failed git reference to the dashboard as a warning", async () => {
    const workspaceRoot = makeTempDir("ctrlyoke-git-warning-pipeline-");
    const missingHash = "0123456789abcdef0123456789abcdef01234567";
    const platform = new MockVsCodePlatform(workspaceRoot);
    const statusMessages: Array<{
      stepIndex: number;
      message: string;
      severity: string | undefined;
    }> = [];
    const dashboardSink = {
      updateStatusMessage: (
        stepIndex: number,
        message: string,
        severity?: string
      ) => {
        statusMessages.push({ stepIndex, message, severity });
      },
    } as any;
    const workflowInstance = new WorkflowInstance(
      platform,
      dashboardSink,
      new IntegrationFactory(platform),
      () => new MockHarnessIntegration(undefined, false),
      () => {},
      () => {},
      workspaceRoot,
      false
    );
    const integration = new CliIntegration(
      createProvider(),
      platform,
      false,
      undefined,
      undefined,
      createNoWorktreeExecutionWorkspace(platform, workspaceRoot)
    );

    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.WARN,
      },
    });

    try {
      const prompt: PromptStep = { prompt: `Review ~${missingHash}` };
      const session = (integration as any).createExecutionSession(
        prompt,
        {
          promptIndex: 0,
          allPrompts: [prompt],
          reportCompatibilityDiagnostics: (
            diagnostics: readonly CompatibilityDiagnostic[],
            timestampMs?: number
          ) =>
            (workflowInstance as any).reportCompatibilityDiagnostics(
              diagnostics,
              timestampMs
            ),
        },
        createResolvedProperties({ executionMode: EXECUTION_MODES.HEADLESS }),
        undefined
      );
      session.preparePrompt = () => {};

      await (integration as any).initializeExecutionSession(session, false);

      assert.strictEqual(statusMessages.length, 1);
      assert.strictEqual(statusMessages[0].stepIndex, 0);
      assert.strictEqual(statusMessages[0].severity, "warning");
      assert.match(statusMessages[0].message, new RegExp(missingHash));
      assert.match(statusMessages[0].message, /could not be attached/u);
    } finally {
      integration.dispose();
      await workflowInstance.shutdown();
      configService.setCliOverlay({});
      removeTempDir(workspaceRoot);
    }
  });

  test("does not block advisory prompt diagnostics in fail mode", async () => {
    configService.setCliOverlay({
      execution: {
        contextResolutionFailure: CONTEXT_RESOLUTION_FAILURE_MODES.FAIL,
      },
    });
    const integration = createHeadlessIntegration();
    const prompt: PromptStep = { prompt: "run" };
    let preparePromptCalls = 0;
    const session = (integration as any).createExecutionSession(
      prompt,
      undefined,
      createResolvedProperties({ executionMode: EXECUTION_MODES.HEADLESS }),
      undefined
    );
    (integration as any).promptPreparer.preparePrompt = async () => ({
      promptWithInstruction: prompt.prompt,
      tempFilePaths: [],
      diagnostics: [
        createPromptPreparationDiagnostic(
          PROMPT_DIAGNOSTIC_CODES.OVER_INLINE_CAP,
          "prompt content was truncated"
        ),
      ],
    });
    session.preparePrompt = () => {
      preparePromptCalls += 1;
    };

    try {
      await (integration as any).initializeExecutionSession(session, false);
      assert.strictEqual(preparePromptCalls, 1);
    } finally {
      integration.dispose();
    }
  });

  test("should dispatch a headless session when the global setting is interactive", async () => {
    configService.setCliOverlay({
      defaults: { executionMode: EXECUTION_MODES.INTERACTIVE },
    });
    const integration = createTestIntegration();
    let headlessCalled = false;

    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: { executionMode: EXECUTION_MODES.HEADLESS },
      resolvedSessionId: undefined,
    });
    (integration as any).executionRunner.executeHeadless = async () => {
      headlessCalled = true;
      return true;
    };

    const success = await integration.sendPrompt({ prompt: "headless" });

    assert.strictEqual(success, true);
    assert.strictEqual(headlessCalled, true);
  });

  test("starts and stops the execution sidecar around both execution branches", async () => {
    for (const executionMode of [
      EXECUTION_MODES.INTERACTIVE,
      EXECUTION_MODES.HEADLESS,
    ]) {
      const lifecycle: string[] = [];
      const integration = createTestIntegration({
        startExecutionSidecar: (deps) => {
          lifecycle.push("start");
          assert.strictEqual(deps.workspaceRoot, process.cwd());
          assert.strictEqual(deps.model, "test-model");
          assert.strictEqual(typeof deps.onStreamingEvents, "function");
          assert.strictEqual(typeof deps.onContextWindowUpdate, "function");
          return {
            stop: () => lifecycle.push("stop"),
          };
        },
      });

      (integration as any).sessionResolverAdapter.resolve = () => ({
        resolvedProperties: {
          executionMode,
          model: "test-model",
        },
        resolvedSessionId: undefined,
      });
      (integration as any).executionRunner[
        executionMode === EXECUTION_MODES.INTERACTIVE
          ? "executeInteractive"
          : "executeHeadless"
      ] = async () => {
        lifecycle.push("execute");
        return true;
      };

      assert.strictEqual(
        await integration.sendPrompt({ prompt: executionMode }),
        true
      );
      assert.deepStrictEqual(lifecycle, ["start", "execute", "stop"]);
      integration.dispose();
    }
  });

  suite("sidecars that outlive an interactive step", () => {
    function createKeptSidecarIntegration(
      executionMode: (typeof EXECUTION_MODES)[keyof typeof EXECUTION_MODES],
      lifecycle: string[]
    ): CliIntegration {
      let started = 0;
      const integration = createTestIntegration({
        startExecutionSidecar: () => {
          const id = ++started;
          lifecycle.push(`start:${id}`);
          return {
            outlivesInteractiveStep: true,
            stop: () => lifecycle.push(`stop:${id}`),
          };
        },
      });
      (integration as any).sessionResolverAdapter.resolve = () => ({
        resolvedProperties: { executionMode, model: "test-model" },
        resolvedSessionId: undefined,
      });
      (integration as any).transportCoordinator.hasLivePtySession = () => true;
      (integration as any).executionRunner[
        executionMode === EXECUTION_MODES.INTERACTIVE
          ? "executeInteractive"
          : "executeHeadless"
      ] = async () => {
        lifecycle.push("execute");
        return true;
      };
      return integration;
    }

    test("keeps running while the PTY is open, until the next step replaces it", async () => {
      const lifecycle: string[] = [];
      const integration = createKeptSidecarIntegration(
        EXECUTION_MODES.INTERACTIVE,
        lifecycle
      );
      (integration as any).retireInteractivePtyForRestartFallback = async () =>
        undefined;
      (integration as any).retireConflictingSiblingPty = async () => undefined;

      await integration.sendPrompt({ prompt: "first" });
      assert.deepStrictEqual(lifecycle, ["start:1", "execute"]);

      await integration.sendPrompt({ prompt: "second" });
      assert.deepStrictEqual(lifecycle, [
        "start:1",
        "execute",
        "stop:1",
        "start:2",
        "execute",
      ]);

      integration.dispose();
      assert.strictEqual(lifecycle.at(-1), "stop:2");
    });

    test("stops when its PTY exits, but not on a retired PTY's late exit", async () => {
      const lifecycle: string[] = [];
      const integration = createKeptSidecarIntegration(
        EXECUTION_MODES.INTERACTIVE,
        lifecycle
      );
      await integration.sendPrompt({ prompt: "first" });

      (integration as any).suppressPtyExitSessionId = "pty-retired";
      (integration as any).handlePtyExit(
        { id: "pty-retired", reconnectBuffer: "" },
        0
      );
      assert.deepStrictEqual(lifecycle, ["start:1", "execute"]);

      (integration as any).handlePtyExit(
        { id: "pty-current", reconnectBuffer: "" },
        0
      );
      assert.deepStrictEqual(lifecycle, ["start:1", "execute", "stop:1"]);
      integration.dispose();
      assert.deepStrictEqual(lifecycle, ["start:1", "execute", "stop:1"]);
    });

    test("still stops at the end of a headless step", async () => {
      const lifecycle: string[] = [];
      const integration = createKeptSidecarIntegration(
        EXECUTION_MODES.HEADLESS,
        lifecycle
      );
      await integration.sendPrompt({ prompt: "headless" });
      assert.deepStrictEqual(lifecycle, ["start:1", "execute", "stop:1"]);
      integration.dispose();
    });
  });

  test("notifies only after a provider statusline install mutation writes", async () => {
    const feedback: string[] = [];
    let pending: {
      kind: "written" | "no-op";
      captured: boolean;
    } = {
      kind: "written",
      captured: true,
    };
    const provider = createProvider({
      planCliArgs: async () => ({
        cliArgs: [],
        mutations: [
          { description: "install statusline", apply: async () => {} },
        ],
        diagnostics: [],
      }),
      consumeStatuslineInstallResult: () => {
        const result = pending;
        pending = { kind: "no-op", captured: false };
        return result;
      },
    });
    const integration = new CliIntegration(
      provider,
      new MockVsCodePlatform(),
      false,
      { notify: ({ message }) => feedback.push(message) }
    );
    (integration as any).executionRunner.executeHeadless = async () => true;

    assert.strictEqual(
      await integration.sendPrompt({ prompt: "install" }),
      true
    );
    assert.strictEqual(feedback.length, 1);
    assert.match(feedback[0], /forwarding to your existing script unchanged/u);
    assert.match(feedback[0], /your Test statusline/u);

    integration.dispose();
  });

  test("notifies a Qwen preset collision once", async () => {
    const feedback: string[] = [];
    let pending: {
      kind: "declined" | "no-op";
      captured: boolean;
      collision?: boolean;
    } = {
      kind: "declined",
      captured: false,
      collision: true,
    };
    const provider = createProvider({
      config: {
        name: "qwen",
        harnessId: HARNESS_IDS.QWEN_CLI,
        displayName: "Qwen Code CLI",
        terminalName: "Qwen Code",
        installCommand: "",
        versionPolicy: TEST_VERSION_POLICY,
        shouldStreamHeadlessOutput: false,
      },
      planCliArgs: async () => ({
        cliArgs: [],
        mutations: [
          { description: "install statusline", apply: async () => {} },
        ],
        diagnostics: [],
      }),
      consumeStatuslineInstallResult: () => {
        const result = pending;
        pending = { kind: "no-op", captured: false };
        return result;
      },
    });
    const integration = new CliIntegration(
      provider,
      new MockVsCodePlatform(),
      false,
      { notify: ({ message }) => feedback.push(message) }
    );
    (integration as any).executionRunner.executeHeadless = async () => true;

    await integration.sendPrompt({ prompt: "first" });
    await integration.sendPrompt({ prompt: "second" });

    assert.deepStrictEqual(feedback, [
      "Qwen already has a status line configured (a 'preset' set up outside ctrlyoke) — ctrlyoke won't replace it automatically, and has turned off its own Qwen status line tracking. Enable it again in Settings → Status Line whenever you'd like ctrlyoke's branded line instead.",
    ]);
    integration.dispose();
  });

  test("uses the normal statusline install notification for Copilot and Qwen", async () => {
    for (const harness of [
      {
        id: HARNESS_IDS.COPILOT_CLI,
        name: "copilot",
        terminalName: "Copilot",
      },
      {
        id: HARNESS_IDS.QWEN_CLI,
        name: "qwen",
        terminalName: "Qwen Code",
      },
    ]) {
      const feedback: string[] = [];
      let first = true;
      const provider = createProvider({
        config: {
          name: harness.name,
          harnessId: harness.id,
          displayName: harness.terminalName,
          terminalName: harness.terminalName,
          installCommand: "",
          versionPolicy: TEST_VERSION_POLICY,
          shouldStreamHeadlessOutput: false,
        },
        planCliArgs: async () => ({
          cliArgs: [],
          mutations: [
            { description: "install statusline", apply: async () => {} },
          ],
          diagnostics: [],
        }),
        consumeStatuslineInstallResult: () => {
          if (!first) {
            return { kind: "no-op", captured: false };
          }
          first = false;
          return { kind: "written", captured: false };
        },
      });
      const integration = new CliIntegration(
        provider,
        new MockVsCodePlatform(),
        false,
        { notify: ({ message }) => feedback.push(message) }
      );
      (integration as any).executionRunner.executeHeadless = async () => true;

      await integration.sendPrompt({ prompt: "install" });

      assert.deepStrictEqual(feedback, [
        `ctrlyoke is now showing its own statusline for ${harness.terminalName}. Settings → Status Line to change this.`,
      ]);
      integration.dispose();
    }
  });

  test("notifies an install that wrote before a later mutation failed", async () => {
    const feedback: string[] = [];
    let appliedInstall = false;
    const provider = createProvider({
      config: {
        name: "claude",
        harnessId: HARNESS_IDS.CLAUDE_CLI,
        displayName: "Claude Code CLI",
        terminalName: "Claude",
        installCommand: "",
        versionPolicy: TEST_VERSION_POLICY,
        shouldStreamHeadlessOutput: false,
      },
      planCliArgs: async () => ({
        cliArgs: [],
        mutations: [
          {
            description: "install statusline",
            apply: async () => {
              appliedInstall = true;
            },
          },
          {
            description: "later mutation",
            apply: async () => {
              throw new Error("later mutation failed");
            },
          },
        ],
        diagnostics: [],
      }),
      consumeStatuslineInstallResult: () => ({
        kind: "written",
        captured: false,
      }),
    });
    const integration = new CliIntegration(
      provider,
      new MockVsCodePlatform(),
      false,
      { notify: ({ message }) => feedback.push(message) }
    );

    (integration as any).executionRunner.executeHeadless = async () => true;
    assert.strictEqual(
      await integration.sendPrompt({ prompt: "install" }),
      false
    );
    assert.strictEqual(appliedInstall, true);
    assert.deepStrictEqual(feedback, [
      "ctrlyoke is now showing its own statusline for Claude. Settings → Status Line to change this.",
    ]);

    integration.dispose();
  });

  test("keeps hook env files through an sent turn", async () => {
    configService.setCliOverlay({
      defaults: { executionMode: EXECUTION_MODES.INTERACTIVE },
    });
    const lifecycle: string[] = [];
    const envFilePath = path.join(
      os.tmpdir(),
      `ctrlyoke-sent-hook-env-${Date.now()}.json`
    );
    fs.writeFileSync(envFilePath, "{}");
    const integration = createTestIntegration({
      startExecutionSidecar: () => {
        lifecycle.push("start");
        return {
          stop: () => lifecycle.push("stop"),
        };
      },
    });
    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: createResolvedProperties(),
      resolvedSessionId: "session-existing",
    });
    (integration as any).deferredHookEnvironmentFilePaths.add(envFilePath);
    (integration as any).shouldReuseRunningTerminal = () => true;
    (integration as any).executionRunner.executeInRunningTerminal =
      async () => {
        lifecycle.push("execute");
        return { sent: true, success: true };
      };

    assert.strictEqual(
      await integration.sendPrompt({ prompt: "continue" }),
      true
    );
    assert.deepStrictEqual(lifecycle, ["start", "execute", "stop"]);
    assert.ok(fs.existsSync(envFilePath));
    integration.dispose();
    await integration.waitForProcessShutdown();
    assert.ok(!fs.existsSync(envFilePath));
  });

  test("cleans the prior hook env file when the next step plans hooks", async () => {
    const integration = createTestIntegration();
    const envFilePath = path.join(
      os.tmpdir(),
      `ctrlyoke-next-hook-env-${Date.now()}.json`
    );
    fs.writeFileSync(envFilePath, "{}");
    (integration as any).deferredHookEnvironmentFilePaths.add(envFilePath);
    try {
      await sendInteractiveWithLivePty(
        integration,
        createResolvedProperties({ hooks: [] }),
        undefined,
        []
      );
      assert.ok(!fs.existsSync(envFilePath));
    } finally {
      integration.dispose();
      await integration.waitForProcessShutdown();
      fs.rmSync(envFilePath, { force: true });
    }
  });

  test("should skip terminal reuse for a headless session", async () => {
    configService.setCliOverlay({
      defaults: { executionMode: EXECUTION_MODES.INTERACTIVE },
    });
    const integration = createTestIntegration();
    let shouldReuseRunningTerminalCalled = false;
    let headlessCalled = false;

    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: { executionMode: EXECUTION_MODES.HEADLESS },
      resolvedSessionId: undefined,
    });
    (integration as any).shouldReuseRunningTerminal = () => {
      shouldReuseRunningTerminalCalled = true;
      return true;
    };
    (integration as any).executionRunner.executeHeadless = async () => {
      headlessCalled = true;
      return true;
    };

    const success = await integration.sendPrompt({ prompt: "headless" });

    assert.strictEqual(success, true);
    assert.strictEqual(headlessCalled, true);
    assert.strictEqual(shouldReuseRunningTerminalCalled, false);
  });

  test("should use the global execution mode when no session properties exist", () => {
    const integration = createTestIntegration();

    assert.strictEqual(
      integration.configuredExecutionMode(),
      EXECUTION_MODES.HEADLESS
    );

    configService.setCliOverlay({
      defaults: { executionMode: EXECUTION_MODES.INTERACTIVE },
    });
    assert.strictEqual(
      integration.configuredExecutionMode(),
      EXECUTION_MODES.INTERACTIVE
    );
  });

  test("passes every workspace root to CLI providers", async () => {
    const primaryRoot = path.join(os.tmpdir(), "ctrlyoke-primary-root");
    const secondaryRoot = path.join(os.tmpdir(), "ctrlyoke-secondary-root");
    let receivedWorkspaceRoots: readonly string[] | undefined;

    class MultiRootPlatform extends MockVsCodePlatform {
      override getWorkspaceRoot(): string {
        return primaryRoot;
      }

      override getWorkspaceRoots(): string[] {
        return [primaryRoot, secondaryRoot];
      }
    }

    const integration = new CliIntegration(
      createProvider({
        buildCliArgs: async (
          _prompt,
          _isInteractive,
          _extensionPath,
          _workspaceRoot,
          _sessionId,
          _workflowContext,
          workspaceRoots
        ) => {
          receivedWorkspaceRoots = workspaceRoots;
          return ["--base"];
        },
      }),
      new MultiRootPlatform(),
      false
    );
    (integration as any).executionRunner.executeHeadless = async () => true;

    const success = await integration.sendPrompt({ prompt: "say hi" });

    assert.strictEqual(success, true);
    assert.deepStrictEqual(receivedWorkspaceRoots, [
      primaryRoot,
      secondaryRoot,
    ]);
  });

  test("routes execution calls through execution roots while preserving state root access", async () => {
    const stateRoot = path.join(os.tmpdir(), "ctrlyoke-state-root");
    const executionRoot = path.join(os.tmpdir(), "ctrlyoke-execution-root");
    const executionWorkspace: ExecutionWorkspace = {
      stateRoot,
      executionRoot,
      workspaceRoots: [executionRoot],
      namedWorkspaceRoots: [{ name: "root", fsPath: executionRoot }],
      approvedExternalRoots: [],
    };
    let receivedRoot: string | undefined;
    let receivedRoots: readonly string[] | undefined;

    const integration = new CliIntegration(
      createProvider({
        buildCliArgs: async (
          _prompt,
          _isInteractive,
          _extensionPath,
          workspaceRoot,
          _sessionId,
          _workflowContext,
          workspaceRoots
        ) => {
          receivedRoot = workspaceRoot;
          receivedRoots = workspaceRoots;
          return ["--base"];
        },
      }),
      new MockVsCodePlatform(),
      false,
      undefined,
      undefined,
      executionWorkspace
    );
    (integration as any).executionRunner.executeHeadless = async () => true;

    assert.strictEqual(integration.getStateRoot(), stateRoot);
    assert.strictEqual(integration.getExecutionRoot(), executionRoot);
    assert.strictEqual(
      await integration.sendPrompt({ prompt: "route this" }),
      true
    );
    assert.strictEqual(receivedRoot, executionRoot);
    assert.deepStrictEqual(receivedRoots, [executionRoot]);
  });

  test("should keep categorized CLI wrapper prompts on one line", () => {
    const integration = createTestIntegration();

    const formatted = integration.formatRefs(
      [],
      [],
      ["@src/ui/webview-react/components/output/CliOutput.tsx"],
      [],
      [],
      ["@.ctrlyoke/temp/example.prompt.md"]
    );

    assert.strictEqual(
      formatted,
      "using these file references @src/ui/webview-react/components/output/CliOutput.tsx, follow the instructions in @.ctrlyoke/temp/example.prompt.md "
    );
    assert.strictEqual(/[\r\n]/u.test(formatted), false);
  });

  test("quotes categorized workspace references containing an exclamation mark", () => {
    const integration = createTestIntegration();

    const formatted = integration.formatRefs(
      [],
      [],
      ["@/workspace!/src/file.ts"],
      [],
      [],
      ["@.ctrlyoke/temp/prompt.md"]
    );

    assert.strictEqual(
      formatted,
      'using these file references @"/workspace!/src/file.ts", follow the instructions in @.ctrlyoke/temp/prompt.md '
    );

    const alreadyQuoted = integration.formatRefs(
      [],
      [],
      ['@"/workspace root!/src/file.ts"'],
      [],
      [],
      ["@.ctrlyoke/temp/prompt.md"]
    );
    assert.ok(alreadyQuoted.includes('@"/workspace root!/src/file.ts"'));
    assert.ok(!alreadyQuoted.includes('!"'));
  });

  test("delegates harness-specific terminal reuse checks to its provider", () => {
    const integration = new TestCliIntegration(
      new OpenCodeHarnessAdapter(),
      new MockVsCodePlatform(),
      false
    );

    assert.strictEqual(
      integration.canSendPromptToRunningTerminal("thank you!"),
      false
    );
    assert.strictEqual(
      integration.canSendPromptToRunningTerminal("thank you"),
      true
    );
  });

  test("places available secrets after agents and before skills", () => {
    const integration = createTestIntegration();

    const formatted = integration.formatRefs(
      ["@agent.md"],
      ["@skills.md"],
      ["@src/file.ts"],
      [],
      ["@excerpt.md"],
      ["@prompt.md"],
      ["@secrets.md"]
    );

    assert.strictEqual(
      formatted,
      "Following these agent instructions @agent.md, using these secrets @secrets.md, using these available skills @skills.md, using these file references @src/file.ts, and these attachment excerpts @excerpt.md, follow the instructions in @prompt.md "
    );
  });

  test("keeps excerpt prefix as using when it is the first optional clause", () => {
    const integration = createTestIntegration();

    assert.strictEqual(
      integration.formatRefs([], [], [], [], ["@excerpt.md"], ["@prompt.md"]),
      "using these attachment excerpts @excerpt.md, follow the instructions in @prompt.md "
    );
  });

  test("should reuse resolved session IDs when the runner does not extract a new one", async () => {
    const integration = createHeadlessIntegration();
    const prompt: PromptStep = { prompt: "say hi" };

    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: undefined,
      resolvedSessionId: "session-existing",
    });

    (integration as any).executionRunner.executeHeadless = async (session: {
      promptArgument: string;
      recordCommandPrepared(info: {
        promptArgument: string;
        cliCommand: string;
      }): void;
      recordHeadlessResponse(response: {
        success: boolean;
        parsedOutput: UniversalCliOutput;
        cliResult: {
          success: boolean;
          response: string;
          statistics: string;
        };
      }): void;
    }) => {
      session.recordCommandPrepared({
        promptArgument: session.promptArgument,
        cliCommand: `test --prompt ${session.promptArgument}`,
      });
      session.recordHeadlessResponse({
        success: true,
        parsedOutput: {
          events: [],
          metadata: {},
        },
        cliResult: {
          success: true,
          response: "headless response",
          statistics: "",
        },
      });

      return true;
    };

    const success = await integration.sendPrompt(prompt);

    assert.strictEqual(success, true);
    assert.strictEqual(
      integration.getLastParsedOutput()?.metadata.sessionId,
      "session-existing"
    );
  });

  test("should retire a retained interactive PTY before headless resume of the same session", async () => {
    const integration = createHeadlessIntegration();
    const prompt: PromptStep = { prompt: "continue" };
    let retiredReason: string | undefined;
    let clearedInteractiveContext = false;
    let headlessCalled = false;

    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: { resumeSession: true },
      resolvedSessionId: "session-existing",
    });

    (integration as any).executionRunner.getLastInteractiveContext = () => ({
      logPath: "session.log",
      sessionId: "session-existing",
      spawnedWithSessionId: "session-existing",
    });
    (integration as any).executionRunner.clearInteractiveContext = () => {
      clearedInteractiveContext = true;
    };
    (integration as any).transportCoordinator.terminateCurrentPtySession = (
      reason: string
    ) => {
      retiredReason = reason;
      return "pty-existing";
    };
    (integration as any).executionRunner.executeHeadless = async (session: {
      recordHeadlessResponse(response: {
        success: boolean;
        parsedOutput: UniversalCliOutput;
        cliResult: {
          success: boolean;
          response: string;
          statistics: string;
        };
      }): void;
    }) => {
      headlessCalled = true;
      session.recordHeadlessResponse({
        success: true,
        parsedOutput: {
          events: [],
          metadata: {},
        },
        cliResult: {
          success: true,
          response: "headless response",
          statistics: "",
        },
      });
      return true;
    };

    const success = await integration.sendPrompt(prompt);

    assert.strictEqual(success, true);
    assert.strictEqual(headlessCalled, true);
    assert.strictEqual(clearedInteractiveContext, true);
    assert.match(retiredReason ?? "", /headless resume of AI session/u);
  });

  async function sendInteractiveWithLivePty(
    integration: CliIntegration,
    resolvedProperties: ResolvedProperties,
    resolvedSessionId: string | undefined,
    lifecycle: string[],
    options: {
      /** False models the fresh integration a spawn-identity change allocates. */
      hasLivePtySession?: boolean;
      workflowContext?: unknown;
    } = {}
  ): Promise<boolean> {
    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties,
      resolvedSessionId,
    });
    (integration as any).initializeExecutionSession = async () => {};
    (integration as any).resumeSessionActivityWatcher = () => {};
    (integration as any).shouldReuseRunningTerminal = () => false;
    (integration as any).transportCoordinator.hasLivePtySession = () =>
      options.hasLivePtySession ?? true;
    (integration as any).executionPlanBuilder.plan = async () => ({
      resolvedCommand: undefined,
      args: [],
      cliArgs: [],
      mutations: [],
      providerPreparation: { cliArgs: [], mutations: [], diagnostics: [] },
      permissionApplication: { diagnostics: [] },
      mcpApplication: { cliArgs: [], mutations: [], diagnostics: [] },
      effectiveToolPermissions: undefined,
      diagnostics: [],
      homeWorkspaceDiagnostics: [],
      tempFilePaths: [],
    });
    (integration as any).executionPlanBuilder.apply = async () => {};
    (integration as any).executionRunner.executeInteractive = async () => {
      lifecycle.push("spawn");
      return true;
    };
    return integration.sendPrompt(
      { prompt: "continue" },
      true,
      options.workflowContext as any
    );
  }

  // Sibling terminals come from WorkflowInstance handing an incompatible prompt
  // its own integration (see "selects same-harness integrations by spawn
  // identity"), so a retained PTY never reaches this coordinator at all. Once a
  // live PTY *is* on this coordinator it must always be retired, whatever the
  // replacement resumes: the coordinator tracks one `currentPtySession` and
  // overwrites it on spawn, so skipping the kill strands the process.
  test("retires a live PTY whose session the replacement does not resume", async () => {
    const integration = createTestIntegration();
    const lifecycle: string[] = [];
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      createRunningTerminalContext(
        createResolvedProperties({ model: "old-model" })
      );
    (integration as any).transportCoordinator.terminateCurrentPtySession =
      async () => {
        lifecycle.push("kill");
        return "pty-existing";
      };

    try {
      assert.strictEqual(
        await sendInteractiveWithLivePty(
          integration,
          createResolvedProperties({ model: "new-model" }),
          "session-unrelated",
          lifecycle
        ),
        true
      );
      assert.deepStrictEqual(lifecycle, ["kill", "spawn"]);
    } finally {
      integration.dispose();
    }
  });

  test("awaits same-session PTY exit before spawning its replacement", async () => {
    const integration = createTestIntegration();
    const lifecycle: string[] = [];
    let releaseExit!: () => void;
    const exitComplete = new Promise<void>((resolve) => {
      releaseExit = resolve;
    });
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      createRunningTerminalContext(createResolvedProperties());
    (integration as any).transportCoordinator.terminateCurrentPtySession =
      async () => {
        lifecycle.push("kill");
        await exitComplete;
        lifecycle.push("exit");
        return "pty-existing";
      };

    try {
      const send = sendInteractiveWithLivePty(
        integration,
        createResolvedProperties(),
        "session-existing",
        lifecycle
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepStrictEqual(lifecycle, ["kill"]);
      releaseExit();
      assert.strictEqual(await send, true);
      assert.deepStrictEqual(lifecycle, ["kill", "exit", "spawn"]);
    } finally {
      integration.dispose();
    }
  });

  // The replacement continues the retired PTY's conversation, so leaving its
  // tab behind would show one session in two terminals; an unrelated
  // replacement keeps the old tab so its transcript stays reviewable.
  test("drops the retired PTY's tab only when the replacement resumes its session", async () => {
    for (const [resolvedSessionId, expected] of [
      ["session-existing", true],
      ["session-unrelated", false],
    ] as const) {
      const integration = createTestIntegration();
      const removeTerminalTab: (boolean | undefined)[] = [];
      (integration as any).executionRunner.getLastInteractiveContext = () =>
        createRunningTerminalContext(createResolvedProperties());
      (integration as any).transportCoordinator.terminateCurrentPtySession =
        async (_reason: string, options?: TerminatePtySessionOptions) => {
          removeTerminalTab.push(options?.removeTerminalTab);
          return "pty-existing";
        };

      try {
        await sendInteractiveWithLivePty(
          integration,
          createResolvedProperties(),
          resolvedSessionId,
          []
        );
        assert.deepStrictEqual(
          removeTerminalTab,
          [expected],
          `resuming ${resolvedSessionId}`
        );
      } finally {
        integration.dispose();
      }
    }
  });

  // A `resumeSession: false` prompt is given a fresh integration upstream (see
  // "always creates a fresh integration when resumeSession is false"), so in
  // production its coordinator has no live PTY and nothing is killed. If one is
  // live here anyway, it still belongs to this coordinator and must be retired.
  test("retires a live PTY on its own coordinator for a fresh-session replacement", async () => {
    const integration = createTestIntegration();
    const lifecycle: string[] = [];
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      createRunningTerminalContext(createResolvedProperties());
    (integration as any).transportCoordinator.terminateCurrentPtySession =
      async () => {
        lifecycle.push("kill");
        return "pty-existing";
      };

    try {
      assert.strictEqual(
        await sendInteractiveWithLivePty(
          integration,
          createResolvedProperties({ resumeSession: false }),
          "session-existing",
          lifecycle
        ),
        true
      );
      assert.deepStrictEqual(lifecycle, ["kill", "spawn"]);
    } finally {
      integration.dispose();
    }
  });

  // The headless path is where the session-id predicate is correct: the new
  // process is a separate owner, so the interactive PTY survives unless the
  // resume would take over the session it already owns.
  test("leaves the interactive PTY alone when a headless step resumes another session", async () => {
    const integration = createTestIntegration();
    let killed = false;
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      createRunningTerminalContext(createResolvedProperties());
    (integration as any).transportCoordinator.terminateCurrentPtySession =
      async () => {
        killed = true;
        return "pty-existing";
      };

    try {
      await (integration as any).retireInteractivePtyBeforeHeadlessResume({
        resolvedSessionId: "session-unrelated",
        resolvedProperties: createResolvedProperties(),
      });
      assert.strictEqual(killed, false);

      await (integration as any).retireInteractivePtyBeforeHeadlessResume({
        resolvedSessionId: "session-existing",
        resolvedProperties: createResolvedProperties(),
      });
      assert.strictEqual(killed, true);
    } finally {
      integration.dispose();
    }
  });

  // The cross-integration case: a step that changes a spawn-time property but
  // still resumes the previous step's session is handed a *fresh* integration,
  // whose own coordinator has no PTY to retire — so the sibling holding that
  // session must be retired through the workflow before this one spawns.
  test("retires a sibling terminal holding the session it is about to resume", async () => {
    const integration = createTestIntegration();
    const lifecycle: string[] = [];
    const requestedSessions: string[] = [];
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      undefined;
    (integration as any).transportCoordinator.terminateCurrentPtySession =
      async () => {
        lifecycle.push("kill");
        return "pty-existing";
      };

    try {
      assert.strictEqual(
        await sendInteractiveWithLivePty(
          integration,
          createResolvedProperties({ model: "new-model" }),
          "session-existing",
          lifecycle,
          {
            hasLivePtySession: false,
            workflowContext: {
              promptIndex: 0,
              allPrompts: [],
              releaseConflictingAiSession: async (
                aiSessionId: string,
                requester: unknown
              ) => {
                assert.strictEqual(requester, integration);
                requestedSessions.push(aiSessionId);
                lifecycle.push("release-sibling");
              },
            },
          }
        ),
        true
      );
      assert.deepStrictEqual(requestedSessions, ["session-existing"]);
      assert.deepStrictEqual(lifecycle, ["release-sibling", "spawn"]);
    } finally {
      integration.dispose();
    }
  });

  test("does not retire a sibling terminal for a fresh-session prompt", async () => {
    const integration = createTestIntegration();
    const lifecycle: string[] = [];
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      undefined;

    try {
      assert.strictEqual(
        await sendInteractiveWithLivePty(
          integration,
          createResolvedProperties({ resumeSession: false }),
          "session-existing",
          lifecycle,
          {
            hasLivePtySession: false,
            workflowContext: {
              promptIndex: 0,
              allPrompts: [],
              releaseConflictingAiSession: async () => {
                lifecycle.push("release-sibling");
              },
            },
          }
        ),
        true
      );
      assert.deepStrictEqual(lifecycle, ["spawn"]);
    } finally {
      integration.dispose();
    }
  });

  test("reports and releases only the AI session its own live PTY owns", async () => {
    const integration = createTestIntegration();
    let terminatedReason: string | undefined;
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      createRunningTerminalContext(createResolvedProperties());
    (integration as any).transportCoordinator.hasLivePtySession = () => true;
    (integration as any).transportCoordinator.terminateCurrentPtySession =
      async (reason: string) => {
        terminatedReason = reason;
        return "pty-existing";
      };

    try {
      assert.strictEqual(
        integration.ownsLiveAiSession("session-unrelated"),
        false
      );
      assert.strictEqual(
        await integration.releaseLiveAiSession("session-unrelated"),
        undefined
      );
      assert.strictEqual(terminatedReason, undefined);

      assert.strictEqual(
        integration.ownsLiveAiSession("session-existing"),
        true
      );
      assert.strictEqual(
        await integration.releaseLiveAiSession("session-existing"),
        "pty-existing"
      );
      assert.match(terminatedReason ?? "", /takeover of AI session/u);
    } finally {
      integration.dispose();
    }
  });

  // A dead PTY cannot conflict with anything: the interactive context outlives
  // the process, so ownership has to be gated on the coordinator too.
  test("does not claim an AI session once its PTY is gone", () => {
    const integration = createTestIntegration();
    (integration as any).executionRunner.getLastInteractiveContext = () =>
      createRunningTerminalContext(createResolvedProperties());
    (integration as any).transportCoordinator.hasLivePtySession = () => false;

    try {
      assert.strictEqual(
        integration.ownsLiveAiSession("session-existing"),
        false
      );
    } finally {
      integration.dispose();
    }
  });

  test("should persist cancelled prompt runtime when a sendPrompt attempt is cancelled", async () => {
    const integration = createHeadlessIntegration();
    const prompt: PromptStep = { prompt: "say hi" };
    let updateWorkingFileCalls = 0;

    (integration as any).sessionResolverAdapter.resolve = () => ({
      resolvedProperties: undefined,
      resolvedSessionId: "session-existing",
    });

    (integration as any).executionRunner.executeHeadless = async () => {
      (integration as any).isCancelling = true;
      return false;
    };

    const success = await integration.sendPrompt(prompt, true, {
      promptIndex: 0,
      allPrompts: [prompt],
      workingFilePersistence: {
        updateWorkingFile: async () => {
          updateWorkingFileCalls += 1;
        },
      },
    } as any);

    assert.strictEqual(success, false);
    assert.strictEqual(updateWorkingFileCalls, 1);
    assert.ok(prompt._runtime?.startedAt);
    assert.strictEqual(prompt._runtime?.sessionId, "session-existing");
  });

  test("does not pass a finalStep response callback during prompt preparation", async () => {
    const integration = createHeadlessIntegration();
    const prompt: PromptStep = { prompt: "say hi" };
    let promptPreparationArguments: any[] = [];

    (integration as any).promptPreparer.preparePrompt = async (
      ...args: any[]
    ) => {
      promptPreparationArguments = args;
      const promptStep = args[0] as PromptStep;
      return {
        promptWithInstruction: promptStep.prompt,
        tempFilePaths: [],
        diagnostics: [],
      };
    };

    (integration as any).executionRunner.executeHeadless = async (session: {
      recordHeadlessResponse(response: {
        success: boolean;
        parsedOutput: UniversalCliOutput;
        cliResult: {
          success: boolean;
          response: string;
          statistics: string;
        };
      }): void;
    }) => {
      session.recordHeadlessResponse({
        success: true,
        parsedOutput: {
          events: [],
          metadata: {},
        },
        cliResult: {
          success: true,
          response: "headless response",
          statistics: "",
        },
      });

      return true;
    };

    const success = await integration.sendPrompt(prompt, true, {
      promptIndex: 0,
      allPrompts: [prompt],
    } as any);

    assert.strictEqual(success, true);
    assert.strictEqual(promptPreparationArguments.length, 5);
    assert.strictEqual(promptPreparationArguments[4], false);
  });

  test("headless steering uses inline prompt preparation and the active channel", async () => {
    const integration = createHeadlessIntegration();
    const prompt: PromptStep = { prompt: "initial prompt" };
    const controlSessionId = "headless-control-session";
    const workflowContext = {
      promptIndex: 0,
      allPrompts: [prompt],
    };
    const properties = createResolvedProperties({
      executionMode: EXECUTION_MODES.HEADLESS,
    });
    (integration as any).activeSession = (
      integration as any
    ).createExecutionSession(prompt, workflowContext, properties, undefined);
    (integration as any).transportCoordinator.getHeadlessControlSessionId =
      () => controlSessionId;

    let preparedArguments: unknown[] = [];
    (integration as any).promptPreparer.preparePrompt = async (
      ...args: unknown[]
    ) => {
      preparedArguments = args;
      return {
        promptWithInstruction:
          (args[5] as { omitHeadlessExecutionNote?: boolean } | undefined)
            ?.omitHeadlessExecutionNote === true
            ? String((args[0] as PromptStep).prompt)
            : `${String((args[0] as PromptStep).prompt)} ${HEADLESS_EXECUTION_NOTE}`,
        tempFilePaths: [],
        diagnostics: [],
      };
    };

    let sent: { sessionId: string; text: string } | undefined;
    let receiptText: string | undefined;
    (integration as any).transportCoordinator.sendHeadlessUserMessage = async (
      sessionId: string,
      text: string
    ) => {
      sent = { sessionId, text };
      receiptText = text;
      return true;
    };

    try {
      assert.strictEqual(
        await integration.sendSteerMessage(
          "multi-line\nsteer",
          controlSessionId
        ),
        true
      );
      assert.deepStrictEqual(preparedArguments[0], {
        prompt: "multi-line\nsteer",
      });
      assert.strictEqual(preparedArguments[4], false);
      assert.deepStrictEqual(preparedArguments[5], {
        omitHeadlessExecutionNote: true,
      });
      assert.deepStrictEqual(sent, {
        sessionId: controlSessionId,
        text: "multi-line\nsteer",
      });
      assert.ok(!sent.text.includes(HEADLESS_EXECUTION_NOTE));
      assert.ok(receiptText);
      assert.ok(!receiptText.includes(HEADLESS_EXECUTION_NOTE));
    } finally {
      integration.dispose();
    }
  });

  test("headless turn interruption delegates to the active control channel", async () => {
    const integration = createHeadlessIntegration();
    const controlSessionId = "headless-control-session";
    (integration as any).transportCoordinator.getHeadlessControlSessionId =
      () => controlSessionId;

    let interruptedSessionId: string | undefined;
    (integration as any).transportCoordinator.interruptHeadlessTurn = async (
      sessionId: string
    ) => {
      interruptedSessionId = sessionId;
      return true;
    };

    try {
      assert.strictEqual(
        await integration.interruptHeadlessTurn(controlSessionId),
        true
      );
      assert.strictEqual(interruptedSessionId, controlSessionId);
      assert.strictEqual(await integration.interruptHeadlessTurn(), false);
    } finally {
      integration.dispose();
    }
  });

  test("should return false and expose the failure reason when execution throws", async () => {
    const integration = createHeadlessIntegration();

    (integration as any).executionRunner.executeHeadless = async (session: {
      promptArgument: string;
      recordCommandPrepared(info: {
        promptArgument: string;
        cliCommand: string;
      }): void;
    }) => {
      session.recordCommandPrepared({
        promptArgument: session.promptArgument,
        cliCommand: `test --prompt ${session.promptArgument}`,
      });
      throw new Error("runner exploded");
    };

    const success = await integration.sendPrompt({ prompt: "say hi" });

    assert.strictEqual(success, false);
    assert.strictEqual(integration.getLastFailureReason(), "runner exploded");
    assert.strictEqual(integration.getLastCliCommand(), "test --prompt say hi");
  });

  test("should clean up workflow artifacts and delegate workspace cleanup", async () => {
    const workspaceRoot = makeTempDir("ctrlyoke-cli-integration-");
    const mcpConfigPath = path.join(workspaceRoot, "mcp-config.json");
    const extraPath = path.join(workspaceRoot, "extra-artifact.json");
    let cleanupArgs:
      | { workspaceRoot: string; workingFilePath: string | undefined }
      | undefined;

    await fs.promises.writeFile(mcpConfigPath, "{}", "utf8");
    await fs.promises.writeFile(extraPath, "{}", "utf8");

    try {
      const integration = createHeadlessIntegration({
        getMcpConfigFilePath: () => mcpConfigPath,
        getAdditionalCleanupFilePaths: () => [extraPath],
        cleanupWorkspaceArtifacts: async (
          actualWorkspaceRoot: string,
          workingFilePath?: string
        ) => {
          cleanupArgs = {
            workspaceRoot: actualWorkspaceRoot,
            workingFilePath,
          };
        },
      });

      await integration.cleanupWorkflowArtifacts(
        "workflow.ctrlyoke.json",
        workspaceRoot
      );

      assert.strictEqual(fs.existsSync(mcpConfigPath), false);
      assert.strictEqual(fs.existsSync(extraPath), false);
      assert.deepStrictEqual(cleanupArgs, {
        workspaceRoot,
        workingFilePath: "workflow.ctrlyoke.json",
      });
    } finally {
      removeTempDir(workspaceRoot);
    }
  });

  suite("live-process artifacts", () => {
    async function waitForDeletion(filePath: string): Promise<void> {
      for (let i = 0; i < 100 && fs.existsSync(filePath); i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    function createLiveProcessIntegration(
      livePath: string,
      otherPath: string
    ): CliIntegration {
      const integration = createHeadlessIntegration({
        getAdditionalCleanupFilePaths: () => [livePath, otherPath],
        getLiveProcessFilePaths: () => [livePath],
      });
      (integration as any).transportCoordinator.hasLivePtySession = () => true;
      return integration;
    }

    test("keeps a file the live PTY still writes until the PTY exits", async () => {
      const workspaceRoot = makeTempDir("ctrlyoke-cli-integration-");
      const livePath = path.join(workspaceRoot, "otel.jsonl");
      const otherPath = path.join(workspaceRoot, "hook.json");
      await fs.promises.writeFile(livePath, "", "utf8");
      await fs.promises.writeFile(otherPath, "{}", "utf8");

      try {
        const integration = createLiveProcessIntegration(livePath, otherPath);

        await integration.cleanupWorkflowArtifacts(undefined, workspaceRoot);
        assert.strictEqual(fs.existsSync(otherPath), false);
        assert.strictEqual(fs.existsSync(livePath), true);

        (integration as any).handlePtyExit(
          { id: "pty-1", reconnectBuffer: "" },
          0
        );
        await waitForDeletion(livePath);
        assert.strictEqual(fs.existsSync(livePath), false);
      } finally {
        removeTempDir(workspaceRoot);
      }
    });

    test("strict cleanup deletes live-process files without deferring", async () => {
      const workspaceRoot = makeTempDir("ctrlyoke-cli-integration-");
      const livePath = path.join(workspaceRoot, "otel.jsonl");
      const otherPath = path.join(workspaceRoot, "hook.json");
      await fs.promises.writeFile(livePath, "", "utf8");
      await fs.promises.writeFile(otherPath, "{}", "utf8");

      try {
        const integration = createLiveProcessIntegration(livePath, otherPath);

        // A deferral from an earlier non-strict cleanup is flushed too.
        await integration.cleanupWorkflowArtifacts(undefined, workspaceRoot);
        const result = await integration.cleanupWorkflowArtifactsStrict(
          undefined,
          workspaceRoot
        );

        assert.deepStrictEqual(result.failures, []);
        assert.strictEqual(fs.existsSync(livePath), false);
      } finally {
        removeTempDir(workspaceRoot);
      }
    });
  });

  suite("effective absolute file references", () => {
    class MockMultiRootPlatform extends MockVsCodePlatform {
      override getWorkspaceRoots(): string[] {
        return [process.cwd(), path.resolve(process.cwd(), "..")];
      }
      override getNamedWorkspaceRoots() {
        return [
          { name: "root", fsPath: process.cwd() },
          { name: "other", fsPath: path.resolve(process.cwd(), "..") },
        ];
      }
    }

    function integrationWithPlatform(
      platform: PlatformAdapter,
      overrides?: Partial<IHarnessAdapter>
    ): CliIntegration {
      return new CliIntegration(createProvider(overrides), platform, false);
    }

    setup(() => {
      configService.setCliOverlay({});
    });

    teardown(() => {
      configService.setCliOverlay({});
    });

    test("single-root, setting off: renders relative", () => {
      configService.setCliOverlay({
        ui: { useAbsolutePathReferences: false },
      });
      const integration = integrationWithPlatform(new MockVsCodePlatform());
      const absolutePath = path.join(process.cwd(), "src", "a.ts");

      const result = (integration as any).formatDirectFileRef(absolutePath);

      assert.strictEqual(result, `@${path.join("src", "a.ts")}`);
    });

    test("default provider keeps quoted at references for paths with spaces", () => {
      const integration = integrationWithPlatform(new MockVsCodePlatform());
      const absolutePath = path.join(process.cwd(), "src", "Design Notes.ts");

      const result = (integration as any).formatDirectFileRef(absolutePath);

      assert.strictEqual(result, `@"${path.join("src", "Design Notes.ts")}"`);
    });

    test("single-root, setting on: renders absolute", () => {
      configService.setCliOverlay({
        ui: { useAbsolutePathReferences: true },
      });
      const integration = integrationWithPlatform(new MockVsCodePlatform());
      const absolutePath = path.join(process.cwd(), "src", "a.ts");

      const result = (integration as any).formatDirectFileRef(absolutePath);

      assert.strictEqual(result, `@${absolutePath}`);
    });

    test("multi-root forces absolute even with setting off", () => {
      configService.setCliOverlay({
        ui: { useAbsolutePathReferences: false },
      });
      const integration = integrationWithPlatform(new MockMultiRootPlatform());
      const absolutePath = path.join(process.cwd(), "src", "a.ts");

      const result = (integration as any).formatDirectFileRef(absolutePath);

      assert.strictEqual(result, `@${absolutePath}`);
    });

    test("a harness that requires absolute references gets them with the setting off", () => {
      configService.setCliOverlay({
        ui: { useAbsolutePathReferences: false },
      });
      const integration = integrationWithPlatform(new MockVsCodePlatform(), {
        requiresAbsoluteFileReferences: true,
      });
      const absolutePath = path.join(
        process.cwd(),
        ".ctrlyoke",
        "temp",
        "x.md"
      );
      const mockTempMgr = {
        getRelativePath: (p: string) => path.relative(process.cwd(), p),
      };

      assert.strictEqual(
        (integration as any).formatTempFileRef(mockTempMgr, absolutePath),
        `@${absolutePath}`
      );
      assert.strictEqual(
        (integration as any).formatDirectFileRef(absolutePath),
        `@${absolutePath}`
      );
    });

    test("formatTempFileRef agrees with the same effective-absolute decision", () => {
      configService.setCliOverlay({
        ui: { useAbsolutePathReferences: true },
      });
      const integration = integrationWithPlatform(new MockVsCodePlatform());
      const absolutePath = path.join(
        process.cwd(),
        ".ctrlyoke",
        "temp",
        "x.md"
      );
      const mockTempMgr = {
        getRelativePath: (p: string) => path.relative(process.cwd(), p),
      };

      const result = (integration as any).formatTempFileRef(
        mockTempMgr,
        absolutePath
      );

      assert.strictEqual(result, `@${absolutePath}`);
    });
  });

  suite("buildPromptSections inline reference sanitization", () => {
    class MockDualRootPlatform extends MockVsCodePlatform {
      constructor(
        private readonly primary: string,
        private readonly secondary: string
      ) {
        super();
      }
      override getWorkspaceRoot(): string {
        return this.primary;
      }
      override getWorkspaceRoots(): string[] {
        return [this.primary, this.secondary];
      }
      override getNamedWorkspaceRoots() {
        return [
          { name: "root1", fsPath: this.primary },
          { name: "root2", fsPath: this.secondary },
        ];
      }
    }

    class MockSingleRootPlatform extends MockVsCodePlatform {
      constructor(private readonly root: string) {
        super();
      }
      override getWorkspaceRoot(): string {
        return this.root;
      }
      override getWorkspaceRoots(): string[] {
        return [this.root];
      }
      override getNamedWorkspaceRoots() {
        return [{ name: "root", fsPath: this.root }];
      }
    }

    let tempDirs: string[];

    setup(() => {
      tempDirs = [];
      configService.setCliOverlay({});
    });

    teardown(() => {
      configService.setCliOverlay({});
      for (const dir of tempDirs) {
        removeTempDir(dir);
      }
    });

    function mkTempDir(prefix: string): string {
      const dir = makeTempDir(prefix);
      tempDirs.push(dir);
      return dir;
    }

    test("rewrites a folder-prefixed @ref to its absolute path so the simple-prompt fast path sends a resolvable reference", async () => {
      const root = mkTempDir("cy-cli-");
      const secondRoot = mkTempDir("cy-cli-second-");
      const secondFile = path.join(secondRoot, "b.ts");
      fs.writeFileSync(secondFile, "export const b = true;\n");

      const integration = new TestCliIntegration(
        createProvider(),
        new MockDualRootPlatform(root, secondRoot),
        false
      );

      const sections = await (integration as any).buildPromptSections({
        prompt: "Please fix @root2/b.ts before merging.",
      } as PromptStep);

      assert.strictEqual(
        sections.userPromptText,
        `Please fix @${secondFile} before merging.`
      );
    });

    test("rewrites a folder-prefixed #sym: ref to its absolute path", async () => {
      const root = mkTempDir("cy-cli-");
      const secondRoot = mkTempDir("cy-cli-second-");
      const secondFile = path.join(secondRoot, "b.ts");
      fs.writeFileSync(secondFile, "export function foo() {}\n");

      const integration = new TestCliIntegration(
        createProvider(),
        new MockDualRootPlatform(root, secondRoot),
        false
      );

      const sections = await (integration as any).buildPromptSections({
        prompt: "When #sym:root2/b.ts:foo:1-1 runs, log the result.",
      } as PromptStep);

      // Absolute paths carry the drive colon, which is also the #sym: field
      // separator, so the rewritten path must be quoted to stay parseable.
      assert.strictEqual(
        sections.userPromptText,
        `When #sym:${quoteReferenceField(secondFile)}:foo:1-1 runs, log the result.`
      );
    });

    test("attaches the skills an agent declares, merged with the step's own", async () => {
      const root = mkTempDir("cy-cli-agent-skills-");
      const agentDir = path.join(root, ".ctrlyoke", "agents");
      fs.mkdirSync(agentDir, { recursive: true });
      fs.writeFileSync(
        path.join(agentDir, "skilled.agent.md"),
        "---\nname: Skilled\nskills: [declared-skill, step-skill]\n---\nAgent body"
      );
      for (const skill of ["declared-skill", "step-skill"]) {
        const skillDir = path.join(root, ".ctrlyoke", "skills", skill);
        fs.mkdirSync(skillDir, { recursive: true });
        fs.writeFileSync(
          path.join(skillDir, "SKILL.md"),
          `---\nname: ${skill}\ndescription: The ${skill}.\n---\nBody`
        );
      }

      const integration = new TestCliIntegration(
        createProvider(),
        new MockSingleRootPlatform(root),
        false
      );

      const withEffectiveSkills = await (
        integration as any
      ).buildPromptSections({ prompt: "Do it." } as PromptStep, "skilled", [
        "declared-skill",
        "step-skill",
      ]);
      assert.strictEqual(
        withEffectiveSkills.skillContent.match(/## Skill: step-skill/g)?.length,
        1,
        "a skill both the step and the agent name is attached once"
      );
      assert.ok(
        withEffectiveSkills.skillContent.includes("## Skill: declared-skill")
      );

      const agentOnly = await (integration as any).buildPromptSections(
        { prompt: "Do it." } as PromptStep,
        "skilled",
        ["declared-skill", "step-skill"]
      );
      assert.ok(agentOnly.skillContent.includes("## Skill: declared-skill"));

      const noSkills = await (integration as any).buildPromptSections(
        { prompt: "Do it." } as PromptStep,
        "skilled",
        undefined
      );
      assert.strictEqual(noSkills.skillContent, null);

      const noAgent = await (integration as any).buildPromptSections(
        { prompt: "Do it." } as PromptStep,
        undefined,
        undefined
      );
      assert.strictEqual(noAgent.skillContent, null);
    });

    test("strips the @ prefix for a Codex-like provider even in single-root", async () => {
      const root = mkTempDir("cy-cli-");
      fs.writeFileSync(path.join(root, "a.ts"), "export const a = 1;\n");

      const integration = new TestCliIntegration(
        createProvider({
          formatFileReference: (relativeFilePath: string) => relativeFilePath,
        }),
        new MockSingleRootPlatform(root),
        false
      );

      const sections = await (integration as any).buildPromptSections({
        prompt: "Please review @a.ts for issues.",
      } as PromptStep);

      assert.strictEqual(
        sections.userPromptText,
        "Please review a.ts for issues."
      );
    });

    test("single-root, non-Codex provider: leaves an unprefixed @ref textually unchanged", async () => {
      const root = mkTempDir("cy-cli-");
      fs.writeFileSync(path.join(root, "a.ts"), "export const a = 1;\n");

      const integration = new TestCliIntegration(
        createProvider(),
        new MockSingleRootPlatform(root),
        false
      );

      const sections = await (integration as any).buildPromptSections({
        prompt: "Please review @a.ts for issues.",
      } as PromptStep);

      assert.strictEqual(
        sections.userPromptText,
        "Please review @a.ts for issues."
      );
    });
  });
});
